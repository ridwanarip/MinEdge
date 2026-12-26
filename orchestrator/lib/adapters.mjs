// MinEdge OS — Orchestrator Adapter Registry (Priority Order 10 -> 60)
// Mengikat 6 kompilator adapter sesuai kontrak docs/03-kontrak-yang-sysrepo-adapter.md.

import { compileNetworkdUnits } from '../../adapters/minedge-netd/lib/compiler.mjs';
import { compileFirewallRuleset } from '../../adapters/minedge-fwd/lib/compiler.mjs';
import { compileXdpMapPlan } from '../../ebpf/lib/compiler.mjs';
import { compileFrrConfig } from '../../adapters/minedge-frr/lib/compiler.mjs';
import {
  compileConntrackdConfig,
  compileKeepalivedConfig,
} from '../../adapters/minedge-ha/lib/compiler.mjs';
import {
  compileAccelPppConfig,
  compileFreeradiusClientsConfig,
  compileJoolNat64Config,
  compileKeaDhcp4Config,
  compileStrongswanConfig,
  compileUnboundConfig,
  compileWireguardConfigs,
} from '../../adapters/minedge-svcd/lib/compiler.mjs';
import {
  compileChronyConfig,
  compilePmacctConfig,
  compileRsyslogForwardConfig,
} from '../../adapters/minedge-obs/lib/compiler.mjs';

function hasOwn(obj, key) {
  return Boolean(obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key));
}

export function extractNetdPayload(config) {
  if (!config || typeof config !== 'object') return null;
  if (Array.isArray(config.interfaces)) return { interfaces: config.interfaces };
  if (Array.isArray(config.network?.interfaces)) return { interfaces: config.network.interfaces };
  return null;
}

export function extractFrrPayload(config) {
  if (!config || typeof config !== 'object') return null;
  if (config.routing && typeof config.routing === 'object') return config.routing;
  if (config.frr && typeof config.frr === 'object') return config.frr;
  if (config.bgp || config.ospf || config.rpki || config.bfd) return config;
  return null;
}

export function hasFirewallConfig(config) {
  return hasOwn(config, 'minedge-firewall:firewall') || hasOwn(config, 'firewall');
}

export function hasXdpConfig(config) {
  return hasOwn(config, 'minedge-xdp:xdp') || hasOwn(config, 'xdp');
}

export function hasHaConfig(config) {
  return hasOwn(config, 'minedge-ha:ha') || hasOwn(config, 'ha');
}

export function hasServicesOrVpnConfig(config) {
  return (
    hasOwn(config, 'minedge-services:services') ||
    hasOwn(config, 'services') ||
    hasOwn(config, 'minedge-vpn:vpn') ||
    hasOwn(config, 'vpn') ||
    hasOwn(config, 'minedge-access:access') ||
    hasOwn(config, 'access')
  );
}

export function hasTelemetryConfig(config) {
  return (
    hasOwn(config, 'minedge-telemetry:telemetry') ||
    hasOwn(config, 'telemetry') ||
    hasOwn(config, 'ntpServers')
  );
}

export function createInMemoryApplyHooks(stateStore = new Map()) {
  return {
    async apply(adapterId, artifacts) {
      stateStore.set(adapterId, artifacts);
      return { applied: true };
    },
    async abort(adapterId, previousArtifacts) {
      if (previousArtifacts === undefined || previousArtifacts === null) {
        stateStore.delete(adapterId);
      } else {
        stateStore.set(adapterId, previousArtifacts);
      }
      return { aborted: true };
    },
  };
}

export function createDefaultAdapters(hooks = createInMemoryApplyHooks()) {
  const wrap = (id, priority, prepareFn) => ({
    id,
    priority,
    prepare(config) {
      return prepareFn(config);
    },
    apply(artifacts, context) {
      return hooks.apply(id, artifacts, context);
    },
    abort(previousArtifacts, context) {
      return hooks.abort(id, previousArtifacts, context);
    },
  });

  return [
    wrap('minedge-netd', 10, (config) => {
      const payload = extractNetdPayload(config);
      if (!payload) return null;
      return compileNetworkdUnits(payload);
    }),
    wrap('minedge-fwd', 20, (config) => {
      const out = {};
      if (hasFirewallConfig(config)) {
        out['minedge.nft'] = compileFirewallRuleset(config);
      }
      if (hasXdpConfig(config)) {
        out['xdp-map-plan.json'] = `${JSON.stringify(compileXdpMapPlan(config), null, 2)}\n`;
      }
      return Object.keys(out).length > 0 ? out : null;
    }),
    wrap('minedge-frr', 30, (config) => {
      const payload = extractFrrPayload(config);
      if (!payload) return null;
      return { 'frr.conf': compileFrrConfig(payload) };
    }),
    wrap('minedge-ha', 40, (config) => {
      if (!hasHaConfig(config)) return null;
      return {
        'keepalived.conf': compileKeepalivedConfig(config),
        'conntrackd.conf': compileConntrackdConfig(config),
      };
    }),
    wrap('minedge-svcd', 50, (config) => {
      if (!hasServicesOrVpnConfig(config)) return null;
      const out = {};
      if (hasOwn(config, 'minedge-services:services') || hasOwn(config, 'services')) {
        out['unbound.conf'] = compileUnboundConfig(config);
        out['kea-dhcp4.conf'] = compileKeaDhcp4Config(config);
        out['jool-nat64.json'] = compileJoolNat64Config(config);
      }
      if (hasOwn(config, 'minedge-vpn:vpn') || hasOwn(config, 'vpn')) {
        Object.assign(out, compileWireguardConfigs(config));
        out['swanctl.conf'] = compileStrongswanConfig(config);
      }
      if (hasOwn(config, 'minedge-access:access') || hasOwn(config, 'access')) {
        out['accel-ppp.conf'] = compileAccelPppConfig(config);
        out['freeradius-clients.conf'] = compileFreeradiusClientsConfig(config);
      }
      return Object.keys(out).length > 0 ? out : null;
    }),
    wrap('minedge-obs', 60, (config) => {
      if (!hasTelemetryConfig(config)) return null;
      const tel = config['minedge-telemetry:telemetry'] ?? config.telemetry ?? config;
      const services = config['minedge-services:services'] ?? config.services ?? {};
      const dhcpSubnets = Array.isArray(services?.dhcpv4?.subnet)
        ? services.dhcpv4.subnet.map((s) => s?.prefix).filter(Boolean)
        : [];
      const explicitAllow = config.allowSubnets ?? tel.allowSubnets ?? tel['allow-subnet'];
      const chronyPayload = {
        ntpServers: config.ntpServers ?? tel.ntpServers,
        allowSubnets: Array.isArray(explicitAllow) ? explicitAllow : dhcpSubnets,
        ptpDevice: config.ptpDevice ?? tel.ptpDevice ?? tel['ptp-device'],
        ptpInterface: config.ptpInterface ?? tel.ptpInterface,
      };
      return {
        'chrony.conf': compileChronyConfig(chronyPayload),
        'rsyslog-minedge.conf': compileRsyslogForwardConfig(config),
        'pmacctd.conf': compilePmacctConfig(config),
      };
    }),
  ];
}

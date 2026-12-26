// MinEdge OS — minedge-ha: YANG-to-keepalived & conntrackd Compiler
// Mengompilasi objek datastore minedge-ha:ha menjadi konfigurasi keepalived.conf
// dan conntrackd.conf secara deterministik dengan validasi input ketat.

import net from 'node:net';

const IFACE_RE = /^[a-zA-Z0-9._-]{1,15}$/;
const NAME_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const CONNTRACK_MODES = new Set(['ftfw', 'notrack', 'alarm']);

function assertBoundedInt(value, min, max, field) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Nilai ${field} tidak valid (${min}..${max}): ${value}`);
  }
  return value;
}

function assertIface(name, field) {
  if (typeof name !== 'string' || !IFACE_RE.test(name)) {
    throw new Error(`Nama antarmuka tidak valid pada ${field}: ${name}`);
  }
  return name;
}

function assertCidr(prefix, expectedFamily, field) {
  if (typeof prefix !== 'string' || !prefix.includes('/')) {
    throw new Error(`Format CIDR tidak valid pada ${field}: ${prefix}`);
  }
  const parts = prefix.split('/');
  if (parts.length !== 2) {
    throw new Error(`Format CIDR tidak valid pada ${field}: ${prefix}`);
  }
  const [ip, lenStr] = parts;
  const family = net.isIP(ip);
  if (family !== expectedFamily) {
    throw new Error(`Alamat IPv${expectedFamily} tidak valid pada ${field}: ${prefix}`);
  }
  const maxLen = expectedFamily === 4 ? 32 : 128;
  const len = Number(lenStr);
  if (!/^\d+$/.test(lenStr) || len < 0 || len > maxLen) {
    throw new Error(`Panjang prefix tidak valid pada ${field}: ${prefix}`);
  }
  return prefix;
}

export function normalizeHaConfig(rootPayload) {
  if (!rootPayload || typeof rootPayload !== 'object') {
    throw new Error('Payload konfigurasi HA harus berupa objek JSON.');
  }
  const ha = rootPayload['minedge-ha:ha'] ?? rootPayload.ha ?? rootPayload;
  if (!ha || typeof ha !== 'object') {
    throw new Error('Container minedge-ha:ha tidak ditemukan.');
  }

  const vrrpRaw = ha.vrrp ?? {};
  const vrrpEnabled = Boolean(vrrpRaw.enabled ?? false);
  const instancesRaw = Array.isArray(vrrpRaw.instance) ? vrrpRaw.instance : [];
  const seenNames = new Set();
  const seenVridPerIface = new Set();
  const instances = [];

  for (const inst of instancesRaw) {
    if (!inst || typeof inst.name !== 'string' || !NAME_RE.test(inst.name)) {
      throw new Error(`Nama instance VRRP tidak valid: ${inst?.name}`);
    }
    if (seenNames.has(inst.name)) {
      throw new Error(`Duplikasi nama instance VRRP: ${inst.name}`);
    }
    const iface = assertIface(inst.interface, `vrrp.instance[${inst.name}].interface`);
    const vrid = assertBoundedInt(inst.vrid, 1, 255, `vrrp.instance[${inst.name}].vrid`);
    const vridKey = `${iface}:${vrid}`;
    if (seenVridPerIface.has(vridKey)) {
      throw new Error(`Duplikasi VRID ${vrid} pada antarmuka ${iface}.`);
    }
    const priority = assertBoundedInt(inst.priority ?? 100, 1, 254, `vrrp.instance[${inst.name}].priority`);
    const advertIntervalMs = assertBoundedInt(
      inst['advert-interval-ms'] ?? 1000,
      100,
      5000,
      `vrrp.instance[${inst.name}].advert-interval-ms`
    );
    const preempt = Boolean(inst.preempt ?? false);

    const v4Raw = Array.isArray(inst['virtual-ipv4']) ? inst['virtual-ipv4'] : [];
    const v6Raw = Array.isArray(inst['virtual-ipv6']) ? inst['virtual-ipv6'] : [];
    const virtualIpv4 = v4Raw.map((p) => assertCidr(p, 4, `vrrp.instance[${inst.name}].virtual-ipv4`));
    const virtualIpv6 = v6Raw.map((p) => assertCidr(p, 6, `vrrp.instance[${inst.name}].virtual-ipv6`));

    seenNames.add(inst.name);
    seenVridPerIface.add(vridKey);
    instances.push({
      name: inst.name,
      iface,
      vrid,
      priority,
      advertIntervalMs,
      preempt,
      virtualIpv4,
      virtualIpv6,
    });
  }

  const ctRaw = ha['conntrack-sync'] ?? {};
  const ctEnabled = Boolean(ctRaw.enabled ?? false);
  const ctMode = ctRaw.mode ?? 'ftfw';
  if (!CONNTRACK_MODES.has(ctMode)) {
    throw new Error(`Mode conntrack-sync tidak valid: ${ctMode}`);
  }
  const ctIface = ctRaw.interface ? assertIface(ctRaw.interface, 'conntrack-sync.interface') : null;
  const ctLocal = ctRaw['local-address'] ?? null;
  const ctPeer = ctRaw['peer-address'] ?? null;
  if (ctLocal !== null) {
    if (net.isIP(ctLocal) === 0 || ctLocal === '0.0.0.0' || ctLocal === '::') {
      throw new Error(`local-address conntrack-sync tidak valid (wajib IP lokal unik): ${ctLocal}`);
    }
  }
  if (ctPeer !== null) {
    if (net.isIP(ctPeer) === 0 || ctPeer === '0.0.0.0' || ctPeer === '::') {
      throw new Error(`peer-address conntrack-sync tidak valid: ${ctPeer}`);
    }
  }
  if (ctEnabled && (!ctIface || !ctLocal || !ctPeer)) {
    throw new Error('conntrack-sync membutuhkan interface, local-address, dan peer-address saat aktif.');
  }
  if (ctLocal && ctPeer && net.isIP(ctLocal) !== net.isIP(ctPeer)) {
    throw new Error('Keluarga alamat local-address dan peer-address conntrack-sync harus sama (IPv4/IPv6).');
  }

  return {
    vrrp: { enabled: vrrpEnabled, instances },
    conntrackSync: {
      enabled: ctEnabled,
      iface: ctIface,
      localAddress: ctLocal,
      peerAddress: ctPeer,
      mode: ctMode,
    },
  };
}

export function compileKeepalivedConfig(rootPayload) {
  const cfg = normalizeHaConfig(rootPayload);
  if (!cfg.vrrp.enabled || cfg.vrrp.instances.length === 0) {
    return '# Generated by minedge-ha (VRRP disabled)\n';
  }

  const lines = [
    '# Generated deterministically by minedge-ha from sysrepo/YANG datastore',
    '# Do not edit manually; apply changes via sysrepo (minedge-ha.yang).',
    '',
    'global_defs {',
    '  enable_script_security',
    '  script_user root',
    '  vrrp_version 3',
    '}',
    '',
  ];

  for (const inst of cfg.vrrp.instances) {
    const advertSec = (inst.advertIntervalMs / 1000).toFixed(3);
    lines.push(`vrrp_instance ${inst.name} {`);
    lines.push('  state BACKUP');
    lines.push(`  interface ${inst.iface}`);
    lines.push(`  virtual_router_id ${inst.vrid}`);
    lines.push(`  priority ${inst.priority}`);
    lines.push(`  advert_int ${advertSec}`);
    lines.push(inst.preempt ? '  preempt' : '  nopreempt');

    if (inst.virtualIpv4.length > 0) {
      lines.push('  virtual_ipaddress {');
      for (const vip of inst.virtualIpv4) {
        lines.push(`    ${vip}`);
      }
      lines.push('  }');
      if (inst.virtualIpv6.length > 0) {
        lines.push('  virtual_ipaddress_excluded {');
        for (const vip6 of inst.virtualIpv6) {
          lines.push(`    ${vip6}`);
        }
        lines.push('  }');
      }
    } else if (inst.virtualIpv6.length > 0) {
      lines.push('  virtual_ipaddress {');
      for (const vip6 of inst.virtualIpv6) {
        lines.push(`    ${vip6}`);
      }
      lines.push('  }');
    }
    lines.push('}');
    lines.push('');
  }

  return lines.join('\n');
}

export function compileConntrackdConfig(rootPayload) {
  const cfg = normalizeHaConfig(rootPayload);
  if (!cfg.conntrackSync.enabled) {
    return '# Generated by minedge-ha (conntrack-sync disabled)\n';
  }

  const isV6 = net.isIP(cfg.conntrackSync.peerAddress) === 6;
  const addrKey = isV6 ? 'IPv6_address' : 'IPv4_address';
  const destKey = isV6 ? 'IPv6_Destination_Address' : 'IPv4_Destination_Address';

  return [
    '# Generated deterministically by minedge-ha from sysrepo/YANG datastore',
    '# Do not edit manually; apply changes via sysrepo (minedge-ha.yang).',
    '',
    'Sync {',
    `  Mode ${cfg.conntrackSync.mode.toUpperCase()} {`,
    '    ResendQueueSize 131072',
    '    PurgeTimeout 60',
    '  }',
    '  UDP {',
    `    ${addrKey} ${cfg.conntrackSync.localAddress}`,
    `    ${destKey} ${cfg.conntrackSync.peerAddress}`,
    '    Port 3780',
    `    Interface ${cfg.conntrackSync.iface}`,
    '    SndSocketBuffer 1249280',
    '    RcvSocketBuffer 1249280',
    '    Checksum on',
    '  }',
    '}',
    '',
    'General {',
    '  HashSize 32768',
    '  HashLimit 262144',
    '  Syslog on',
    '  LockFile /run/lock/conntrackd.lock',
    '  UNIX {',
    '    Path /run/conntrackd.ctl',
    '  }',
    '  Filter From Userspace {',
    '    Protocol Accept {',
    '      TCP',
    '      UDP',
    '      ICMP',
    '    }',
    '    Address Ignore {',
    '      IPv4_address 127.0.0.1',
    '      IPv6_address ::1',
    '    }',
    '  }',
    '}',
    '',
  ].join('\n');
}

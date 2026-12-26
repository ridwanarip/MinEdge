// MinEdge OS — minedge-frr: FRRouting Configuration Compiler
// Mengompilasi definisi BGP (RPKI + RFC 9234), OSPF/IS-IS, dan BFD menjadi frr.conf deterministik.

import net from 'node:net';

const IFACE_RE = /^[a-zA-Z0-9._-]{1,15}$/;
const NAME_RE = /^[a-zA-Z0-9._:-]{1,48}$/;
const BGP_ROLES = new Set(['provider', 'rs', 'rs-client', 'customer', 'peer']);

function assertAsn(asn, field) {
  if (!Number.isInteger(asn) || asn < 1 || asn > 4294967294) {
    throw new Error(`ASN tidak valid pada ${field}: ${asn}`);
  }
  return asn;
}

function assertIp(addr, expectedFamily, field) {
  const family = net.isIP(addr);
  if (family === 0 || (expectedFamily && family !== expectedFamily)) {
    throw new Error(`Alamat IP tidak valid pada ${field}: ${addr}`);
  }
  return addr;
}

function assertCidr(prefix, field) {
  if (typeof prefix !== 'string' || !prefix.includes('/')) {
    throw new Error(`Prefix CIDR tidak valid pada ${field}: ${prefix}`);
  }
  const [ip, lenStr] = prefix.split('/');
  const family = net.isIP(ip);
  if (family === 0 || !/^\d+$/.test(lenStr)) {
    throw new Error(`Prefix CIDR tidak valid pada ${field}: ${prefix}`);
  }
  const len = Number(lenStr);
  if (len < 0 || len > (family === 4 ? 32 : 128)) {
    throw new Error(`Panjang prefix tidak valid pada ${field}: ${prefix}`);
  }
  return prefix;
}

function assertIface(iface, field) {
  if (typeof iface !== 'string' || !IFACE_RE.test(iface)) {
    throw new Error(`Nama antarmuka tidak valid pada ${field}: ${iface}`);
  }
  return iface;
}

export function compileFrrConfig(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Payload minedge-frr harus berupa objek JSON.');
  }
  const hostname = payload.hostname ?? 'minedge';
  if (typeof hostname !== 'string' || !NAME_RE.test(hostname)) {
    throw new Error(`Hostname tidak valid: ${hostname}`);
  }

  const lines = [
    '! Generated deterministically by minedge-frr from sysrepo/YANG datastore',
    'frr defaults traditional',
    `hostname ${hostname}`,
    'service integrated-vtysh-config',
    '!',
  ];

  // RPKI cache (RFC 6811)
  if (payload.rpki?.enabled) {
    lines.push('rpki');
    const caches = Array.isArray(payload.rpki.caches) ? payload.rpki.caches : [];
    if (caches.length === 0) {
      throw new Error('rpki.caches wajib diisi saat RPKI aktif.');
    }
    for (const c of caches) {
      const host = assertIp(c.host, null, 'rpki.caches[].host');
      const port = c.port ?? 3323;
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Port RPKI tidak valid: ${port}`);
      }
      const pref = c.preference ?? 1;
      if (!Number.isInteger(pref) || pref < 1 || pref > 255) {
        throw new Error(`Preference RPKI tidak valid: ${pref}`);
      }
      lines.push(` rpki cache ${host} ${port} preference ${pref}`);
    }
    lines.push('exit', '!');
  }

  // BFD profiles (RFC 5880)
  if (payload.bfd?.enabled) {
    lines.push('bfd');
    const txMs = payload.bfd.minTxMs ?? 300;
    const rxMs = payload.bfd.minRxMs ?? 300;
    const mult = payload.bfd.multiplier ?? 3;
    for (const [k, v] of [['minTxMs', txMs], ['minRxMs', rxMs]]) {
      if (!Number.isInteger(v) || v < 50 || v > 60000) {
        throw new Error(`Nilai BFD ${k} tidak valid (50..60000): ${v}`);
      }
    }
    if (!Number.isInteger(mult) || mult < 2 || mult > 255) {
      throw new Error(`Nilai BFD multiplier tidak valid (2..255): ${mult}`);
    }
    lines.push(' profile minedge-default');
    lines.push(`  transmit-interval ${txMs}`);
    lines.push(`  receive-interval ${rxMs}`);
    lines.push(`  detect-multiplier ${mult}`);
    lines.push(' exit', 'exit', '!');
  }

  // BGP (with RFC 9234 local-role, RPKI validation, GTSM/max-prefix)
  if (payload.bgp?.enabled) {
    const localAsn = assertAsn(payload.bgp.localAsn, 'bgp.localAsn');
    const routerId = assertIp(payload.bgp.routerId, 4, 'bgp.routerId');
    lines.push(`router bgp ${localAsn}`);
    lines.push(` bgp router-id ${routerId}`);
    if (payload.bgp.ebgpRequiresPolicy === false) {
      lines.push(' no bgp ebgp-requires-policy');
    } else {
      lines.push(' bgp ebgp-requires-policy');
    }
    lines.push(' bgp graceful-restart');

    const neighbors = Array.isArray(payload.bgp.neighbors) ? payload.bgp.neighbors : [];
    const seenPeers = new Set();
    for (const n of neighbors) {
      const peerIp = assertIp(n.address, null, 'bgp.neighbors[].address');
      if (seenPeers.has(peerIp)) {
        throw new Error(`Duplikasi neighbor BGP: ${peerIp}`);
      }
      seenPeers.add(peerIp);
      const remoteAsn = assertAsn(n.remoteAsn, `bgp.neighbors[${peerIp}].remoteAsn`);
      lines.push(` neighbor ${peerIp} remote-as ${remoteAsn}`);
      if (n.role) {
        if (!BGP_ROLES.has(n.role)) {
          throw new Error(`Peran BGP RFC 9234 tidak valid pada ${peerIp}: ${n.role}`);
        }
        lines.push(` neighbor ${peerIp} local-role ${n.role}`);
      }
      if (n.bfd) {
        lines.push(` neighbor ${peerIp} bfd profile minedge-default`);
      }
      if (n.gtsmHops !== undefined) {
        if (!Number.isInteger(n.gtsmHops) || n.gtsmHops < 1 || n.gtsmHops > 255) {
          throw new Error(`gtsmHops tidak valid pada ${peerIp}: ${n.gtsmHops}`);
        }
        lines.push(` neighbor ${peerIp} ttl-security hops ${n.gtsmHops}`);
      }
    }

    const v4Nets = Array.isArray(payload.bgp.networksIpv4) ? payload.bgp.networksIpv4 : [];
    const v6Nets = Array.isArray(payload.bgp.networksIpv6) ? payload.bgp.networksIpv6 : [];

    lines.push(' address-family ipv4 unicast');
    for (const p of v4Nets) {
      lines.push(`  network ${assertCidr(p, 'bgp.networksIpv4')}`);
    }
    for (const n of neighbors) {
      if (net.isIP(n.address) === 4) {
        if (n.maxPrefix !== undefined) {
          if (!Number.isInteger(n.maxPrefix) || n.maxPrefix < 1 || n.maxPrefix > 10000000) {
            throw new Error(`maxPrefix tidak valid pada ${n.address}: ${n.maxPrefix}`);
          }
          lines.push(`  neighbor ${n.address} maximum-prefix ${n.maxPrefix}`);
        }
        if (payload.rpki?.enabled) {
          lines.push(`  neighbor ${n.address} route-map RPKI-FILTER in`);
        }
      }
    }
    lines.push(' exit-address-family');

    if (v6Nets.length > 0 || neighbors.some((n) => net.isIP(n.address) === 6)) {
      lines.push(' address-family ipv6 unicast');
      for (const p of v6Nets) {
        lines.push(`  network ${assertCidr(p, 'bgp.networksIpv6')}`);
      }
      for (const n of neighbors) {
        if (net.isIP(n.address) === 6) {
          lines.push(`  neighbor ${n.address} activate`);
          if (n.maxPrefix !== undefined) {
            if (!Number.isInteger(n.maxPrefix) || n.maxPrefix < 1 || n.maxPrefix > 10000000) {
              throw new Error(`maxPrefix tidak valid pada ${n.address}: ${n.maxPrefix}`);
            }
            lines.push(`  neighbor ${n.address} maximum-prefix ${n.maxPrefix}`);
          }
          if (payload.rpki?.enabled) {
            lines.push(`  neighbor ${n.address} route-map RPKI-FILTER in`);
          }
        }
      }
      lines.push(' exit-address-family');
    }
    lines.push('exit', '!');

    if (payload.rpki?.enabled) {
      lines.push(
        'route-map RPKI-FILTER deny 10',
        ' match rpki invalid',
        'exit',
        'route-map RPKI-FILTER permit 20',
        ' match rpki valid',
        'exit',
        'route-map RPKI-FILTER permit 30',
        ' match rpki notfound',
        'exit',
        '!'
      );
    }
  }

  // OSPF
  if (payload.ospf?.enabled) {
    const rid = assertIp(payload.ospf.routerId, 4, 'ospf.routerId');
    lines.push('router ospf');
    lines.push(` ospf router-id ${rid}`);
    for (const netEntry of payload.ospf.networks ?? []) {
      const prefix = assertCidr(netEntry.prefix, 'ospf.networks[].prefix');
      const area = String(netEntry.area ?? '0.0.0.0');
      const validIntArea = /^\d+$/.test(area) && Number(area) <= 4294967295;
      const validIpArea = net.isIP(area) === 4;
      if (!validIntArea && !validIpArea) {
        throw new Error(`Area OSPF tidak valid: ${area}`);
      }
      lines.push(` network ${prefix} area ${area}`);
    }
    for (const iface of payload.ospf.passiveInterfaces ?? []) {
      lines.push(` passive-interface ${assertIface(iface, 'ospf.passiveInterfaces')}`);
    }
    lines.push('exit', '!');
  }

  return `${lines.join('\n')}\n`;
}

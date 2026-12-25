// MinEdge OS — XDP/eBPF YANG-to-Map Plan Compiler
// Memvalidasi container minedge-xdp:xdp dan menghasilkan rencana pembaruan BPF map deterministik.

import net from 'node:net';

const IFACE_RE = /^[a-zA-Z0-9._-]{1,15}$/;

function assertUint32(value, field) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new Error(`Nilai uint32 tidak valid pada ${field}: ${value}`);
  }
  return value;
}

function parseCidrEntry(prefix) {
  if (typeof prefix !== 'string' || !prefix.includes('/')) {
    throw new Error(`Prefix blocklist tidak valid: ${prefix}`);
  }
  const parts = prefix.split('/');
  if (parts.length !== 2) {
    throw new Error(`Prefix blocklist tidak valid: ${prefix}`);
  }
  const [ip, lenStr] = parts;
  const family = net.isIP(ip);
  if (family === 0 || !/^\d+$/.test(lenStr)) {
    throw new Error(`Prefix blocklist tidak valid: ${prefix}`);
  }
  const max = family === 4 ? 32 : 128;
  const prefixLen = Number(lenStr);
  if (prefixLen < 0 || prefixLen > max) {
    throw new Error(`Panjang prefix blocklist tidak valid: ${prefix}`);
  }
  return { family, ip, prefixLen, cidr: prefix };
}

export function compileXdpMapPlan(rootPayload) {
  if (!rootPayload || typeof rootPayload !== 'object') {
    throw new Error('Payload minedge-xdp harus berupa objek JSON.');
  }
  const xdp = rootPayload['minedge-xdp:xdp'] ?? rootPayload.xdp ?? rootPayload;
  if (!xdp || typeof xdp !== 'object') {
    throw new Error('Container minedge-xdp:xdp tidak ditemukan.');
  }

  const enabled = Boolean(xdp.enabled ?? false);
  const requireSignedBpf = Boolean(xdp['require-signed-bpf'] ?? true);
  if (enabled && !requireSignedBpf) {
    throw new Error('Keamanan Linux 7.3 LTS mewajibkan require-signed-bpf=true saat XDP aktif.');
  }

  const rawIfaces = Array.isArray(xdp.interface) ? xdp.interface : [];
  const interfaces = [];
  const seen = new Set();
  for (const iface of rawIfaces) {
    if (typeof iface !== 'string' || !IFACE_RE.test(iface)) {
      throw new Error(`Nama antarmuka XDP tidak valid: ${iface}`);
    }
    if (!seen.has(iface)) {
      seen.add(iface);
      interfaces.push(iface);
    }
  }

  const rl = xdp['ddos-ratelimit'] ?? {};
  const synPpsLimit = assertUint32(rl['syn-pps-limit'] ?? 50000, 'xdp.ddos-ratelimit.syn-pps-limit');
  const udpPpsLimit = assertUint32(rl['udp-pps-limit'] ?? 100000, 'xdp.ddos-ratelimit.udp-pps-limit');

  const blocklistV4 = [];
  const blocklistV6 = [];
  const prefixes = Array.isArray(xdp['blocklist-prefix']) ? xdp['blocklist-prefix'] : [];
  for (const p of prefixes) {
    const parsed = parseCidrEntry(p);
    if (parsed.family === 4) blocklistV4.push(parsed);
    else blocklistV6.push(parsed);
  }

  return {
    enabled,
    requireSignedBpf,
    interfaces,
    cfg: {
      enabled: enabled ? 1 : 0,
      require_signed_bpf: requireSignedBpf ? 1 : 0,
      syn_pps_limit: synPpsLimit,
      udp_pps_limit: udpPpsLimit,
    },
    blocklistV4,
    blocklistV6,
  };
}

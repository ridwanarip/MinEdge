// MinEdge OS — minedge-fwd: YANG-to-nftables Compiler (Pure & Strict)
// Mengompilasi objek datastore minedge-firewall:firewall menjadi ruleset nftables
// deterministik yang selaras dengan configs/nftables-baseline.conf.

const VALID_ZONES = new Set(['wan', 'lan', 'dmz', 'guest', 'iot']);
const VALID_ACTIONS = new Set(['accept', 'drop', 'reject']);
const VALID_IPV6_POLICIES = new Set(['drop', 'reject']);
const IFACE_RE = /^[a-zA-Z0-9._-]{1,15}$/;
const POLICY_NAME_RE = /^[a-zA-Z0-9_-]{1,48}$/;

function assertBoundedInt(value, min, max, field) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Nilai ${field} tidak valid (harus bilangan bulat ${min}..${max}): ${value}`);
  }
  return value;
}

function normalizeFirewallConfig(rootPayload) {
  if (!rootPayload || typeof rootPayload !== 'object') {
    throw new Error('Payload konfigurasi harus berupa objek JSON.');
  }

  const fw = rootPayload['minedge-firewall:firewall'] ?? rootPayload.firewall ?? rootPayload;
  if (!fw || typeof fw !== 'object') {
    throw new Error('Container minedge-firewall:firewall tidak ditemukan.');
  }

  const enabled = fw.enabled ?? true;
  if (typeof enabled !== 'boolean') {
    throw new Error('Field enabled harus boolean.');
  }

  const defaultIpv6InboundPolicy = fw['default-ipv6-inbound-policy'] ?? 'drop';
  if (!VALID_IPV6_POLICIES.has(defaultIpv6InboundPolicy)) {
    throw new Error(`default-ipv6-inbound-policy tidak valid: ${defaultIpv6InboundPolicy}`);
  }

  const logRatePerMinute = assertBoundedInt(
    fw['log-rate-per-minute'] ?? 5,
    0,
    600,
    'log-rate-per-minute'
  );

  const flowRaw = fw.flowtable ?? {};
  const flowtable = {
    enabled: Boolean(flowRaw.enabled ?? true),
    hardwareOffload: Boolean(flowRaw['hardware-offload'] ?? false),
  };

  const sshRaw = fw['ssh-bruteforce'] ?? {};
  const sshBruteforce = {
    enabled: Boolean(sshRaw.enabled ?? true),
    ratePerMinute: assertBoundedInt(sshRaw['rate-per-minute'] ?? 5, 1, 120, 'ssh-bruteforce.rate-per-minute'),
    burst: assertBoundedInt(sshRaw.burst ?? 3, 1, 60, 'ssh-bruteforce.burst'),
    timeoutMinutes: assertBoundedInt(sshRaw['timeout-minutes'] ?? 15, 1, 1440, 'ssh-bruteforce.timeout-minutes'),
  };

  const natRaw = fw.nat ?? {};
  const nat = {
    masqueradeIpv4: Boolean(natRaw['masquerade-ipv4'] ?? true),
    mssClamping: Boolean(natRaw['mss-clamping'] ?? false),
  };

  const sysMgmt = rootPayload['minedge-system:system']?.management ?? rootPayload.system?.management ?? null;
  const mgmtRaw = fw['management-access'] ?? {};
  const rawAllowedZones = Array.isArray(mgmtRaw['allowed-zones'])
    ? mgmtRaw['allowed-zones']
    : ['lan'];
  for (const z of rawAllowedZones) {
    if (!VALID_ZONES.has(z)) {
      throw new Error(`Zona management-access tidak valid: ${z}`);
    }
  }
  const allowedZones = sysMgmt && sysMgmt['wan-management-enabled'] === false
    ? rawAllowedZones.filter((z) => z !== 'wan')
    : rawAllowedZones;
  const defaultSysPorts = sysMgmt
    ? [
        sysMgmt['ssh-port'] ?? 22,
        sysMgmt['https-port'] ?? 443,
        sysMgmt['netconf-port'] ?? 830,
        sysMgmt['gnmi-port'] ?? 9339,
      ]
    : [22, 443, 830, 9339];
  const sshPort = assertBoundedInt(sysMgmt?.['ssh-port'] ?? 22, 1, 65535, 'system.management.ssh-port');
  const tcpPorts = Array.isArray(mgmtRaw['tcp-ports']) && mgmtRaw['tcp-ports'].length > 0
    ? mgmtRaw['tcp-ports'].map((p) => assertBoundedInt(p, 1, 65535, 'management-access.tcp-ports'))
    : defaultSysPorts.map((p) => assertBoundedInt(p, 1, 65535, 'system.management.*-port'));

  const zoneList = fw.zone;
  if (!Array.isArray(zoneList) || zoneList.length === 0) {
    throw new Error('Minimal satu zona wajib didefinisikan di minedge-firewall:firewall.zone.');
  }

  const zones = new Map();
  const seenIfaces = new Set();
  for (const entry of zoneList) {
    if (!entry || !VALID_ZONES.has(entry.name)) {
      throw new Error(`Nama zona tidak valid: ${entry?.name}`);
    }
    if (zones.has(entry.name)) {
      throw new Error(`Duplikasi definisi zona: ${entry.name}`);
    }
    if (!Array.isArray(entry.interfaces) || entry.interfaces.length === 0) {
      throw new Error(`Zona '${entry.name}' harus memiliki minimal satu antarmuka.`);
    }
    const ifaces = [];
    for (const iface of entry.interfaces) {
      if (typeof iface !== 'string' || !IFACE_RE.test(iface)) {
        throw new Error(`Nama antarmuka tidak valid pada zona '${entry.name}': ${iface}`);
      }
      if (seenIfaces.has(iface)) {
        throw new Error(`Antarmuka '${iface}' tidak boleh berada di lebih dari satu zona.`);
      }
      seenIfaces.add(iface);
      ifaces.push(iface);
    }
    zones.set(entry.name, ifaces);
  }

  const policiesRaw = Array.isArray(fw['zone-policy']) ? fw['zone-policy'] : [];
  const policies = [];
  const seenPolicyNames = new Set();
  const seenPolicyPairs = new Set();
  for (const p of policiesRaw) {
    if (!p || typeof p.name !== 'string' || !POLICY_NAME_RE.test(p.name)) {
      throw new Error(`Nama zone-policy tidak valid: ${p?.name}`);
    }
    if (seenPolicyNames.has(p.name)) {
      throw new Error(`Duplikasi nama zone-policy: ${p.name}`);
    }
    if (!VALID_ZONES.has(p['from-zone']) || !VALID_ZONES.has(p['to-zone'])) {
      throw new Error(`from-zone/to-zone tidak valid pada policy '${p.name}'.`);
    }
    if (!zones.has(p['from-zone']) || !zones.has(p['to-zone'])) {
      throw new Error(`Policy '${p.name}' merujuk zona yang belum didefinisikan.`);
    }
    const pairKey = `${p['from-zone']}->${p['to-zone']}`;
    if (seenPolicyPairs.has(pairKey)) {
      throw new Error(`Duplikasi pasangan zona pada zone-policy '${p.name}' (${pairKey}).`);
    }
    const action = p.action ?? 'accept';
    if (!VALID_ACTIONS.has(action)) {
      throw new Error(`Action tidak valid pada policy '${p.name}': ${action}`);
    }
    seenPolicyNames.add(p.name);
    seenPolicyPairs.add(pairKey);
    policies.push({
      name: p.name,
      fromZone: p['from-zone'],
      toZone: p['to-zone'],
      action,
      log: Boolean(p.log ?? false),
    });
  }

  return {
    enabled,
    defaultIpv6InboundPolicy,
    logRatePerMinute,
    flowtable,
    sshBruteforce,
    nat,
    managementAccess: {
      allowedZones: [...new Set(allowedZones)],
      tcpPorts: [...new Set(tcpPorts)].sort((a, b) => a - b),
      sshPort,
    },
    zones,
    policies,
  };
}

function fmtQuotedSet(items) {
  return `{ ${items.map((i) => `"${i}"`).join(', ')} }`;
}

function fmtBareSet(items) {
  return `{ ${items.join(', ')} }`;
}

export function compileFirewallRuleset(rootPayload) {
  const cfg = normalizeFirewallConfig(rootPayload);
  if (!cfg.enabled) {
    return [
      '#!/usr/sbin/nft -f',
      '# Generated by minedge-fwd (firewall disabled)',
      'table inet minedge {}',
      'delete table inet minedge',
      'table inet minedge {',
      '  chain input { type filter hook input priority filter; policy accept; }',
      '  chain forward { type filter hook forward priority filter; policy accept; }',
      '  chain output { type filter hook output priority filter; policy accept; }',
      '}',
      '',
    ].join('\n');
  }

  const lines = [
    '#!/usr/sbin/nft -f',
    '# Generated deterministically by minedge-fwd from sysrepo/YANG datastore',
    '# Do not edit manually; apply changes via sysrepo (minedge-firewall.yang).',
    '',
    'table inet minedge {}',
    'delete table inet minedge',
    '',
    'table inet minedge {',
  ];

  // Zone sets
  for (const [zoneName, ifaces] of cfg.zones.entries()) {
    lines.push(`  set zone_${zoneName} {`);
    lines.push('    type ifname');
    lines.push(`    elements = ${fmtQuotedSet(ifaces)}`);
    lines.push('  }');
    lines.push('');
  }

  // SSH brute-force dynamic sets
  if (cfg.sshBruteforce.enabled) {
    lines.push('  set ssh_bruteforce_v4 {');
    lines.push('    type ipv4_addr');
    lines.push('    flags dynamic, timeout');
    lines.push(`    timeout ${cfg.sshBruteforce.timeoutMinutes}m`);
    lines.push('  }');
    lines.push('');
    lines.push('  set ssh_bruteforce_v6 {');
    lines.push('    type ipv6_addr');
    lines.push('    flags dynamic, timeout');
    lines.push(`    timeout ${cfg.sshBruteforce.timeoutMinutes}m`);
    lines.push('  }');
    lines.push('');
  }

  // Flowtable fast path
  const allIfaces = [];
  for (const ifaces of cfg.zones.values()) {
    allIfaces.push(...ifaces);
  }
  if (cfg.flowtable.enabled) {
    lines.push('  flowtable ft {');
    lines.push('    hook ingress priority filter');
    lines.push(`    devices = ${fmtBareSet(allIfaces)}`);
    if (cfg.flowtable.hardwareOffload) {
      lines.push('    flags offload');
    }
    lines.push('  }');
    lines.push('');
  }

  // Input chain (default drop; nftables base chain hanya mendukung policy accept/drop)
  const internalZones = [...cfg.zones.keys()].filter((z) => z !== 'wan');
  lines.push('  chain input {');
  lines.push('    type filter hook input priority filter; policy drop;');
  lines.push('    iifname "lo" accept');
  lines.push('    ct state vmap { established : accept, related : accept, invalid : drop }');
  lines.push('    ip protocol icmp icmp type { echo-request, destination-unreachable, time-exceeded, parameter-problem } limit rate 20/second accept');
  lines.push('    ip6 nexthdr icmpv6 icmpv6 type { destination-unreachable, packet-too-big, time-exceeded, parameter-problem, echo-request, nd-router-solicit, nd-router-advert, nd-neighbor-solicit, nd-neighbor-advert, mld-listener-query, mld-listener-report, mld-listener-done, mld2-listener-report } limit rate 50/second accept');

  if (cfg.zones.has('wan')) {
    lines.push('    iifname @zone_wan udp sport 547 udp dport 546 accept');
  }

  for (const z of internalZones) {
    lines.push(`    iifname @zone_${z} udp dport { 53, 67, 123, 547 } accept`);
    lines.push(`    iifname @zone_${z} tcp dport 53 accept`);
  }

  // Management access limited to allowed zones only
  for (const z of cfg.managementAccess.allowedZones) {
    if (!cfg.zones.has(z)) continue;
    if (cfg.sshBruteforce.enabled && cfg.managementAccess.tcpPorts.includes(cfg.managementAccess.sshPort)) {
      const rateExpr = `limit rate over ${cfg.sshBruteforce.ratePerMinute}/minute burst ${cfg.sshBruteforce.burst} packets`;
      lines.push(`    iifname @zone_${z} tcp dport ${cfg.managementAccess.sshPort} ct state new ip saddr @ssh_bruteforce_v4 counter drop`);
      lines.push(`    iifname @zone_${z} tcp dport ${cfg.managementAccess.sshPort} ct state new ip6 saddr @ssh_bruteforce_v6 counter drop`);
      lines.push(`    iifname @zone_${z} tcp dport ${cfg.managementAccess.sshPort} ct state new add @ssh_bruteforce_v4 { ip saddr ${rateExpr} } counter drop`);
      lines.push(`    iifname @zone_${z} tcp dport ${cfg.managementAccess.sshPort} ct state new add @ssh_bruteforce_v6 { ip6 saddr ${rateExpr} } counter drop`);
    }
    lines.push(`    iifname @zone_${z} tcp dport ${fmtBareSet(cfg.managementAccess.tcpPorts)} accept`);
  }

  if (cfg.zones.has('wan') && cfg.logRatePerMinute > 0) {
    lines.push(`    iifname @zone_wan limit rate ${cfg.logRatePerMinute}/minute log prefix "minedge-input-drop: " flags all counter drop`);
  }
  lines.push(`    counter ${cfg.defaultIpv6InboundPolicy}`);
  lines.push('  }');
  lines.push('');

  // Forward chain (base chain policy wajib drop; aksi reject ditempatkan di aturan penutup)
  lines.push('  chain forward {');
  lines.push('    type filter hook forward priority filter; policy drop;');
  if (cfg.flowtable.enabled) {
    lines.push('    ip protocol { tcp, udp } ct state established meta mark != 0x100 flow add @ft');
    lines.push('    ip6 nexthdr { tcp, udp } ct state established meta mark != 0x100 flow add @ft');
  }
  lines.push('    ct state vmap { established : accept, related : accept, invalid : drop }');
  lines.push('    ip protocol icmp icmp type { destination-unreachable, time-exceeded, parameter-problem } accept');
  lines.push('    ip6 nexthdr icmpv6 icmpv6 type { destination-unreachable, packet-too-big, time-exceeded, parameter-problem } accept');

  for (const pol of cfg.policies) {
    const logPart = pol.log && cfg.logRatePerMinute > 0
      ? `limit rate ${cfg.logRatePerMinute}/minute log prefix "minedge-pol-${pol.name}: " `
      : '';
    lines.push(`    iifname @zone_${pol.fromZone} oifname @zone_${pol.toZone} ${logPart}counter ${pol.action}`);
  }

  if (cfg.logRatePerMinute > 0) {
    lines.push(`    limit rate ${cfg.logRatePerMinute}/minute log prefix "minedge-fwd-drop: " counter ${cfg.defaultIpv6InboundPolicy}`);
  } else {
    lines.push(`    counter ${cfg.defaultIpv6InboundPolicy}`);
  }
  lines.push('  }');
  lines.push('');

  // Output chain
  lines.push('  chain output {');
  lines.push('    type filter hook output priority filter; policy accept;');
  lines.push('  }');

  // Optional MSS clamping
  if (cfg.nat.mssClamping && cfg.zones.has('wan')) {
    lines.push('');
    lines.push('  chain mangle_forward {');
    lines.push('    type filter hook forward priority mangle; policy accept;');
    lines.push('    oifname @zone_wan tcp flags syn tcp option maxseg size set rt mtu');
    lines.push('  }');
  }

  // IPv4 NAT masquerade
  if (cfg.nat.masqueradeIpv4 && cfg.zones.has('wan')) {
    lines.push('');
    lines.push('  chain postrouting {');
    lines.push('    type nat hook postrouting priority srcnat; policy accept;');
    lines.push('    meta nfproto ipv4 oifname @zone_wan masquerade');
    lines.push('  }');
  }

  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

export { normalizeFirewallConfig };

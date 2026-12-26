// MinEdge OS — Interactive CLI Engine
// Menangani parsing perintah CLI tanpa shell, operasi datastore candidate/running,
// manajemen antarmuka/firewall/XDP/DHCP, validasi, commit confirm, dan rollback.

import { VALID_ROLES } from '../../orchestrator/lib/transaction.mjs';

const FORBIDDEN_PATH_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function tokenizeCommand(input) {
  const tokens = [];
  let current = '';
  let quote = null;
  let escape = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (escape) {
      current += ch;
      escape = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escape = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (escape) throw new Error('Urutan escape di akhir baris tidak lengkap.');
  if (quote) throw new Error('Tanda kutip belum ditutup.');
  if (current.length > 0) tokens.push(current);
  return tokens;
}

export function parseScalarOrJson(raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  if ((raw.startsWith('{') && raw.endsWith('}')) || (raw.startsWith('[') && raw.endsWith(']'))) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return raw;
}

function splitDotPath(dotPath) {
  if (typeof dotPath !== 'string' || !dotPath.trim()) {
    throw new Error('Path konfigurasi wajib diisi.');
  }
  const parts = dotPath.split('.').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) throw new Error('Path konfigurasi tidak valid.');
  for (const part of parts) {
    if (FORBIDDEN_PATH_KEYS.has(part)) {
      throw new Error(`Kunci path terlarang: ${part}`);
    }
  }
  return parts;
}

function setNestedPath(target, dotPath, value) {
  const parts = splitDotPath(dotPath);
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (!cursor[key] || typeof cursor[key] !== 'object' || Array.isArray(cursor[key])) {
      cursor[key] = {};
    }
    cursor = cursor[key];
  }
  cursor[parts[parts.length - 1]] = value;
  return target;
}

function unsetNestedPath(target, dotPath) {
  const parts = splitDotPath(dotPath);
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (!cursor || typeof cursor !== 'object') return false;
    cursor = cursor[key];
  }
  const last = parts[parts.length - 1];
  if (cursor && typeof cursor === 'object' && Object.prototype.hasOwnProperty.call(cursor, last)) {
    delete cursor[last];
    return true;
  }
  return false;
}

function parseFlags(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(tok);
    }
  }
  return { positional, flags };
}

function formatHelp() {
  return [
    'Perintah CLI Interaktif MinEdge OS:',
    '  help                                          Tampilkan daftar perintah ini',
    '  show status                                   Ringkasan sistem, revisi, adapter & confirm timer',
    '  show interfaces                               Daftar antarmuka fisik, VLAN & LACP',
    '  show firewall                                 Kebijakan firewall, NAT, zona & XDP blocklist',
    '  show services                                 Status DHCPv4, Unbound DNS & WireGuard VPN',
    '  show routing                                  Status BGP, OSPF, RPKI & BFD',
    '  show ha                                       Status VRRP, conntrackd & ECMP healthcheck',
    '  show telemetry                                Status Chrony NTP/PTP, syslog, IPFIX & gNMI',
    '  show diff                                     Lihat perubahan candidate vs running',
    '  show artifacts [filter]                       Pratinjau artefak hasil kompilasi adapter',
    '  show history                                  Riwayat revisi commit',
    '  show audit                                    Log audit transaksi orchestrator',
    '  role [<super-admin|net-ops|isp-ops|sec-auditor|telemetry-ro>]',
    '  set <path.dot> <nilai-json-atau-teks>         Ubah nilai di candidate (contoh: set minedge-system:system.hostname edge-01)',
    '  unset <path.dot>                              Hapus key di candidate',
    '  interface add <nama> <physical|vlan|bond> <cidr> [--parent <iface>] [--vlan <id>] [--mtu <bytes>] [--dhcp]',
    '  interface remove <nama>                       Hapus antarmuka dari candidate',
    '  firewall rule add <nama> <from> <to> <accept|drop>',
    '  firewall rule remove <nama>                   Hapus aturan zone-policy',
    '  xdp block <cidr> | xdp unblock <cidr>         Tambah/hapus prefix blokir stateless XDP',
    '  dhcp add <nama> <iface> <prefix> <start> <end> <gw>',
    '  dhcp remove <nama>                            Hapus subnet DHCPv4',
    '  validate                                      Uji validasi semua 6 adapter (dry-run)',
    '  commit [--confirm <detik>] [--note "<pesan>"] Terapkan candidate ke running/startup',
    '  confirm                                       Konfirmasi transaksi commit-confirm aktif',
    '  cancel                                        Batalkan commit-confirm & rollback otomatis',
    '  discard                                       Buang perubahan candidate yang belum di-commit',
    '  rollback <revisi>                             Kembalikan konfigurasi ke revisi tertentu',
    '  save <nama-file.json> | load <nama-file.json> Simpan/muat snapshot di direktori exports runtime',
    '  exit | quit                                   Keluar dari sesi CLI',
  ].join('\n');
}

export async function executeCliCommand(store, line, context = {}) {
  const role = context.role ?? 'super-admin';
  const actor = context.actor ?? 'cli';
  const allowRoleSwitch = context.allowRoleSwitch !== false;
  const trimmed = String(line ?? '').trim();

  if (!trimmed) {
    return { ok: true, output: '', role };
  }

  const tokens = tokenizeCommand(trimmed);
  const cmd = tokens[0].toLowerCase();
  const rest = tokens.slice(1);

  if (cmd === 'help' || cmd === '?') {
    return { ok: true, output: formatHelp(), role };
  }

  if (cmd === 'exit' || cmd === 'quit') {
    return { ok: true, output: 'Menutup sesi CLI MinEdge.', exit: true, role };
  }

  if (cmd === 'status') {
    return executeCliCommand(store, 'show status', context);
  }

  if (cmd === 'role') {
    if (rest.length === 0) {
      return { ok: true, output: `Peran RBAC aktif saat ini: ${role}`, role };
    }
    const nextRole = rest[0];
    if (!VALID_ROLES.has(nextRole)) {
      throw new Error(`Peran tidak valid '${nextRole}'. Pilihan: ${[...VALID_ROLES].join(', ')}`);
    }
    if (!allowRoleSwitch) {
      throw new Error('Pergantian peran dari terminal web harus melalui kontrol Ganti Peran terautentikasi.');
    }
    return {
      ok: true,
      output: `Peran RBAC dialihkan ke '${nextRole}'.`,
      role: nextRole,
    };
  }

  const snap = await store.getSnapshot();
  const cfg = snap.candidate;

  if (cmd === 'show') {
    const sub = (rest[0] ?? 'status').toLowerCase();
    if (sub === 'status') {
      const sys = cfg['minedge-system:system'] ?? {};
      const lines = [
        `Hostname       : ${sys.hostname ?? 'minedge'} (${sys.timezone ?? 'UTC'})`,
        `Revisi Aktif   : #${snap.revision}`,
        `Peran RBAC     : ${role}`,
        `Status Candidate: ${snap.hasChanges ? `Ada ${snap.diff.length} perubahan belum di-commit` : 'Bersih (sinkron dengan running)'}`,
        `Commit Confirm : ${snap.hasPendingConfirm ? `MENUNGGU konfirmasi hingga ${snap.pendingDeadline}` : 'Tidak aktif'}`,
        `Adapter Aktif  : ${snap.adapterOrder.map((a) => `${a.priority}:${a.id}`).join(', ')}`,
      ];
      return { ok: true, output: lines.join('\n'), role };
    }

    if (sub === 'interfaces') {
      const list = Array.isArray(cfg.interfaces) ? cfg.interfaces : [];
      if (list.length === 0) return { ok: true, output: '(Belum ada antarmuka terdaftar)', role };
      const lines = list.map((ifc) => {
        const addrs = Array.isArray(ifc.addresses) && ifc.addresses.length > 0 ? ifc.addresses.join(', ') : ifc.dhcp ? 'DHCP' : '-';
        const extra = ifc.kind === 'vlan' ? ` parent=${ifc.parent} vlan=${ifc.vlanId}` : '';
        return `${ifc.name.padEnd(10)} ${String(ifc.kind ?? 'physical').padEnd(9)} mtu=${String(ifc.mtu ?? 1500).padEnd(5)} ${addrs}${extra}`;
      });
      return { ok: true, output: lines.join('\n'), role };
    }

    if (sub === 'firewall') {
      const fw = cfg['minedge-firewall:firewall'] ?? {};
      const xdp = cfg['minedge-xdp:xdp'] ?? {};
      const rules = Array.isArray(fw['zone-policy']) ? fw['zone-policy'] : [];
      const lines = [
        `Firewall       : ${fw.enabled === false ? 'nonaktif' : 'aktif'} | IPv6 inbound=${fw['default-ipv6-inbound-policy'] ?? 'drop'} | NAT=${fw.nat?.['masquerade-ipv4'] ? 'on' : 'off'}`,
        `Flowtable      : ${fw.flowtable?.enabled ? 'aktif' : 'nonaktif'} | SSH Brute-Force=${fw['ssh-bruteforce']?.enabled ? 'aktif' : 'nonaktif'}`,
        `XDP Stateless  : ${xdp.enabled ? 'aktif' : 'nonaktif'} | ifaces=${(xdp.interface ?? []).join(',') || '-'} | SYN=${xdp['ddos-ratelimit']?.['syn-pps-limit'] ?? '-'} pps`,
        `XDP Blocklist  : ${(xdp['blocklist-prefix'] ?? []).join(', ') || '(kosong)'}`,
        `Zone Policies  : (${rules.length} aturan)`,
        ...rules.map((r) => `  - ${r.name}: ${r['from-zone']} -> ${r['to-zone']} [${r.action}]`),
      ];
      return { ok: true, output: lines.join('\n'), role };
    }

    if (sub === 'services') {
      const svc = cfg['minedge-services:services'] ?? {};
      const vpn = cfg['minedge-vpn:vpn'] ?? {};
      const subnets = svc.dhcpv4?.subnet ?? [];
      const wgIfs = vpn.wireguard?.interface ?? [];
      const lines = [
        `Kea DHCPv4     : ${svc.dhcpv4?.enabled ? 'aktif' : 'nonaktif'} (${subnets.length} subnet)`,
        ...subnets.map((s) => `  - ${s.name} (${s.interface}): ${s.prefix} pool ${s['pool-start']}..${s['pool-end']} gw ${s.gateway}`),
        `Unbound DNS    : ${svc.dns?.enabled ? 'aktif' : 'nonaktif'} | DNSSEC=${Boolean(svc.dns?.dnssec)} | DoT=${Boolean(svc.dns?.['dot-enabled'])} | RPZ=${Boolean(svc.dns?.['rpz-enabled'])}`,
        `WireGuard VPN  : ${wgIfs.length} antarmuka`,
        ...wgIfs.map((w) => `  - ${w.name} :${w['listen-port']} (${(w.address ?? []).join(',')}) peers=${(w.peer ?? []).length}`),
      ];
      return { ok: true, output: lines.join('\n'), role };
    }

    if (sub === 'routing') {
      const r = cfg.routing ?? {};
      const bgpNeighbors = r.bgp?.neighbors ?? [];
      const ospfNets = r.ospf?.networks ?? [];
      const lines = [
        `FRR Hostname   : ${r.hostname ?? 'minedge'} | RPKI=${r.rpki?.enabled ? 'aktif' : 'nonaktif'} | BFD=${r.bfd?.enabled ? 'aktif' : 'nonaktif'}`,
        `BGP            : ${r.bgp?.enabled ? `aktif (AS ${r.bgp.localAsn}, router-id ${r.bgp.routerId}, neighbors=${bgpNeighbors.length})` : 'nonaktif'}`,
        `OSPF           : ${r.ospf?.enabled ? `aktif (router-id ${r.ospf.routerId}, networks=${ospfNets.length})` : 'nonaktif'}`,
      ];
      return { ok: true, output: lines.join('\n'), role };
    }

    if (sub === 'ha') {
      const ha = cfg['minedge-ha:ha'] ?? {};
      const vrrp = ha.vrrp?.instance ?? [];
      const lines = [
        `VRRP           : ${ha.vrrp?.enabled ? 'aktif' : 'nonaktif'} (${vrrp.length} grup)`,
        ...vrrp.map((v) => `  - ${v.name}: vrid=${v.vrid} iface=${v.interface} prio=${v.priority}`),
        `conntrack-sync : ${ha['conntrack-sync']?.enabled ? 'aktif' : 'nonaktif'} (${ha['conntrack-sync']?.['local-address'] ?? '-'} <-> ${ha['conntrack-sync']?.['peer-address'] ?? '-'})`,
        `ECMP Check     : ${ha['ecmp-healthcheck']?.enabled ? 'aktif' : 'nonaktif'} target=${(ha['ecmp-healthcheck']?.target ?? []).join(', ')}`,
      ];
      return { ok: true, output: lines.join('\n'), role };
    }

    if (sub === 'telemetry') {
      const tel = cfg['minedge-telemetry:telemetry'] ?? {};
      const lines = [
        `Syslog         : ${tel.syslog?.enabled ? `${tel.syslog.server}:${tel.syslog.port} tls=${Boolean(tel.syslog.tls)}` : 'nonaktif'}`,
        `IPFIX          : ${tel.ipfix?.enabled ? `${tel.ipfix.collector}:${tel.ipfix.port} iface=${tel.ipfix.interface}` : 'nonaktif'}`,
        `gNMI           : ${tel.gnmi?.enabled ? `interval ${tel.gnmi['sample-interval-ms']} ms` : 'nonaktif'}`,
        `kfree_skb      : ${tel['kfree-skb-monitor']?.enabled ? 'aktif' : 'nonaktif'}`,
      ];
      return { ok: true, output: lines.join('\n'), role };
    }

    if (sub === 'diff') {
      if (snap.diff.length === 0) {
        return { ok: true, output: 'Tidak ada perbedaan antara candidate dan running.', role };
      }
      const lines = snap.diff.map(
        (d) => `[${d.kind.toUpperCase()}] ${d.path}: ${JSON.stringify(d.before)} -> ${JSON.stringify(d.after)}`
      );
      return { ok: true, output: lines.join('\n'), role };
    }

    if (sub === 'artifacts') {
      const filter = rest[1]?.toLowerCase() ?? '';
      const preview = snap.candidateValidation;
      if (!preview.ok) {
        throw new Error(`Validasi candidate gagal: ${preview.error}`);
      }
      const matched = preview.artifactsByFile.filter(
        (f) => !filter || f.file.toLowerCase().includes(filter) || f.adapter.toLowerCase().includes(filter)
      );
      if (matched.length === 0) {
        return { ok: true, output: `Tidak ada artefak cocok dengan filter '${filter}'.`, role };
      }
      if (filter && matched.length === 1) {
        return {
          ok: true,
          output: `=== ${matched[0].adapter} :: ${matched[0].file} (${matched[0].bytes}B) ===\n${matched[0].content}`,
          role,
        };
      }
      const lines = matched.map((f) => `${f.adapter.padEnd(14)} ${f.file.padEnd(28)} ${f.bytes}B`);
      return { ok: true, output: lines.join('\n'), role };
    }

    if (sub === 'history') {
      if (snap.history.length === 0) return { ok: true, output: '(Belum ada riwayat revisi)', role };
      return {
        ok: true,
        output: snap.history
          .map((h) => `#${h.revision}  ${h.timestamp}  actor=${h.actor}  ${h.note}`)
          .join('\n'),
        role,
      };
    }

    if (sub === 'audit') {
      if (snap.auditLog.length === 0) return { ok: true, output: '(Log audit kosong)', role };
      return {
        ok: true,
        output: snap.auditLog
          .map((a) => `${a.timestamp}  ${a.event}  actor=${a.actor ?? '-'}`)
          .join('\n'),
        role,
      };
    }

    throw new Error(`Subperintah 'show ${sub}' tidak dikenal.`);
  }

  if (cmd === 'set') {
    if (rest.length < 2) throw new Error('Penggunaan: set <path.dot> <nilai>');
    const dotPath = rest[0];
    const rawVal = rest.slice(1).join(' ');
    const next = structuredClone(cfg);
    setNestedPath(next, dotPath, parseScalarOrJson(rawVal));
    await store.updateCandidate(next, { role });
    return { ok: true, output: `Candidate diperbarui: ${dotPath} = ${JSON.stringify(parseScalarOrJson(rawVal))}`, role };
  }

  if (cmd === 'unset') {
    if (rest.length !== 1) throw new Error('Penggunaan: unset <path.dot>');
    const next = structuredClone(cfg);
    const removed = unsetNestedPath(next, rest[0]);
    if (!removed) throw new Error(`Path tidak ditemukan: ${rest[0]}`);
    await store.updateCandidate(next, { role });
    return { ok: true, output: `Path dihapus dari candidate: ${rest[0]}`, role };
  }

  if (cmd === 'interface') {
    const action = (rest[0] ?? '').toLowerCase();
    const { positional, flags } = parseFlags(rest.slice(1));
    const next = structuredClone(cfg);
    next.interfaces = Array.isArray(next.interfaces) ? next.interfaces : [];

    if (action === 'add') {
      const [name, kind, cidr] = positional;
      if (!name || !kind) {
        throw new Error('Penggunaan: interface add <nama> <physical|vlan|bond> [cidr] [--parent <iface>] [--vlan <id>] [--mtu <bytes>] [--dhcp]');
      }
      if (next.interfaces.some((i) => i.name === name)) {
        throw new Error(`Antarmuka '${name}' sudah ada.`);
      }
      const entry = {
        name,
        kind,
        mtu: flags.mtu ? Number(flags.mtu) : 1500,
      };
      if (cidr) entry.addresses = [cidr];
      if (flags.dhcp) entry.dhcp = true;
      if (flags.parent) entry.parent = flags.parent;
      if (flags.vlan) entry.vlanId = Number(flags.vlan);
      next.interfaces.push(entry);
      await store.updateCandidate(next, { role });
      return { ok: true, output: `Antarmuka '${name}' (${kind}) ditambahkan ke candidate.`, role };
    }

    if (action === 'remove') {
      const [name] = positional;
      if (!name) throw new Error('Penggunaan: interface remove <nama>');
      const before = next.interfaces.length;
      next.interfaces = next.interfaces.filter((i) => i.name !== name);
      if (next.interfaces.length === before) throw new Error(`Antarmuka '${name}' tidak ditemukan.`);
      await store.updateCandidate(next, { role });
      return { ok: true, output: `Antarmuka '${name}' dihapus dari candidate.`, role };
    }

    throw new Error(`Aksi interface tidak dikenal: ${action}`);
  }

  if (cmd === 'firewall') {
    const scope = (rest[0] ?? '').toLowerCase();
    const action = (rest[1] ?? '').toLowerCase();
    const args = rest.slice(2);
    if (scope !== 'rule') throw new Error('Penggunaan: firewall rule <add|remove> ...');

    const next = structuredClone(cfg);
    next['minedge-firewall:firewall'] = next['minedge-firewall:firewall'] ?? {};
    const fw = next['minedge-firewall:firewall'];
    fw['zone-policy'] = Array.isArray(fw['zone-policy']) ? fw['zone-policy'] : [];

    if (action === 'add') {
      const [name, fromZone, toZone, verdict] = args;
      if (!name || !fromZone || !toZone || !['accept', 'drop'].includes(verdict)) {
        throw new Error('Penggunaan: firewall rule add <nama> <from-zone> <to-zone> <accept|drop>');
      }
      fw['zone-policy'] = fw['zone-policy'].filter((r) => r.name !== name);
      fw['zone-policy'].push({
        name,
        'from-zone': fromZone,
        'to-zone': toZone,
        action: verdict,
        log: verdict === 'drop',
      });
      await store.updateCandidate(next, { role });
      return { ok: true, output: `Aturan firewall '${name}' (${fromZone} -> ${toZone}: ${verdict}) ditambahkan.`, role };
    }

    if (action === 'remove') {
      const [name] = args;
      if (!name) throw new Error('Penggunaan: firewall rule remove <nama>');
      const before = fw['zone-policy'].length;
      fw['zone-policy'] = fw['zone-policy'].filter((r) => r.name !== name);
      if (fw['zone-policy'].length === before) throw new Error(`Aturan '${name}' tidak ditemukan.`);
      await store.updateCandidate(next, { role });
      return { ok: true, output: `Aturan firewall '${name}' dihapus.`, role };
    }

    throw new Error(`Aksi firewall rule tidak dikenal: ${action}`);
  }

  if (cmd === 'xdp') {
    const action = (rest[0] ?? '').toLowerCase();
    const prefix = rest[1];
    if (!prefix || !['block', 'unblock'].includes(action)) {
      throw new Error('Penggunaan: xdp <block|unblock> <cidr>');
    }
    const next = structuredClone(cfg);
    next['minedge-xdp:xdp'] = next['minedge-xdp:xdp'] ?? { enabled: true, interface: ['wan0'], 'blocklist-prefix': [] };
    const list = new Set(next['minedge-xdp:xdp']['blocklist-prefix'] ?? []);
    if (action === 'block') {
      list.add(prefix);
    } else {
      list.delete(prefix);
    }
    next['minedge-xdp:xdp']['blocklist-prefix'] = [...list];
    await store.updateCandidate(next, { role });
    return { ok: true, output: `XDP blocklist diperbarui (${list.size} prefix).`, role };
  }

  if (cmd === 'dhcp') {
    const action = (rest[0] ?? '').toLowerCase();
    const args = rest.slice(1);
    const next = structuredClone(cfg);
    next['minedge-services:services'] = next['minedge-services:services'] ?? {};
    next['minedge-services:services'].dhcpv4 = next['minedge-services:services'].dhcpv4 ?? { enabled: true, subnet: [] };
    const dhcp = next['minedge-services:services'].dhcpv4;
    dhcp.subnet = Array.isArray(dhcp.subnet) ? dhcp.subnet : [];

    if (action === 'add') {
      const [name, iface, prefix, start, end, gw] = args;
      if (!name || !iface || !prefix || !start || !end || !gw) {
        throw new Error('Penggunaan: dhcp add <nama> <iface> <prefix> <pool-start> <pool-end> <gateway>');
      }
      dhcp.enabled = true;
      dhcp.subnet = dhcp.subnet.filter((s) => s.name !== name);
      dhcp.subnet.push({
        name,
        interface: iface,
        prefix,
        'pool-start': start,
        'pool-end': end,
        'lease-time-sec': 43200,
        gateway: gw,
        'dns-server': [gw],
      });
      await store.updateCandidate(next, { role });
      return { ok: true, output: `Subnet DHCPv4 '${name}' (${prefix}) ditambahkan ke candidate.`, role };
    }

    if (action === 'remove') {
      const [name] = args;
      const before = dhcp.subnet.length;
      dhcp.subnet = dhcp.subnet.filter((s) => s.name !== name);
      if (dhcp.subnet.length === before) throw new Error(`Subnet DHCPv4 '${name}' tidak ditemukan.`);
      await store.updateCandidate(next, { role });
      return { ok: true, output: `Subnet DHCPv4 '${name}' dihapus dari candidate.`, role };
    }

    throw new Error(`Aksi dhcp tidak dikenal: ${action}`);
  }

  if (cmd === 'validate') {
    const preview = await store.validateCandidate();
    const summary = preview.adapters.map((a) => `[${a.priority}] ${a.id} (${a.fileCount} file)`).join('\n');
    return { ok: true, output: `Validasi pra-apply LULUS untuk ${preview.adapters.length} adapter:\n${summary}`, role };
  }

  if (cmd === 'commit') {
    const { flags } = parseFlags(rest);
    const confirmTimeoutSec = flags.confirm !== undefined ? Number(flags.confirm) : 0;
    const note = typeof flags.note === 'string' ? flags.note : 'cli commit';
    const res = await store.commit({ actor, role, note, confirmTimeoutSec });
    if (res.commit.pendingConfirm) {
      return {
        ok: true,
        output: `Commit diterapkan sementara (pending confirm ${confirmTimeoutSec}s hingga ${res.commit.deadline}). Ketik 'confirm' untuk menyimpan atau 'cancel' untuk rollback.`,
        role,
      };
    }
    return {
      ok: true,
      output: `Commit berhasil disimpan sebagai revisi #${res.commit.revision} (${res.commit.adapters.length} adapter).`,
      role,
    };
  }

  if (cmd === 'confirm') {
    const res = await store.confirm({ role });
    return { ok: true, output: `Transaksi dikonfirmasi permanen pada revisi #${res.confirm.revision}.`, role };
  }

  if (cmd === 'cancel') {
    const res = await store.cancelConfirm({ role });
    return {
      ok: true,
      output: `Transaksi dibatalkan; rollback dijalankan pada: ${res.cancel.abortedAdapters.join(', ') || '-'}.`,
      role,
    };
  }

  if (cmd === 'discard') {
    await store.discardCandidate({ role });
    return { ok: true, output: 'Semua perubahan candidate yang belum di-commit telah dibuang.', role };
  }

  if (cmd === 'rollback') {
    const rev = Number(rest[0]);
    if (!Number.isInteger(rev) || rev < 1) throw new Error('Penggunaan: rollback <nomor-revisi>');
    const res = await store.rollback(rev, { actor, role });
    return { ok: true, output: `Rollback ke revisi #${rev} berhasil (revisi baru #${res.rollback.revision}).`, role };
  }

  if (cmd === 'save') {
    const file = rest[0] ?? 'candidate-export.json';
    const saved = await store.exportConfig(file, 'candidate');
    return { ok: true, output: `Candidate diekspor ke ${saved.path} (${saved.bytes}B).`, role };
  }

  if (cmd === 'load') {
    const file = rest[0];
    if (!file) throw new Error('Penggunaan: load <nama-file.json>');
    await store.importConfig(file, { role });
    return { ok: true, output: `Snapshot '${file}' dimuat ke candidate.`, role };
  }

  throw new Error(`Perintah tidak dikenal: '${cmd}'. Ketik 'help' untuk daftar perintah.`);
}

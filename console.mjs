import fs from 'node:fs';
import path from 'node:path';

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readTextSafe(rootDir, relPath) {
  try {
    return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
  } catch {
    return '';
  }
}

export function loadRepoSummary(rootDir) {
  const plan = readTextSafe(rootDir, 'configs/ipam/plan.yaml');
  const nft = readTextSafe(rootDir, 'configs/nftables/minedge.nft');
  const accel = readTextSafe(rootDir, 'configs/accel-ppp/accel-ppp.conf');
  const ka = readTextSafe(rootDir, 'configs/ha/keepalived.conf');
  const ct = readTextSafe(rootDir, 'configs/ha/conntrackd.conf');
  const unbound = readTextSafe(rootDir, 'configs/unbound/minedge.conf');

  const matchOne = (text, re, fallback = '-') => {
    const m = text.match(re);
    return m ? m[1].trim() : fallback;
  };

  const cgnatPrefix = matchOne(plan, /cgnat_ipv4:\s*\n\s*prefix:\s*"([^"]+)"/);
  const ipv6Pd = matchOne(plan, /global_block:\s*"([^"]+)"/);
  const localAsn = matchOne(plan, /local:\s*(\d+)/);
  const interimSec = matchOne(accel, /^acct-interim-interval=(\d+)/m);
  const interimJitter = matchOne(accel, /^acct-interim-jitter=(\d+)/m);
  const daeServer = matchOne(accel, /^dae-server=([^,\s]+)/m);
  const kaRouterId = matchOne(ka, /router_id\s+(\S+)/);
  const kaWeight = matchOne(ka, /MINEDGE_HA_BFD\s+weight\s+(-?\d+)/);
  const ctMode = matchOne(ct, /Mode\s+(\w+)/);

  const checks = [
    {
      name: 'CGNAT RFC 6598',
      value: cgnatPrefix,
      ok: cgnatPrefix.startsWith('100.64.'),
      source: 'configs/ipam/plan.yaml',
    },
    {
      name: 'Flowtable mengecualikan pool shaped',
      value: nft.includes('ip saddr != @shaped_pools_v4') ? 'Aktif' : 'Belum terpasang',
      ok: nft.includes('ip saddr != @shaped_pools_v4') && nft.includes('flowtable fasttrack_transit'),
      source: 'configs/nftables/minedge.nft',
    },
    {
      name: 'RADIUS Interim + Jitter',
      value: `${interimSec}s (jitter ${interimJitter}s)`,
      ok: Number(interimSec) >= 60 && Number(interimSec) <= 900 && Number(interimJitter) > 0,
      source: 'configs/accel-ppp/accel-ppp.conf',
    },
    {
      name: 'DAE CoA (RFC 5176) terikat IP manajemen',
      value: daeServer,
      ok: daeServer !== '-' && !daeServer.startsWith('0.0.0.0'),
      source: 'configs/accel-ppp/accel-ppp.conf',
    },
    {
      name: 'Unbound anti open-resolver',
      value: unbound.includes('access-control: 0.0.0.0/0 refuse') ? 'Refuse WAN' : 'Periksa ACL',
      ok: unbound.includes('access-control: 0.0.0.0/0 refuse') && unbound.includes('auto-trust-anchor-file'),
      source: 'configs/unbound/minedge.conf',
    },
    {
      name: 'Keepalived BFD bobot negatif & conntrackd FTFW',
      value: `${kaRouterId} (weight ${kaWeight}, ${ctMode})`,
      ok: Number(kaWeight) < 0 && ctMode === 'FTFW',
      source: 'configs/ha/keepalived.conf',
    },
  ];

  return {
    localAsn,
    cgnatPrefix,
    ipv6Pd,
    interimSec,
    daeServer,
    restconfConnected: Boolean(process.env.MINEDGE_RESTCONF_URL),
    checks,
  };
}

export function buildConsolePage(summary, documents, defaultDoc) {
  const docNavItems = documents
    .map((doc) => {
      const href = doc.file === defaultDoc ? '/' : `/?doc=${encodeURIComponent(doc.file)}`;
      return `<a href="${href}" class="doc-tab">${escapeHtml(doc.label)}</a>`;
    })
    .join('') + `<a href="/console" class="doc-tab active" aria-current="page">Console</a>`;

  const checkRows = summary.checks
    .map(
      (c) => `<tr>
        <td><strong>${escapeHtml(c.name)}</strong></td>
        <td><code>${escapeHtml(c.value)}</code></td>
        <td><code>${escapeHtml(c.source)}</code></td>
        <td><span class="badge ${c.ok ? 'badge-ok' : 'badge-warn'}">${c.ok ? 'Selaras' : 'Perlu Cek'}</span></td>
      </tr>`
    )
    .join('');

  const modeNotice = summary.restconfConnected
    ? `Terhubung ke RESTCONF proxy (<code>/api/restconf/*</code>). Perubahan tetap melewati validasi kontrak dan <code>commit-confirm</code>.`
    : `Mode mandiri: variabel <code>MINEDGE_RESTCONF_URL</code> belum diset. Kalkulator Gigawords, generator CoA, dan validasi pra-kirim berjalan lokal tanpa menulis ke <code>/etc/*</code>.`;

  return `<!doctype html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>minedge — Web Console &amp; RESTCONF Client</title>
  <meta name="description" content="Web Console ringan untuk kontrak konfigurasi, transaksi commit-confirm RFC 8040, akuntansi Gigawords, dan CoA RFC 5176 pada router minedge." />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=IBM+Plex+Mono:wght@400;500&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>
    :root {
      --paper: #fbf9f5;
      --surface: #f2efe9;
      --card: #fffdf9;
      --rule: #ddd7cc;
      --ink: #1c1917;
      --muted: #6c655c;
      --body: #3c3732;
      --accent: #1e3a8a;
      --accent-dark: #162b66;
      --ok-bg: #e7f4ec;
      --ok-fg: #166534;
      --warn-bg: #fef3c7;
      --warn-fg: #92400e;
      --err-bg: #fee2e2;
      --err-fg: #991b1b;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--paper);
      color: var(--ink);
      font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif;
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }
    header {
      position: sticky;
      top: 0;
      z-index: 20;
      background: rgba(251, 249, 245, 0.94);
      backdrop-filter: blur(8px);
      border-bottom: 1px solid var(--rule);
    }
    .header-inner {
      max-width: 1200px;
      margin: 0 auto;
      padding: 0 24px;
      height: 60px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }
    .brand {
      font-family: "IBM Plex Mono", monospace;
      font-size: 13px;
      font-weight: 500;
      color: var(--ink);
      text-decoration: none;
      white-space: nowrap;
    }
    .doc-switcher { display: flex; align-items: center; gap: 20px; height: 100%; }
    .doc-tab {
      display: inline-flex; align-items: center; height: 100%;
      font-size: 13.5px; font-weight: 500; color: var(--muted);
      text-decoration: none; white-space: nowrap;
      border-bottom: 2px solid transparent; padding: 0 2px;
    }
    .doc-tab:hover { color: var(--ink); }
    .doc-tab.active { color: var(--accent); border-bottom-color: var(--accent); font-weight: 600; }
    main { max-width: 1200px; margin: 0 auto; padding: 36px 24px 80px; }
    h1, h2 { font-family: "Fraunces", Georgia, serif; color: var(--ink); letter-spacing: -0.02em; }
    h1 { font-size: clamp(1.8rem, 3vw, 2.3rem); margin: 0 0 8px; }
    h2 { font-size: 1.25rem; margin: 0 0 12px; }
    .lead { color: var(--body); margin: 0 0 20px; max-width: 72ch; font-size: 15px; }
    .notice {
      background: var(--surface); border: 1px solid var(--rule); border-radius: 8px;
      padding: 12px 16px; font-size: 13.5px; color: var(--body); margin-bottom: 24px;
    }
    .kpi-grid {
      display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 14px; margin-bottom: 28px;
    }
    .kpi {
      background: var(--card); border: 1px solid var(--rule); border-radius: 8px; padding: 14px 16px;
    }
    .kpi-label { font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); font-weight: 600; }
    .kpi-val { font-family: "IBM Plex Mono", monospace; font-size: 15px; font-weight: 500; margin-top: 6px; color: var(--ink); overflow-wrap: anywhere; }
    .card {
      background: var(--card); border: 1px solid var(--rule); border-radius: 10px;
      padding: 20px 22px; margin-bottom: 24px;
    }
    .grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px; }
    .table-wrap { width: 100%; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 13.5px; min-width: 580px; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--rule); vertical-align: middle; }
    th { background: var(--surface); font-weight: 600; font-size: 12.5px; color: var(--ink); }
    tr:last-child td { border-bottom: none; }
    code {
      font-family: "IBM Plex Mono", monospace; font-size: 0.86em;
      background: var(--surface); padding: 2px 5px; border-radius: 4px;
    }
    .badge {
      display: inline-block; padding: 2px 8px; border-radius: 4px;
      font-size: 12px; font-weight: 600; white-space: nowrap;
    }
    .badge-ok { background: var(--ok-bg); color: var(--ok-fg); }
    .badge-warn { background: var(--warn-bg); color: var(--warn-fg); }
    .badge-err { background: var(--err-bg); color: var(--err-fg); }
    label { display: block; font-size: 12.5px; font-weight: 600; color: var(--ink); margin-bottom: 4px; }
    input, select, textarea {
      width: 100%; padding: 8px 10px; border: 1px solid var(--rule); border-radius: 6px;
      background: #fff; color: var(--ink); font-family: "IBM Plex Mono", monospace; font-size: 13px;
    }
    .field { margin-bottom: 12px; }
    .row-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
    .btn-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
    .btn {
      padding: 8px 14px; border-radius: 6px; border: 1px solid var(--rule);
      background: var(--surface); color: var(--ink); font-size: 13px; font-weight: 600; cursor: pointer;
    }
    .btn:hover { background: #e8e2d8; }
    .btn-primary { background: var(--accent); border-color: var(--accent); color: #fbf9f5; }
    .btn-primary:hover { background: var(--accent-dark); }
    .output {
      margin-top: 12px; padding: 12px 14px; border-radius: 8px;
      background: #17191e; color: #e6e8ee; font-family: "IBM Plex Mono", monospace;
      font-size: 12.5px; overflow-x: auto; white-space: pre-wrap; min-height: 54px;
    }
    @media (max-width: 900px) {
      .kpi-grid, .grid-2, .row-2 { grid-template-columns: 1fr; }
      .brand { display: none; }
      .doc-switcher { gap: 12px; }
      .doc-tab { font-size: 12.5px; }
    }
  </style>
</head>
<body>
  <header>
    <div class="header-inner">
      <a href="/" class="brand">minedge</a>
      <nav class="doc-switcher" aria-label="Navigasi">${docNavItems}</nav>
      <div><span class="badge ${summary.restconfConnected ? 'badge-ok' : 'badge-warn'}">${summary.restconfConnected ? 'RESTCONF Terhubung' : 'Mode Mandiri'}</span></div>
    </div>
  </header>
  <main>
    <h1>Web Console minedge (Profil 1)</h1>
    <p class="lead">Ringkasan kontrak langsung dari berkas konfigurasi repositori, klien transaksi <code>commit-confirm</code> berbasis RESTCONF (RFC 8040), serta alat uji logika bisnis BNG (RFC 2869 Gigawords &amp; RFC 5176 CoA).</p>
    <div class="notice">${modeNotice}</div>

    <div class="kpi-grid">
      <div class="kpi"><div class="kpi-label">Local ASN</div><div class="kpi-val">${escapeHtml(summary.localAsn)}</div></div>
      <div class="kpi"><div class="kpi-label">CGNAT Pool (RFC 6598)</div><div class="kpi-val">${escapeHtml(summary.cgnatPrefix)}</div></div>
      <div class="kpi"><div class="kpi-label">IPv6-PD Block</div><div class="kpi-val">${escapeHtml(summary.ipv6Pd)}</div></div>
      <div class="kpi"><div class="kpi-label">DAE CoA Endpoint</div><div class="kpi-val">${escapeHtml(summary.daeServer)}</div></div>
    </div>

    <section class="card">
      <h2>Audit Kontrak Konfigurasi Repositori</h2>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Invarian Logika Bisnis</th><th>Nilai Saat Ini</th><th>Sumber</th><th>Status</th></tr></thead>
          <tbody>${checkRows}</tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <h2>Transaksi RESTCONF &amp; Commit-Confirm (RFC 8040 / RFC 6241)</h2>
      <p class="lead" style="font-size:13.5px;margin-bottom:14px;">Menjalankan <code>minedge-agent serve --bind 127.0.0.1:8080 --state /var/lib/minedge-agent/tx_state.json</code> lalu menetapkan <code>MINEDGE_RESTCONF_URL=http://127.0.0.1:8080</code> akan mengaktifkan kontrol langsung dari halaman ini. Perubahan yang tumpang tindih saat <em>confirmed-commit</em> aktif ditolak dengan <code>409 Conflict</code>.</p>
      <div class="row-2">
        <div class="field"><label for="tx-cgnat">CGNAT IPv4 Prefix</label><input id="tx-cgnat" value="${escapeHtml(summary.cgnatPrefix)}" /></div>
        <div class="field"><label for="tx-interim">Acct-Interim-Interval (detik)</label><input id="tx-interim" type="number" min="60" max="3600" value="${escapeHtml(summary.interimSec)}" /></div>
        <div class="field"><label for="tx-timeout">Confirm Timeout (detik)</label><input id="tx-timeout" type="number" min="1" max="86400" value="300" /></div>
        <div class="field"><label for="tx-persist">Persist ID (opsional)</label><input id="tx-persist" placeholder="chg-001" /></div>
        <div class="field"><label for="tx-qos">QoS Engine</label>
          <select id="tx-qos">
            <option value="cake">cake</option>
            <option value="accel-shaper">accel-shaper</option>
            <option value="libreqos">libreqos</option>
            <option value="none">none</option>
          </select>
        </div>
        <div class="field"><label for="tx-flowtable">Flowtable Bypass Pelanggan</label>
          <select id="tx-flowtable">
            <option value="false">false (aman untuk QoS)</option>
            <option value="true">true (akan ditolak bila QoS aktif)</option>
          </select>
        </div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn" id="btn-status">Cek Status TX</button>
        <button type="button" class="btn" id="btn-validate">Validasi Kontrak</button>
        <button type="button" class="btn btn-primary" id="btn-commit">Commit-Confirm</button>
        <button type="button" class="btn" id="btn-confirm">Confirm</button>
        <button type="button" class="btn" id="btn-cancel">Cancel-Commit</button>
      </div>
      <pre class="output" id="tx-output">Siap memvalidasi atau mengirim transaksi RESTCONF.</pre>
    </section>

    <div class="grid-2">
      <section class="card">
        <h2>Kalkulator Akuntansi 64-bit (RFC 2869 Gigawords)</h2>
        <div class="row-2">
          <div class="field"><label for="g-in-oct">Acct-Input-Octets</label><input id="g-in-oct" type="number" min="0" value="500" /></div>
          <div class="field"><label for="g-in-gw">Acct-Input-Gigawords</label><input id="g-in-gw" type="number" min="0" value="3" /></div>
          <div class="field"><label for="g-out-oct">Acct-Output-Octets</label><input id="g-out-oct" type="number" min="0" value="2048" /></div>
          <div class="field"><label for="g-out-gw">Acct-Output-Gigawords</label><input id="g-out-gw" type="number" min="0" value="1" /></div>
        </div>
        <button type="button" class="btn btn-primary" id="btn-calc">Hitung Total 64-bit</button>
        <pre class="output" id="calc-output"></pre>
      </section>

      <section class="card">
        <h2>Generator Payload CoA (RFC 5176 — UDP 3799)</h2>
        <div class="row-2">
          <div class="field"><label for="c-user">User-Name</label><input id="c-user" value="budi@minedge" /></div>
          <div class="field"><label for="c-sid">Acct-Session-Id</label><input id="c-sid" value="sess-001" /></div>
          <div class="field"><label for="c-ip">Framed-IP-Address</label><input id="c-ip" value="100.64.0.25" /></div>
          <div class="field"><label for="c-nas">NAS-IP-Address</label><input id="c-nas" value="10.255.0.1" /></div>
        </div>
        <button type="button" class="btn btn-primary" id="btn-coa">Susun CoA Request</button>
        <pre class="output" id="coa-output"></pre>
      </section>
    </div>
  </main>

  <script>
    const RESTCONF_CONNECTED = ${summary.restconfConnected ? 'true' : 'false'};
    const BASELINE_CONFIG = {
      profile: "profil-1-kernel-only",
      management: { vlan_id: 10, ipv4: "10.250.0.0/24", ipv6: "2001:db8:fa::/64" },
      loopbacks: { ipv4_pool: "10.255.0.0/24" },
      vlans: [
        { id: 10, name: "mgmt-oob", ipv4: "10.250.0.0/24", ipv6: "2001:db8:fa::/64" },
        { id: 20, name: "ha-heartbeat", ipv4: "10.250.20.0/30", ipv6: null },
        { id: 100, name: "transit-upstream", ipv4: "198.51.100.0/30", ipv6: "2001:db8:100::/126" },
        { id: 200, name: "bng-subscribers", ipv4: null, ipv6: null },
        { id: 300, name: "hotspot-captive", ipv4: "10.251.0.0/22", ipv6: null }
      ],
      subscriber_pools: {
        cgnat_ipv4: { prefix: "100.64.0.0/16", flowtable_bypass: false },
        ipv6_pd: { global_block: "2001:db8:1000::/40", delegation_size: 56 }
      },
      qos: { engine: "cake", accel_shaper_enabled: false, libreqos_enabled: false },
      aaa: {
        radius_servers: ["10.250.0.50", "10.250.0.51"],
        acct_interim_interval_sec: 300,
        coa_allowlist_cidrs: ["10.250.0.50/32", "10.250.0.51/32"]
      },
      ha: { bfd_enabled: true, dedicated_heartbeat_link: true },
      telemetry: { pmacct_local_db: false }
    };

    const txOut = document.getElementById('tx-output');

    function buildCandidate() {
      const cfg = JSON.parse(JSON.stringify(BASELINE_CONFIG));
      cfg.subscriber_pools.cgnat_ipv4.prefix = document.getElementById('tx-cgnat').value.trim();
      cfg.subscriber_pools.cgnat_ipv4.flowtable_bypass = document.getElementById('tx-flowtable').value === 'true';
      cfg.aaa.acct_interim_interval_sec = Number(document.getElementById('tx-interim').value);
      const engine = document.getElementById('tx-qos').value;
      cfg.qos.engine = engine;
      cfg.qos.accel_shaper_enabled = engine === 'accel-shaper';
      cfg.qos.libreqos_enabled = engine === 'libreqos';
      return cfg;
    }

    function localValidate(cfg) {
      const errs = [];
      const p = cfg.subscriber_pools.cgnat_ipv4.prefix;
      if (!/^100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\./.test(p)) {
        errs.push("cgnat_ipv4.prefix wajib berada di rentang RFC 6598 (100.64.0.0/10).");
      }
      if (cfg.subscriber_pools.cgnat_ipv4.flowtable_bypass && cfg.qos.engine !== 'none') {
        errs.push("Konflik QoS: flowtable_bypass=true tidak boleh aktif bersamaan dengan " + cfg.qos.engine + ".");
      }
      const iv = cfg.aaa.acct_interim_interval_sec;
      if (!Number.isFinite(iv) || iv < 60 || iv > 900) {
        errs.push("acct_interim_interval_sec disarankan 60..=900 detik.");
      }
      return errs;
    }

    async function callRestconf(method, subPath, body) {
      const res = await fetch('/api/restconf' + subPath, {
        method,
        headers: body ? { 'Content-Type': 'application/yang-data+json' } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      return { status: res.status, text };
    }

    document.getElementById('btn-validate').addEventListener('click', async () => {
      const cfg = buildCandidate();
      if (!RESTCONF_CONNECTED) {
        const errors = localValidate(cfg);
        txOut.textContent = JSON.stringify({ mode: 'local-precheck', valid: errors.length === 0, errors }, null, 2);
        return;
      }
      const r = await callRestconf('POST', '/operations/ietf-netconf:validate', { input: { config: cfg } });
      txOut.textContent = 'HTTP ' + r.status + '\\n' + r.text;
    });

    document.getElementById('btn-status').addEventListener('click', async () => {
      if (!RESTCONF_CONNECTED) {
        txOut.textContent = 'Mode mandiri aktif (MINEDGE_RESTCONF_URL belum diset). Jalankan minedge-agent serve untuk status transaksi live.';
        return;
      }
      const r = await callRestconf('GET', '/data/minedge-services:tx-status');
      txOut.textContent = 'HTTP ' + r.status + '\\n' + r.text;
    });

    document.getElementById('btn-commit').addEventListener('click', async () => {
      const cfg = buildCandidate();
      const timeout = Number(document.getElementById('tx-timeout').value) || 300;
      const persist = document.getElementById('tx-persist').value.trim();
      if (!RESTCONF_CONNECTED) {
        const errors = localValidate(cfg);
        txOut.textContent = JSON.stringify({
          mode: 'local-precheck',
          note: 'Set MINEDGE_RESTCONF_URL untuk mengirim commit-confirm ke minedge-agent serve.',
          valid: errors.length === 0,
          errors,
          payload: { confirmed: true, 'confirm-timeout': timeout, persist: persist || undefined }
        }, null, 2);
        return;
      }
      const input = { confirmed: true, 'confirm-timeout': timeout, config: cfg };
      if (persist) input.persist = persist;
      const r = await callRestconf('POST', '/operations/ietf-netconf:commit', { input });
      txOut.textContent = 'HTTP ' + r.status + '\\n' + r.text;
    });

    document.getElementById('btn-confirm').addEventListener('click', async () => {
      if (!RESTCONF_CONNECTED) {
        txOut.textContent = 'Set MINEDGE_RESTCONF_URL untuk mengonfirmasi transaksi aktif.';
        return;
      }
      const persist = document.getElementById('tx-persist').value.trim();
      const input = persist ? { 'persist-id': persist } : {};
      const r = await callRestconf('POST', '/operations/ietf-netconf:commit', { input });
      txOut.textContent = 'HTTP ' + r.status + '\\n' + r.text;
    });

    document.getElementById('btn-cancel').addEventListener('click', async () => {
      if (!RESTCONF_CONNECTED) {
        txOut.textContent = 'Set MINEDGE_RESTCONF_URL untuk membatalkan transaksi aktif.';
        return;
      }
      const persist = document.getElementById('tx-persist').value.trim();
      const input = persist ? { 'persist-id': persist } : {};
      const r = await callRestconf('POST', '/operations/ietf-netconf:cancel-commit', { input });
      txOut.textContent = 'HTTP ' + r.status + '\\n' + r.text;
    });

    function calcGigawords() {
      const TWO_32 = 4294967296n;
      const inOct = BigInt(document.getElementById('g-in-oct').value || '0');
      const inGw = BigInt(document.getElementById('g-in-gw').value || '0');
      const outOct = BigInt(document.getElementById('g-out-oct').value || '0');
      const outGw = BigInt(document.getElementById('g-out-gw').value || '0');
      const totalIn = inGw * TWO_32 + inOct;
      const totalOut = outGw * TWO_32 + outOct;
      const total = totalIn + totalOut;
      const gib = (Number(total) / (1024 ** 3)).toFixed(3);
      document.getElementById('calc-output').textContent = JSON.stringify({
        total_input_bytes: totalIn.toString(),
        total_output_bytes: totalOut.toString(),
        total_bytes: total.toString(),
        total_gib: gib
      }, null, 2);
    }

    function buildCoa() {
      const user = document.getElementById('c-user').value.trim();
      const sid = document.getElementById('c-sid').value.trim();
      const ip = document.getElementById('c-ip').value.trim();
      const nas = document.getElementById('c-nas').value.trim();
      const out = document.getElementById('coa-output');
      if (!user) {
        out.textContent = 'Error: User-Name wajib diisi.';
        return;
      }
      if (!sid && !ip) {
        out.textContent = 'Error (RFC 5176): wajib menyertakan Acct-Session-Id atau Framed-IP-Address agar CoA tidak salah sasaran.';
        return;
      }
      const payload = { 'User-Name': user };
      if (sid) payload['Acct-Session-Id'] = sid;
      if (ip) payload['Framed-IP-Address'] = ip;
      if (nas) payload['NAS-IP-Address'] = nas;
      out.textContent = JSON.stringify(payload, null, 2);
    }

    document.getElementById('btn-calc').addEventListener('click', calcGigawords);
    document.getElementById('btn-coa').addEventListener('click', buildCoa);
    calcGigawords();
    buildCoa();
  </script>
</body>
</html>`;
}

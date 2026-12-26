// MinEdge OS — HTML Shell Generator untuk Web Admin UI

export function renderAdminHtml() {
  return `<!doctype html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>MinEdge OS — Konsol Administrasi Router</title>
  <meta name="description" content="MinEdge OS — antarmuka manajemen Web Admin UI dan CLI interaktif di atas orchestrator transaksi YANG/sysrepo." />
  <meta property="og:title" content="MinEdge OS — Konsol Administrasi Router" />
  <meta property="og:description" content="Kelola antarmuka jaringan, firewall nftables, XDP, layanan DHCP/DNS/VPN, routing FRR, HA, dan transaksi commit confirm." />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@500;600;700&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/assets/app.css" />
</head>
<body>
  <div id="app" class="app-root">
    <div class="boot-loading" role="status" aria-live="polite">Memuat Konsol MinEdge OS...</div>
  </div>
  <noscript>
    <p class="noscript-msg">JavaScript diperlukan untuk menjalankan Konsol Administrasi MinEdge OS.</p>
  </noscript>
  <script type="module" src="/assets/app.js"></script>
</body>
</html>`;
}

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildConsolePage, loadRepoSummary } from './console.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const DEFAULT_DOC = 'ARSITEKTUR.md';
const DOCUMENTS = [
  { file: 'ARSITEKTUR.md', label: 'Arsitektur', title: 'minedge — Arsitektur Router Linux 7.3 LTS' },
  { file: 'URUTAN_KERJA.md', label: 'Urutan Kerja', title: 'minedge — Panduan Urutan Kerja' },
  { file: 'PERBANDINGAN.md', label: 'Perbandingan', title: 'minedge — Perbandingan Router Industri' },
];
const DOC_MAP = new Map(DOCUMENTS.map((doc) => [doc.file, doc]));

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/<[^>]*>/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

function sanitizeUrl(rawUrl) {
  const trimmed = rawUrl.trim();
  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('/')
  ) {
    return trimmed;
  }
  return '#';
}

function formatInline(rawText) {
  const codeTokens = [];
  let text = escapeHtml(rawText);

  text = text.replace(/`([^`]+)`/g, (_match, code) => {
    const token = `@@CODE_${codeTokens.length}@@`;
    codeTokens.push(`<code>${code}</code>`);
    return token;
  });

  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label, url) => {
    const safeUrl = sanitizeUrl(url.replace(/&amp;/g, '&'));
    const isExternal = safeUrl.startsWith('http://') || safeUrl.startsWith('https://');
    const attrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
    return `<a href="${escapeHtml(safeUrl)}"${attrs}>${label}</a>`;
  });

  text = text.replace(/\*\*((?:(?!\*\*).)+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/\*([^*]+)\*/g, '<em>$1</em>');

  return text.replace(/@@CODE_(\d+)@@/g, (_match, idx) => codeTokens[Number(idx)] ?? '');
}

function isTableSeparator(line) {
  return /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(line);
}

function splitTableRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

export function renderMarkdown(markdown) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const html = [];
  const toc = [];
  const usedSlugs = new Map();

  const uniqueSlug = (raw) => {
    const base = slugify(raw) || 'section';
    const count = usedSlugs.get(base) || 0;
    usedSlugs.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
  };

  let i = 0;
  let inCode = false;
  let codeLang = '';
  let codeLines = [];

  const flushCode = () => {
    const langLabel = codeLang ? escapeHtml(codeLang) : 'text';
    html.push(
      `<div class="code-block">` +
        `<div class="code-header"><span>${langLabel}</span>` +
        `<button type="button" class="copy-btn" data-copy>Salin</button></div>` +
        `<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>` +
      `</div>`
    );
    codeLines = [];
    codeLang = '';
  };

  while (i < lines.length) {
    const line = lines[i];

    if (line.trimStart().startsWith('```')) {
      if (!inCode) {
        inCode = true;
        codeLang = line.trimStart().slice(3).trim();
        codeLines = [];
      } else {
        inCode = false;
        flushCode();
      }
      i += 1;
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      i += 1;
      continue;
    }

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    if (/^---+$/.test(line.trim())) {
      html.push('<hr />');
      i += 1;
      continue;
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawTitle = headingMatch[2].trim();
      const plainTitle = rawTitle.replace(/\*\*/g, '').replace(/\*/g, '').replace(/`/g, '');
      const id = uniqueSlug(plainTitle);
      if (level === 2 || level === 3) {
        toc.push({ level, id, title: plainTitle });
      }
      html.push(`<h${level} id="${id}">${formatInline(rawTitle)}</h${level}>`);
      i += 1;
      continue;
    }

    if (line.trimStart().startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trimStart().startsWith('>')) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      html.push(`<blockquote><p>${formatInline(quoteLines.join(' '))}</p></blockquote>`);
      continue;
    }

    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const thead = headers.map((h) => `<th>${formatInline(h)}</th>`).join('');
      const tbody = rows
        .map(
          (row) =>
            `<tr>${headers
              .map((_, colIdx) => `<td>${formatInline(row[colIdx] ?? '')}</td>`)
              .join('')}</tr>`
        )
        .join('');
      html.push(
        `<div class="table-wrap"><table><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table></div>`
      );
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      let hasTaskItems = false;
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const indent = lines[i].match(/^\s*/)[0].length;
        const content = lines[i].replace(/^\s*[-*]\s+/, '');
        const nestedClass = indent >= 2 ? ' nested' : '';
        const taskMatch = content.match(/^\[([ xX])\]\s+(.*)$/);
        if (taskMatch) {
          hasTaskItems = true;
          const checked = taskMatch[1].toLowerCase() === 'x';
          items.push(
            `<li class="task-item${nestedClass}">` +
              `<input type="checkbox" class="task-check" disabled${checked ? ' checked' : ''} aria-label="${checked ? 'Selesai' : 'Belum selesai'}" />` +
              `<span>${formatInline(taskMatch[2])}</span>` +
            `</li>`
          );
        } else {
          items.push(`<li${nestedClass ? ' class="nested"' : ''}>${formatInline(content)}</li>`);
        }
        i += 1;
      }
      html.push(`<ul${hasTaskItems ? ' class="task-list"' : ''}>${items.join('')}</ul>`);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*\d+\.\s+/, '');
        items.push(`<li>${formatInline(content)}</li>`);
        i += 1;
      }
      html.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trimStart().startsWith('#') &&
      !lines[i].trimStart().startsWith('```') &&
      !lines[i].trimStart().startsWith('>') &&
      !/^---+$/.test(lines[i].trim()) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    html.push(`<p>${formatInline(paraLines.join(' '))}</p>`);
  }

  if (inCode && codeLines.length > 0) {
    flushCode();
  }

  return { html: html.join('\n'), toc };
}

export function buildHtmlPage(markdown, activeDoc = DOC_MAP.get(DEFAULT_DOC)) {
  const { html, toc } = renderMarkdown(markdown);
  const tocItems = toc
    .filter((entry) => entry.level === 2)
    .map(
      (entry) =>
        `<a href="#${escapeHtml(entry.id)}" class="toc-link">${escapeHtml(entry.title)}</a>`
    )
    .join('');
  const docNavItems = DOCUMENTS.map((doc) => {
    const href = doc.file === DEFAULT_DOC ? '/' : `/?doc=${encodeURIComponent(doc.file)}`;
    const isActive = doc.file === activeDoc.file;
    return `<a href="${href}" class="doc-tab${isActive ? ' active' : ''}"${isActive ? ' aria-current="page"' : ''}>${escapeHtml(doc.label)}</a>`;
  }).join('') + `<a href="/console" class="doc-tab">Console</a>`;

  return `<!doctype html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(activeDoc.title)} — Preview Markdown</title>
  <meta name="description" content="Pratinjau dokumentasi proyek minedge — router all-in-one berbasis kernel Linux 7.3 LTS." />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=IBM+Plex+Mono:wght@400;500&family=Plus+Jakarta+Sans:ital,wght@0,400;0,500;0,600;0,700;1,400;1,500&display=swap" rel="stylesheet" />
  <style>
    :root {
      --paper: #fbf9f5;
      --surface: #f2efe9;
      --rule: #ddd7cc;
      --ink: #1c1917;
      --muted: #6c655c;
      --body: #3c3732;
      --accent: #1e3a8a;
      --accent-dark: #162b66;
      --code-bg: #17191e;
      --code-head: #20232b;
    }
    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body {
      margin: 0;
      background: var(--paper);
      color: var(--ink);
      font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif;
      line-height: 1.68;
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
      flex-shrink: 0;
    }
    .doc-switcher {
      display: flex;
      align-items: center;
      gap: 20px;
      height: 100%;
    }
    .doc-tab {
      display: inline-flex;
      align-items: center;
      height: 100%;
      font-size: 13.5px;
      font-weight: 500;
      color: var(--muted);
      text-decoration: none;
      white-space: nowrap;
      border-bottom: 2px solid transparent;
      padding: 0 2px;
      transition: color 0.15s ease, border-color 0.15s ease;
    }
    .doc-tab:hover {
      color: var(--ink);
      text-decoration: none;
    }
    .doc-tab.active {
      color: var(--accent);
      border-bottom-color: var(--accent);
      font-weight: 600;
    }
    .actions {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      padding: 7px 14px;
      border-radius: 6px;
      font-size: 13px;
      font-weight: 500;
      text-decoration: none;
      border: 1px solid var(--rule);
      background: var(--surface);
      color: var(--ink);
      cursor: pointer;
      white-space: nowrap;
    }
    .btn:hover { background: #e8e2d8; }
    .btn-primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #fbf9f5;
    }
    .btn-primary:hover { background: var(--accent-dark); }
    .layout {
      max-width: 1200px;
      margin: 0 auto;
      padding: 36px 24px 80px;
      display: grid;
      grid-template-columns: 240px minmax(0, 1fr);
      gap: 48px;
      align-items: start;
    }
    aside {
      position: sticky;
      top: 84px;
      border-right: 1px solid var(--rule);
      padding-right: 20px;
    }
    .toc-title {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--muted);
      margin: 0 0 12px;
    }
    .toc-link {
      display: block;
      font-size: 13px;
      line-height: 1.45;
      color: var(--body);
      text-decoration: none;
      padding: 6px 0;
      border-bottom: 1px solid transparent;
    }
    .toc-link:hover { color: var(--accent); }
    article {
      min-width: 0;
      max-width: 780px;
    }
    h1, h2, h3, h4 {
      font-family: "Fraunces", Georgia, serif;
      color: var(--ink);
      line-height: 1.2;
      scroll-margin-top: 80px;
    }
    h1 {
      font-size: clamp(2rem, 3.5vw, 2.75rem);
      margin: 0 0 16px;
      letter-spacing: -0.02em;
    }
    h2 {
      font-size: 1.65rem;
      margin: 36px 0 16px;
    }
    h3 {
      font-size: 1.2rem;
      margin: 28px 0 10px;
    }
    p {
      margin: 0 0 14px;
      color: var(--body);
      font-size: 15.5px;
    }
    hr {
      border: none;
      border-top: 1px solid var(--rule);
      margin: 32px 0;
    }
    a { color: var(--accent); }
    a:hover { text-decoration: underline; }
    ul, ol {
      margin: 0 0 16px;
      padding-left: 22px;
      color: var(--body);
      font-size: 15px;
    }
    li { margin-bottom: 6px; }
    li.nested { margin-left: 18px; list-style-type: circle; }
    ul.task-list {
      list-style: none;
      padding-left: 0;
    }
    li.task-item {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      margin-bottom: 8px;
      padding-left: 2px;
    }
    li.task-item.nested {
      margin-left: 24px;
      list-style-type: none;
    }
    .task-check {
      appearance: none;
      -webkit-appearance: none;
      flex-shrink: 0;
      width: 16px;
      height: 16px;
      margin: 4px 0 0;
      border: 1.5px solid #9c9488;
      border-radius: 3px;
      background: #fffdf9;
      position: relative;
      cursor: default;
    }
    .task-check:checked {
      background: var(--accent);
      border-color: var(--accent);
    }
    .task-check:checked::after {
      content: "";
      position: absolute;
      left: 4px;
      top: 1px;
      width: 5px;
      height: 9px;
      border: solid #fbf9f5;
      border-width: 0 2px 2px 0;
      transform: rotate(45deg);
    }
    blockquote {
      margin: 20px 0;
      padding: 14px 18px;
      background: var(--surface);
      border: 1px solid var(--rule);
      border-radius: 6px;
    }
    blockquote p { margin: 0; font-size: 14.5px; }
    code {
      font-family: "IBM Plex Mono", monospace;
      font-size: 0.87em;
      background: var(--surface);
      padding: 2px 5px;
      border-radius: 4px;
      color: var(--ink);
      overflow-wrap: anywhere;
    }
    .table-wrap {
      width: 100%;
      overflow-x: auto;
      margin: 18px 0 24px;
      border: 1px solid var(--rule);
      border-radius: 8px;
      background: #fffdf9;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      min-width: 620px;
      font-size: 13.5px;
    }
    th, td {
      text-align: left;
      padding: 11px 14px;
      border-bottom: 1px solid var(--rule);
      vertical-align: top;
    }
    th {
      background: var(--surface);
      font-weight: 600;
      color: var(--ink);
      white-space: nowrap;
    }
    td:first-child { white-space: nowrap; }
    tr:last-child td { border-bottom: none; }
    .code-block {
      margin: 16px 0 24px;
      border-radius: 8px;
      overflow: hidden;
      background: var(--code-bg);
      border: 1px solid #2b2f3a;
    }
    .code-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 14px;
      background: var(--code-head);
      border-bottom: 1px solid #2b2f3a;
      font-family: "IBM Plex Mono", monospace;
      font-size: 12px;
      color: #b4bcd0;
    }
    .copy-btn {
      font-family: "Plus Jakarta Sans", sans-serif;
      font-size: 11.5px;
      font-weight: 500;
      padding: 3px 9px;
      border-radius: 4px;
      border: 1px solid #3c4252;
      background: transparent;
      color: #e6e8ee;
      cursor: pointer;
    }
    .copy-btn:hover { background: #303543; }
    pre {
      margin: 0;
      padding: 16px;
      overflow-x: auto;
      line-height: 1.55;
      color: #e6e8ee;
      font-size: 13px;
    }
    pre code {
      background: none;
      padding: 0;
      color: inherit;
      font-size: inherit;
    }
    @media (max-width: 900px) {
      .layout {
        grid-template-columns: 1fr;
        gap: 24px;
        padding: 24px 16px 60px;
      }
      aside {
        position: static;
        border-right: none;
        border-bottom: 1px solid var(--rule);
        padding: 0 0 16px;
      }
      .header-inner { padding: 0 12px; gap: 8px; }
      .brand { display: none; }
      .doc-switcher { gap: 12px; }
      .doc-tab { font-size: 12.5px; }
      .btn { padding: 6px 10px; font-size: 12px; }
      .btn-secondary-hide { display: none; }
    }
    @media print {
      header, aside, .copy-btn { display: none !important; }
      .layout { display: block; padding: 0; }
      article { max-width: none; }
    }
  </style>
</head>
<body>
  <header>
    <div class="header-inner">
      <a href="/" class="brand">minedge</a>
      <nav class="doc-switcher" aria-label="Pilih dokumen">${docNavItems}</nav>
      <div class="actions">
        <a href="/${encodeURIComponent(activeDoc.file)}" class="btn btn-secondary-hide">Raw Markdown</a>
        <button type="button" class="btn btn-secondary-hide" onclick="window.print()">Cetak / PDF</button>
        <a href="/download/${encodeURIComponent(activeDoc.file)}" class="btn btn-primary">Unduh .md</a>
      </div>
    </div>
  </header>
  <div class="layout">
    <aside aria-label="Daftar isi">
      <p class="toc-title">Daftar Isi</p>
      <nav>${tocItems}</nav>
    </aside>
    <article>
      ${html}
    </article>
  </div>
  <script>
    document.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-copy]');
      if (!btn) return;
      const code = btn.closest('.code-block')?.querySelector('code')?.textContent || '';
      navigator.clipboard.writeText(code).then(() => {
        const prev = btn.textContent;
        btn.textContent = 'Tersalin';
        setTimeout(() => { btn.textContent = prev; }, 1600);
      }).catch(() => {});
    });
  </script>
</body>
</html>`;
}

function startServer() {
  const sendMarkdown = (res, doc, asDownload) => {
    const filePath = path.join(__dirname, doc.file);
    try {
      const markdown = fs.readFileSync(filePath, 'utf8');
      const headers = { 'Content-Type': 'text/markdown; charset=utf-8' };
      if (asDownload) {
        headers['Content-Disposition'] = `attachment; filename="${doc.file}"`;
      }
      res.writeHead(200, headers);
      res.end(markdown);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`${doc.file} tidak ditemukan.`);
    }
  };

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;

    if (pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          status: 'ok',
          documents: DOCUMENTS.map((doc) => doc.file),
          console: '/console',
          restconf_proxy: Boolean(process.env.MINEDGE_RESTCONF_URL),
        })
      );
      return;
    }

    if (pathname === '/console') {
      const summary = loadRepoSummary(__dirname);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(buildConsolePage(summary, DOCUMENTS, DEFAULT_DOC));
      return;
    }

    if (pathname.startsWith('/api/restconf/')) {
      const baseUrl = process.env.MINEDGE_RESTCONF_URL;
      if (!baseUrl) {
        res.writeHead(503, { 'Content-Type': 'application/yang-data+json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'MINEDGE_RESTCONF_URL belum dikonfigurasi.' }));
        return;
      }
      const baseOrigin = new URL(baseUrl);
      const subPath = pathname.slice('/api/restconf'.length);
      const targetUrl = new URL(`/restconf${subPath}`, baseOrigin);
      if (targetUrl.origin !== baseOrigin.origin) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Path RESTCONF tidak valid.' }));
        return;
      }
      const chunks = [];
      let total = 0;
      let tooLarge = false;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > 1024 * 1024) {
          tooLarge = true;
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', async () => {
        if (tooLarge) {
          res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'Body request melebihi batas 1 MiB.' }));
          return;
        }
        try {
          const headers = {};
          const token = process.env.MINEDGE_RESTCONF_TOKEN;
          if (token) headers.Authorization = `Bearer ${token}`;
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            headers['Content-Type'] = 'application/yang-data+json';
          }
          const upstream = await fetch(targetUrl, {
            method: req.method,
            headers,
            body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks),
          });
          const bodyText = await upstream.text();
          res.writeHead(upstream.status, {
            'Content-Type': upstream.headers.get('content-type') || 'application/yang-data+json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(bodyText);
        } catch {
          res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'Gagal menghubungi endpoint RESTCONF upstream.' }));
        }
      });
      return;
    }

    if (pathname === '/download') {
      sendMarkdown(res, DOC_MAP.get(DEFAULT_DOC), true);
      return;
    }

    if (pathname.startsWith('/download/')) {
      const filename = pathname.slice('/download/'.length);
      const doc = DOC_MAP.get(filename);
      if (!doc) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Dokumen tidak ditemukan.');
        return;
      }
      sendMarkdown(res, doc, true);
      return;
    }

    if (pathname.startsWith('/')) {
      const rawDoc = DOC_MAP.get(pathname.slice(1));
      if (rawDoc) {
        sendMarkdown(res, rawDoc, false);
        return;
      }
    }

    if (pathname === '/' || pathname === '/index.html') {
      const requested = reqUrl.searchParams.get('doc') || DEFAULT_DOC;
      const activeDoc = DOC_MAP.get(requested);
      if (!activeDoc) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Dokumen tidak ditemukan.');
        return;
      }
      try {
        const filePath = path.join(__dirname, activeDoc.file);
        const markdown = fs.readFileSync(filePath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(buildHtmlPage(markdown, activeDoc));
      } catch {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Gagal membaca ${activeDoc.file}.`);
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Halaman tidak ditemukan.');
  });

  server.listen(PORT, HOST, () => {
    console.log(`Preview dokumen (${DOCUMENTS.map((d) => d.file).join(', ')}) berjalan di http://localhost:${PORT}`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  startServer();
}

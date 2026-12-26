import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AuthService } from './webui/lib/auth.mjs';
import { RouterStore, resolveConfinedPath } from './webui/lib/router-store.mjs';
import { createApiHandler } from './webui/lib/api.mjs';
import { renderAdminHtml } from './webui/lib/page.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DOCS = [
  {
    id: 'architecture',
    label: 'Arsitektur Utama',
    short: 'Arsitektur',
    relPath: 'docs/arsitektur-all-in-one-router-linux-lts.md',
    fileName: 'arsitektur-all-in-one-router-linux-lts.md',
    kicker: 'Dokumen Utama',
  },
  {
    id: 'mkosi',
    label: 'mkosi, UKI & Partisi A/B',
    short: 'mkosi & A/B',
    relPath: 'docs/02-spesifikasi-mkosi-partisi-ab.md',
    fileName: '02-spesifikasi-mkosi-partisi-ab.md',
    kicker: 'Spesifikasi Teknis',
  },
  {
    id: 'yang',
    label: 'YANG, sysrepo & Adapter',
    short: 'YANG & sysrepo',
    relPath: 'docs/03-kontrak-yang-sysrepo-adapter.md',
    fileName: '03-kontrak-yang-sysrepo-adapter.md',
    kicker: 'Kontrak Antarmuka',
  },
  {
    id: 'testing',
    label: 'Rencana Uji & Kepatuhan',
    short: 'Uji & Kepatuhan',
    relPath: 'docs/04-rencana-uji-dan-kepatuhan.md',
    fileName: '04-rencana-uji-dan-kepatuhan.md',
    kicker: 'Validasi & Standar',
  },
  {
    id: 'status',
    label: 'Status Implementasi',
    short: 'Status',
    relPath: 'docs/05-status-implementasi.md',
    fileName: '05-status-implementasi.md',
    kicker: 'Progres & Log',
  },
  {
    id: 'runbook',
    label: 'Runbook Builder & Lab',
    short: 'Runbook Lab',
    relPath: 'docs/06-runbook-builder-dan-lab.md',
    fileName: '06-runbook-builder-dan-lab.md',
    kicker: 'Operasional & Lab',
  },
  {
    id: 'console',
    label: 'Konsol Full-Stack & RouterOS',
    short: 'Konsol Full-Stack',
    relPath: 'docs/07-spesifikasi-konsol-full-stack.md',
    fileName: '07-spesifikasi-konsol-full-stack.md',
    kicker: 'Spesifikasi UI & Fitur',
  },
  {
    id: 'audit',
    label: 'Audit & Standar Industri',
    short: 'Audit Industri',
    relPath: 'docs/08-audit-arsitektur-dan-standar-industri.md',
    fileName: '08-audit-arsitektur-dan-standar-industri.md',
    kicker: 'Audit & Referensi RFC',
  },
  {
    id: 'overview',
    label: 'README Repositori',
    short: 'Ringkasan',
    relPath: 'README.md',
    fileName: 'README.md',
    kicker: 'Ringkasan Proyek',
  },
];

const CONFIGS = [
  { name: 'mkosi.conf', relPath: 'configs/mkosi.conf', group: 'config' },
  { name: 'kernel-7.3-minedge.config', relPath: 'configs/kernel-7.3-minedge.config', group: 'config' },
  { name: 'nftables-baseline.conf', relPath: 'configs/nftables-baseline.conf', group: 'config' },
  { name: 'sysctl-router.conf', relPath: 'configs/sysctl-router.conf', group: 'config' },
  { name: 'minedge-system.yang', relPath: 'yang/minedge-system.yang', group: 'extra' },
  { name: 'minedge-firewall.yang', relPath: 'yang/minedge-firewall.yang', group: 'extra' },
  { name: 'minedge-ha.yang', relPath: 'yang/minedge-ha.yang', group: 'extra' },
  { name: 'minedge-vpn.yang', relPath: 'yang/minedge-vpn.yang', group: 'extra' },
  { name: 'minedge-services.yang', relPath: 'yang/minedge-services.yang', group: 'extra' },
  { name: 'minedge-access.yang', relPath: 'yang/minedge-access.yang', group: 'extra' },
  { name: 'minedge-xdp.yang', relPath: 'yang/minedge-xdp.yang', group: 'extra' },
  { name: 'minedge-telemetry.yang', relPath: 'yang/minedge-telemetry.yang', group: 'extra' },
  { name: 'baseline-config.json', relPath: 'yang/examples/baseline-config.json', group: 'extra' },
  { name: 'full-stack-config.json', relPath: 'yang/examples/full-stack-config.json', group: 'extra' },
  { name: 'minedge-healthcheck.service', relPath: 'systemd/minedge-healthcheck.service', group: 'extra' },
  { name: 'minedge-healthcheck.sh', relPath: 'scripts/minedge-healthcheck.sh', group: 'extra' },
  { name: 'minedge-factory-reset.sh', relPath: 'scripts/minedge-factory-reset.sh', group: 'extra' },
  { name: 'minedge-install.sh', relPath: 'scripts/minedge-install.sh', group: 'extra' },
  { name: 'sync-mkosi-extra.sh', relPath: 'scripts/sync-mkosi-extra.sh', group: 'extra' },
  { name: 'mkosi.extra-README.md', relPath: 'mkosi.extra/README.md', group: 'extra' },
  { name: 'mkosi.repart-README.md', relPath: 'mkosi.repart/README.md', group: 'extra' },
  { name: 'xdp_minedge_drop.c', relPath: 'ebpf/xdp_minedge_drop.c', group: 'extra' },
  { name: 'xdp_minedge_common.h', relPath: 'ebpf/xdp_minedge_common.h', group: 'extra' },
  { name: 'qemu-ab-smoke.sh', relPath: 'tests/lab/qemu-ab-smoke.sh', group: 'extra' },
  { name: 'trex-rfc2544-profile.json', relPath: 'tests/lab/trex-rfc2544-profile.json', group: 'extra' },
  { name: 'flent-rrul-runner.sh', relPath: 'tests/lab/flent-rrul-runner.sh', group: 'extra' },
  { name: 'ci.yml', relPath: '.github/workflows/ci.yml', group: 'extra' },
  { name: 'ci-mkosi-dev.yml', relPath: '.github/workflows/ci-mkosi-dev.yml', group: 'extra' },
  { name: 'release-mkosi.yml', relPath: '.github/workflows/release-mkosi.yml', group: 'extra' },
  { name: 'minedge-fwd.mjs', relPath: 'adapters/minedge-fwd/minedge-fwd.mjs', group: 'extra' },
  { name: 'minedge-ha.mjs', relPath: 'adapters/minedge-ha/minedge-ha.mjs', group: 'extra' },
  { name: 'minedge-netd.mjs', relPath: 'adapters/minedge-netd/minedge-netd.mjs', group: 'extra' },
  { name: 'minedge-frr.mjs', relPath: 'adapters/minedge-frr/minedge-frr.mjs', group: 'extra' },
  { name: 'minedge-svcd.mjs', relPath: 'adapters/minedge-svcd/minedge-svcd.mjs', group: 'extra' },
  { name: 'minedge-obs.mjs', relPath: 'adapters/minedge-obs/minedge-obs.mjs', group: 'extra' },
  { name: 'orchestrator.mjs', relPath: 'orchestrator/orchestrator.mjs', group: 'extra' },
  { name: 'SECURITY.md', relPath: 'SECURITY.md', group: 'extra' },
  { name: 'CONTRIBUTING.md', relPath: 'CONTRIBUTING.md', group: 'extra' },
];

const DOC_MAP = new Map(DOCS.map((d) => [d.id, d]));
const DOC_BY_PATH = new Map(DOCS.map((d) => [d.relPath, d]));
const CONFIG_BY_NAME = new Map(CONFIGS.map((c) => [c.name, c]));
const CONFIG_BY_PATH = new Map(CONFIGS.map((c) => [c.relPath, c]));
const PORT = Number(process.env.PORT) || 3000;

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

function safeUrl(rawUrl) {
  const url = rawUrl.trim();
  const normalized = url.replace(/^\.\//, '');
  if (DOC_BY_PATH.has(normalized)) {
    const targetDoc = DOC_BY_PATH.get(normalized);
    return targetDoc.id === 'architecture' ? '/docs' : `/docs?doc=${encodeURIComponent(targetDoc.id)}`;
  }
  if (CONFIG_BY_PATH.has(normalized)) {
    const targetCfg = CONFIG_BY_PATH.get(normalized);
    return `/config?name=${encodeURIComponent(targetCfg.name)}`;
  }
  if (
    url.startsWith('https://') ||
    url.startsWith('http://') ||
    url.startsWith('#') ||
    url.startsWith('/docs') ||
    url.startsWith('/?doc=') ||
    url.startsWith('/raw?doc=') ||
    url.startsWith('/config?name=')
  ) {
    return escapeHtml(url);
  }
  return '#';
}

function renderInline(raw) {
  const codeTokens = [];
  let text = String(raw).replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  text = escapeHtml(text);

  // Markdown links: [label](url)
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
    const href = safeUrl(url);
    const isExternal = href.startsWith('http');
    const target = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
    return `<a href="${href}"${target}>${label}</a>`;
  });

  // Bare URLs (avoid matching inside href="...")
  text = text.replace(/(^|[\s(>])(https?:\/\/[^\s<)]+)/g, (_, prefix, url) => {
    const clean = url.replace(/[.,;]+$/, '');
    const trail = url.slice(clean.length);
    return `${prefix}<a href="${clean}" target="_blank" rel="noopener noreferrer">${clean}</a>${trail}`;
  });

  // Bold + italic, bold, italic
  text = text.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');

  // Restore inline code tokens
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)]);
  return text;
}

function isTableSeparator(line) {
  const trimmed = line.trim();
  return /^\|?[\s:-]+\|[\s|:-]+\|?$/.test(trimmed) && trimmed.includes('-');
}

function splitTableRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function parseMarkdown(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const html = [];
  const toc = [];
  let title = 'MinEdge — Arsitektur Router Linux 7.3 LTS';

  let i = 0;
  let inCode = false;
  let codeLang = '';
  let codeLines = [];

  const flushCode = () => {
    const joined = codeLines.join('\n');
    const langLabel = codeLang || 'diagram';
    const isDiagram = langLabel === 'text' || langLabel === 'diagram';
    const cls = isDiagram ? 'code-block code-diagram' : 'code-block';
    html.push(
      `<div class="code-wrap">
        <div class="code-bar">
          <span class="code-lang">${escapeHtml(langLabel)}</span>
          <button type="button" class="copy-btn" data-copy-target="code">Salin</button>
        </div>
        <pre class="${cls}"><code>${escapeHtml(joined)}</code></pre>
      </div>`
    );
    codeLines = [];
    codeLang = '';
  };

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code blocks
    const fenceMatch = line.match(/^```(\w*)\s*$/);
    if (fenceMatch) {
      if (inCode) {
        flushCode();
        inCode = false;
      } else {
        inCode = true;
        codeLang = fenceMatch[1] || '';
        codeLines = [];
      }
      i += 1;
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      i += 1;
      continue;
    }

    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      html.push('<hr />');
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawText = headingMatch[2].trim();
      const plainText = rawText.replace(/[`*_]/g, '');
      const id = slugify(plainText);

      if (level === 1) {
        title = plainText;
        html.push(`<h1 id="${id}">${renderInline(rawText)}</h1>`);
      } else {
        if (level === 2 || level === 3) {
          toc.push({ level, id, text: plainText });
        }
        html.push(`<h${level} id="${id}">${renderInline(rawText)}</h${level}>`);
      }
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      const quoteBody = quoteLines
        .filter((l) => l.length > 0)
        .map((l) => `<p>${renderInline(l)}</p>`)
        .join('');
      html.push(`<blockquote>${quoteBody}</blockquote>`);
      continue;
    }

    // Tables
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      const sepCells = splitTableRow(lines[i + 1]);
      const aligns = sepCells.map((cell) => {
        const c = cell.trim();
        if (c.startsWith(':') && c.endsWith(':')) return 'center';
        if (c.endsWith(':')) return 'right';
        return 'left';
      });
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }

      const thead = headers
        .map((h, idx) => `<th style="text-align:${aligns[idx] || 'left'}">${renderInline(h)}</th>`)
        .join('');
      const tbody = rows
        .map((r) => {
          const cells = headers
            .map(
              (_, idx) =>
                `<td style="text-align:${aligns[idx] || 'left'}">${renderInline(r[idx] || '')}</td>`
            )
            .join('');
          return `<tr>${cells}</tr>`;
        })
        .join('');
      html.push(
        `<div class="table-scroll"><table><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table></div>`
      );
      continue;
    }

    // Lists (unordered & ordered with simple 1-level nesting)
    const ulMatch = line.match(/^(\s*)[-*]\s+(.+)$/);
    const olMatch = line.match(/^(\s*)(\d+)\.\s+(.+)$/);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const tag = ordered ? 'ol' : 'ul';
      const items = [];
      while (i < lines.length) {
        const cur = lines[i];
        const m = ordered
          ? cur.match(/^(\s*)(\d+)\.\s+(.+)$/)
          : cur.match(/^(\s*)[-*]\s+(.+)$/);
        if (m) {
          const indent = m[1].length;
          const content = ordered ? m[3] : m[2];
          if (indent >= 2 && items.length > 0) {
            items[items.length - 1].children.push(content);
          } else {
            items.push({ text: content, children: [] });
          }
          i += 1;
          continue;
        }
        // Handle nested opposite-type bullet under ordered list
        if (ordered) {
          const subUl = cur.match(/^(\s{2,})[-*]\s+(.+)$/);
          if (subUl && items.length > 0) {
            items[items.length - 1].children.push(subUl[2]);
            i += 1;
            continue;
          }
        }
        break;
      }

      const renderListItemText = (rawText) => {
        const taskMatch = rawText.match(/^\[( |x|X)\]\s+(.+)$/);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === 'x' ? ' checked' : '';
          return `<label class="task-item"><input type="checkbox" disabled${checked} /><span>${renderInline(taskMatch[2])}</span></label>`;
        }
        return renderInline(rawText);
      };

      const renderedItems = items
        .map((item) => {
          const sub =
            item.children.length > 0
              ? `<ul>${item.children.map((c) => `<li>${renderListItemText(c)}</li>`).join('')}</ul>`
              : '';
          return `<li>${renderListItemText(item.text)}${sub}</li>`;
        })
        .join('');
      html.push(`<${tag}>${renderedItems}</${tag}>`);
      continue;
    }

    // Paragraph (join contiguous non-structural lines)
    const paraLines = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (
        !curTrim ||
        /^```/.test(curTrim) ||
        /^#{1,4}\s+/.test(curTrim) ||
        /^>/.test(curTrim) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(curTrim) ||
        /^[-*]\s+/.test(curTrim) ||
        /^\d+\.\s+/.test(curTrim) ||
        (curTrim.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(curTrim);
      i += 1;
    }

    // Special clean presentation for document metadata lines (e.g. **Versi Dokumen:** 3.1)
    if (paraLines.every((l) => /^\*\*[^*]+:\*\*\s+.+$/.test(l))) {
      const items = paraLines
        .map((l) => l.replace(/^\*\*([^*]+):\*\*\s*(.+)$/, (_, k, v) => {
          return `<div class="meta-item"><dt>${escapeHtml(k)}</dt><dd>${renderInline(v)}</dd></div>`;
        }))
        .join('');
      html.push(`<dl class="doc-meta-grid">${items}</dl>`);
    } else {
      const joined = paraLines.map((l) => renderInline(l)).join(' ');
      html.push(`<p>${joined}</p>`);
    }
  }

  if (inCode) {
    flushCode();
  }

  return { title, html: html.join('\n'), toc };
}

function buildHtmlPage(doc, stats, activeDoc) {
  const tocItems = doc.toc
    .map((item) => {
      const cls = item.level === 3 ? 'toc-link toc-sub' : 'toc-link';
      return `<a class="${cls}" href="#${item.id}" data-toc-text="${escapeHtml(item.text.toLowerCase())}">${escapeHtml(item.text)}</a>`;
    })
    .join('\n');

  const docListItems = DOCS.map((entry) => {
    const href = entry.id === 'architecture' ? '/docs' : `/docs?doc=${encodeURIComponent(entry.id)}`;
    const activeCls = entry.id === activeDoc.id ? ' side-nav-link active' : ' side-nav-link';
    return `<a class="${activeCls.trim()}" href="${href}">${escapeHtml(entry.label)}</a>`;
  }).join('\n');

  const configListItems = CONFIGS.filter((cfg) => cfg.group === 'config')
    .map((cfg) => {
      const href = `/config?name=${encodeURIComponent(cfg.name)}`;
      return `<a class="side-nav-link side-nav-mono" href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(cfg.name)}</a>`;
    })
    .join('\n');

  const extraListItems = CONFIGS.filter((cfg) => cfg.group === 'extra')
    .map((cfg) => {
      const href = `/config?name=${encodeURIComponent(cfg.name)}`;
      return `<a class="side-nav-link side-nav-mono" href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(cfg.name)}</a>`;
    })
    .join('\n');

  let topNavLinks = '';
  if (activeDoc.id === 'architecture') {
    const navTargets = [
      { label: 'Kernel', match: '2-target' },
      { label: 'Data Plane', match: '4-data-plane' },
      { label: 'Toolchain', match: '8-toolchain' },
      { label: 'Perbandingan', match: '9-perbandingan' },
      { label: 'Referensi', match: '11-daftar-referensi' },
    ];
    topNavLinks = navTargets
      .map((t) => {
        const found = doc.toc.find((item) => item.id.includes(t.match));
        const href = found ? `#${found.id}` : '#top';
        return `<a href="${href}" class="top-nav-link">${escapeHtml(t.label)}</a>`;
      })
      .join('');
  } else {
    topNavLinks = DOCS.map((entry) => {
      const href = entry.id === 'architecture' ? '/docs' : `/docs?doc=${encodeURIComponent(entry.id)}`;
      const activeCls = entry.id === activeDoc.id ? 'top-nav-link active' : 'top-nav-link';
      return `<a href="${href}" class="${activeCls}">${escapeHtml(entry.short)}</a>`;
    }).join('');
  }

  const rawHref = `/raw?doc=${encodeURIComponent(activeDoc.id)}`;

  return `<!doctype html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(doc.title)}</title>
  <meta name="description" content="MinEdge — pratinjau dokumen arsitektur sistem all-in-one router berbasis Linux 7.3 LTS." />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;0,8..60,700;1,8..60,400&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg: #f8fafc;
      --surface: #ffffff;
      --surface-subtle: #f1f5f9;
      --text: #0f172a;
      --text-secondary: #334155;
      --text-muted: #64748b;
      --border: #e2e8f0;
      --border-strong: #cbd5e1;
      --accent: #1e3a8a;
      --accent-hover: #1d4ed8;
      --code-bg: #0f172a;
      --code-bar: #1e293b;
      --code-text: #e2e8f0;
      --inline-code-bg: #f1f5f9;
      --inline-code-text: #0f172a;
      --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.04);
      --font-display: 'Source Serif 4', Georgia, serif;
      --font-body: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif;
      --font-mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
    }

    html.dark {
      --bg: #0b1120;
      --surface: #111827;
      --surface-subtle: #1e293b;
      --text: #f1f5f9;
      --text-secondary: #cbd5e1;
      --text-muted: #94a3b8;
      --border: #1e293b;
      --border-strong: #334155;
      --accent: #93c5fd;
      --accent-hover: #bfdbfe;
      --code-bg: #020617;
      --code-bar: #0f172a;
      --code-text: #e2e8f0;
      --inline-code-bg: #1e293b;
      --inline-code-text: #e2e8f0;
      --shadow-sm: none;
    }

    *, *::before, *::after {
      box-sizing: border-box;
    }

    html {
      scroll-behavior: smooth;
      scroll-padding-top: 84px;
    }

    body {
      margin: 0;
      background-color: var(--bg);
      color: var(--text);
      font-family: var(--font-body);
      font-size: 15px;
      line-height: 1.72;
      -webkit-font-smoothing: antialiased;
    }

    .progress-bar {
      position: fixed;
      top: 0;
      left: 0;
      height: 2px;
      width: 0%;
      background-color: var(--accent);
      z-index: 60;
      transition: width 80ms linear;
    }

    /* Clean 3-zone top bar */
    .topbar {
      position: sticky;
      top: 0;
      z-index: 50;
      background-color: color-mix(in srgb, var(--surface) 92%, transparent);
      backdrop-filter: blur(10px);
      border-bottom: 1px solid var(--border);
    }

    .topbar-inner {
      max-width: 1380px;
      margin: 0 auto;
      padding: 0 24px;
      height: 60px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 32px;
    }

    .brand {
      font-family: var(--font-body);
      font-size: 15px;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: var(--text);
      text-decoration: none;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .top-nav {
      display: flex;
      align-items: center;
      gap: 24px;
    }

    .top-nav-link {
      font-size: 13px;
      font-weight: 500;
      color: var(--text-muted);
      text-decoration: none;
      white-space: nowrap;
      flex-shrink: 0;
      padding: 4px 0;
      border-bottom: 1px solid transparent;
      transition: color 150ms ease, border-color 150ms ease;
    }

    .top-nav-link:hover,
    .top-nav-link.active {
      color: var(--text);
      border-bottom-color: var(--accent);
    }

    .btn-primary {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 8px 16px;
      font-family: var(--font-body);
      font-size: 12.5px;
      font-weight: 600;
      color: #ffffff;
      background-color: #0f172a;
      border: 1px solid #0f172a;
      border-radius: 6px;
      text-decoration: none;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
      transition: opacity 150ms ease, background-color 150ms ease;
    }

    html.dark .btn-primary {
      background-color: #f1f5f9;
      color: #0f172a;
      border-color: #f1f5f9;
    }

    .btn-primary:hover {
      opacity: 0.88;
    }

    /* Main editorial grid */
    .layout {
      max-width: 1380px;
      margin: 0 auto;
      padding: 40px 24px 80px;
      display: grid;
      grid-template-columns: 268px minmax(0, 1fr);
      gap: 48px;
      align-items: start;
    }

    .sidebar {
      position: sticky;
      top: 84px;
      max-height: calc(100vh - 108px);
      overflow-y: auto;
      padding-right: 12px;
    }

    .sidebar-tools {
      display: flex;
      gap: 8px;
      margin-bottom: 16px;
    }

    .tool-btn {
      flex: 1;
      padding: 7px 12px;
      font-family: var(--font-body);
      font-size: 12px;
      font-weight: 500;
      color: var(--text-secondary);
      background-color: var(--surface);
      border: 1px solid var(--border);
      border-radius: 6px;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 150ms ease, color 150ms ease;
    }

    .tool-btn:hover {
      background-color: var(--surface-subtle);
      color: var(--text);
    }

    .toc-search {
      width: 100%;
      padding: 8px 11px;
      margin-bottom: 14px;
      font-family: var(--font-body);
      font-size: 12.5px;
      color: var(--text);
      background-color: var(--surface);
      border: 1px solid var(--border);
      border-radius: 6px;
      outline: none;
      transition: border-color 150ms ease;
    }

    .toc-search:focus {
      border-color: var(--accent);
    }

    .toc-heading {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--text-muted);
      margin: 0 0 10px 0;
    }

    .toc-nav {
      display: flex;
      flex-direction: column;
      gap: 2px;
      border-top: 1px solid var(--border);
      padding-top: 10px;
    }

    .toc-link {
      display: block;
      padding: 5px 8px;
      font-size: 12.5px;
      line-height: 1.45;
      color: var(--text-secondary);
      text-decoration: none;
      border-radius: 5px;
      transition: background-color 120ms ease, color 120ms ease;
    }

    .toc-link:hover {
      background-color: var(--surface-subtle);
      color: var(--text);
    }

    .toc-link.active {
      background-color: var(--surface-subtle);
      color: var(--accent);
      font-weight: 600;
    }

    .toc-sub {
      padding-left: 20px;
      font-size: 12px;
      color: var(--text-muted);
    }

    .toc-empty {
      display: none;
      font-size: 12px;
      color: var(--text-muted);
      padding: 8px;
    }

    .side-section {
      margin-bottom: 18px;
    }

    .side-section-configs {
      margin-top: 18px;
      margin-bottom: 0;
    }

    .side-nav {
      display: flex;
      flex-direction: column;
      gap: 2px;
      border-top: 1px solid var(--border);
      padding-top: 8px;
    }

    .side-nav-link {
      display: block;
      padding: 5px 8px;
      font-size: 12.5px;
      line-height: 1.4;
      color: var(--text-secondary);
      text-decoration: none;
      border-radius: 5px;
      transition: background-color 120ms ease, color 120ms ease;
    }

    .side-nav-link:hover {
      background-color: var(--surface-subtle);
      color: var(--text);
    }

    .side-nav-link.active {
      background-color: var(--surface-subtle);
      color: var(--accent);
      font-weight: 600;
    }

    .side-nav-mono {
      font-family: var(--font-mono);
      font-size: 11.5px;
    }

    .file-info {
      margin-top: 20px;
      padding-top: 14px;
      border-top: 1px solid var(--border);
      font-size: 12px;
      color: var(--text-muted);
      line-height: 1.6;
      font-variant-numeric: tabular-nums;
    }

    /* Document surface */
    .article-shell {
      background-color: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 56px 64px;
      box-shadow: var(--shadow-sm);
      min-width: 0;
    }

    .kicker-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      font-size: 12.5px;
      color: var(--text-muted);
      margin-bottom: 18px;
      font-variant-numeric: tabular-nums;
    }

    .article h1 {
      font-family: var(--font-display);
      font-size: clamp(2rem, 3.2vw, 2.75rem);
      font-weight: 700;
      line-height: 1.18;
      letter-spacing: -0.015em;
      color: var(--text);
      margin: 0 0 24px 0;
      text-wrap: balance;
      max-width: 24ch;
    }

    .article h2 {
      font-family: var(--font-display);
      font-size: 1.55rem;
      font-weight: 600;
      line-height: 1.3;
      color: var(--text);
      margin: 44px 0 14px 0;
      padding-top: 8px;
      letter-spacing: -0.01em;
    }

    .article h3 {
      font-family: var(--font-body);
      font-size: 1.05rem;
      font-weight: 600;
      line-height: 1.4;
      color: var(--text);
      margin: 28px 0 10px 0;
    }

    .article h4 {
      font-size: 0.95rem;
      font-weight: 600;
      margin: 20px 0 8px 0;
    }

    .article p {
      color: var(--text-secondary);
      margin: 0 0 14px 0;
      max-width: 78ch;
    }

    .article ul, .article ol {
      color: var(--text-secondary);
      margin: 8px 0 18px 0;
      padding-left: 22px;
      max-width: 78ch;
    }

    .article li {
      margin-bottom: 6px;
    }

    .article li > ul {
      margin: 6px 0 6px 0;
    }

    .article .task-item {
      display: inline-flex;
      align-items: baseline;
      gap: 8px;
    }

    .article .task-item input[type="checkbox"] {
      accent-color: var(--accent);
      transform: translateY(1px);
      flex-shrink: 0;
    }

    .article hr {
      border: 0;
      border-top: 1px solid var(--border);
      margin: 36px 0;
    }

    .article a {
      color: var(--accent);
      text-decoration: underline;
      text-underline-offset: 3px;
      text-decoration-thickness: 1px;
      word-break: break-word;
    }

    .article a:hover {
      color: var(--accent-hover);
    }

    .article strong {
      color: var(--text);
      font-weight: 600;
    }

    .article code {
      font-family: var(--font-mono);
      font-size: 0.85em;
      background-color: var(--inline-code-bg);
      color: var(--inline-code-text);
      padding: 2px 6px;
      border-radius: 4px;
    }

    /* Callout / Blockquote without thick left stripe */
    .article blockquote {
      margin: 24px 0;
      padding: 18px 22px;
      background-color: var(--surface-subtle);
      border: 1px solid var(--border);
      border-radius: 8px;
      max-width: 78ch;
    }

    .article blockquote p {
      margin: 0;
      font-size: 14px;
      line-height: 1.65;
      color: var(--text-secondary);
    }

    .article blockquote p + p {
      margin-top: 8px;
    }

    /* Metadata definition grid */
    .doc-meta-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 14px 24px;
      margin: 20px 0 28px;
      padding: 20px 0;
      border-top: 1px solid var(--border);
      border-bottom: 1px solid var(--border);
    }

    .meta-item dt {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: var(--text-muted);
      margin-bottom: 4px;
    }

    .meta-item dd {
      margin: 0;
      font-size: 13.5px;
      color: var(--text);
      font-weight: 500;
      font-variant-numeric: tabular-nums;
    }

    /* Tables */
    .table-scroll {
      width: 100%;
      overflow-x: auto;
      margin: 20px 0 28px;
      border: 1px solid var(--border);
      border-radius: 8px;
    }

    .article table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13.5px;
      line-height: 1.55;
      font-variant-numeric: tabular-nums;
    }

    .article th {
      background-color: var(--surface-subtle);
      color: var(--text);
      font-weight: 600;
      padding: 11px 14px;
      border-bottom: 1px solid var(--border-strong);
      white-space: nowrap;
      vertical-align: bottom;
    }

    .article td {
      padding: 11px 14px;
      border-bottom: 1px solid var(--border);
      color: var(--text-secondary);
      vertical-align: top;
      min-width: 120px;
    }

    .article tbody tr:last-child td {
      border-bottom: 0;
    }

    .article tbody tr:hover td {
      background-color: color-mix(in srgb, var(--surface-subtle) 45%, transparent);
    }

    /* Code & architecture diagram blocks */
    .code-wrap {
      margin: 20px 0 28px;
      border-radius: 8px;
      overflow: hidden;
      border: 1px solid var(--border-strong);
      background-color: var(--code-bg);
    }

    .code-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 14px;
      background-color: var(--code-bar);
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }

    .code-lang {
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: #94a3b8;
    }

    .copy-btn {
      font-family: var(--font-body);
      font-size: 11.5px;
      font-weight: 500;
      color: #cbd5e1;
      background: transparent;
      border: 1px solid rgba(203, 213, 225, 0.25);
      border-radius: 4px;
      padding: 3px 9px;
      cursor: pointer;
      transition: background-color 140ms ease, color 140ms ease;
    }

    .copy-btn:hover {
      background-color: rgba(255, 255, 255, 0.1);
      color: #ffffff;
    }

    .code-block {
      margin: 0;
      padding: 18px 20px;
      overflow-x: auto;
      background-color: var(--code-bg);
      color: var(--code-text);
      font-family: var(--font-mono);
      font-size: 12.5px;
      line-height: 1.62;
    }

    .code-diagram {
      font-size: 12px;
      line-height: 1.48;
    }

    .article pre code {
      background: transparent;
      color: inherit;
      padding: 0;
      border-radius: 0;
      font-size: inherit;
    }

    .doc-footer {
      margin-top: 48px;
      padding-top: 20px;
      border-top: 1px solid var(--border);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 12px;
      font-size: 12.5px;
      color: var(--text-muted);
    }

    .doc-footer a {
      color: var(--text-secondary);
      text-decoration: none;
    }

    .doc-footer a:hover {
      color: var(--text);
      text-decoration: underline;
    }

    @media (max-width: 1024px) {
      .layout {
        grid-template-columns: 1fr;
        gap: 24px;
        padding: 24px 16px 64px;
      }

      .sidebar {
        position: static;
        max-height: none;
        padding: 16px;
        background-color: var(--surface);
        border: 1px solid var(--border);
        border-radius: 8px;
      }

      .top-nav {
        display: none;
      }

      .article-shell {
        padding: 28px 22px;
      }
    }

    @media print {
      .topbar, .sidebar, .progress-bar, .copy-btn, .doc-footer {
        display: none !important;
      }

      body {
        background: #ffffff;
        color: #000000;
        font-size: 11pt;
      }

      .layout {
        display: block;
        max-width: none;
        padding: 0;
      }

      .article-shell {
        border: 0;
        box-shadow: none;
        padding: 0;
      }

      .table-scroll {
        overflow: visible;
        border: 0;
      }
    }
  </style>
</head>
<body id="top">
  <div class="progress-bar" id="progressBar"></div>

  <header class="topbar">
    <div class="topbar-inner">
      <a href="/docs" class="brand">MinEdge</a>
      <nav class="top-nav" aria-label="Navigasi utama">
        ${topNavLinks}
      </nav>
      <a href="/" class="btn-primary">Konsol Admin</a>
    </div>
  </header>

  <div class="layout">
    <aside class="sidebar" aria-label="Daftar dokumen dan isi">
      <div class="sidebar-tools">
        <button type="button" class="tool-btn" id="themeToggle">Mode Gelap</button>
        <button type="button" class="tool-btn" id="printBtn">Cetak PDF</button>
      </div>
      <div class="side-section">
        <a href="${rawHref}" class="tool-btn" style="display:block;text-align:center;text-decoration:none;" download="${escapeHtml(activeDoc.fileName)}">Unduh Markdown (.md)</a>
      </div>
      <div class="side-section">
        <p class="toc-heading">Dokumen</p>
        <nav class="side-nav" aria-label="Pilih dokumen">
          ${docListItems}
        </nav>
      </div>
      <input type="search" class="toc-search" id="tocSearch" placeholder="Cari bagian dokumen..." aria-label="Cari bagian dokumen" />
      <p class="toc-heading">Daftar Isi</p>
      <nav class="toc-nav" id="tocNav">
        ${tocItems}
      </nav>
      <p class="toc-empty" id="tocEmpty">Tidak ada bagian yang cocok.</p>
      <div class="side-section side-section-configs">
        <p class="toc-heading">Template Konfigurasi</p>
        <nav class="side-nav" aria-label="Template konfigurasi Fase 1">
          ${configListItems}
        </nav>
      </div>
      <div class="side-section side-section-configs">
        <p class="toc-heading">YANG, A/B &amp; Adapter</p>
        <nav class="side-nav" aria-label="Skema YANG, unit A/B, skrip, CI, dan adapter">
          ${extraListItems}
        </nav>
      </div>
      <div class="file-info">
        ${escapeHtml(activeDoc.relPath)}<br />
        ${stats.words.toLocaleString('id-ID')} kata · Estimasi baca ${stats.readMinutes} menit
      </div>
    </aside>

    <main class="article-shell">
      <div class="kicker-row">
        <span>${escapeHtml(activeDoc.kicker)}</span>
        <span aria-hidden="true">·</span>
        <span>MinEdge OS (Linux 7.3 LTS)</span>
        <span aria-hidden="true">·</span>
        <span>Diperbarui ${escapeHtml(stats.updated)}</span>
      </div>
      <article class="article" id="articleContent">
        ${doc.html}
      </article>
      <footer class="doc-footer">
        <span>MinEdge · Pratinjau otomatis dari sumber Markdown lokal via preview.mjs</span>
        <a href="${rawHref}">Lihat Markdown mentah</a>
      </footer>
    </main>
  </div>

  <script>
    (function () {
      const progressBar = document.getElementById('progressBar');
      const themeToggle = document.getElementById('themeToggle');
      const printBtn = document.getElementById('printBtn');
      const tocSearch = document.getElementById('tocSearch');
      const tocLinks = Array.from(document.querySelectorAll('.toc-link'));
      const tocEmpty = document.getElementById('tocEmpty');

      // Theme persistence
      const savedTheme = localStorage.getItem('doc-preview-theme');
      const applyTheme = (mode) => {
        const isDark = mode === 'dark';
        document.documentElement.classList.toggle('dark', isDark);
        themeToggle.textContent = isDark ? 'Mode Terang' : 'Mode Gelap';
      };
      applyTheme(savedTheme === 'dark' ? 'dark' : 'light');

      themeToggle.addEventListener('click', () => {
        const next = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
        localStorage.setItem('doc-preview-theme', next);
        applyTheme(next);
      });

      printBtn.addEventListener('click', () => window.print());

      // TOC filter
      tocSearch.addEventListener('input', () => {
        const q = tocSearch.value.trim().toLowerCase();
        let visible = 0;
        tocLinks.forEach((link) => {
          const match = !q || link.dataset.tocText.includes(q);
          link.style.display = match ? 'block' : 'none';
          if (match) visible += 1;
        });
        tocEmpty.style.display = visible === 0 ? 'block' : 'none';
      });

      // Copy code blocks
      document.querySelectorAll('.copy-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const wrap = btn.closest('.code-wrap');
          const code = wrap && wrap.querySelector('pre code');
          if (!code) return;
          try {
            await navigator.clipboard.writeText(code.textContent);
            const old = btn.textContent;
            btn.textContent = 'Tersalin';
            setTimeout(() => { btn.textContent = old; }, 1400);
          } catch {
            btn.textContent = 'Gagal';
            setTimeout(() => { btn.textContent = 'Salin'; }, 1400);
          }
        });
      });

      // Reading progress & active section highlight
      const headings = Array.from(document.querySelectorAll('.article h2, .article h3'));
      const updateScroll = () => {
        const docEl = document.documentElement;
        const max = docEl.scrollHeight - docEl.clientHeight;
        const pct = max > 0 ? Math.min(100, (window.scrollY / max) * 100) : 0;
        progressBar.style.width = pct.toFixed(1) + '%';

        let currentId = headings[0]?.id || '';
        for (const h of headings) {
          if (h.getBoundingClientRect().top <= 120) {
            currentId = h.id;
          }
        }
        tocLinks.forEach((link) => {
          link.classList.toggle('active', link.getAttribute('href') === '#' + currentId);
        });
      };

      window.addEventListener('scroll', updateScroll, { passive: true });
      updateScroll();
    })();
  </script>
</body>
</html>`;
}

function resolveDocEntry(docIdParam) {
  if (!docIdParam) {
    return DOC_MAP.get('architecture');
  }
  return DOC_MAP.get(docIdParam) || null;
}

function getDocumentData(entry) {
  const fullPath = path.join(__dirname, entry.relPath);
  const md = fs.readFileSync(fullPath, 'utf8');
  const fileStat = fs.statSync(fullPath);
  const words = md.trim().split(/\s+/).filter(Boolean).length;
  const readMinutes = Math.max(1, Math.round(words / 220));
  const updated = new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(fileStat.mtime);

  return {
    raw: md,
    parsed: parseMarkdown(md),
    stats: { words, readMinutes, updated },
  };
}

const authService = new AuthService();
const routerStore = new RouterStore();
const handleApiRequest = createApiHandler({ authService, routerStore });
const PUBLIC_DIR = path.join(__dirname, 'webui/public');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);

  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  try {
    if (url.pathname.startsWith('/api/')) {
      const handled = await handleApiRequest(req, res, url);
      if (handled) return;
    }

    if (url.pathname === '/assets/app.css' || url.pathname === '/assets/app.js') {
      const fileName = url.pathname.slice('/assets/'.length);
      const assetPath = resolveConfinedPath(fileName, PUBLIC_DIR);
      const content = fs.readFileSync(assetPath, 'utf8');
      const contentType = fileName.endsWith('.css')
        ? 'text/css; charset=utf-8'
        : 'application/javascript; charset=utf-8';
      res.writeHead(200, {
        'Content-Type': contentType,
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(content);
      return;
    }

    if (url.pathname === '/config') {
      const cfgName = url.searchParams.get('name');
      const cfgEntry = cfgName ? CONFIG_BY_NAME.get(cfgName) : null;
      if (!cfgEntry) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Template konfigurasi tidak ditemukan.');
        return;
      }
      const rawCfg = fs.readFileSync(path.join(__dirname, cfgEntry.relPath), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `inline; filename="${cfgEntry.name}"`,
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(rawCfg);
      return;
    }

    if (url.pathname === '/raw') {
      const entry = resolveDocEntry(url.searchParams.get('doc'));
      if (!entry) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Dokumen tidak ditemukan.');
        return;
      }
      const raw = fs.readFileSync(path.join(__dirname, entry.relPath), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `inline; filename="${entry.fileName}"`,
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(raw);
      return;
    }

    if (url.pathname === '/' && !url.searchParams.has('doc')) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(renderAdminHtml());
      return;
    }

    if (url.pathname === '/docs' || url.pathname === '/preview' || (url.pathname === '/' && url.searchParams.has('doc'))) {
      const entry = resolveDocEntry(url.searchParams.get('doc'));
      if (!entry) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Dokumen tidak ditemukan.');
        return;
      }
      const { parsed, stats } = getDocumentData(entry);
      const html = buildHtmlPage(parsed, stats, entry);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Halaman tidak ditemukan.');
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`Gagal memproses permintaan: ${err instanceof Error ? err.message : 'Unknown error'}`);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`MinEdge Web Admin UI & Pratinjau Docs aktif di http://localhost:${PORT}`);
});

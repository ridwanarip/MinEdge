// MinEdge OS — Web Admin UI Client Application (Vanilla ESM, Zero InnerHTML XSS)

const NAV_ITEMS = [
  { id: 'overview', label: 'Ringkasan Sistem' },
  { id: 'interfaces', label: 'Antarmuka & VLAN' },
  { id: 'firewall', label: 'Firewall & XDP' },
  { id: 'services', label: 'Layanan & VPN' },
  { id: 'routing', label: 'Routing & HA' },
  { id: 'commit', label: 'Transaksi & Artefak' },
  { id: 'cli', label: 'Terminal CLI' },
];

const ROLES = [
  { value: 'super-admin', label: 'super-admin (Akses Penuh)' },
  { value: 'net-ops', label: 'net-ops (Jaringan & Firewall)' },
  { value: 'isp-ops', label: 'isp-ops (PPPoE / RADIUS)' },
  { value: 'sec-auditor', label: 'sec-auditor (Baca Saja)' },
  { value: 'telemetry-ro', label: 'telemetry-ro (Telemetri Saja)' },
];

// Auth token strictly in JS memory (never localStorage or sessionStorage)
const state = {
  authStatus: { setupRequired: false, envConfigured: false, minPasscodeLength: 8 },
  authLoaded: false,
  token: null,
  user: null,
  activeTab: 'overview',
  snapshot: null,
  selectedArtifactFile: null,
  commitNote: 'Perubahan melalui Web Admin UI',
  commitConfirmSec: '0',
  loading: false,
  notice: null,
  roleSwitcherOpen: false,
  cliHistory: [
    { kind: 'info', text: 'MinEdge Interactive CLI siap. Ketik "help" atau pilih pintasan di atas.' },
  ],
  cliCmdStack: [],
  cliCmdIndex: -1,
  theme: 'light',
};

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val === undefined || val === null || val === false) continue;
    if (key === 'className') {
      node.className = val;
    } else if (key === 'textContent') {
      node.textContent = val;
    } else if (key.startsWith('on') && typeof val === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (key === 'checked' || key === 'disabled' || key === 'selected') {
      node[key] = Boolean(val);
    } else if (key === 'value') {
      node.value = val;
    } else {
      node.setAttribute(key, String(val));
    }
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

function setNotice(kind, text) {
  state.notice = text ? { kind, text } : null;
}

async function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.token) {
    headers.set('Authorization', `Bearer ${state.token}`);
  }
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({ error: 'Respons server tidak valid.' }));
  if (!res.ok) {
    if (res.status === 401 && state.token) {
      state.token = null;
      state.user = null;
      state.snapshot = null;
    }
    throw new Error(data.error || `Permintaan gagal (${res.status})`);
  }
  return data;
}

async function refreshSnapshot() {
  state.snapshot = await apiFetch('/api/router/state');
  const files = state.snapshot?.candidateValidation?.artifactsByFile ?? [];
  if (files.length > 0 && !files.some((f) => f.file === state.selectedArtifactFile)) {
    state.selectedArtifactFile = files[0].file;
  }
}

async function saveCandidatePatch(mutatorFn, okMsg) {
  const draft = structuredClone(state.snapshot.candidate);
  mutatorFn(draft);
  state.snapshot = await apiFetch('/api/router/candidate', {
    method: 'PUT',
    body: JSON.stringify({ config: draft }),
  });
  setNotice('ok', okMsg);
  render();
}

function applyTheme(mode) {
  state.theme = mode === 'dark' ? 'dark' : 'light';
  document.documentElement.classList.toggle('dark', state.theme === 'dark');
  try {
    localStorage.setItem('doc-preview-theme', state.theme);
  } catch {
    // ignore storage errors
  }
}

function renderAuthView(root) {
  const setupMode = state.authStatus.setupRequired;
  let passcodeVal = '';
  let confirmVal = '';
  let usernameVal = 'admin';
  let roleVal = 'super-admin';

  const onSubmit = async (e) => {
    e.preventDefault();
    setNotice(null);
    try {
      if (setupMode) {
        if (passcodeVal.length < state.authStatus.minPasscodeLength) {
          throw new Error(`Kata sandi admin minimal ${state.authStatus.minPasscodeLength} karakter.`);
        }
        if (passcodeVal !== confirmVal) {
          throw new Error('Konfirmasi kata sandi tidak cocok.');
        }
        await apiFetch('/api/auth/bootstrap', {
          method: 'POST',
          body: JSON.stringify({ passcode: passcodeVal }),
        });
        const loginRes = await apiFetch('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ username: 'admin', role: 'super-admin', passcode: passcodeVal }),
        });
        state.token = loginRes.token;
        state.user = loginRes.user;
        state.authStatus.setupRequired = false;
        await refreshSnapshot();
        setNotice('ok', 'Kata sandi admin pertama diaktifkan dan sesi Konsol MinEdge dibuka.');
        render();
        return;
      }

      const loginRes = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: usernameVal, role: roleVal, passcode: passcodeVal }),
      });
      state.token = loginRes.token;
      state.user = loginRes.user;
      await refreshSnapshot();
      setNotice('ok', `Masuk sebagai ${loginRes.user.username} (${loginRes.user.role}).`);
      render();
    } catch (err) {
      setNotice('err', err.message);
      render();
    }
  };

  const fields = [];
  if (setupMode) {
    fields.push(
      el('div', { className: 'field' }, [
        el('label', { for: 'setupPasscode', textContent: 'Buat Kata Sandi Admin Pertama (min. 8 karakter)' }),
        el('input', {
          id: 'setupPasscode',
          type: 'password',
          required: true,
          autocomplete: 'new-password',
          placeholder: 'Masukkan kata sandi operator',
          onInput: (e) => { passcodeVal = e.target.value; },
        }),
      ]),
      el('div', { className: 'field', style: 'margin-top: 12px;' }, [
        el('label', { for: 'setupConfirm', textContent: 'Ulangi Kata Sandi Admin' }),
        el('input', {
          id: 'setupConfirm',
          type: 'password',
          required: true,
          autocomplete: 'new-password',
          placeholder: 'Ketik ulang kata sandi',
          onInput: (e) => { confirmVal = e.target.value; },
        }),
      ])
    );
  } else {
    fields.push(
      el('div', { className: 'field' }, [
        el('label', { for: 'loginUsername', textContent: 'Nama Operator' }),
        el('input', {
          id: 'loginUsername',
          type: 'text',
          value: usernameVal,
          required: true,
          onInput: (e) => { usernameVal = e.target.value; },
        }),
      ]),
      el('div', { className: 'field', style: 'margin-top: 12px;' }, [
        el('label', { for: 'loginRole', textContent: 'Peran RBAC Sesi' }),
        el(
          'select',
          {
            id: 'loginRole',
            value: roleVal,
            onChange: (e) => { roleVal = e.target.value; },
          },
          ROLES.map((r) => el('option', { value: r.value, textContent: r.label, selected: r.value === roleVal }))
        ),
      ]),
      el('div', { className: 'field', style: 'margin-top: 12px;' }, [
        el('label', { for: 'loginPasscode', textContent: 'Kata Sandi Operator' }),
        el('input', {
          id: 'loginPasscode',
          type: 'password',
          required: true,
          autocomplete: 'current-password',
          placeholder: 'Masukkan kata sandi',
          onInput: (e) => { passcodeVal = e.target.value; },
        }),
      ])
    );
  }

  const noticeEl = state.notice
    ? el('div', { className: `banner banner-${state.notice.kind}`, role: 'alert' }, state.notice.text)
    : null;

  root.appendChild(
    el('div', { className: 'auth-shell' }, [
      el('main', { className: 'auth-card' }, [
        el('p', { className: 'auth-kicker', textContent: 'MinEdge OS · Linux 7.3 LTS' }),
        el('h1', {
          className: 'auth-title',
          textContent: setupMode ? 'Aktivasi Konsol Admin MinEdge' : 'Masuk ke Konsol Admin MinEdge',
        }),
        el('p', {
          className: 'auth-desc',
          textContent: setupMode
            ? 'Tetapkan kata sandi administrator pertama pada server sebelum mengelola antarmuka, firewall, dan transaksi commit router.'
            : 'Autentikasi sesi operator berbasis peran RBAC (YANG minedge-system) dengan token sesi tersimpan di memori.',
        }),
        noticeEl,
        el('form', { onSubmit }, [
          ...fields,
          el('div', { style: 'margin-top: 18px;' }, [
            el('button', {
              type: 'submit',
              className: 'btn btn-primary',
              style: 'width: 100%;',
              textContent: setupMode ? 'Aktifkan Admin & Masuk' : 'Masuk Konsol',
            }),
          ]),
        ]),
        el('div', { className: 'auth-footer-links' }, [
          el('a', { href: '/docs', textContent: 'Buka Dokumentasi Arsitektur' }),
          el('button', {
            type: 'button',
            className: 'btn btn-sm',
            textContent: state.theme === 'dark' ? 'Mode Terang' : 'Mode Gelap',
            onClick: () => {
              applyTheme(state.theme === 'dark' ? 'light' : 'dark');
              render();
            },
          }),
        ]),
      ]),
    ])
  );
}

function renderTopbar(snap) {
  const activeNav = NAV_ITEMS.find((n) => n.id === state.activeTab) || NAV_ITEMS[0];
  const canWrite = !['sec-auditor', 'telemetry-ro'].includes(state.user?.role);

  const primaryCta = snap.hasPendingConfirm
    ? el('button', {
        type: 'button',
        className: 'btn btn-primary topbar-cta',
        disabled: !canWrite,
        textContent: 'Konfirmasi Commit',
        onClick: async () => {
          try {
            const res = await apiFetch('/api/router/confirm', { method: 'POST', body: '{}' });
            state.snapshot = res.snapshot;
            setNotice('ok', `Transaksi dikonfirmasi permanen pada revisi #${res.confirm.revision}.`);
          } catch (err) {
            setNotice('err', err.message);
          }
          render();
        },
      })
    : el('button', {
        type: 'button',
        className: 'btn btn-primary topbar-cta',
        disabled: !canWrite,
        textContent: snap.hasChanges ? 'Commit Perubahan' : 'Validasi & Commit',
        onClick: () => {
          state.activeTab = 'commit';
          render();
        },
      });

  return el('header', { className: 'topbar' }, [
    el('div', { className: 'topbar-inner' }, [
      el('a', {
        href: '#overview',
        className: 'topbar-breadcrumb',
        textContent: `MinEdge OS / ${activeNav.label}`,
        onClick: (e) => {
          e.preventDefault();
          state.activeTab = 'overview';
          render();
        },
      }),
      el('nav', { className: 'topbar-nav', 'aria-label': 'Tautan cepat sistem' }, [
        el('a', {
          href: '#overview',
          className: 'topbar-link active',
          textContent: 'Konsol',
          onClick: (e) => {
            e.preventDefault();
            state.activeTab = 'overview';
            render();
          },
        }),
        el('a', { href: '/docs', className: 'topbar-link', textContent: 'Dokumen' }),
        el('a', { href: '/docs?doc=yang', className: 'topbar-link', textContent: 'Skema YANG' }),
        el('a', { href: '/docs?doc=runbook', className: 'topbar-link', textContent: 'Runbook Lab' }),
      ]),
      primaryCta,
    ]),
  ]);
}

function renderSidebar(snap) {
  let switchRoleTarget = state.user.role;
  let switchPasscode = '';

  const roleBox = state.roleSwitcherOpen
    ? el('form', {
        className: 'role-panel',
        onSubmit: async (e) => {
          e.preventDefault();
          try {
            const res = await apiFetch('/api/auth/switch-role', {
              method: 'POST',
              body: JSON.stringify({ role: switchRoleTarget, passcode: switchPasscode }),
            });
            state.token = res.token;
            state.user = res.user;
            state.roleSwitcherOpen = false;
            setNotice('ok', `Peran sesi dialihkan ke ${res.user.role}.`);
          } catch (err) {
            setNotice('err', err.message);
          }
          render();
        },
      }, [
        el('div', { className: 'field' }, [
          el('label', { for: 'switchRoleSel', textContent: 'Pilih Peran RBAC' }),
          el(
            'select',
            {
              id: 'switchRoleSel',
              value: switchRoleTarget,
              onChange: (e) => { switchRoleTarget = e.target.value; },
            },
            ROLES.map((r) => el('option', { value: r.value, textContent: r.label, selected: r.value === switchRoleTarget }))
          ),
        ]),
        el('div', { className: 'field' }, [
          el('label', { for: 'switchRolePass', textContent: 'Kata Sandi (wajib saat naik hak akses)' }),
          el('input', {
            id: 'switchRolePass',
            type: 'password',
            placeholder: 'Opsional saat turun hak akses',
            onInput: (e) => { switchPasscode = e.target.value; },
          }),
        ]),
        el('button', { type: 'submit', className: 'btn btn-primary btn-sm', textContent: 'Terapkan Peran' }),
      ])
    : null;

  return el('aside', { className: 'sidebar', 'aria-label': 'Menu modul router' }, [
    el('div', {}, [
      el('p', { className: 'sidebar-group-title', textContent: 'Manajemen Router' }),
      el(
        'nav',
        { className: 'nav-list', 'aria-label': 'Navigasi modul konsol' },
        NAV_ITEMS.map((item) => {
          let count = '';
          if (item.id === 'interfaces') count = String((snap.candidate.interfaces ?? []).length);
          if (item.id === 'firewall') count = String((snap.candidate['minedge-firewall:firewall']?.['zone-policy'] ?? []).length);
          if (item.id === 'commit' && snap.diff.length > 0) count = `${snap.diff.length}*`;
          return el('button', {
            type: 'button',
            className: `nav-btn ${state.activeTab === item.id ? 'active' : ''}`,
            onClick: () => {
              state.activeTab = item.id;
              render();
            },
          }, [
            el('span', { textContent: item.label }),
            count ? el('span', { className: 'nav-count', textContent: count }) : null,
          ]);
        })
      ),
    ]),
    el('div', { className: 'sidebar-footer' }, [
      el('div', { className: 'session-meta' }, [
        el('div', { textContent: `Operator: ${state.user.username}` }),
        el('div', { className: 'session-meta-sub mono', textContent: `Peran: ${state.user.role} · Rev #${snap.revision}` }),
      ]),
      el('button', {
        type: 'button',
        className: 'btn btn-sm',
        textContent: state.roleSwitcherOpen ? 'Tutup Pengalih Peran' : 'Ganti Peran RBAC',
        onClick: () => {
          state.roleSwitcherOpen = !state.roleSwitcherOpen;
          render();
        },
      }),
      roleBox,
      el('div', { className: 'sidebar-actions' }, [
        el('button', {
          type: 'button',
          className: 'btn btn-sm',
          textContent: state.theme === 'dark' ? 'Terang' : 'Gelap',
          onClick: () => {
            applyTheme(state.theme === 'dark' ? 'light' : 'dark');
            render();
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-sm btn-danger',
          textContent: 'Keluar',
          onClick: () => {
            state.token = null;
            state.user = null;
            state.snapshot = null;
            setNotice('ok', 'Sesi operator diakhiri.');
            render();
          },
        }),
      ]),
    ]),
  ]);
}

function renderOverview(snap) {
  const cfg = snap.candidate;
  const sys = cfg['minedge-system:system'] ?? {};
  const fw = cfg['minedge-firewall:firewall'] ?? {};
  const xdp = cfg['minedge-xdp:xdp'] ?? {};
  const svc = cfg['minedge-services:services'] ?? {};
  const adapters = snap.candidateValidation.adapters ?? [];

  return el('div', {}, [
    el('div', { className: 'kpi-grid' }, [
      el('div', { className: 'kpi-box' }, [
        el('p', { className: 'kpi-label', textContent: 'Identitas Perangkat' }),
        el('p', { className: 'kpi-value mono', textContent: sys.hostname ?? 'minedge' }),
        el('p', { className: 'kpi-detail', textContent: `${sys.timezone ?? 'UTC'} · Revisi #${snap.revision}` }),
      ]),
      el('div', { className: 'kpi-box' }, [
        el('p', { className: 'kpi-label', textContent: 'Antarmuka & Zona' }),
        el('p', { className: 'kpi-value', textContent: String((cfg.interfaces ?? []).length) }),
        el('p', { className: 'kpi-detail', textContent: `${(fw.zone ?? []).length} zona · ${(fw['zone-policy'] ?? []).length} aturan` }),
      ]),
      el('div', { className: 'kpi-box' }, [
        el('p', { className: 'kpi-label', textContent: 'Pertahanan XDP' }),
        el('p', { className: 'kpi-value', textContent: String((xdp['blocklist-prefix'] ?? []).length) }),
        el('p', { className: 'kpi-detail', textContent: `SYN ${xdp['ddos-ratelimit']?.['syn-pps-limit'] ?? 0} pps · ${xdp.enabled ? 'Aktif' : 'Nonaktif'}` }),
      ]),
      el('div', { className: 'kpi-box' }, [
        el('p', { className: 'kpi-label', textContent: 'Layanan & Adapter' }),
        el('p', { className: 'kpi-value', textContent: `${adapters.length}/6` }),
        el('p', { className: 'kpi-detail', textContent: `DHCP ${(svc.dhcpv4?.subnet ?? []).length} subnet · ${snap.candidateValidation.artifactsByFile?.length ?? 0} file` }),
      ]),
    ]),

    el('section', { className: 'panel' }, [
      el('div', { className: 'panel-head' }, [
        el('div', {}, [
          el('h2', { className: 'panel-title', textContent: 'Pipeline 6 Adapter Transaksi sysrepo' }),
          el('p', { className: 'panel-desc', textContent: 'Urutan kompilasi deterministik prioritas 10 ke 60 sebelum penerapan ke sistem.' }),
        ]),
        el('button', {
          type: 'button',
          className: 'btn btn-sm',
          textContent: 'Inspeksi Artefak',
          onClick: () => {
            state.activeTab = 'commit';
            render();
          },
        }),
      ]),
      el('div', { className: 'table-wrap' }, [
        el('table', {}, [
          el('thead', {}, [
            el('tr', {}, [
              el('th', { textContent: 'Prioritas' }),
              el('th', { textContent: 'Adapter' }),
              el('th', { textContent: 'File Dihasilkan' }),
              el('th', { className: 'num-col', textContent: 'Total Ukuran' }),
              el('th', { textContent: 'Status Validasi' }),
            ]),
          ]),
          el(
            'tbody',
            {},
            snap.adapterOrder.map((ord) => {
              const found = adapters.find((a) => a.id === ord.id);
              const totalBytes = found ? found.files.reduce((sum, f) => sum + f.bytes, 0) : 0;
              return el('tr', {}, [
                el('td', { className: 'mono nowrap', textContent: String(ord.priority) }),
                el('td', { className: 'mono nowrap', textContent: ord.id }),
                el('td', {
                  className: 'mono',
                  textContent: found ? found.files.map((f) => f.file).join(', ') : '(tidak ada perubahan modul)',
                }),
                el('td', { className: 'num-col mono nowrap', textContent: `${totalBytes} B` }),
                el('td', {
                  className: `${snap.candidateValidation.ok ? 'status-ok' : 'status-err'} nowrap`,
                  textContent: snap.candidateValidation.ok ? 'Siap Terapkan' : 'Periksa Error',
                }),
              ]);
            })
          ),
        ]),
      ]),
    ]),
  ]);
}

function renderInterfaces(snap) {
  const list = Array.isArray(snap.candidate.interfaces) ? snap.candidate.interfaces : [];
  let nameVal = '';
  let kindVal = 'vlan';
  let cidrVal = '192.168.20.1/24';
  let parentVal = 'lan0';
  let vlanIdVal = '20';
  let mtuVal = '1500';
  let dhcpVal = false;

  const onAdd = async (e) => {
    e.preventDefault();
    try {
      const cleanName = nameVal.trim();
      if (!cleanName) throw new Error('Nama antarmuka wajib diisi.');
      await saveCandidatePatch((draft) => {
        draft.interfaces = Array.isArray(draft.interfaces) ? draft.interfaces : [];
        if (draft.interfaces.some((i) => i.name === cleanName)) {
          throw new Error(`Antarmuka '${cleanName}' sudah terdaftar.`);
        }
        const entry = {
          name: cleanName,
          kind: kindVal,
          mtu: Number(mtuVal) || 1500,
        };
        if (cidrVal.trim()) entry.addresses = [cidrVal.trim()];
        if (dhcpVal) entry.dhcp = true;
        if (kindVal === 'vlan') {
          entry.parent = parentVal.trim();
          entry.vlanId = Number(vlanIdVal);
        }
        draft.interfaces.push(entry);
      }, `Antarmuka '${cleanName}' ditambahkan ke candidate (validasi minedge-netd siap dijalankan).`);
    } catch (err) {
      setNotice('err', err.message);
      render();
    }
  };

  return el('div', {}, [
    el('section', { className: 'panel' }, [
      el('div', { className: 'panel-head' }, [
        el('div', {}, [
          el('h2', { className: 'panel-title', textContent: 'Daftar Antarmuka Jaringan' }),
          el('p', { className: 'panel-desc', textContent: 'Dikompilasi oleh minedge-netd menjadi unit .netdev dan .network untuk systemd-networkd.' }),
        ]),
      ]),
      el('div', { className: 'table-wrap' }, [
        el('table', {}, [
          el('thead', {}, [
            el('tr', {}, [
              el('th', { textContent: 'Nama' }),
              el('th', { textContent: 'Jenis' }),
              el('th', { textContent: 'Alamat IP / DHCP' }),
              el('th', { textContent: 'Parent / VLAN' }),
              el('th', { className: 'num-col', textContent: 'MTU' }),
              el('th', { className: 'num-col', textContent: 'Aksi' }),
            ]),
          ]),
          el(
            'tbody',
            {},
            list.length === 0
              ? [el('tr', {}, [el('td', { colSpan: 6, className: 'empty-cell', textContent: 'Belum ada antarmuka jaringan di candidate.' })])]
              : list.map((ifc) =>
                  el('tr', {}, [
                    el('td', { className: 'mono', textContent: ifc.name }),
                    el('td', { textContent: ifc.kind ?? 'physical' }),
                    el('td', {
                      className: 'mono',
                      textContent: (ifc.addresses ?? []).join(', ') || (ifc.dhcp ? 'DHCP' : '-'),
                    }),
                    el('td', {
                      className: 'mono',
                      textContent: ifc.kind === 'vlan' ? `${ifc.parent} (ID ${ifc.vlanId})` : '-',
                    }),
                    el('td', { className: 'num-col mono', textContent: String(ifc.mtu ?? 1500) }),
                    el('td', { className: 'num-col' }, [
                      el('button', {
                        type: 'button',
                        className: 'btn btn-sm btn-danger',
                        textContent: `Hapus ${ifc.name}`,
                        onClick: async () => {
                          try {
                            await saveCandidatePatch((draft) => {
                              draft.interfaces = (draft.interfaces ?? []).filter((x) => x.name !== ifc.name);
                            }, `Antarmuka '${ifc.name}' dihapus dari candidate.`);
                          } catch (err) {
                            setNotice('err', err.message);
                            render();
                          }
                        },
                      }),
                    ]),
                  ])
                )
          ),
        ]),
      ]),
    ]),

    el('section', { className: 'panel' }, [
      el('div', { className: 'panel-head' }, [
        el('div', {}, [
          el('h2', { className: 'panel-title', textContent: 'Tambah Antarmuka / VLAN Baru' }),
          el('p', { className: 'panel-desc', textContent: 'Perubahan masuk ke datastore candidate sebelum divalidasi dan di-commit.' }),
        ]),
      ]),
      el('form', { onSubmit: onAdd }, [
        el('div', { className: 'form-grid' }, [
          el('div', { className: 'field' }, [
            el('label', { for: 'ifcName', textContent: 'Nama Antarmuka' }),
            el('input', {
              id: 'ifcName',
              type: 'text',
              required: true,
              placeholder: 'vlan20',
              onInput: (e) => { nameVal = e.target.value; },
            }),
          ]),
          el('div', { className: 'field' }, [
            el('label', { for: 'ifcKind', textContent: 'Jenis' }),
            el('select', { id: 'ifcKind', value: kindVal, onChange: (e) => { kindVal = e.target.value; } }, [
              el('option', { value: 'physical', textContent: 'physical' }),
              el('option', { value: 'vlan', textContent: 'vlan (802.1Q)', selected: true }),
            ]),
          ]),
          el('div', { className: 'field' }, [
            el('label', { for: 'ifcCidr', textContent: 'Alamat IP CIDR' }),
            el('input', {
              id: 'ifcCidr',
              type: 'text',
              value: cidrVal,
              onInput: (e) => { cidrVal = e.target.value; },
            }),
          ]),
          el('div', { className: 'field' }, [
            el('label', { for: 'ifcParent', textContent: 'Parent (untuk VLAN)' }),
            el('input', {
              id: 'ifcParent',
              type: 'text',
              value: parentVal,
              onInput: (e) => { parentVal = e.target.value; },
            }),
          ]),
          el('div', { className: 'field' }, [
            el('label', { for: 'ifcVlan', textContent: 'VLAN ID (1..4094)' }),
            el('input', {
              id: 'ifcVlan',
              type: 'number',
              value: vlanIdVal,
              min: 1,
              max: 4094,
              onInput: (e) => { vlanIdVal = e.target.value; },
            }),
          ]),
          el('div', { className: 'field' }, [
            el('label', { for: 'ifcMtu', textContent: 'MTU' }),
            el('input', {
              id: 'ifcMtu',
              type: 'number',
              value: mtuVal,
              min: 576,
              max: 9216,
              onInput: (e) => { mtuVal = e.target.value; },
            }),
          ]),
        ]),
        el('div', { className: 'check-row', style: 'margin-top: 14px;' }, [
          el('label', { className: 'check-label' }, [
            el('input', { type: 'checkbox', checked: dhcpVal, onChange: (e) => { dhcpVal = e.target.checked; } }),
            el('span', { textContent: 'Aktifkan klien DHCP pada antarmuka ini' }),
          ]),
        ]),
        el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Tambah ke Candidate' }),
      ]),
    ]),
  ]);
}

function renderFirewall(snap) {
  const fw = snap.candidate['minedge-firewall:firewall'] ?? {};
  const xdp = snap.candidate['minedge-xdp:xdp'] ?? {};
  const policies = Array.isArray(fw['zone-policy']) ? fw['zone-policy'] : [];
  const blocklist = Array.isArray(xdp['blocklist-prefix']) ? xdp['blocklist-prefix'] : [];
  const zones = (fw.zone ?? []).map((z) => z.name);

  let fwEnabled = fw.enabled !== false;
  let natMasq = Boolean(fw.nat?.['masquerade-ipv4']);
  let mssClamp = Boolean(fw.nat?.['mss-clamping']);
  let flowEnabled = Boolean(fw.flowtable?.enabled);
  let sshBrute = Boolean(fw['ssh-bruteforce']?.enabled);
  let v6Policy = fw['default-ipv6-inbound-policy'] ?? 'drop';
  let synPps = String(xdp['ddos-ratelimit']?.['syn-pps-limit'] ?? 50000);
  let udpPps = String(xdp['ddos-ratelimit']?.['udp-pps-limit'] ?? 100000);

  let newRuleName = '';
  let newFrom = zones[0] ?? 'dmz';
  let newTo = zones[1] ?? 'wan';
  let newAction = 'accept';
  let newBlockCidr = '';

  return el('div', {}, [
    el('section', { className: 'panel' }, [
      el('div', { className: 'panel-head' }, [
        el('div', {}, [
          el('h2', { className: 'panel-title', textContent: 'Kebijakan Firewall & Batas DDoS XDP' }),
          el('p', { className: 'panel-desc', textContent: 'Dikompilasi oleh minedge-fwd menjadi tabel nftables (minedge.nft) dan rencana map eBPF XDP.' }),
        ]),
      ]),
      el('form', {
        onSubmit: async (e) => {
          e.preventDefault();
          try {
            await saveCandidatePatch((draft) => {
              draft['minedge-firewall:firewall'] = draft['minedge-firewall:firewall'] ?? {};
              const f = draft['minedge-firewall:firewall'];
              f.enabled = fwEnabled;
              f['default-ipv6-inbound-policy'] = v6Policy;
              f.nat = { ...(f.nat ?? {}), 'masquerade-ipv4': natMasq, 'mss-clamping': mssClamp };
              f.flowtable = { ...(f.flowtable ?? {}), enabled: flowEnabled };
              f['ssh-bruteforce'] = { ...(f['ssh-bruteforce'] ?? {}), enabled: sshBrute };
              draft['minedge-xdp:xdp'] = draft['minedge-xdp:xdp'] ?? { enabled: true, interface: ['wan0'] };
              draft['minedge-xdp:xdp']['ddos-ratelimit'] = {
                'syn-pps-limit': Number(synPps),
                'udp-pps-limit': Number(udpPps),
              };
            }, 'Pengaturan firewall dan rate-limit XDP diperbarui di candidate.');
          } catch (err) {
            setNotice('err', err.message);
            render();
          }
        },
      }, [
        el('div', { className: 'check-row' }, [
          el('label', { className: 'check-label' }, [
            el('input', { type: 'checkbox', checked: fwEnabled, onChange: (e) => { fwEnabled = e.target.checked; } }),
            el('span', { textContent: 'Firewall Aktif' }),
          ]),
          el('label', { className: 'check-label' }, [
            el('input', { type: 'checkbox', checked: natMasq, onChange: (e) => { natMasq = e.target.checked; } }),
            el('span', { textContent: 'NAT IPv4 Masquerade' }),
          ]),
          el('label', { className: 'check-label' }, [
            el('input', { type: 'checkbox', checked: mssClamp, onChange: (e) => { mssClamp = e.target.checked; } }),
            el('span', { textContent: 'TCP MSS Clamping' }),
          ]),
          el('label', { className: 'check-label' }, [
            el('input', { type: 'checkbox', checked: flowEnabled, onChange: (e) => { flowEnabled = e.target.checked; } }),
            el('span', { textContent: 'Fastpath Flowtable' }),
          ]),
          el('label', { className: 'check-label' }, [
            el('input', { type: 'checkbox', checked: sshBrute, onChange: (e) => { sshBrute = e.target.checked; } }),
            el('span', { textContent: 'Proteksi SSH Brute-Force' }),
          ]),
        ]),
        el('div', { className: 'form-grid' }, [
          el('div', { className: 'field' }, [
            el('label', { for: 'v6PolicySel', textContent: 'Kebijakan Inbound IPv6 Default' }),
            el('select', { id: 'v6PolicySel', value: v6Policy, onChange: (e) => { v6Policy = e.target.value; } }, [
              el('option', { value: 'drop', textContent: 'drop', selected: v6Policy === 'drop' }),
              el('option', { value: 'reject', textContent: 'reject (ICMPv6 admin-prohibited)', selected: v6Policy === 'reject' }),
            ]),
          ]),
          el('div', { className: 'field' }, [
            el('label', { for: 'xdpSyn', textContent: 'XDP SYN Rate Limit (pps)' }),
            el('input', { id: 'xdpSyn', type: 'number', value: synPps, min: 1, onInput: (e) => { synPps = e.target.value; } }),
          ]),
          el('div', { className: 'field' }, [
            el('label', { for: 'xdpUdp', textContent: 'XDP UDP Rate Limit (pps)' }),
            el('input', { id: 'xdpUdp', type: 'number', value: udpPps, min: 1, onInput: (e) => { udpPps = e.target.value; } }),
          ]),
          el('div', {}, [
            el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Simpan Kebijakan ke Candidate' }),
          ]),
        ]),
      ]),
    ]),

    el('div', { className: 'split-2' }, [
      el('section', { className: 'panel' }, [
        el('div', { className: 'panel-head' }, [
          el('h2', { className: 'panel-title', textContent: 'Aturan Zone-Policy' }),
        ]),
        el('div', { className: 'table-wrap', style: 'margin-bottom: 16px;' }, [
          el('table', {}, [
            el('thead', {}, [
              el('tr', {}, [
                el('th', { textContent: 'Nama' }),
                el('th', { textContent: 'Pasangan Zona' }),
                el('th', { textContent: 'Aksi' }),
                el('th', { className: 'num-col', textContent: 'Hapus' }),
              ]),
            ]),
            el(
              'tbody',
              {},
              policies.map((r) =>
                el('tr', {}, [
                  el('td', { className: 'mono', textContent: r.name }),
                  el('td', { className: 'mono', textContent: `${r['from-zone']} -> ${r['to-zone']}` }),
                  el('td', { className: r.action === 'accept' ? 'status-ok' : 'status-err', textContent: r.action }),
                  el('td', { className: 'num-col' }, [
                    el('button', {
                      type: 'button',
                      className: 'btn btn-sm btn-danger',
                      textContent: `Hapus ${r.name}`,
                      onClick: async () => {
                        try {
                          await saveCandidatePatch((draft) => {
                            const list = draft['minedge-firewall:firewall']?.['zone-policy'] ?? [];
                            draft['minedge-firewall:firewall']['zone-policy'] = list.filter((x) => x.name !== r.name);
                          }, `Aturan '${r.name}' dihapus dari candidate.`);
                        } catch (err) {
                          setNotice('err', err.message);
                          render();
                        }
                      },
                    }),
                  ]),
                ])
              )
            ),
          ]),
        ]),
        el('form', {
          className: 'form-grid',
          onSubmit: async (e) => {
            e.preventDefault();
            try {
              const nm = newRuleName.trim();
              if (!nm) throw new Error('Nama aturan wajib diisi.');
              await saveCandidatePatch((draft) => {
                draft['minedge-firewall:firewall']['zone-policy'] = draft['minedge-firewall:firewall']['zone-policy'] ?? [];
                draft['minedge-firewall:firewall']['zone-policy'].push({
                  name: nm,
                  'from-zone': newFrom,
                  'to-zone': newTo,
                  action: newAction,
                  log: newAction === 'drop',
                });
              }, `Aturan '${nm}' ditambahkan ke candidate.`);
            } catch (err) {
              setNotice('err', err.message);
              render();
            }
          },
        }, [
          el('div', { className: 'field' }, [
            el('label', { for: 'ruleNameInput', textContent: 'Nama Aturan' }),
            el('input', { id: 'ruleNameInput', type: 'text', placeholder: 'dmz-to-iot-drop', onInput: (e) => { newRuleName = e.target.value; } }),
          ]),
          el('div', { className: 'field' }, [
            el('label', { for: 'ruleFromSel', textContent: 'Dari Zona' }),
            el('input', { id: 'ruleFromSel', type: 'text', value: newFrom, onInput: (e) => { newFrom = e.target.value; } }),
          ]),
          el('div', { className: 'field' }, [
            el('label', { for: 'ruleToSel', textContent: 'Ke Zona' }),
            el('input', { id: 'ruleToSel', type: 'text', value: newTo, onInput: (e) => { newTo = e.target.value; } }),
          ]),
          el('div', { className: 'field' }, [
            el('label', { for: 'ruleActionSel', textContent: 'Verdict' }),
            el('select', { id: 'ruleActionSel', value: newAction, onChange: (e) => { newAction = e.target.value; } }, [
              el('option', { value: 'accept', textContent: 'accept' }),
              el('option', { value: 'drop', textContent: 'drop' }),
            ]),
          ]),
          el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Tambah Aturan' }),
        ]),
      ]),

      el('section', { className: 'panel' }, [
        el('div', { className: 'panel-head' }, [
          el('h2', { className: 'panel-title', textContent: 'Daftar Blokir Stateless XDP (CIDR)' }),
        ]),
        el('div', { className: 'table-wrap', style: 'margin-bottom: 16px;' }, [
          el('table', {}, [
            el('thead', {}, [
              el('tr', {}, [
                el('th', { textContent: 'Prefix IPv4 / IPv6' }),
                el('th', { className: 'num-col', textContent: 'Hapus' }),
              ]),
            ]),
            el(
              'tbody',
              {},
              blocklist.length === 0
                ? [el('tr', {}, [el('td', { colSpan: 2, className: 'empty-cell', textContent: 'Blocklist XDP kosong.' })])]
                : blocklist.map((cidr) =>
                    el('tr', {}, [
                      el('td', { className: 'mono', textContent: cidr }),
                      el('td', { className: 'num-col' }, [
                        el('button', {
                          type: 'button',
                          className: 'btn btn-sm btn-danger',
                          textContent: `Hapus ${cidr}`,
                          onClick: async () => {
                            try {
                              await saveCandidatePatch((draft) => {
                                draft['minedge-xdp:xdp']['blocklist-prefix'] = (draft['minedge-xdp:xdp']['blocklist-prefix'] ?? []).filter((c) => c !== cidr);
                              }, `Prefix '${cidr}' dihapus dari XDP blocklist.`);
                            } catch (err) {
                              setNotice('err', err.message);
                              render();
                            }
                          },
                        }),
                      ]),
                    ])
                  )
            ),
          ]),
        ]),
        el('form', {
          className: 'form-grid',
          onSubmit: async (e) => {
            e.preventDefault();
            try {
              const c = newBlockCidr.trim();
              if (!c) throw new Error('Prefix CIDR wajib diisi.');
              await saveCandidatePatch((draft) => {
                draft['minedge-xdp:xdp'] = draft['minedge-xdp:xdp'] ?? { enabled: true, interface: ['wan0'], 'blocklist-prefix': [] };
                const set = new Set(draft['minedge-xdp:xdp']['blocklist-prefix'] ?? []);
                set.add(c);
                draft['minedge-xdp:xdp']['blocklist-prefix'] = [...set];
              }, `Prefix '${c}' ditambahkan ke XDP blocklist.`);
            } catch (err) {
              setNotice('err', err.message);
              render();
            }
          },
        }, [
          el('div', { className: 'field' }, [
            el('label', { for: 'xdpBlockInput', textContent: 'Prefix CIDR Baru' }),
            el('input', { id: 'xdpBlockInput', type: 'text', placeholder: '203.0.113.0/24', onInput: (e) => { newBlockCidr = e.target.value; } }),
          ]),
          el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Tambah Blokir XDP' }),
        ]),
      ]),
    ]),
  ]);
}

function renderServices(snap) {
  const svc = snap.candidate['minedge-services:services'] ?? {};
  const vpn = snap.candidate['minedge-vpn:vpn'] ?? {};
  const subnets = svc.dhcpv4?.subnet ?? [];
  const wgIfs = vpn.wireguard?.interface ?? [];

  let subName = '';
  let subIface = 'lan0';
  let subPrefix = '';
  let subStart = '';
  let subEnd = '';
  let subGw = '';

  let dnsDnssec = Boolean(svc.dns?.dnssec);
  let dnsDot = Boolean(svc.dns?.['dot-enabled']);
  let dnsRpz = Boolean(svc.dns?.['rpz-enabled']);
  let dnsUpstreams = (svc.dns?.['forward-upstream'] ?? ['1.1.1.1', '9.9.9.9']).join(', ');

  return el('div', {}, [
    el('section', { className: 'panel' }, [
      el('div', { className: 'panel-head' }, [
        el('div', {}, [
          el('h2', { className: 'panel-title', textContent: 'Subnet DHCPv4 (Kea DHCP4)' }),
          el('p', { className: 'panel-desc', textContent: 'Rentang pool, gateway, dan server DNS untuk setiap antarmuka LAN/VLAN.' }),
        ]),
      ]),
      el('div', { className: 'table-wrap', style: 'margin-bottom: 16px;' }, [
        el('table', {}, [
          el('thead', {}, [
            el('tr', {}, [
              el('th', { textContent: 'Nama' }),
              el('th', { textContent: 'Antarmuka' }),
              el('th', { textContent: 'Prefix' }),
              el('th', { textContent: 'Pool Lease' }),
              el('th', { textContent: 'Gateway' }),
              el('th', { className: 'num-col', textContent: 'Aksi' }),
            ]),
          ]),
          el(
            'tbody',
            {},
            subnets.map((s) =>
              el('tr', {}, [
                el('td', { className: 'mono', textContent: s.name }),
                el('td', { className: 'mono', textContent: s.interface }),
                el('td', { className: 'mono', textContent: s.prefix }),
                el('td', { className: 'mono', textContent: `${s['pool-start']} .. ${s['pool-end']}` }),
                el('td', { className: 'mono', textContent: s.gateway }),
                el('td', { className: 'num-col' }, [
                  el('button', {
                    type: 'button',
                    className: 'btn btn-sm btn-danger',
                    textContent: `Hapus ${s.name}`,
                    onClick: async () => {
                      try {
                        await saveCandidatePatch((draft) => {
                          draft['minedge-services:services'].dhcpv4.subnet = subnets.filter((x) => x.name !== s.name);
                        }, `Subnet DHCPv4 '${s.name}' dihapus dari candidate.`);
                      } catch (err) {
                        setNotice('err', err.message);
                        render();
                      }
                    },
                  }),
                ]),
              ])
            )
          ),
        ]),
      ]),
      el('form', {
        className: 'form-grid',
        onSubmit: async (e) => {
          e.preventDefault();
          try {
            if (!subName.trim() || !subPrefix.trim()) throw new Error('Nama dan prefix subnet wajib diisi.');
            await saveCandidatePatch((draft) => {
              draft['minedge-services:services'].dhcpv4 = draft['minedge-services:services'].dhcpv4 ?? { enabled: true, subnet: [] };
              draft['minedge-services:services'].dhcpv4.subnet.push({
                name: subName.trim(),
                interface: subIface.trim(),
                prefix: subPrefix.trim(),
                'pool-start': subStart.trim(),
                'pool-end': subEnd.trim(),
                'lease-time-sec': 43200,
                gateway: subGw.trim(),
                'dns-server': [subGw.trim()],
              });
            }, `Subnet DHCPv4 '${subName.trim()}' ditambahkan ke candidate.`);
          } catch (err) {
            setNotice('err', err.message);
            render();
          }
        },
      }, [
        el('div', { className: 'field' }, [
          el('label', { for: 'dhcpName', textContent: 'Nama Subnet' }),
          el('input', { id: 'dhcpName', type: 'text', placeholder: 'vlan20-pool', onInput: (e) => { subName = e.target.value; } }),
        ]),
        el('div', { className: 'field' }, [
          el('label', { for: 'dhcpIface', textContent: 'Antarmuka' }),
          el('input', { id: 'dhcpIface', type: 'text', value: subIface, onInput: (e) => { subIface = e.target.value; } }),
        ]),
        el('div', { className: 'field' }, [
          el('label', { for: 'dhcpPrefix', textContent: 'Prefix' }),
          el('input', { id: 'dhcpPrefix', type: 'text', placeholder: '192.168.20.0/24', onInput: (e) => { subPrefix = e.target.value; } }),
        ]),
        el('div', { className: 'field' }, [
          el('label', { for: 'dhcpStart', textContent: 'Pool Start' }),
          el('input', { id: 'dhcpStart', type: 'text', placeholder: '192.168.20.50', onInput: (e) => { subStart = e.target.value; } }),
        ]),
        el('div', { className: 'field' }, [
          el('label', { for: 'dhcpEnd', textContent: 'Pool End' }),
          el('input', { id: 'dhcpEnd', type: 'text', placeholder: '192.168.20.200', onInput: (e) => { subEnd = e.target.value; } }),
        ]),
        el('div', { className: 'field' }, [
          el('label', { for: 'dhcpGw', textContent: 'Gateway' }),
          el('input', { id: 'dhcpGw', type: 'text', placeholder: '192.168.20.1', onInput: (e) => { subGw = e.target.value; } }),
        ]),
        el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Tambah Subnet DHCP' }),
      ]),
    ]),

    el('div', { className: 'split-2' }, [
      el('section', { className: 'panel' }, [
        el('div', { className: 'panel-head' }, [
          el('h2', { className: 'panel-title', textContent: 'Resolver DNS (Unbound)' }),
        ]),
        el('form', {
          onSubmit: async (e) => {
            e.preventDefault();
            try {
              const list = dnsUpstreams.split(',').map((s) => s.trim()).filter(Boolean);
              await saveCandidatePatch((draft) => {
                draft['minedge-services:services'].dns = {
                  ...(draft['minedge-services:services'].dns ?? {}),
                  enabled: true,
                  dnssec: dnsDnssec,
                  'dot-enabled': dnsDot,
                  'rpz-enabled': dnsRpz,
                  'forward-upstream': list,
                };
              }, 'Konfigurasi Unbound DNS diperbarui di candidate.');
            } catch (err) {
              setNotice('err', err.message);
              render();
            }
          },
        }, [
          el('div', { className: 'check-row' }, [
            el('label', { className: 'check-label' }, [
              el('input', { type: 'checkbox', checked: dnsDnssec, onChange: (e) => { dnsDnssec = e.target.checked; } }),
              el('span', { textContent: 'Validasi DNSSEC' }),
            ]),
            el('label', { className: 'check-label' }, [
              el('input', { type: 'checkbox', checked: dnsDot, onChange: (e) => { dnsDot = e.target.checked; } }),
              el('span', { textContent: 'DNS-over-TLS (DoT)' }),
            ]),
            el('label', { className: 'check-label' }, [
              el('input', { type: 'checkbox', checked: dnsRpz, onChange: (e) => { dnsRpz = e.target.checked; } }),
              el('span', { textContent: 'Filter RPZ' }),
            ]),
          ]),
          el('div', { className: 'field', style: 'margin-bottom: 14px;' }, [
            el('label', { for: 'dnsUpstreamInput', textContent: 'Forwarder Upstream (pisahkan koma)' }),
            el('input', { id: 'dnsUpstreamInput', type: 'text', value: dnsUpstreams, onInput: (e) => { dnsUpstreams = e.target.value; } }),
          ]),
          el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Simpan Pengaturan DNS' }),
        ]),
      ]),

      el('section', { className: 'panel' }, [
        el('div', { className: 'panel-head' }, [
          el('h2', { className: 'panel-title', textContent: 'Tunnel WireGuard VPN' }),
        ]),
        el('div', { className: 'table-wrap' }, [
          el('table', {}, [
            el('thead', {}, [
              el('tr', {}, [
                el('th', { textContent: 'Antarmuka' }),
                el('th', { textContent: 'Port' }),
                el('th', { textContent: 'Alamat Tunnel' }),
                el('th', { className: 'num-col', textContent: 'Jumlah Peer' }),
              ]),
            ]),
            el(
              'tbody',
              {},
              wgIfs.length === 0
                ? [el('tr', {}, [el('td', { colSpan: 4, className: 'empty-cell', textContent: 'Belum ada antarmuka WireGuard aktif.' })])]
                : wgIfs.map((w) =>
                    el('tr', {}, [
                      el('td', { className: 'mono', textContent: w.name }),
                      el('td', { className: 'mono', textContent: String(w['listen-port'] ?? 51820) }),
                      el('td', { className: 'mono', textContent: (w.address ?? []).join(', ') }),
                      el('td', { className: 'num-col mono', textContent: String((w.peer ?? []).length) }),
                    ])
                  )
            ),
          ]),
        ]),
      ]),
    ]),
  ]);
}

function renderRoutingHa(snap) {
  const r = snap.candidate.routing ?? {};
  const ha = snap.candidate['minedge-ha:ha'] ?? {};
  let bgpEnabled = Boolean(r.bgp?.enabled);
  let localAsn = String(r.bgp?.localAsn ?? 65001);
  let routerId = r.bgp?.routerId ?? '192.0.2.1';
  let rpkiEnabled = Boolean(r.rpki?.enabled);
  let ospfEnabled = Boolean(r.ospf?.enabled);

  let vrrpEnabled = Boolean(ha.vrrp?.enabled);
  let ctEnabled = Boolean(ha['conntrack-sync']?.enabled);
  let ecmpEnabled = Boolean(ha['ecmp-healthcheck']?.enabled);

  return el('div', { className: 'split-2' }, [
    el('section', { className: 'panel' }, [
      el('div', { className: 'panel-head' }, [
        el('div', {}, [
          el('h2', { className: 'panel-title', textContent: 'Routing Dinamis FRR (BGP / OSPF / RPKI)' }),
          el('p', { className: 'panel-desc', textContent: 'Dikompilasi oleh minedge-frr menjadi frr.conf dengan ebgp-requires-policy aktif.' }),
        ]),
      ]),
      el('form', {
        onSubmit: async (e) => {
          e.preventDefault();
          try {
            await saveCandidatePatch((draft) => {
              draft.routing = draft.routing ?? { hostname: 'minedge-lab01' };
              draft.routing.rpki = { ...(draft.routing.rpki ?? { caches: [{ host: '192.0.2.10', port: 3323, preference: 1 }] }), enabled: rpkiEnabled };
              draft.routing.bgp = {
                ...(draft.routing.bgp ?? {}),
                enabled: bgpEnabled,
                localAsn: Number(localAsn),
                routerId: routerId.trim(),
                ebgpRequiresPolicy: true,
              };
              draft.routing.ospf = {
                ...(draft.routing.ospf ?? { networks: [] }),
                enabled: ospfEnabled,
                routerId: routerId.trim(),
              };
            }, 'Pengaturan routing FRR disimpan ke candidate.');
          } catch (err) {
            setNotice('err', err.message);
            render();
          }
        },
      }, [
        el('div', { className: 'check-row' }, [
          el('label', { className: 'check-label' }, [
            el('input', { type: 'checkbox', checked: bgpEnabled, onChange: (e) => { bgpEnabled = e.target.checked; } }),
            el('span', { textContent: 'BGP Aktif' }),
          ]),
          el('label', { className: 'check-label' }, [
            el('input', { type: 'checkbox', checked: ospfEnabled, onChange: (e) => { ospfEnabled = e.target.checked; } }),
            el('span', { textContent: 'OSPF Aktif' }),
          ]),
          el('label', { className: 'check-label' }, [
            el('input', { type: 'checkbox', checked: rpkiEnabled, onChange: (e) => { rpkiEnabled = e.target.checked; } }),
            el('span', { textContent: 'Validasi RPKI (RFC 6811)' }),
          ]),
        ]),
        el('div', { className: 'form-grid' }, [
          el('div', { className: 'field' }, [
            el('label', { for: 'bgpAsnInput', textContent: 'Local ASN' }),
            el('input', { id: 'bgpAsnInput', type: 'number', value: localAsn, onInput: (e) => { localAsn = e.target.value; } }),
          ]),
          el('div', { className: 'field' }, [
            el('label', { for: 'bgpRidInput', textContent: 'Router ID (IPv4)' }),
            el('input', { id: 'bgpRidInput', type: 'text', value: routerId, onInput: (e) => { routerId = e.target.value; } }),
          ]),
          el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Simpan Routing FRR' }),
        ]),
      ]),
    ]),

    el('section', { className: 'panel' }, [
      el('div', { className: 'panel-head' }, [
        el('div', {}, [
          el('h2', { className: 'panel-title', textContent: 'High Availability (VRRP & conntrackd)' }),
          el('p', { className: 'panel-desc', textContent: 'Dikompilasi oleh minedge-ha menjadi keepalived.conf dan conntrackd.conf.' }),
        ]),
      ]),
      el('form', {
        onSubmit: async (e) => {
          e.preventDefault();
          try {
            await saveCandidatePatch((draft) => {
              draft['minedge-ha:ha'] = draft['minedge-ha:ha'] ?? {};
              draft['minedge-ha:ha'].vrrp = { ...(draft['minedge-ha:ha'].vrrp ?? {}), enabled: vrrpEnabled };
              draft['minedge-ha:ha']['conntrack-sync'] = { ...(draft['minedge-ha:ha']['conntrack-sync'] ?? {}), enabled: ctEnabled };
              draft['minedge-ha:ha']['ecmp-healthcheck'] = { ...(draft['minedge-ha:ha']['ecmp-healthcheck'] ?? {}), enabled: ecmpEnabled };
            }, 'Pengaturan High Availability disimpan ke candidate.');
          } catch (err) {
            setNotice('err', err.message);
            render();
          }
        },
      }, [
        el('div', { className: 'check-row' }, [
          el('label', { className: 'check-label' }, [
            el('input', { type: 'checkbox', checked: vrrpEnabled, onChange: (e) => { vrrpEnabled = e.target.checked; } }),
            el('span', { textContent: 'VRRP Failover Aktif' }),
          ]),
          el('label', { className: 'check-label' }, [
            el('input', { type: 'checkbox', checked: ctEnabled, onChange: (e) => { ctEnabled = e.target.checked; } }),
            el('span', { textContent: 'Sinkronisasi Conntrack' }),
          ]),
          el('label', { className: 'check-label' }, [
            el('input', { type: 'checkbox', checked: ecmpEnabled, onChange: (e) => { ecmpEnabled = e.target.checked; } }),
            el('span', { textContent: 'ECMP Healthcheck' }),
          ]),
        ]),
        el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Simpan Pengaturan HA' }),
      ]),
    ]),
  ]);
}

function renderCommitArtifacts(snap) {
  const files = snap.candidateValidation.artifactsByFile ?? [];
  const selectedFile = files.find((f) => f.file === state.selectedArtifactFile) || files[0] || null;
  const canWrite = !['sec-auditor', 'telemetry-ro'].includes(state.user?.role);

  return el('div', {}, [
    el('section', { className: 'panel' }, [
      el('div', { className: 'panel-head' }, [
        el('div', {}, [
          el('h2', { className: 'panel-title', textContent: 'Kontrol Transaksi Candidate -> Running -> Startup' }),
          el('p', { className: 'panel-desc', textContent: 'Jalankan validasi pra-apply atau terapkan perubahan dengan opsi Commit Confirm anti-lockout.' }),
        ]),
      ]),
      el('div', { className: 'form-grid', style: 'margin-bottom: 16px;' }, [
        el('div', { className: 'field' }, [
          el('label', { for: 'commitNoteInput', textContent: 'Catatan Revisi' }),
          el('input', {
            id: 'commitNoteInput',
            type: 'text',
            value: state.commitNote,
            onInput: (e) => { state.commitNote = e.target.value; },
          }),
        ]),
        el('div', { className: 'field' }, [
          el('label', { for: 'commitConfirmInput', textContent: 'Confirm Timeout (detik, 0 = permanen)' }),
          el('input', {
            id: 'commitConfirmInput',
            type: 'number',
            min: 0,
            max: 3600,
            value: state.commitConfirmSec,
            onInput: (e) => { state.commitConfirmSec = e.target.value; },
          }),
        ]),
      ]),
      el('div', { style: 'display: flex; flex-wrap: wrap; gap: 10px;' }, [
        el('button', {
          type: 'button',
          className: 'btn',
          textContent: 'Validasi (Dry-Run)',
          onClick: async () => {
            try {
              const res = await apiFetch('/api/router/validate', { method: 'POST', body: '{}' });
              setNotice('ok', `Validasi LULUS untuk ${res.adapters.length} adapter (${res.artifactsByFile.length} file).`);
            } catch (err) {
              setNotice('err', err.message);
            }
            render();
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          disabled: !canWrite,
          textContent: 'Commit ke Running Config',
          onClick: async () => {
            try {
              const sec = Number(state.commitConfirmSec) || 0;
              const res = await apiFetch('/api/router/commit', {
                method: 'POST',
                body: JSON.stringify({ note: state.commitNote, confirmTimeoutSec: sec }),
              });
              state.snapshot = res.snapshot;
              if (res.commit.pendingConfirm) {
                setNotice('warn', `Commit diterapkan sementara (${sec}s). Klik 'Konfirmasi Sekarang' sebelum timer habis.`);
              } else {
                setNotice('ok', `Commit berhasil disimpan pada revisi #${res.commit.revision}.`);
              }
            } catch (err) {
              setNotice('err', err.message);
            }
            render();
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-danger',
          disabled: !canWrite || !snap.hasChanges,
          textContent: 'Buang Candidate (Discard)',
          onClick: async () => {
            try {
              state.snapshot = await apiFetch('/api/router/discard', { method: 'POST', body: '{}' });
              setNotice('ok', 'Semua perubahan candidate yang belum di-commit telah dibuang.');
            } catch (err) {
              setNotice('err', err.message);
            }
            render();
          },
        }),
      ]),
    ]),

    el('section', { className: 'panel' }, [
      el('div', { className: 'panel-head' }, [
        el('h2', { className: 'panel-title', textContent: `Diff Candidate vs Running (${snap.diff.length})` }),
      ]),
      snap.diff.length === 0
        ? el('p', { className: 'panel-desc', textContent: 'Tidak ada perbedaan antara candidate dan running config.' })
        : el('div', { className: 'table-wrap' }, [
            el('table', {}, [
              el('thead', {}, [
                el('tr', {}, [
                  el('th', { textContent: 'Jenis' }),
                  el('th', { textContent: 'Path YANG/JSON' }),
                  el('th', { textContent: 'Sebelum' }),
                  el('th', { textContent: 'Sesudah' }),
                ]),
              ]),
              el(
                'tbody',
                {},
                snap.diff.map((d) =>
                  el('tr', {}, [
                    el('td', { className: 'mono', textContent: d.kind }),
                    el('td', { className: 'mono', textContent: d.path }),
                    el('td', { className: 'mono', textContent: JSON.stringify(d.before) ?? '-' }),
                    el('td', { className: 'mono', textContent: JSON.stringify(d.after) ?? '-' }),
                  ])
                )
              ),
            ]),
          ]),
    ]),

    el('section', { className: 'panel' }, [
      el('div', { className: 'panel-head' }, [
        el('div', {}, [
          el('h2', { className: 'panel-title', textContent: 'Pratinjau Artefak Konfigurasi Terkompilasi' }),
          el('p', {
            className: 'panel-desc',
            textContent: selectedFile
              ? `${selectedFile.adapter} · ${selectedFile.file} · ${selectedFile.bytes} B`
              : 'Belum ada artefak tervalidasi.',
          }),
        ]),
      ]),
      el(
        'div',
        { className: 'tab-strip' },
        files.map((f) =>
          el('button', {
            type: 'button',
            className: `tab-btn ${selectedFile && f.file === selectedFile.file ? 'active' : ''}`,
            textContent: f.file,
            onClick: () => {
              state.selectedArtifactFile = f.file;
              render();
            },
          })
        )
      ),
      selectedFile ? el('pre', { className: 'code-viewer', textContent: selectedFile.content }) : null,
    ]),

    el('section', { className: 'panel' }, [
      el('div', { className: 'panel-head' }, [
        el('h2', { className: 'panel-title', textContent: 'Riwayat Revisi & Rollback' }),
      ]),
      el('div', { className: 'table-wrap' }, [
        el('table', {}, [
          el('thead', {}, [
            el('tr', {}, [
              el('th', { textContent: 'Revisi' }),
              el('th', { textContent: 'Waktu' }),
              el('th', { textContent: 'Aktor' }),
              el('th', { textContent: 'Catatan' }),
              el('th', { className: 'num-col', textContent: 'Aksi' }),
            ]),
          ]),
          el(
            'tbody',
            {},
            snap.history.map((h) =>
              el('tr', {}, [
                el('td', { className: 'mono', textContent: `#${h.revision}` }),
                el('td', { className: 'mono', textContent: h.timestamp }),
                el('td', { className: 'mono', textContent: h.actor }),
                el('td', { textContent: h.note }),
                el('td', { className: 'num-col' }, [
                  el('button', {
                    type: 'button',
                    className: 'btn btn-sm',
                    disabled: !canWrite || h.revision === snap.revision,
                    textContent: `Rollback ke #${h.revision}`,
                    onClick: async () => {
                      try {
                        const res = await apiFetch('/api/router/rollback', {
                          method: 'POST',
                          body: JSON.stringify({ revision: h.revision }),
                        });
                        state.snapshot = res.snapshot;
                        setNotice('ok', `Rollback ke revisi #${h.revision} berhasil (revisi baru #${res.rollback.revision}).`);
                      } catch (err) {
                        setNotice('err', err.message);
                      }
                      render();
                    },
                  }),
                ]),
              ])
            )
          ),
        ]),
      ]),
    ]),
  ]);
}

function renderCliTab(snap) {
  let cmdVal = '';
  const quickCmds = ['help', 'show status', 'show interfaces', 'show firewall', 'show diff', 'validate', 'commit'];

  const runCliLine = async (lineToRun) => {
    const clean = lineToRun.trim();
    if (!clean) return;
    state.cliCmdStack.unshift(clean);
    state.cliCmdIndex = -1;
    state.cliHistory.push({ kind: 'cmd', text: `minedge(${state.user.role})${snap.hasChanges ? '*' : ''}# ${clean}` });
    try {
      const res = await apiFetch('/api/router/cli', {
        method: 'POST',
        body: JSON.stringify({ command: clean }),
      });
      if (res.output) {
        state.cliHistory.push({ kind: 'out', text: res.output });
      }
      if (res.snapshot) {
        state.snapshot = res.snapshot;
      }
    } catch (err) {
      state.cliHistory.push({ kind: 'err', text: `Error: ${err.message}` });
    }
    render();
    const logEl = document.getElementById('cliOutputLog');
    if (logEl) logEl.scrollTop = logEl.scrollHeight;
  };

  return el('section', { className: 'panel' }, [
    el('div', { className: 'panel-head' }, [
      el('div', {}, [
        el('h2', { className: 'panel-title', textContent: 'Terminal CLI Interaktif MinEdge' }),
        el('p', {
          className: 'panel-desc',
          textContent: 'Terhubung langsung ke engine cli/lib/engine.mjs dengan penegakan RBAC dan datastore candidate yang sama dengan CLI lokal.',
        }),
      ]),
      el('button', {
        type: 'button',
        className: 'btn btn-sm',
        textContent: 'Bersihkan Log',
        onClick: () => {
          state.cliHistory = [];
          render();
        },
      }),
    ]),
    el(
      'div',
      { className: 'quick-cmds' },
      quickCmds.map((qc) =>
        el('button', {
          type: 'button',
          className: 'btn btn-sm mono',
          textContent: qc,
          onClick: () => runCliLine(qc),
        })
      )
    ),
    el(
      'div',
      { id: 'cliOutputLog', className: 'cli-log', 'aria-live': 'polite' },
      state.cliHistory.map((item) =>
        el('div', {
          className: `cli-entry ${item.kind === 'cmd' ? 'cli-entry-cmd' : item.kind === 'err' ? 'cli-entry-err' : ''}`,
          textContent: item.text,
        })
      )
    ),
    el('form', {
      className: 'cli-form',
      onSubmit: (e) => {
        e.preventDefault();
        runCliLine(cmdVal);
      },
    }, [
      el('label', { for: 'cliCmdInput', className: 'mono', textContent: `minedge(${state.user.role})#` }),
      el('input', {
        id: 'cliCmdInput',
        type: 'text',
        className: 'cli-input',
        placeholder: 'Ketik perintah (mis. show status, set minedge-system:system.hostname edge-02, validate)',
        onInput: (e) => { cmdVal = e.target.value; },
        onKeydown: (e) => {
          if (e.key === 'ArrowUp' && state.cliCmdStack.length > 0) {
            e.preventDefault();
            state.cliCmdIndex = Math.min(state.cliCmdIndex + 1, state.cliCmdStack.length - 1);
            e.target.value = state.cliCmdStack[state.cliCmdIndex];
            cmdVal = e.target.value;
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            state.cliCmdIndex = Math.max(state.cliCmdIndex - 1, -1);
            e.target.value = state.cliCmdIndex >= 0 ? state.cliCmdStack[state.cliCmdIndex] : '';
            cmdVal = e.target.value;
          }
        },
      }),
      el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Jalankan' }),
    ]),
  ]);
}

function renderWorkspace(root) {
  const snap = state.snapshot;
  const canWrite = !['sec-auditor', 'telemetry-ro'].includes(state.user?.role);

  const pendingBanner = snap.hasPendingConfirm
    ? el('div', { className: 'banner banner-warn', role: 'status' }, [
        el('span', {
          textContent: `Commit confirm aktif hingga ${snap.pendingDeadline}. Konfirmasi agar perubahan disimpan permanen atau sistem akan rollback otomatis.`,
        }),
        el('div', { className: 'banner-actions' }, [
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            disabled: !canWrite,
            textContent: 'Konfirmasi Sekarang',
            onClick: async () => {
              try {
                const res = await apiFetch('/api/router/confirm', { method: 'POST', body: '{}' });
                state.snapshot = res.snapshot;
                setNotice('ok', `Transaksi dikonfirmasi permanen pada revisi #${res.confirm.revision}.`);
              } catch (err) {
                setNotice('err', err.message);
              }
              render();
            },
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-danger btn-sm',
            disabled: !canWrite,
            textContent: 'Batalkan & Rollback',
            onClick: async () => {
              try {
                const res = await apiFetch('/api/router/cancel', { method: 'POST', body: '{}' });
                state.snapshot = res.snapshot;
                setNotice('warn', 'Transaksi commit-confirm dibatalkan dan di-rollback.');
              } catch (err) {
                setNotice('err', err.message);
              }
              render();
            },
          }),
        ]),
      ])
    : null;

  const noticeBanner = state.notice
    ? el('div', { className: `banner banner-${state.notice.kind}`, role: 'alert' }, [
        el('span', { textContent: state.notice.text }),
        el('button', {
          type: 'button',
          className: 'btn btn-sm',
          textContent: 'Tutup',
          onClick: () => {
            setNotice(null);
            render();
          },
        }),
      ])
    : null;

  let bodyView;
  if (state.activeTab === 'interfaces') bodyView = renderInterfaces(snap);
  else if (state.activeTab === 'firewall') bodyView = renderFirewall(snap);
  else if (state.activeTab === 'services') bodyView = renderServices(snap);
  else if (state.activeTab === 'routing') bodyView = renderRoutingHa(snap);
  else if (state.activeTab === 'commit') bodyView = renderCommitArtifacts(snap);
  else if (state.activeTab === 'cli') bodyView = renderCliTab(snap);
  else bodyView = renderOverview(snap);

  const activeNav = NAV_ITEMS.find((n) => n.id === state.activeTab) || NAV_ITEMS[0];

  root.appendChild(renderTopbar(snap));
  root.appendChild(
    el('div', { className: 'mobile-nav-wrap' }, [
      el(
        'div',
        { className: 'mobile-nav-scroll' },
        NAV_ITEMS.map((item) =>
          el('button', {
            type: 'button',
            className: `mobile-nav-btn ${state.activeTab === item.id ? 'active' : ''}`,
            textContent: item.label,
            onClick: () => {
              state.activeTab = item.id;
              render();
            },
          })
        )
      ),
    ])
  );

  root.appendChild(
    el('div', { className: 'workspace' }, [
      renderSidebar(snap),
      el('main', { className: 'main-content' }, [
        el('div', { className: 'page-header' }, [
          el('div', {}, [
            el('h1', { className: 'page-title', textContent: activeNav.label }),
            el('p', {
              className: 'page-subtitle',
              textContent: `Datastore candidate vs running · Peran aktif: ${state.user.role} · Revisi #${snap.revision}`,
            }),
          ]),
        ]),
        pendingBanner,
        noticeBanner,
        bodyView,
      ]),
    ])
  );
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;
  root.textContent = '';

  if (!state.authLoaded) {
    root.appendChild(el('div', { className: 'boot-loading', textContent: 'Memeriksa status autentikasi server...' }));
    return;
  }

  if (!state.token || !state.snapshot) {
    renderAuthView(root);
    return;
  }

  renderWorkspace(root);
}

async function boot() {
  try {
    const savedTheme = localStorage.getItem('doc-preview-theme');
    if (savedTheme === 'dark') applyTheme('dark');
  } catch {
    // ignore storage errors
  }
  try {
    state.authStatus = await apiFetch('/api/auth/status');
  } catch (err) {
    setNotice('err', `Gagal menghubungi server: ${err.message}`);
  }
  state.authLoaded = true;
  render();
}

boot();

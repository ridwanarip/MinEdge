# MinEdge (`MinEdge OS`)

Arsitektur referensi **All-in-One Router** berstandar industri yang menargetkan secara murni **Linux 7.3 LTS** (x86_64 UEFI), dikemas sebagai *immutable OS* berbasis **`mkosi`** (**UKI**, **`dm-verity`**, **UEFI Secure Boot**), dengan pembaruan atomik **A/B** dan *Single Source of Truth* melalui **`sysrepo` / YANG 1.1**.

> **Status Repositori:** Dokumentasi arsitektur, spesifikasi turunan, template konfigurasi Fase 1, 6 skema YANG 1.1, unit `systemd` A/B, *installer* GPT, CI/CD SHA-pinned + rilis `mkosi`, dan prototipe 3 *adapter* (`minedge-fwd`, `minedge-ha`, `minedge-netd`).

---

## Struktur Repositori

```text
.
├── README.md
├── preview.mjs                                # Server pratinjau dokumen lokal (zero-dependency Node.js)
├── package.json
├── docs/
│   ├── arsitektur-all-in-one-router-linux-lts.md
│   ├── 02-spesifikasi-mkosi-partisi-ab.md
│   ├── 03-kontrak-yang-sysrepo-adapter.md
│   └── 04-rencana-uji-dan-kepatuhan.md
├── configs/
│   ├── mkosi.conf
│   ├── kernel-7.3-minedge.config
│   ├── nftables-baseline.conf
│   └── sysctl-router.conf
├── yang/
│   ├── minedge-system.yang
│   ├── minedge-firewall.yang
│   ├── minedge-ha.yang
│   ├── minedge-vpn.yang
│   ├── minedge-services.yang
│   ├── minedge-access.yang
│   └── examples/baseline-config.json
├── systemd/
│   ├── minedge-healthcheck.service
│   └── sysupdate.d/
│       ├── 10-minedge-root.transfer
│       ├── 20-minedge-verity.transfer
│       ├── 30-minedge-verity-sig.transfer
│       └── 40-minedge-uki.transfer
├── scripts/
│   ├── minedge-healthcheck.sh
│   ├── minedge-factory-reset.sh
│   └── minedge-install.sh
├── adapters/
│   ├── minedge-fwd/
│   │   ├── minedge-fwd.mjs
│   │   ├── lib/compiler.mjs
│   │   ├── lib/applier.mjs
│   │   └── test/compiler.test.mjs
│   ├── minedge-ha/
│   │   ├── minedge-ha.mjs
│   │   ├── lib/compiler.mjs
│   │   └── test/compiler.test.mjs
│   └── minedge-netd/
│       ├── minedge-netd.mjs
│       ├── lib/compiler.mjs
│       └── test/compiler.test.mjs
└── .github/workflows/
    ├── ci.yml
    └── release-mkosi.yml
```

---

## Dokumen Arsitektur & Spesifikasi

| Dokumen | Ringkasan |
| :--- | :--- |
| [Arsitektur Utama (`v3.1`)](docs/arsitektur-all-in-one-router-linux-lts.md) | Gambaran menyeluruh MinEdge: target Linux 7.3 LTS, *data plane* & *fast path*, *control plane* all-in-one, keamanan, observabilitas, *toolchain*, spesifikasi *hardware*, perbandingan router industri, dan roadmap 4 fase. |
| [Spesifikasi `mkosi`, UKI & Partisi A/B](docs/02-spesifikasi-mkosi-partisi-ab.md) | Tata letak partisi GPT dual-slot (`ESP`, `ROOT_A/B`, `VERITY_A/B`, `VERITY_SIG_A/B`, `STATE`, `LOG_CRASH`), alur *boot-counting* (`systemd-bless-boot`), parameter kernel `cmdline`, pembaruan atomik, *factory reset*, dan *installer* ISO/USB/iPXE. |
| [Kontrak YANG, `sysrepo` & *Adapter*](docs/03-kontrak-yang-sysrepo-adapter.md) | Desain *Single Source of Truth* (`candidate` → `running` → `startup`), *confirmed rollback*, model OpenConfig & `minedge-*.yang`, kontrak 6 *adapter* layanan dengan urutan prioritas, dan RBAC. |
| [Rencana Uji & Checklist Kepatuhan](docs/04-rencana-uji-dan-kepatuhan.md) | Metodologi uji performa RFC 2544/9004 (TRex + IEEE 1588 PTP), uji *bufferbloat* Flent RRUL, ketahanan failover/A/B/`kdump`, serta *checklist* EU CRA, ETSI EN 303 645, NISTIR 8425A, dan RFC 7084/6092. |

---

## Template Konfigurasi Fase 1

| File | Fungsi |
| :--- | :--- |
| [configs/mkosi.conf](configs/mkosi.conf) | Konfigurasi deklaratif **`mkosi`** (x86_64 UEFI, UKI, `dm-verity`, *cmdline* terhardening, dan daftar paket inti MinEdge). |
| [configs/kernel-7.3-minedge.config](configs/kernel-7.3-minedge.config) | Fragmen Kconfig **Linux 7.3 LTS** (`CONFIG_SCHED_CACHE`, `CONFIG_SCHED_CLASS_EXT`, `XDP`, `nftables` flowtable, `Landlock`, `AppArmor`, `FRED`, `EROFS`, `XFS`, `kdump`, `watchdog`). |
| [configs/nftables-baseline.conf](configs/nftables-baseline.conf) | Ruleset *firewall* berbasis zona (`wan0`, `lan0`, `dmz0`, `guest0`, `iot0`), kepatuhan IPv6 RFC 7084/6092, proteksi *brute-force* SSH, *software flowtable* (catatan `flags offload` untuk NIC kompatibel), dan NAT IPv4. |
| [configs/sysctl-router.conf](configs/sysctl-router.conf) | Baseline `sysctl` *forwarding* IPv4/IPv6, `rp_filter=2` untuk Multi-WAN/asimetris, `fq_codel`, catatan AccECN Linux 7.3, kapasitas *conntrack*, dan *hardening* kernel/eBPF. |

---

## Skema YANG, Unit A/B, Installer, CI/CD & Prototipe *Adapter*

| Komponen | File Utama | Ringkasan |
| :--- | :--- | :--- |
| **Modul YANG 1.1** | [minedge-system.yang](yang/minedge-system.yang) · [minedge-firewall.yang](yang/minedge-firewall.yang) · [minedge-ha.yang](yang/minedge-ha.yang) · [minedge-vpn.yang](yang/minedge-vpn.yang) · [minedge-services.yang](yang/minedge-services.yang) · [minedge-access.yang](yang/minedge-access.yang) | 6 skema modul inti + contoh [baseline-config.json](yang/examples/baseline-config.json). |
| **`systemd`, A/B & Installer** | [minedge-healthcheck.service](systemd/minedge-healthcheck.service) · [minedge-healthcheck.sh](scripts/minedge-healthcheck.sh) · [minedge-factory-reset.sh](scripts/minedge-factory-reset.sh) · [minedge-install.sh](scripts/minedge-install.sh) | Verifikasi *post-boot* + `systemd-bless-boot`, 4 file `.transfer` `systemd-sysupdate` (`tries=3`), *factory reset* LUKS2/TPM2, dan *installer* partisi GPT A/B (`--dry-run` default). |
| **CI/CD & Rilis** | [.github/workflows/ci.yml](.github/workflows/ci.yml) · [.github/workflows/release-mkosi.yml](.github/workflows/release-mkosi.yml) | Action dipin ke *commit SHA*, validasi JS/shell/`shellcheck`/`yanglint`/`nft -c`, unit test 3 *adapter*, SBOM SPDX sebagai *artifact*, *gate* CVE Trivy `v0.36.0`, dan workflow rilis `mkosi` bertag. |
| **Prototipe *Adapter*** | [minedge-fwd.mjs](adapters/minedge-fwd/minedge-fwd.mjs) · [minedge-ha.mjs](adapters/minedge-ha/minedge-ha.mjs) · [minedge-netd.mjs](adapters/minedge-netd/minedge-netd.mjs) | Kompilator ketat JSON → `nftables` (rollback atomik), `keepalived`/`conntrackd`, dan `.netdev`/`.network` (`systemd-networkd`). |

### Menguji Prototipe & *Installer*

```bash
# Jalankan seluruh unit test adapter (node:test)
npm test

# Dry-run kompilasi baseline YANG
node adapters/minedge-fwd/minedge-fwd.mjs --input yang/examples/baseline-config.json --dry-run
node adapters/minedge-ha/minedge-ha.mjs --input yang/examples/baseline-config.json --dry-run

# Dry-run rencana partisi GPT A/B (aman, tidak mengubah disk)
bash scripts/minedge-install.sh --disk /dev/nvme0n1 --profile smb --dry-run
```

---

## Menjalankan Pratinjau Dokumen

Repositori ini menyertakan `preview.mjs` tanpa dependensi eksternal (`node:http`, `node:fs`, `node:path`) untuk membaca seluruh dokumen dan file konfigurasi di peramban:

```bash
node preview.mjs
```

Akses melalui `http://localhost:3000`:
- `/` — Arsitektur Utama **MinEdge**
- `/?doc=overview` — Halaman `README.md` ini
- `/?doc=mkosi` — Spesifikasi `mkosi`, UKI & Partisi A/B
- `/?doc=yang` — Kontrak YANG, `sysrepo` & *Adapter*
- `/?doc=testing` — Rencana Uji & Kepatuhan
- `/raw?doc=<id>` — Unduh/lihat Markdown mentah
- `/config?name=<file>` — Lihat template konfigurasi, skema YANG, unit `systemd`, skrip, atau CI workflow
- `/health` — Endpoint pemeriksaan status sederhana

---

## Standar & Pilar Utama

- **Kernel:** Murni **Linux 7.3 LTS** (AccECN *default*, Cache-Aware Scheduling, `sched_ext` cgroup sub-schedulers, Landlock UNIX/UDP, AppArmor *compressed policy*, XFS *self-healing*, OverlayFS id-mapped mounts).
- **Packaging & Integritas:** `mkosi` · UKI · EROFS/SquashFS + `dm-verity` · UEFI Secure Boot + TPM 2.0 · A/B *auto-rollback* (`systemd-bless-boot`).
- **Manajemen Terpusat:** `sysrepo` · YANG 1.1 / OpenConfig · NETCONF / RESTCONF / gNMI.
- **Kepatuhan & Validasi:** EU CRA (2024/2847) · ETSI EN 303 645 · NISTIR 8425A · RFC 7084/6092 · RPKI / RFC 9234 · RFC 2544/9004.

# MinEdge (`MinEdge OS`)

Arsitektur referensi **All-in-One Router** berstandar industri yang menargetkan secara murni **Linux 7.3 LTS** (x86_64 UEFI), dikemas sebagai *immutable OS* berbasis **`mkosi`** (**UKI**, **`dm-verity`**, **UEFI Secure Boot**), dengan pembaruan atomik **A/B** dan *Single Source of Truth* melalui **`sysrepo` / YANG 1.1**.

> **Status Repositori:** Cetak biru & prototipe lengkap **MinEdge OS** — **8 dokumen** arsitektur/audit/spesifikasi, template konfigurasi Fase 1, overlay `mkosi.extra/` & partisi `mkosi.repart/`, program XDP/eBPF (`ebpf/`), **8 skema YANG 1.1**, unit `systemd` A/B, *installer* GPT, **6 prototipe *adapter*** + **`orchestrator/`** + **`webui/`** + **`cli/`** (**57/57 unit test** lulus), *harness* uji lab (`QEMU`, `TRex`, `Flent`), CI/CD SHA-pinned (termasuk boot QEMU dev **0 unit `FAILED`**), serta `SECURITY.md`/`CONTRIBUTING.md`/`LICENSE` (`Apache-2.0`).

---

## Struktur Repositori

```text
.
├── README.md · SECURITY.md · CONTRIBUTING.md · LICENSE
├── preview.mjs                                # Server Web Admin UI (/) & pratinjau dokumen (/docs)
├── package.json
├── docs/
│   ├── arsitektur-all-in-one-router-linux-lts.md
│   ├── 02-spesifikasi-mkosi-partisi-ab.md
│   ├── 03-kontrak-yang-sysrepo-adapter.md
│   ├── 04-rencana-uji-dan-kepatuhan.md
│   ├── 05-status-implementasi.md
│   ├── 06-runbook-builder-dan-lab.md
│   ├── 07-spesifikasi-konsol-full-stack.md
│   └── 08-audit-arsitektur-dan-standar-industri.md
├── configs/
│   ├── mkosi.conf · kernel-7.3-minedge.config
│   └── nftables-baseline.conf · sysctl-router.conf
├── mkosi.extra/ · mkosi.repart/                 # RootFS overlay & 9 partisi GPT A/B
├── ebpf/                                        # Program XDP/eBPF + map compiler
├── yang/
│   ├── minedge-system.yang · minedge-firewall.yang · minedge-ha.yang
│   ├── minedge-vpn.yang · minedge-services.yang · minedge-access.yang
│   ├── minedge-xdp.yang · minedge-telemetry.yang
│   └── examples/
│       ├── baseline-config.json
│       └── full-stack-config.json
├── systemd/
│   ├── minedge-healthcheck.service
│   └── sysupdate.d/ (10-root, 20-verity, 30-verity-sig, 40-uki)
├── scripts/
│   ├── minedge-healthcheck.sh · minedge-factory-reset.sh
│   ├── minedge-install.sh · minedge-tpm2-enroll.sh
│   └── setup-minedge-runner.sh · sync-mkosi-extra.sh
├── orchestrator/                                # Koordinasi transaksi sysrepo (10→60), bridge & RBAC
├── webui/                                       # Web Admin UI, autentikasi scrypt/Bearer & RouterStore
├── cli/                                         # CLI interaktif terpadu dengan datastore yang sama
├── adapters/
│   ├── minedge-netd/    # systemd-networkd (.netdev/.network, VLAN, LACP)
│   ├── minedge-fwd/     # nftables compiler + atomic rollback applier
│   ├── minedge-frr/     # FRR (BGP/RPKI/RFC 9234/BFD/OSPF)
│   ├── minedge-ha/      # keepalived VRRP + conntrackd
│   ├── minedge-svcd/    # Unbound DNS, Kea DHCPv4, WireGuard, StrongSwan, Jool, accel-ppp, FreeRADIUS
│   └── minedge-obs/     # chrony, rsyslog TLS (RFC 5424), pmacct IPFIX (RFC 7011)
├── tests/lab/
│   ├── qemu-ab-smoke.sh · trex-rfc2544-profile.json · flent-rrul-runner.sh
└── .github/workflows/
    ├── ci.yml · ci-mkosi-dev.yml · release-mkosi.yml
```

---

## Dokumen Arsitektur & Spesifikasi

| Dokumen | Ringkasan |
| :--- | :--- |
| [Arsitektur Utama (`v3.1`)](docs/arsitektur-all-in-one-router-linux-lts.md) | Gambaran menyeluruh MinEdge: target Linux 7.3 LTS, *data plane* & *fast path*, *control plane* all-in-one, keamanan, observabilitas, *toolchain*, spesifikasi *hardware*, perbandingan router industri, dan roadmap 4 fase. |
| [Spesifikasi `mkosi`, UKI & Partisi A/B](docs/02-spesifikasi-mkosi-partisi-ab.md) | Tata letak partisi GPT dual-slot (`ESP`, `ROOT_A/B`, `VERITY_A/B`, `VERITY_SIG_A/B`, `STATE`, `LOG_CRASH`), alur *boot-counting* (`systemd-bless-boot`), parameter kernel `cmdline`, pembaruan atomik, *factory reset*, dan *installer* ISO/USB/iPXE. |
| [Kontrak YANG, `sysrepo` & *Adapter*](docs/03-kontrak-yang-sysrepo-adapter.md) | Desain *Single Source of Truth* (`candidate` → `running` → `startup`), *confirmed rollback*, model OpenConfig & `minedge-*.yang`, kontrak 6 *adapter* layanan dengan urutan prioritas, dan RBAC. |
| [Rencana Uji & Checklist Kepatuhan](docs/04-rencana-uji-dan-kepatuhan.md) | Metodologi uji performa RFC 2544/9004 (TRex + IEEE 1588 PTP), uji *bufferbloat* Flent RRUL, ketahanan failover/A/B/`kdump`, serta *checklist* EU CRA, ETSI EN 303 645, NISTIR 8425A, dan RFC 7084/6092. |
| [Status Implementasi & Log Progres](docs/05-status-implementasi.md) | Matriks status per fase dan komponen: membedakan artefak yang sudah teruji di CI vs pekerjaan runtime/lab Linux 7.3 LTS yang tersisa. |
| [Runbook Builder & Uji Lab](docs/06-runbook-builder-dan-lab.md) | Prasyarat *self-hosted runner* `minedge-builder`, alur build & *offline signing*, uji boot/rollback QEMU/OVMF, TRex RFC 2544/9004, dan Flent RRUL. |
| [Spesifikasi Konsol Full-Stack](docs/07-spesifikasi-konsol-full-stack.md) | Matriks paritas paket `mkosi.conf` vs RouterOS/MikroTik dan peta pengembangan konsol **Fase U1 → U2 → U3**. |
| [Audit Arsitektur & Standar Industri](docs/08-audit-arsitektur-dan-standar-industri.md) | Catatan **8 temuan audit (`A1`–`A8`)**, referensi resmi IETF RFC/FRR/systemd/nftables/sysrepo/kernel.org, dan urutan perbaikan **Gelombang 1 → 3**. |

---

## Template Konfigurasi Fase 1

| File | Fungsi |
| :--- | :--- |
| [configs/mkosi.conf](configs/mkosi.conf) | Konfigurasi deklaratif **`mkosi`** (x86_64 UEFI, UKI, `dm-verity`, *cmdline* terhardening, dan daftar paket inti MinEdge). |
| [configs/kernel-7.3-minedge.config](configs/kernel-7.3-minedge.config) | Fragmen Kconfig **Linux 7.3 LTS** (`CONFIG_SCHED_CACHE`, `CONFIG_SCHED_CLASS_EXT`, `XDP`, `nftables` flowtable, `Landlock`, `AppArmor`, `FRED`, `EROFS`, `XFS`, `kdump`, `watchdog`). |
| [configs/nftables-baseline.conf](configs/nftables-baseline.conf) | Ruleset *firewall* berbasis zona (`wan0`, `lan0`, `dmz0`, `guest0`, `iot0`), kepatuhan IPv6 RFC 7084/6092, proteksi *brute-force* SSH, *software flowtable* (catatan `flags offload` untuk NIC kompatibel), dan NAT IPv4. |
| [configs/sysctl-router.conf](configs/sysctl-router.conf) | Baseline `sysctl` *forwarding* IPv4/IPv6, `rp_filter=2` untuk Multi-WAN/asimetris, `fq_codel`, catatan AccECN Linux 7.3, kapasitas *conntrack*, dan *hardening* kernel/eBPF. |

---

## Skema YANG, Unit A/B, 6 *Adapter*, Konsol, Lab & Rilis

| Komponen | File Utama | Ringkasan |
| :--- | :--- | :--- |
| **8 Modul YANG 1.1** | [minedge-system.yang](yang/minedge-system.yang) · [minedge-firewall.yang](yang/minedge-firewall.yang) · [minedge-ha.yang](yang/minedge-ha.yang) · [minedge-vpn.yang](yang/minedge-vpn.yang) · [minedge-services.yang](yang/minedge-services.yang) · [minedge-access.yang](yang/minedge-access.yang) · [minedge-xdp.yang](yang/minedge-xdp.yang) · [minedge-telemetry.yang](yang/minedge-telemetry.yang) | Seluruh modul ekstensi MinEdge + [baseline-config.json](yang/examples/baseline-config.json) & [full-stack-config.json](yang/examples/full-stack-config.json). |
| **6 Prototipe *Adapter*** | [minedge-netd.mjs](adapters/minedge-netd/minedge-netd.mjs) · [minedge-fwd.mjs](adapters/minedge-fwd/minedge-fwd.mjs) · [minedge-frr.mjs](adapters/minedge-frr/minedge-frr.mjs) · [minedge-ha.mjs](adapters/minedge-ha/minedge-ha.mjs) · [minedge-svcd.mjs](adapters/minedge-svcd/minedge-svcd.mjs) · [minedge-obs.mjs](adapters/minedge-obs/minedge-obs.mjs) | Kompilator ketat + **30 unit test** (`npm test`) untuk seluruh 6 lapisan layanan router. |
| **`systemd`, A/B & Installer** | [minedge-healthcheck.service](systemd/minedge-healthcheck.service) · [minedge-healthcheck.sh](scripts/minedge-healthcheck.sh) · [minedge-factory-reset.sh](scripts/minedge-factory-reset.sh) · [minedge-install.sh](scripts/minedge-install.sh) · [minedge-tpm2-enroll.sh](scripts/minedge-tpm2-enroll.sh) · [setup-minedge-runner.sh](scripts/setup-minedge-runner.sh) | Verifikasi *post-boot* + `systemd-bless-boot`, `systemd-sysupdate`, *factory reset* LUKS2/TPM2, *installer* GPT A/B, *enrollment* TPM2 *first-boot*, dan preflight *self-hosted runner*. |
| **Orkestrator & eBPF** | [orchestrator.mjs](orchestrator/orchestrator.mjs) · [sysrepo-bridge.mjs](orchestrator/lib/sysrepo-bridge.mjs) · [deploy.mjs](orchestrator/lib/deploy.mjs) · [xdp_minedge_drop.c](ebpf/xdp_minedge_drop.c) · [xdp_minedge_common.h](ebpf/xdp_minedge_common.h) | Transaksi atomik `sysrepo` (prioritas `10`→`60`, `commit confirm`, RBAC, pemeta deploy Debian Trixie, jembatan `sysrepocfg`) serta filter XDP/eBPF terkompilasi `clang -target bpf`. |
| **Web Admin UI & CLI** | `webui/` · `cli/minedge-cli.mjs` · [preview.mjs](preview.mjs) | Konsol manajemen web (`/`), autentikasi `scrypt` + Bearer token, RBAC 5 peran, diff/rollback, serta CLI interaktif (**8 unit test**). |
| **Overlay & Partisi `mkosi`** | [mkosi.extra/README.md](mkosi.extra/README.md) · [mkosi.repart/README.md](mkosi.repart/README.md) · [sync-mkosi-extra.sh](scripts/sync-mkosi-extra.sh) | Staging anti-drift overlay RootFS, drop-in `systemd`, preset layanan, dan 9 partisi GPT dual-slot A/B. |
| **Uji Lab (`tests/lab/`)** | [qemu-ab-smoke.sh](tests/lab/qemu-ab-smoke.sh) · [trex-rfc2544-profile.json](tests/lab/trex-rfc2544-profile.json) · [flent-rrul-runner.sh](tests/lab/flent-rrul-runner.sh) | *Harness* uji boot QEMU/OVMF, profil TRex RFC 2544/9004, dan runner Flent RRUL (`--dry-run` default). |
| **CI/CD & Kepatuhan** | [.github/workflows/ci.yml](.github/workflows/ci.yml) · [.github/workflows/ci-mkosi-dev.yml](.github/workflows/ci-mkosi-dev.yml) · [.github/workflows/release-mkosi.yml](.github/workflows/release-mkosi.yml) · [SECURITY.md](SECURITY.md) · [CONTRIBUTING.md](CONTRIBUTING.md) | Action dipin *commit SHA*, validasi 8 modul YANG, 6 *adapter*, `orchestrator`, `ebpf`, `webui`, `cli`, boot QEMU dev (0 unit `FAILED`), SBOM SPDX, Trivy, kebijakan EU CRA Pasal 14, dan lisensi `Apache-2.0`. |

### Menjalankan Pengujian

```bash
# Seluruh 57 unit test (30 adapter, 16 orchestrator, 3 eBPF, 8 webui/cli)
npm test

# Validasi sintaks & dry-run installer / skrip lab
npm run build
bash scripts/minedge-install.sh --disk /dev/nvme0n1 --profile smb --dry-run
bash tests/lab/qemu-ab-smoke.sh --image build/out/minedge-os.raw --dry-run
bash tests/lab/flent-rrul-runner.sh --host 192.0.2.10 --profile 1gbps --dry-run
```

---

## Menjalankan Web Admin UI & Pratinjau Dokumen

Repositori ini menyertakan `preview.mjs` tanpa dependensi eksternal (`node:http`, `node:fs`, `node:path`) untuk menjalankan **Web Admin UI** sekaligus pembaca seluruh dokumen dan file konfigurasi di peramban:

```bash
node preview.mjs
```

Akses melalui `http://localhost:3000`:
- `/` — **Web Admin UI MinEdge** (aktivasi pertama admin, RBAC 5 peran, konfigurasi, diff & `commit confirm`)
- `/docs` — Arsitektur Utama **MinEdge**
- `/docs?doc=mkosi` — Spesifikasi `mkosi`, UKI & Partisi A/B
- `/docs?doc=yang` — Kontrak YANG, `sysrepo` & *Adapter*
- `/docs?doc=testing` — Rencana Uji & Kepatuhan
- `/docs?doc=status` — Status Implementasi & Log Progres
- `/docs?doc=runbook` — Runbook Builder Linux 7.3 LTS & Uji Lab
- `/docs?doc=console` — Spesifikasi Konsol Full-Stack & Paritas RouterOS
- `/docs?doc=audit` — Audit Arsitektur & Standar Industri
- `/docs?doc=overview` — Halaman `README.md` ini
- `/raw?doc=<id>` — Unduh/lihat Markdown mentah
- `/config?name=<file>` — Lihat template konfigurasi, skema YANG, unit `systemd`, skrip, atau CI workflow
- `/health` — Endpoint pemeriksaan status sederhana

---

## Standar & Pilar Utama

- **Kernel:** Murni **Linux 7.3 LTS** (AccECN *default*, Cache-Aware Scheduling, `sched_ext` cgroup sub-schedulers, Landlock UNIX/UDP, AppArmor *compressed policy*, XFS *self-healing*, OverlayFS id-mapped mounts).
- **Packaging & Integritas:** `mkosi` · UKI · EROFS/SquashFS + `dm-verity` · UEFI Secure Boot + TPM 2.0 · A/B *auto-rollback* (`systemd-bless-boot`).
- **Manajemen Terpusat:** `sysrepo` · YANG 1.1 / OpenConfig · NETCONF / RESTCONF / gNMI.
- **Kepatuhan & Validasi:** EU CRA (2024/2847) · ETSI EN 303 645 · NISTIR 8425A · RFC 7084/6092 · RPKI / RFC 9234 · RFC 2544/9004.

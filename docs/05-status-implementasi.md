# MinEdge — Status Implementasi & Log Progres Proyek

**Proyek:** MinEdge (`MinEdge OS`)  
**Versi:** 1.0  
**Diperbarui:** 25 Desember 2026  
**Target Kernel:** Linux 7.3 LTS (x86_64, UEFI)  
**Dokumen Induk:** `docs/arsitektur-all-in-one-router-linux-lts.md`

---

## 1. Ringkasan Status per Fase

Dokumen ini mencatat status nyata seluruh pekerjaan pada repositori **MinEdge**, membedakan secara tegas antara **artefak/prototipe yang sudah tervalidasi di CI** dan **tahap yang masih membutuhkan runtime Linux 7.3 LTS / perangkat keras uji**.

| Fase | Lingkup Pekerjaan | Status Saat Ini | Artefak & Verifikasi | Sisa Pekerjaan (Target Berikutnya) |
| :--- | :--- | :--- | :--- | :--- |
| **Fase 1 — OS, `mkosi` & Keamanan Dasar** | Spesifikasi A/B, Kconfig 7.3, `mkosi`, `mkosi.extra/`, `mkosi.repart/`, `sysctl`, unit `systemd`, installer, CI SBOM/Trivy | **Artefak, Overlay & Repart Siap · CI Hijau** | `configs/mkosi.conf`, `mkosi.extra/*`, `mkosi.repart/*`, `scripts/sync-mkosi-extra.sh`, `configs/kernel-7.3-minedge.config`, `configs/sysctl-router.conf`, `systemd/*`, `scripts/minedge-healthcheck.sh`, `scripts/minedge-factory-reset.sh`, `scripts/minedge-install.sh`, `.github/workflows/ci.yml` | Kompilasi kernel & build *image* nyata pada runner Linux 7.3 LTS (`release-mkosi.yml`), integrasi HSM/KMS *signing*, & uji boot QEMU/OVMF penuh. |
| **Fase 2 — *Data Plane*, Routing & HA** | Ruleset `nftables`, program XDP/eBPF, kompilator `fwd`/`netd`/`frr`/`ha`, skema XDP & HA | **Prototipe, XDP & Validasi Selesai** | `configs/nftables-baseline.conf`, `ebpf/*`, `adapters/minedge-fwd`, `adapters/minedge-netd`, `adapters/minedge-frr`, `adapters/minedge-ha`, `yang/minedge-firewall.yang`, `yang/minedge-xdp.yang`, `yang/minedge-ha.yang` | Kompilasi Clang/LLVM BPF bytecode + signing di Linux 7.3 LTS, konfigurasi runtime `tc`/`sch_cake`/L4S AccECN, serta uji failover VRRP/`conntrackd` langsung di VM/hardware. |
| **Fase 3 — Layanan *All-in-One*** | Skema YANG & kompilator layanan akses, DNS, DHCP, VPN | **Skema & Kompilator Selesai** | `yang/minedge-vpn.yang`, `yang/minedge-services.yang`, `yang/minedge-access.yang`, `adapters/minedge-svcd` (Unbound, Kea DHCPv4, WireGuard) | Layanan `accel-ppp` / FreeRADIUS / Jool NAT64 / StrongSwan runtime adapter penuh & integrasi isolasi *core* Suricata/`nDPI`. |
| **Fase 4 — Orkestrasi, *Observability* & Validasi** | YANG/RBAC, orkestrator `sysrepo`, telemetri, *harness* uji lab, kebijakan rilis | **Orkestrator, Prototipe & Lab Harness Siap** | `yang/minedge-system.yang`, `yang/minedge-telemetry.yang`, `orchestrator/*`, `adapters/minedge-obs`, `tests/lab/*`, `SECURITY.md`, `CONTRIBUTING.md`, `LICENSE` | Integrasi daemon `sysrepo`/NETCONF/gNMI nyata, Web UI/CLI + MFA/OIDC, serta eksekusi uji **RFC 2544/9004** (TRex + PTP) & **Flent RRUL**. |

---

## 2. Matriks Kesiapan Komponen Repositori

| Komponen | Lokasi | Unit Test / Validasi Otomatis | Status Eksekusi Nyata |
| :--- | :--- | :--- | :--- |
| **Dokumentasi Arsitektur & Spesifikasi** | `docs/` (6 dokumen) + `README.md` | Pratinjau otomatis via `preview.mjs` | Selesai |
| **Template Konfigurasi Fase 1** | `configs/` (4 file) | `nft -c -f` pada `nftables-baseline.conf` di CI | Menunggu build Linux 7.3 LTS |
| **Overlay & Partisi `mkosi`** | `mkosi.extra/` + `mkosi.repart/` (9 partisi, `_empty` Slot B) + `scripts/sync-mkosi-extra.sh` | Verifikasi staging & izin eksekusi `--verify` | Siap untuk `release-mkosi.yml` |
| **Program XDP/eBPF & Map Compiler** | `ebpf/` (`xdp_minedge_drop.c`, `xdp_minedge_common.h`, `Makefile`, `lib/compiler.mjs`) | **2 unit test** (`npm test`) + **`clang 21.1.6 -target bpf -Werror` hijau di CI** | Menunggu *signing* BPF produksi Linux 7.3 LTS |
| **Modul Skema YANG 1.1** | `yang/` (8 modul `.yang` + 2 JSON contoh) | Lulus `yanglint` (`libyang3-tools`) di CI | Siap diimpor ke `sysrepo` |
| **Prototipe *Adapter* Layanan** | `adapters/` (`netd`, `fwd`, `frr`, `ha`, `svcd`, `obs`) | **28/28 unit test** di `adapters/` (`37/37` total `npm test`) + *dry-run* CLI + `nft -c -f` | Siap disambungkan ke daemon `sysrepo` |
| **Orkestrator Transaksi `sysrepo`** | `orchestrator/` (`orchestrator.mjs`, `lib/adapters.mjs`, `lib/transaction.mjs`) | **7 unit test** (`npm test`, termasuk `isp-ops` -> `minedge-svcd` `accel-ppp.conf`) + *dry-run* CLI | Siap diintegrasikan ke binding `sysrepo` nyata |
| **Unit `systemd` & Skrip A/B / Installer** | `systemd/` + `scripts/` (4 skrip, label `minedge-os_<ver>` / `_empty`) | Lulus `bash -n`, `shellcheck`, & `--dry-run` `minedge-install.sh` | Menunggu uji disk/VM nyata |
| **Uji Lab (`QEMU`, `TRex`, `Flent`)** | `tests/lab/` (3 artefak) + `docs/06-runbook-builder-dan-lab.md` | Lulus `bash -n`, `shellcheck`, JSON check, `--dry-run`, & boot QEMU dev **0 unit `FAILED`** | Menunggu *hardware* lab & *image* `.raw` produksi |
| **CI/CD & Kepatuhan Publik** | `.github/workflows/`, `SECURITY.md`, `CONTRIBUTING.md`, `LICENSE` | `ci.yml` **#26**, `ci-mkosi-dev.yml` **#27/#28** (`796c5c8`) hijau (Node 24, `clang -target bpf`, SBOM SPDX + Trivy `v0.36.0`) | Aktif di `main` |

---

## 3. Catatan Tahap Pekerjaan (*Milestone Log*)

1. **Tahap 1 — Penetapan Arsitektur & Target Tunggal (`v3.1`):** mengunci **Linux 7.3 LTS**, membandingkan arsitektur terhadap router industri, menetapkan nama proyek **`MinEdge`**, dan membangun server pratinjau `preview.mjs`.
2. **Tahap 2 — Dokumentasi Turunan & Konfigurasi Fase 1:** menyusun spesifikasi `mkosi`/UKI/A/B (`02`), kontrak YANG/`sysrepo` (`03`), rencana uji & kepatuhan (`04`), serta 4 template dasar di `configs/`.
3. **Tahap 3 — Modul YANG Awal, A/B Scripts, CI/CD & `minedge-fwd`:** membuat 3 modul YANG awal, unit `systemd-sysupdate` & `minedge-healthcheck`, pipeline GitHub Actions, serta kompilator + *applier* rollback `minedge-fwd`.
4. **Tahap 4 — Ekspansi Adapter, Installer GPT & Penguatan CI:** menambah `minedge-ha` & `minedge-netd`, 3 modul YANG tahap 2, skrip `minedge-install.sh` (GUID DPS resmi), serta memin seluruh action CI ke *commit SHA*.
5. **Tahap 5 — Penuntasan 6 Adapter, 8 Modul YANG, Lab Harness & Dokumen Rilis:** menambah `minedge-frr`, `minedge-svcd`, `minedge-obs`, `minedge-xdp.yang`, `minedge-telemetry.yang`, `tests/lab/*`, `SECURITY.md`, `CONTRIBUTING.md`, dan `LICENSE` (Apache-2.0) dengan seluruh 21 unit test dan CI hijau.
6. **Tahap 6 — Pelacakan Progres & Sinkronisasi Checklist:** menambahkan `docs/05-status-implementasi.md` serta menandai status tervalidasi pada `docs/04` dan `docs/arsitektur-all-in-one-router-linux-lts.md`.
7. **Tahap 7 — Orkestrator Transaksi `sysrepo` (`orchestrator/`):** mengimplementasikan koordinasi commit berurutan (`10`→`60`), validasi pra-*apply*, *rollback* terbalik otomatis (`ABORT`), timeout ketat ≤ 10 detik per *adapter*, timer `commit confirm`, pemeriksaan RBAC 5 peran, CLI `--dry-run`, dan 7 unit test baru (`28/28` lulus).
8. **Tahap 8 — Overlay *Image* `mkosi.extra/` & Script Anti-Drift:** menambahkan drop-in *watchdog*, *journald*, hardening SSH *key-only*, profil AppArmor *least-privilege*, unit `minedge-orchestrator.service`, preset `10-minedge.preset`, skrip staging `scripts/sync-mkosi-extra.sh --verify`, serta menghubungkannya ke `configs/mkosi.conf`, `release-mkosi.yml`, dan `ci.yml`.
9. **Tahap 9 — Audit Referensi & Perbaikan Logika Bisnis:** memperbarui `mkosi.conf` (`ExtraTrees=mkosi.extra:/`, hapus `systemd-timesyncd` yang bentrok dengan `chrony`, pindahkan catatan `dm-verity` ke `mkosi.repart/`), menambah `ReadWritePaths=-/boot -/efi` di `minedge-healthcheck.service`, menambah `MatchPattern=minedge-os_@v` di unit `sysupdate.d/*`, memperbaiki `PARTLABEL` di `minedge-factory-reset.sh`, memasang `AppArmorProfile=minedge_adapters`, memperbaiki bug wildcard IPv6 `::` (`minedge-ha`), aturan ban SSH & pengecualian mark SQM `0x100` & guard `wan-management-enabled` & hapus tabel saat disabled (`minedge-fwd`), *auto-binding* VLAN tanpa mutasi input (`minedge-netd`), validasi CIDR/endpoint (`minedge-svcd`), serta penguatan RBAC `net-ops` & `rollback()` (`orchestrator`), disertai uji regresi (**32/32 lulus**).
10. **Tahap 10 — Program XDP/eBPF (`ebpf/`) & Definisi Partisi `mkosi.repart/`:** menambahkan `xdp_minedge_common.h`, `xdp_minedge_drop.c` (parsing VLAN/QinQ terbatas, LPM Trie IPv4/IPv6, *rate-limit* SYN/UDP per-CPU, counter `PERCPU_ARRAY`), `Makefile`, kompilator rencana map `ebpf/lib/compiler.mjs` + 2 unit test (**34/34 lulus**), serta 9 file partisi `systemd-repart` di `mkosi.repart/`.
11. **Tahap 11 — Upgrade Pin CI Node.js 24 & Gate Kompilasi BPF:** memperbarui *commit SHA* `actions/checkout` (`v7.0.1`), `actions/setup-node` (`v7.2.0`), dan `actions/upload-artifact` (`v7.0.2`) ke runtime `node24` pada `ci.yml` & `release-mkosi.yml`, serta menambahkan langkah kompilasi nyata `clang -target bpf` (`Run #11` hijau tanpa warning, `xdp_minedge_drop.bpf.o` lulus `-Wall -Wextra -Werror`).
12. **Tahap 12 — Penyelarasan Label `sysupdate`, Kompilator Fase 3 & Runbook Lab:** menyelaraskan label partisi Slot A/B pada `scripts/minedge-install.sh` (`--version`, default `minedge-os_0.1.0` & `_empty`) serta `mkosi.repart/{40,50,60}-*-b.conf`, menambahkan 4 kompilator Fase 3 ke `adapters/minedge-svcd` (StrongSwan IKEv2 `swanctl.conf`, Jool NAT64 JSON, `accel-ppp` PPPoE, FreeRADIUS `clients.conf` dengan proteksi Blast-RADIUS `require_message_authenticator = yes`), menyambungkan modul `minedge-access` ke `orchestrator/lib/adapters.mjs`, menambah 3 suite test baru (**37/37 lulus**), dan menyusun `docs/06-runbook-builder-dan-lab.md`.
13. **Tahap 13 — Workflow Dev `mkosi` & Smoke Test QEMU di `ubuntu-latest`:** menambahkan `.github/workflows/ci-mkosi-dev.yml` (`workflow_dispatch`, mode `repart-check` & `build-and-smoke` tanpa *self-hosted runner* / tanpa kunci produksi) dan mengeraskan `tests/lab/qemu-ab-smoke.sh` (salinan sementara `OVMF_VARS`, opsi `--ovmf-code`/`--ovmf-vars`, fallback `-cpu qemu64` saat `/dev/kvm` tidak tersedia).
14. **Tahap 14 — Perbaikan `mkosi 26` & Validasi Logika Bisnis Fase 3:** memperbaiki `configs/mkosi.conf` (`UnifiedKernelImages=auto`, pindah `WithNetwork`/`Environment` ke `[Build]`), menyesuaikan flag `mkosi 26` di `ci-mkosi-dev.yml` & `release-mkosi.yml` (+ `debian-archive-keyring`), memperbaiki sintaks `accel-ppp.conf` (`[common] max-sessions`, `[radius] timeout`, `dae-server` lokal tunggal, kalkulasi `gw-ip-address` bitwise untuk CIDR non-`/24`), memperketat validasi `StrongSwan`/`FreeRADIUS`/XDP (`ebpf/lib/compiler.mjs`), serta mengamankan `scripts/minedge-healthcheck.sh` dari *auto-rollback* palsu.
15. **Tahap 15 — Boot End-to-End QEMU/OVMF & Perbaikan Runtime `logind`/`unbound`:** memverifikasi `mkosi` dev image (Debian trixie `6.12.122`, unsigned) berhasil boot penuh di GitHub Actions (`Run #18`, ID `51820723876`) sampai `Debian GNU/Linux 13 minedge ttyS0` / `minedge login:` setelah menambah `CopyFiles=/boot:/` & `/efi:/` pada `mkosi.repart/00-esp.conf`, menonaktifkan `Encrypt=tpm2` hanya pada salinan dev CI, menambahkan `zstd --sparse`, mengecek izin `-r`/`-w` `/dev/kvm`, dan menghapus *false positive* regex OVMF.
16. **Tahap 16 — Verifikasi 0 Unit `FAILED` di CI (`796c5c8`):** mendeklarasikan `dns-root-data` secara eksplisit di `configs/mkosi.conf`, mengeraskan `minedge-unbound-state-init.service` & `unbound.service.d/10-minedge.conf` (`Requires=`, `StateDirectory=unbound`, `ExecStartPre=+` seed `root.key`, fallback `unbound-anchor`, tanpa *silent exit 0*), menonaktifkan `unbound-resolvconf.service` & `chronyd-restricted.service` di `10-minedge.preset`, menambah diagnostik Unbound/Chrony di `ci-mkosi-dev.yml`, serta menambah script `build`/`lint` di `package.json`. Setelah sempat membatalkan override `ExecStart` `chrony.service` yang memicu regresi di Run #26, verifikasi ulang di **`ci.yml` #26**, **`repart-check` #27**, dan **`build-and-smoke` #28 (`796c5c8`)** mengonfirmasi **0 unit `FAILED`** (`minedge-unbound-state-init`, `unbound`, `dbus`, `systemd-logind`, `nftables`, `frr` semua `OK`; tersisa 1 baris log non-fatal bawaan Debian Trixie `Could not open /etc/chrony.conf`).

---

## 4. Antrean Pekerjaan Berikutnya

1. **Eksekusi Produksi di Lingkungan Linux 7.3 LTS / Lab (di luar repositori):** siapkan *self-hosted runner* `minedge-builder`, tambahkan paket internal (`accel-ppp`, `sysrepo`, `netopeer2-server`), lakukan *signing* offline UKI/`dm-verity`/`xdp_minedge_drop.bpf.o`, pindahkan inisialisasi `Encrypt=tpm2` ke *first boot* perangkat target, jalankan `release-mkosi.yml`, serta *benchmarking* TRex RFC 2544/9004 & Flent RRUL mengikuti `docs/06-runbook-builder-dan-lab.md`.
2. **Opsional — Opsi Add-on & Diagnostik:** dokumentasikan opsi *add-on* terpisah (`systemd-sysext` / Podman Quadlet + AdGuard Home opsional untuk profil SMB/Home) serta rapikan pesan log `/etc/chrony.conf` bawaan paket Debian Trixie bila diperlukan.

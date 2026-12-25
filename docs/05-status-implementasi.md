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
| **Fase 1 — OS, `mkosi` & Keamanan Dasar** | Spesifikasi A/B, Kconfig 7.3, `mkosi`, `sysctl`, unit `systemd`, installer, CI SBOM/Trivy | **Artefak Siap · CI Hijau** | `configs/mkosi.conf`, `configs/kernel-7.3-minedge.config`, `configs/sysctl-router.conf`, `systemd/*`, `scripts/minedge-healthcheck.sh`, `scripts/minedge-factory-reset.sh`, `scripts/minedge-install.sh`, `.github/workflows/ci.yml` | Kompilasi kernel & build *image* nyata pada runner Linux 7.3 LTS (`release-mkosi.yml`), integrasi HSM/KMS *signing*, & uji boot QEMU/OVMF penuh. |
| **Fase 2 — *Data Plane*, Routing & HA** | Ruleset `nftables`, kompilator `fwd`/`netd`/`frr`/`ha`, skema XDP & HA | **Prototipe & Validasi Sintaks Selesai** | `configs/nftables-baseline.conf`, `adapters/minedge-fwd`, `adapters/minedge-netd`, `adapters/minedge-frr`, `adapters/minedge-ha`, `yang/minedge-firewall.yang`, `yang/minedge-xdp.yang`, `yang/minedge-ha.yang` | Program C XDP/eBPF (`signed BPF`), konfigurasi runtime `tc`/`sch_cake`/L4S AccECN, serta uji failover VRRP/`conntrackd` langsung di VM/hardware. |
| **Fase 3 — Layanan *All-in-One*** | Skema YANG & kompilator layanan akses, DNS, DHCP, VPN | **Skema & Kompilator Selesai** | `yang/minedge-vpn.yang`, `yang/minedge-services.yang`, `yang/minedge-access.yang`, `adapters/minedge-svcd` (Unbound, Kea DHCPv4, WireGuard) | Layanan `accel-ppp` / FreeRADIUS / Jool NAT64 / StrongSwan runtime adapter penuh & integrasi isolasi *core* Suricata/`nDPI`. |
| **Fase 4 — Orkestrasi, *Observability* & Validasi** | YANG/RBAC, telemetri, *harness* uji lab, kebijakan rilis | **Kontrak, Prototipe & Lab Harness Siap** | `yang/minedge-system.yang`, `yang/minedge-telemetry.yang`, `adapters/minedge-obs`, `tests/lab/*`, `SECURITY.md`, `CONTRIBUTING.md`, `LICENSE` | Orkestrator transaksi `sysrepo` (`commit confirm`), Web UI/CLI + MFA/OIDC, serta eksekusi uji **RFC 2544/9004** (TRex + PTP) & **Flent RRUL**. |

---

## 2. Matriks Kesiapan Komponen Repositori

| Komponen | Lokasi | Unit Test / Validasi Otomatis | Status Eksekusi Nyata |
| :--- | :--- | :--- | :--- |
| **Dokumentasi Arsitektur & Spesifikasi** | `docs/` (5 dokumen) + `README.md` | Pratinjau otomatis via `preview.mjs` | Selesai |
| **Template Konfigurasi Fase 1** | `configs/` (4 file) | `nft -c -f` pada `nftables-baseline.conf` di CI | Menunggu build Linux 7.3 LTS |
| **Modul Skema YANG 1.1** | `yang/` (8 modul `.yang` + 2 JSON contoh) | Lulus `yanglint` & `yanglint -t config` di CI | Siap diimpor ke `sysrepo` |
| **Prototipe *Adapter* Layanan** | `adapters/` (`netd`, `fwd`, `frr`, `ha`, `svcd`, `obs`) | **21/21 unit test** (`npm test`) + *dry-run* CLI + `nft -c -f` | Siap disambungkan ke daemon `sysrepo` |
| **Unit `systemd` & Skrip A/B / Installer** | `systemd/` + `scripts/` (3 skrip) | Lulus `bash -n`, `shellcheck`, & `--dry-run` `minedge-install.sh` | Menunggu uji disk/VM nyata |
| **Uji Lab (`QEMU`, `TRex`, `Flent`)** | `tests/lab/` (3 artefak) | Lulus `bash -n`, `shellcheck`, JSON check, & `--dry-run` | Menunggu *hardware* lab & *image* `.raw` |
| **CI/CD & Kepatuhan Publik** | `.github/workflows/`, `SECURITY.md`, `CONTRIBUTING.md`, `LICENSE` | CI SHA-pinned hijau (SBOM SPDX + Trivy `v0.36.0`) | Aktif di `main` |

---

## 3. Catatan Tahap Pekerjaan (*Milestone Log*)

1. **Tahap 1 — Penetapan Arsitektur & Target Tunggal (`v3.1`):** mengunci **Linux 7.3 LTS**, membandingkan arsitektur terhadap router industri, menetapkan nama proyek **`MinEdge`**, dan membangun server pratinjau `preview.mjs`.
2. **Tahap 2 — Dokumentasi Turunan & Konfigurasi Fase 1:** menyusun spesifikasi `mkosi`/UKI/A/B (`02`), kontrak YANG/`sysrepo` (`03`), rencana uji & kepatuhan (`04`), serta 4 template dasar di `configs/`.
3. **Tahap 3 — Modul YANG Awal, A/B Scripts, CI/CD & `minedge-fwd`:** membuat 3 modul YANG awal, unit `systemd-sysupdate` & `minedge-healthcheck`, pipeline GitHub Actions, serta kompilator + *applier* rollback `minedge-fwd`.
4. **Tahap 4 — Ekspansi Adapter, Installer GPT & Penguatan CI:** menambah `minedge-ha` & `minedge-netd`, 3 modul YANG tahap 2, skrip `minedge-install.sh` (GUID DPS resmi), serta memin seluruh action CI ke *commit SHA*.
5. **Tahap 5 — Penuntasan 6 Adapter, 8 Modul YANG, Lab Harness & Dokumen Rilis:** menambah `minedge-frr`, `minedge-svcd`, `minedge-obs`, `minedge-xdp.yang`, `minedge-telemetry.yang`, `tests/lab/*`, `SECURITY.md`, `CONTRIBUTING.md`, dan `LICENSE` (Apache-2.0) dengan seluruh 21 unit test dan CI hijau.
6. **Tahap 6 — Pelacakan Progres & Sinkronisasi Checklist:** menambahkan `docs/05-status-implementasi.md` serta menandai status tervalidasi pada `docs/04` dan `docs/arsitektur-all-in-one-router-linux-lts.md`.

---

## 4. Antrean Pekerjaan Berikutnya

1. **Orkestrator Transaksi `sysrepo` (`orchestrator/`):** koordinasi commit berurutan (`10`→`60`), *rollback* lintas *adapter*, dan timer `commit confirm`.
2. **Overlay *Image* `mkosi.extra/`:** memetakan seluruh `configs/`, `systemd/`, `scripts/`, dan profil AppArmor ke struktur paket root *image* `mkosi`.
3. **Program XDP/eBPF (`ebpf/`):** implementasi C `xdp_minedge_drop.c` + *BPF map* untuk daftar blokir dan *rate-limit* SYN/UDP.
4. **Build & Uji Nyata di Linux 7.3 LTS:** eksekusi `release-mkosi.yml`, verifikasi boot A/B di QEMU/KVM, dan *benchmarking* TRex RFC 2544/9004 + Flent RRUL.

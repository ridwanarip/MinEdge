# MinEdge — Rencana Uji & Checklist Kepatuhan Industri

**Proyek:** MinEdge (`MinEdge OS`)  
**Versi:** 1.0  
**Diperbarui:** 26 Desember 2026  
**Standar Acuan:** RFC 2544 · RFC 9004 · IEEE 1588 PTP · EU CRA (2024/2847) · ETSI EN 303 645 · NISTIR 8425A · RFC 7084/6092  
**Dokumen Induk:** `docs/arsitektur-all-in-one-router-linux-lts.md`

---

## 1. Rencana Pengujian Performa & Stabilitas

### 1.1 *Benchmarking* RFC 2544 & RFC 9004
Gunakan **Cisco TRex** (*traffic generator* terpisah) dan sinkronisasi **IEEE 1588 PTP (`ptp4l` + `phc2sys` + PHC *hardware timestamping*)** antara *generator* dan **MinEdge** (DUT):

| Uji | Metodologi | Ukuran Frame | Kriteria Lulus Target (x86_64) |
| :--- | :--- | :--- | :--- |
| **Throughput** | *Zero packet loss* (< 0.001%) selama 60 detik per ukuran frame | 64, 128, 256, 512, 1024, 1280, 1518 byte + IMIX | Mendekati *line-rate* NIC pada ≥ 512 byte / IMIX; target 10G/40G sesuai profil *hardware*. |
| **Latency & Jitter** | Pengukuran *one-way delay* (OWD) via *hardware timestamp* PTP saat 80% & 100% beban | 64 byte, IMIX, 1518 byte | P99 latency stabil tanpa lonjakan tak terduga saat trafik *control plane* aktif. |
| **Frame Loss Rate** | Penyapuan beban 10% → 100% (langkah 10%) | 64 byte & IMIX | Degradasi linier terkendali tanpa *lockup* atau *softirq starvation*. |
| **Back-to-Back (RFC 9004)** | Perhitungan durasi *burst* maksimum bebas *drop* menggunakan rumus RFC 9004 | 64 byte & 1518 byte | Hasil *repeatable* (variasi ≤ 5% pada 5 kali pengulangan). |

> **Aturan Wajib:** Seluruh uji RFC 2544/9004 dijalankan **bersamaan dengan trafik *control plane* aktif** (sesi BGP penuh/parsial, *sync* PTP, *stream* gNMI 1 detik, dan *logging* syslog TLS) serta dengan **AccECN *default* aktif** di Linux 7.3 LTS.

### 1.2 Uji *Bufferbloat* & AQM (**Flent** RRUL)
- Jalankan **Flent** (`rrul`) pada profil WAN 100 Mbps, 1 Gbps, dan 2.5 Gbps (download + upload simultan + *probe* ICMP/UDP).
- **Kriteria lulus:** kenaikan latensi rata-rata saat saturasi penuh **≤ +5 ms** (*grade A/A+*) untuk **`sch_cake` / FQ-CoDel** dan tervalidasi penandaan ECN pada alur **L4S + AccECN (RFC 9768)**.

### 1.3 Uji *Fast Path* & Keamanan Data Plane
- **XDP DDoS Drop:** suntikkan trafik SYN flood / amplifikasi UDP 64-byte via TRex; pastikan program **signed XDP** membuang paket sebelum alokasi `sk_buff` tanpa menjatuhkan sesi LAN→WAN sah.
- **Isolasi `sched_ext` & CAS:** jalankan Suricata/`nDPI` pada beban penuh dan pastikan latensi P99 *forwarding* pada *core* terisolasi tetap terjaga.

### 1.4 Uji *High Availability*, *Config Rollback* & *OTA A/B*
| Skenario Uji | Prosedur | Kriteria Lulus |
| :--- | :--- | :--- |
| **VRRP + `conntrackd` Failover** | Putus paksa link node `MASTER` saat transfer TCP/iPerf3 & VPN aktif | Perpindahan ke `BACKUP` dalam ≤ 1–3 detik (BFD sub-detik untuk routing); sesi TCP bertahan. |
| **Transaksi `commit confirm`** | Terapkan aturan firewall yang memutus SSH tanpa konfirmasi | `sysrepo` otomatis mengembalikan *running config* saat timer habis. |
| **Pembaruan A/B Gagal** | Pasang *image* Slot B dengan `minedge-healthcheck` sengaja gagal | `systemd-bless-boot` otomatis mengembalikan perangkat ke Slot A setelah batas *tries* habis. |
| **Hardware Watchdog & `kdump`** | Simulasikan *kernel hang* / *panic* di lingkungan uji | `vmcore` tersimpan utuh di `LOG_CRASH` dan perangkat pulih otomatis tanpa intervensi manusia. |

---

## 2. Checklist Kepatuhan Standar & Regulasi

> **Keterangan Status:** `[x]` menandakan kontrol desain, skema, skrip, atau pemeriksaan statis/CI di repositori sudah selesai dan tervalidasi; `[ ]` menandakan item masih membutuhkan *build image* Linux 7.3 LTS nyata, kunci HSM, atau pengujian di *hardware* lab. Detail lengkap tersedia di `docs/05-status-implementasi.md`.

### 2.1 EU Cyber Resilience Act (*Regulation (EU) 2024/2847*)
- [x] **Klasifikasi tercatat:** produk router/modem = **Class I**; fungsi firewall/IDS terpadu = **Class II** (terdokumentasi di arsitektur & rencana uji).
- [x] **Gate CVE CI/CD aktif (`Trivy`):** pemindaian repositori di `.github/workflows/ci.yml` gagal otomatis bila ditemukan CVE *Critical/High* (untuk *image* OS penuh diverifikasi saat build `mkosi`).
- [x] **SBOM resmi tersedia (tahap repositori):** `anchore/sbom-action` menghasilkan `minedge-repo.spdx.json` di CI; SBOM *image* penuh disiapkan di `release-mkosi.yml`.
- [x] **Prosedur pelaporan kerentanan (Pasal 14):** kebijakan respons ≤ 24 jam / ≤ 72 jam & target dukungan 5 tahun terdokumentasi di `SECURITY.md` (jalur ENISA produksi disiapkan saat komersialisasi).
- [x] **Secure-by-default (desain & skema):** manajemen WAN mati default, SSH *password auth* mati, serta UPnP/Hotspot/IDS nonaktif secara default di `configs/nftables-baseline.conf` dan `yang/minedge-*.yang`.

### 2.2 ETSI EN 303 645 (*& TS 103 701*)
- [x] **Tanpa *default password* universal (desain):** `RootPassword=` kosong sengaja dihapus dari `configs/mkosi.conf` (karena mengunci `root` di Debian Trixie); provisioning memakai `mkosi.rootpw` (`hashed:<sha512>`, mode `0600`) atau *wizard first-boot* tanpa *Autologin=yes*, dan Web Admin UI mewajibkan aktivasi kata sandi admin pertama (`scrypt`).
- [x] **Vulnerability Disclosure Policy (VDP):** dipublikasikan di `SECURITY.md`.
- [ ] **Pembaruan perangkat lunak aman (*end-to-end*):** konfigurasi `systemd-sysupdate` & `dm-verity` sudah siap (`systemd/sysupdate.d/*`), menunggu kunci *signing* HSM/KMS dan uji *anti-downgrade* di *image* Linux 7.3 LTS.
- [ ] **Integritas & kerahasiaan data (*runtime*):** skema TLS 1.3 & partisi `STATE` LUKS2 + TPM 2.0 sudah dirancang (`docs/02`), menunggu uji provisioning TPM 2.0 pada perangkat nyata.

### 2.3 NISTIR 8425A & Keamanan IPv6 (RFC 7084 / RFC 6092)
- [x] **Batas waktu sesi & proteksi *brute-force*:** didefinisikan di `minedge-system.yang` (`session-timeout-seconds`) dan set dinamis SSH di `configs/nftables-baseline.conf` + `adapters/minedge-fwd`.
- [x] **Secure Factory Reset (skrip):** `scripts/minedge-factory-reset.sh` menghapus keyslot LUKS2, membersihkan TPM2, serta memformat ulang `STATE`/`LOG_CRASH` (perlu uji *live* pada partisi LUKS2 nyata).
- [x] **Sakelar granular:** kontrol eksplisit untuk `upnp`, `wan-management-enabled`, dan kebijakan antar-zona tersedia di skema YANG.
- [x] **IPv6 *default-drop inbound*:** rantai `input` & `forward` `policy drop` dengan izin ICMPv6/ND esensial terverifikasi sintaksnya lewat `nft -c -f` di CI.

### 2.4 Keamanan Routing (RFC 6811, 7454, 9234)
- [x] Validasi origin **RPKI (ROA)** & penolakan rute `Invalid` diimplementasikan di kompilator `adapters/minedge-frr`.
- [x] ***Prefix filtering*, *max-prefix limit*, dan GTSM (`ttl-security`)** didukung dan diuji unit pada `adapters/minedge-frr`.
- [x] Peran BGP (**RFC 9234 `local-role`**) diimplementasikan dan divalidasi pada `adapters/minedge-frr`.
- [x] Skema, kode C XDP, & konfigurasi kernel **Signed BPF enforcement** siap (`ebpf/xdp_minedge_drop.c` lulus `clang -target bpf -Werror` di CI, `yang/minedge-xdp.yang`, `configs/kernel-7.3-minedge.config`; menunggu *signing* kunci produksi & uji runtime Linux 7.3 LTS).

---

## 3. Gerbang Rilis CI/CD (*Release Gate*)

Setiap *tag* rilis **MinEdge** hanya boleh dipublikasikan apabila:
1. [ ] Build **`mkosi`** *reproducible* sukses (`release-mkosi.yml`) dan UKI serta *root hash* `dm-verity` berhasil ditandatangani (menunggu runner Linux 7.3 LTS & kunci HSM).
2. [x] Pemindaian **`Syft` + `Trivy`** di `.github/workflows/ci.yml` menghasilkan SBOM SPDX dan lulus tanpa CVE *Critical/High* pada repositori.
3. [ ] Suite uji otomatis **QEMU/KVM** (boot A/B, *rollback*, `sysrepo` *commit confirm*, smoke test FRR/WireGuard/Unbound) lulus 100% — *harness* `tests/lab/qemu-ab-smoke.sh` siap, **boot QEMU/OVMF dev** (`ci-mkosi-dev.yml`) sudah lulus **0 unit `FAILED`**, serta validasi `shellcheck`, `yanglint`, `nft -c`, `clang -target bpf`, dan **57/57 unit test** (30 adapter, 16 orchestrator, 3 eBPF, 8 Web UI/CLI) sudah lulus.
4. [ ] Laporan regresi **RFC 2544/9004** dan **Flent** terlampir pada catatan rilis — profil `tests/lab/trex-rfc2544-profile.json` & `tests/lab/flent-rrul-runner.sh` siap dijalankan di lab.

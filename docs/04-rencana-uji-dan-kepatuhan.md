# MinEdge — Rencana Uji & Checklist Kepatuhan Industri

**Proyek:** MinEdge (`MinEdge OS`)  
**Versi:** 1.0  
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

### 2.1 EU Cyber Resilience Act (*Regulation (EU) 2024/2847*)
- [ ] **Klasifikasi tercatat:** produk router/modem = **Class I**; fungsi firewall/IDS terpadu = **Class II** (siapkan jalur penilaian pihak ketiga bila relevan).
- [ ] **Zero known exploitable vulnerabilities** pada *image* rilis (`Trivy` / `Grype` *gate* di CI/CD).
- [ ] **SBOM resmi tersedia** (*SPDX* & *CycloneDX*) untuk setiap rilis `MinEdge` (termasuk versi kernel 7.3.x, FRR, `nftables`, OpenSSL, Kea, Unbound).
- [ ] **Dukungan keamanan minimum 5 tahun** dan prosedur pelaporan kerentanan (CSIRT/ENISA) terdokumentasi.
- [ ] **Secure-by-default:** semua port manajemen nonaktif di antarmuka WAN; layanan opsional (UPnP, Hotspot, IDS) mati sampai diaktifkan admin.

### 2.2 ETSI EN 303 645 (*& TS 103 701*)
- [ ] **Tanpa *default password* universal** (wajib unik per perangkat atau ditetapkan saat *onboarding*).
- [ ] **Vulnerability Disclosure Policy (VDP)** publik beserta kontak keamanan.
- [ ] **Pembaruan perangkat lunak aman** (bertanda tangan kriptografi, verifikasi `dm-verity`, anti-*downgrade*).
- [ ] **Integritas & kerahasiaan data** (TLS 1.3 RFC 8446, SSH *key-only*, partisi `STATE` terenkripsi LUKS2 + TPM 2.0).

### 2.3 NISTIR 8425A & Keamanan IPv6 (RFC 7084 / RFC 6092)
- [ ] **Batas waktu sesi & proteksi *brute-force*** pada Web UI, CLI/SSH, dan API (`nftables` *dynamic rate-limit*).
- [ ] **Secure Factory Reset:** menghapus total kunci LUKS/TPM, sertifikat, konfigurasi, dan log lokal.
- [ ] **Sakelar granular** untuk UPnP, manajemen jarak jauh, dan *port forwarding*.
- [ ] **IPv6 *default-drop inbound*** pada rantai `forward` & `input` WAN (`configs/nftables-baseline.conf`), sementara pesan ICMPv6/ND esensial tetap diizinkan aman.

### 2.4 Keamanan Routing (RFC 6811, 7454, 9234)
- [ ] Validasi origin **RPKI (ROA)** aktif: rute `Invalid` ditolak secara default.
- [ ] ***Prefix filtering*, *max-prefix limit*, dan GTSM** diterapkan pada seluruh sesi eBGP.
- [ ] Peran BGP (**RFC 9234**) aktif untuk pencegahan *route leak*.
- [ ] **Signed BPF enforcement** aktif sehingga program XDP tak bertanda tangan ditolak kernel.

---

## 3. Gerbang Rilis CI/CD (*Release Gate*)

Setiap *tag* rilis **MinEdge** hanya boleh dipublikasikan apabila:
1. Build **`mkosi`** *reproducible* sukses dan UKI serta *root hash* `dm-verity` berhasil ditandatangani.
2. Pemindaian **`Syft` + `Trivy`** menghasilkan SBOM tanpa CVE *Critical/High* yang belum dimitigasi.
3. Suite uji otomatis **QEMU/KVM** (boot A/B, *rollback*, `sysrepo` *commit confirm*, `nft -c`, smoke test FRR/WireGuard/Unbound) lulus 100%.
4. Laporan regresi **RFC 2544/9004** dan **Flent** (jika menyentuh kernel/network config) terlampir pada catatan rilis.

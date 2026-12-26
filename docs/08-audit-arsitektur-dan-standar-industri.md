# MinEdge — Catatan Audit Arsitektur & Perbandingan Standar Industri

**Proyek:** MinEdge (`MinEdge OS`)  
**Versi:** 1.0  
**Tanggal:** 26 Desember 2026  
**Target Kernel:** Linux 7.3 LTS (x86_64, UEFI — resmi ditetapkan LTS 22 Desember 2026)  
**Dokumen Terkait:** `docs/03-kontrak-yang-sysrepo-adapter.md`, `docs/05-status-implementasi.md`, `docs/07-spesifikasi-konsol-full-stack.md`

---

## 1. Ringkasan Eksekutif

Audit ini membandingkan implementasi nyata repositori **MinEdge** terhadap praktik standar industri pada router modern (**FRRouting**, **VyOS**, **Junos**, **SONiC**, **MikroTik RouterOS**, dan **OpenWrt**) serta spesifikasi resmi **IETF RFC**, **freedesktop/systemd**, **Netfilter/nftables**, **CESNET sysrepo**, dan **kernel.org**.

Secara umum, **fondasi keamanan OS immutable** dan **default hardening jaringan** MinEdge sudah berada di atas rata-rata router komersial. Namun, ditemukan **6 celah teknis/arsitektur penting** yang perlu dibereskan sebelum produksi penuh agar tidak memicu *session flap*, konflik pengelola interface, *split-brain* datastore, atau kegagalan rollback saat gangguan.

---

## 2. Daftar Temuan Audit & Rekomendasi Perbaikan

| # | Temuan di Repositori | Lokasi File | Dampak Operasional | Standar Industri / Perbaikan | Prioritas |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **A1** | **`interfaces` & `routing` belum memiliki skema YANG** | `yang/*.yang`, `orchestrator/lib/sysrepo-bridge.mjs` (`MINEDGE_YANG_MODULES`) | Saat `syncFromSysrepo()` aktif di OS nyata, data `interfaces` dan `routing` tidak ikut diekspor dari `sysrepo` dan berisiko *split-brain* dengan JSON di `router-store.mjs`. | Adopsi model standar **NMDA**: **`ietf-interfaces` (RFC 8343)** dan **`ietf-routing` (RFC 8349)** (atau modul khusus `minedge-interfaces`/`minedge-routing`), lalu daftarkan ke `MINEDGE_YANG_MODULES`. | **Kritis** |
| **A2** | **Reload FRR memakai `systemctl reload-or-restart frr.service`** | `orchestrator/lib/sysrepo-bridge.mjs` (`SERVICE_RELOAD_ALLOWLIST`) | Mengubah `frr.conf` berisiko me-restart daemon dan memutus sesi BGP/OSPF (*session flap*) saat operasi rutin. | Gunakan reload *hitless* berbasis delta via **`/usr/lib/frr/frr-reload.py --test --input /etc/frr/frr.conf`** lalu **`--reload`**, dipadukan dengan BGP/OSPF **Graceful Restart (RFC 4724)**. | **Kritis** |
| **A3** | **`commit confirm` hanya disimpan di memori proses Node.js** | `orchestrator/lib/transaction.mjs` (`setTimeout`) | Bila proses Node.js *crash*, OOM, atau perangkat *reboot* saat *pending confirm*, *auto-rollback* tidak pernah berjalan. | Ikuti mekanisme **`confirmed-commit` dengan `<persist>` / `persist-id` (RFC 6241 §8.3–8.4)** — simpan state pending rollback ke disk dan jadwalkan watchdog di luar proses aplikasi (mis. `systemd-run --on-active=...` atau timer persisten). | **Kritis** |
| **A4** | **Konflik pengelola WireGuard: `wg-quick@` vs `systemd-networkd`** | `orchestrator/lib/sysrepo-bridge.mjs`, `adapters/minedge-netd` | Mencampur `systemd-networkd` (physical/VLAN/bond) dan `wg-quick@<iface>.service` (WireGuard) mudah menyebabkan konflik VRF, MTU, `RouteTable`, dan *fwmark*. | Kelola WireGuard secara native di **`systemd-networkd`** menggunakan unit **`.netdev` (`Kind=wireguard`)** + **`PrivateKeyFile=` / systemd credentials** dan pasangan `.network`. | **Tinggi** |
| **A5** | **`flush ruleset` global pada baseline firewall** | `configs/nftables-baseline.conf` | Menghapus seluruh tabel `nftables` kernel dari semua *family* (termasuk tabel milik komponen lain seperti container, `jool`, atau `iptables-nft`). | Ganti dengan **`destroy table inet minedge`** (*nftables* ≥ 1.0.7, Linux ≥ 6.3) di awal transaksi agar bersifat atomik, terisolasi pada tabel MinEdge saja, dan tetap sukses saat boot pertama ketika tabel belum ada. | **Tinggi** |
| **A6** | **Control plane Node.js & jembatan `sysrepo` berbasis CLI** | `orchestrator/*`, `webui/lib/router-store.mjs`, `configs/mkosi.conf` | Jejak memori lebih besar dibanding daemon C/C++/Rust/Python, tidak memakai binding native `libsysrepo`, paket `nodejs` belum aktif di `mkosi.conf`, dan Web UI masih menulis ke `.minedge-runtime/router-state.json` (bukan datastore `sysrepo` langsung). | Jangka pendek: aktifkan `nodejs` pada profil full image dan buat mode *live bridge* satu sumber kebenaran ke `sysrepo`. Jangka panjang: evaluasi migrasi daemon *orchestrator* ke **C/C++ (`sysrepo-cpp`), Rust (`sysrepo-rs`), atau Python (`sysrepo-python`)** berbasis **`libsysrepo`**. | **Menengah** |
| **A7** | **Kesenjangan validasi kernel `7.3 LTS` vs CI dev `6.12 LTS`** | `configs/kernel-7.3-minedge.config`, `.github/workflows/ci-mkosi-dev.yml` | Linux 7.3 LTS sudah resmi ditetapkan (22 Des 2026), tetapi CI dev masih boot pada kernel Debian 13 (`6.12 LTS`). Beberapa simbol Kconfig (`CONFIG_BPF_SIGNATURE`, `CONFIG_NET_PSP`) masih menunggu verifikasi `make olddefconfig` pada source tree 7.3. | Tambahkan job/runner builder dengan source tree **Linux 7.3 LTS** (`release-mkosi.yml`) untuk memverifikasi seluruh simbol Kconfig dan *signed BPF* secara nyata. | **Menengah** |
| **A8** | **Kelengkapan fitur harian & telemetri live UI** | `webui/public/app.js` | Belum menyediakan form penuh untuk seluruh modul YANG, DNAT/Port-Forward, Static DHCP Lease, QoS `sch_cake`, BGP peer editor, serta inspektor runtime *live*. | Ikuti peta jalan **Fase U1 → U2 → U3** yang sudah ditetapkan di `docs/07-spesifikasi-konsol-full-stack.md`. | **Menengah** |

---

## 3. Catatan Kelebihan MinEdge Dibanding Banyak Router Industri

Untuk penilaian yang berimbang, beberapa desain MinEdge saat ini sudah **lebih modern atau lebih ketat** dibanding bawaan pabrik router populer (seperti MikroTik RouterOS, OPNsense, atau VyOS klasik):

1. **OS Immutable & Verified Boot:** kombinasi **EROFS + `dm-verity` + UKI + Partisi A/B (`systemd-sysupdate`) + `lockdown=integrity` + TPM2** menghilangkan risiko modifikasi rootfs diam-diam dan mempermudah *auto-rollback* saat upgrade gagal.
2. **Hardening Protokol Jaringan Default:**
   * **`bgp ebgp-requires-policy`** aktif default (mencegah *route leak* / salah sebar prefix sesuai **RFC 8212**).
   * **`require_message_authenticator = yes`** aktif default pada FreeRADIUS (mitigasi **Blast-RADIUS / CVE-2024-3596**).
   * **IPv6 default-drop inbound** pada zona WAN sesuai **RFC 7084 / RFC 6092**.
3. **Disiplin Keamanan Kontrol Akses:** *zero default password* (aktivasi pertama dengan `scrypt`), SSH *key-only*, token Bearer hanya di memori browser, serta eksekusi perintah OS bebas *shell injection* (`execFile` + *allowlist*).

---

## 4. Referensi Standar Industri Terbaru

1. **IETF RFC 8342 — Network Management Datastore Architecture (NMDA):**  
   Pemisahan tegas datastore konfigurasi (`<candidate>`, `<running>`, `<intended>`) dan status operasional (`<operational>`).  
   https://www.rfc-editor.org/rfc/rfc8342
2. **IETF RFC 8343 — A YANG Data Model for Interface Management (`ietf-interfaces`):**  
   Model standar industri untuk manajemen antarmuka jaringan berbasis NMDA.  
   https://www.rfc-editor.org/rfc/rfc8343
3. **IETF RFC 8349 — A YANG Data Model for Routing Management (`ietf-routing`):**  
   Arsitektur YANG inti untuk manajemen tabel routing, *static routes*, dan protokol IPv4/IPv6 unicast.  
   https://www.rfc-editor.org/rfc/rfc8349
4. **IETF RFC 6241 — Network Configuration Protocol (NETCONF) (`:confirmed-commit` & `persist`):**  
   Mekanisme *confirmed commit* dengan parameter `<persist>` / `persist-id` agar rollback tetap berjalan meski sesi manajemen terputus.  
   https://www.rfc-editor.org/rfc/rfc6241
5. **FRRouting Documentation — `frr-reload.py` (Hitless Configuration Reload):**  
   Panduan resmi reload berbasis delta (`--test` dan `--reload`) untuk menghindari pemutusan sesi BGP/OSPF.  
   https://docs.frrouting.org/en/latest/setup.html#frr-reload-py
6. **systemd Manual — `systemd.netdev(5)` (Native WireGuard):**  
   Referensi resmi konfigurasi `Kind=wireguard`, `PrivateKeyFile=`, `[WireGuardPeer]`, dan `RouteTable=` langsung di `systemd-networkd`.  
   https://www.freedesktop.org/software/systemd/man/latest/systemd.netdev.html
7. **Netfilter / `nftables` — Atomic Rule Replacement & `destroy table` (nftables ≥ 1.0.7, Linux ≥ 6.3):**  
   Dokumentasi resmi transaksi atomik `nft -f` serta penggunaan `destroy table` untuk penghapusan idempoten tanpa menghapus tabel lain.  
   https://wiki.nftables.org/wiki-nftables/index.php/Atomic_rule_replacement
8. **CESNET `sysrepo` & `Netopeer2` Official Documentation:**  
   Arsitektur datastore YANG berbasis `libsysrepo` (C API beserta binding `sysrepo-cpp`, `sysrepo-python`, dan komunitas `sysrepo-rs`) serta server NETCONF `Netopeer2`.  
   https://www.sysrepo.org/ · https://github.com/sysrepo/sysrepo · https://github.com/CESNET/netopeer2
9. **kernel.org — Status Kernel LTS Aktif (2026):**  
   **Linux 7.3** resmi ditetapkan sebagai rilis LTS 2026 (22 Desember 2026, proyeksi EOL Oktober 2028), berdampingan dengan **6.18 LTS** dan **6.12 LTS** (kernel bawaan Debian 13 Trixie).  
   https://www.kernel.org/category/releases.html
10. **Referensi Keamanan Protokol yang Sudah Diadopsi MinEdge:**  
    * **RFC 8212** (Default EBGP Route Propagation Behavior without Policies) — https://www.rfc-editor.org/rfc/rfc8212  
    * **RFC 4724** (Graceful Restart Mechanism for BGP) — https://www.rfc-editor.org/rfc/rfc4724  
    * **RFC 7084 / RFC 6092** (IPv6 Edge Router & Simple Security) — https://www.rfc-editor.org/rfc/rfc7084 · https://www.rfc-editor.org/rfc/rfc6092  
    * **CVE-2024-3596** (Blast-RADIUS / RADIUS `Message-Authenticator`) — https://www.blastradius.fail/

---

## 5. Urutan Perbaikan yang Disarankan

1. **Gelombang 1 — Kepatuhan Control Plane (`A1`, `A2`, `A4`, `A5`):**
   * Tambah skema YANG `interfaces` & `routing` (berbasis RFC 8343/8349) dan daftarkan di `MINEDGE_YANG_MODULES`.
   * Ganti reload FRR di `sysrepo-bridge.mjs` ke `frr-reload.py --test` + `--reload`.
   * Pindahkan pengelolaan WireGuard dari `wg-quick@` ke `.netdev` / `.network` native `systemd-networkd`.
   * Ganti `flush ruleset` di `configs/nftables-baseline.conf` menjadi `destroy table inet minedge`.
2. **Gelombang 2 — Ketahanan Transaksi (`A3`, `A6`):**
   * Persistensikan status `commit confirm` (`persist-id`) ke disk + penjadwal rollback eksternal (`systemd-run` / watchdog) di luar memori proses Node.js.
   * Rancang sinkronisasi dua arah Web UI/CLI dengan `sysrepo` nyata (dan evaluasi binding native `libsysrepo` untuk jangka panjang).
3. **Gelombang 3 — Validasi Linux 7.3 LTS & Paritas Konsol (`A7`, `A8`):**
   * Verifikasi `configs/kernel-7.3-minedge.config` dengan `make olddefconfig` pada runner builder Linux 7.3 LTS.
   * Eksekusi perluasan fitur konsol **Fase U1 → U2 → U3** sesuai `docs/07-spesifikasi-konsol-full-stack.md`.

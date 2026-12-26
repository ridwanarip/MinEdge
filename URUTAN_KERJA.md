# minedge — Panduan Urutan Kerja Pembangunan Router All-in-One (Linux 7.3 LTS)

**Dokumen Eksekusi Teknis** · **Proyek: `minedge`** · **Edisi Desember 2026** · **Target Kernel: Linux 7.3 LTS** · **Pendamping `ARSITEKTUR.md`**

Dokumen ini berisi urutan kerja praktis langkah demi langkah dari hari pertama hingga rilis produksi. Seluruh urutan disusun untuk mencegah **kesalahan logika bisnis dan konflik subsistem** yang sering terjadi di produksi (seperti *FastTrack* yang mematahkan QoS pelanggan, kesalahan akuntansi RADIUS >4 GB, CoA salah sasaran, atau kebuntuan pembaruan OS jarak jauh).

---

## Ringkasan Urutan & Aturan Emas

| Urutan | Tahap | Output Utama | *Gate* Lulus Sebelum Lanjut |
| :--- | :--- | :--- | :--- |
| **Langkah 0** | Persiapan Repo, Lab & Kunci Desain | Monorepo + Containerlab + NIC uji | Tidak ada ambiguitas alokasi IP, CGNAT, & VLAN |
| **Langkah 1** | Base OS Debian + Kernel **Linux 7.3 LTS** | Host bootable dengan flag kernel & `sysctl` | Forwarding L3 stabil & `iperf3` baseline terekam |
| **Langkah 2** | Switching, VLAN, NAT & Firewall (`nftables`) | Aturan `inet` + pemisahan trafik *shaped* vs *fast-path* | Trafik pelanggan **tidak** masuk ke *flowtable* bypass |
| **Langkah 3** | Routing Control Plane (`FRRouting` + BFD) | `bgpd`, `ospfd`, `bfdd`, `zebra`, `mgmtd` | Failover BFD < 1 detik terverifikasi via `pytest` |
| **Langkah 4** | Layanan Inti IP & DNS (`Kea` + `Unbound` + `Chrony`) | DHCPv4/v6 + DNSSEC + sinkronisasi lease DDNS | Lease statis & dinamis otomatis ter-resolve |
| **Langkah 5** | Broadband BNG, AAA & Billing (`Accel-PPP` + `FreeRADIUS`) | Dual-stack PPPoE/IPoE + IPv6 PD + CoA + Accounting | Interim update, Gigawords & CoA per `Acct-Session-Id` lulus |
| **Langkah 6** | QoS & Anti-Bufferbloat (`CAKE` / `LibreQoS`) | Penjadwalan adil per pelanggan tanpa bypass | Uji saturasi menunjukkan latensi rendah & limit akurat |
| **Langkah 7** | VPN, Hotspot & High Availability | WireGuard, strongSwan IKEv2, openNDS, Keepalived + `conntrackd` | Uji putus node utama memindahkan sesi dengan gangguan minimal |
| **Langkah 8** | Management Plane (`YANG` / `Sysrepo` / `Netopeer2` / Web UI) | Transaksi atomik, `commit-confirm`, RESTCONF/gNMI | Input tidak valid ditolak di validasi YANG sebelum ke daemon |
| **Langkah 9** | Telemetri Off-Box & Security Hardening | `pmacct` (IPFIX/sFlow) + Prometheus/Grafana + audit | Disk flash router bebas penulisan database telemetri lokal |
| **Langkah 10** | Packaging Immutable A/B (`mkosi` + `ukify` + `sysupdate`) | Image ISO/disk A/B + Secure Boot + *rollback* | Gagal boot slot B otomatis kembali ke slot A |

> **Aturan Logika Bisnis Kritis #1 — Jangan Campur Flowtable dengan QoS:** *Fast-path* `nftables flowtable` melompati `tc` (`CAKE` / `HTB`) dan pelacakan paket granular. Trafik pelanggan yang dibatasi bandwidth **wajib dikecualikan** dari `flowtable` (atau matikan `flowtable` global pada node khusus `LibreQoS`).

> **Aturan Cakupan MVP — Profil 1 Dulu, Profil 2 Belakangan:** Langkah 0–10 wajib diselesaikan sebagai **Profil 1 (Edge / BNG Kernel-Only)** hingga lulus uji produksi. **Profil 2** (`FD.io VPP + DPDK` dengan kontrak **Green Path** VPP-ke-VPP / **Blue Path** VPP-ke-kernel, *controller* Wi-Fi `hostapd`/OpenWrt, dan opsi **OCP SAI**) **ditunda pasca-MVP** agar tidak terjadi *scope creep*.

---

## Langkah 0 — Persiapan Repositori, Lab & Rencana Alokasi Alamat

Kerjakan ini **sebelum** menulis satu baris konfigurasi router agar tidak terjadi konflik subnet dan *rework* di tengah jalan.

- [ ] **0.1. Tetapkan Rencana Alamat & Segmentasi (IPAM)**
  - Pisahkan secara tegas:
    - **Manajemen (OOB / In-band):** subnet privat khusus admin (mis. `10.250.0.0/24`).
    - **Loopback Router & Peering:** prefiks `/32` IPv4 dan `/128` IPv6 untuk BGP `router-id`, RADIUS `nas-ip-address`, dan SNMP/gNMI.
    - **Pool Pelanggan NAT (CGNAT):** gunakan rentang **RFC 6598 (`100.64.0.0/10`)** agar tidak bentrok dengan jaringan RFC 1918 milik pelanggan (`192.168.x.x` / `10.x.x.x`).
    - **Pool IPv6 Pelanggan:** alokasikan prefiks `/56` per pelanggan via DHCPv6-PD dari blok global (mis. `/40` atau `/36`).
- [ ] **0.2. Standarisasi Perangkat Keras Lab**
  - Gunakan NIC dengan driver mainline Linux yang mendukung RSS dan XDP native (mis. Intel `i226-V`/`X710`/`E810` atau NVIDIA `ConnectX-6`).
  - Hindari NIC Realtek ekonomis pada node uji performa karena rentan *jitter* pps dan tidak stabil pada mode XDP native.
- [ ] **0.3. Siapkan Struktur Monorepo & CI**
  - Pisahkan folder `kernel/`, `yang-models/`, `adapters/`, `configs/`, `topologies/` (`Containerlab`), `tests/` (`pytest`), dan `image-builder/` (`mkosi`).
  - Pasang `Containerlab`, `Docker`/`Podman`, `pytest`, `pyang`, dan `yanglint` di mesin pengembang.
  - **Kunci versi image uji** (hindari tag `:latest` agar pengujian *reproducible*).

**Kriteria Lulus:** Diagram alokasi IP/VLAN/ASN terdokumentasi dan lingkungan `Containerlab` siap dijalankan.

---

## Langkah 1 — Instalasi Base OS Debian & Kernel Linux 7.3 LTS

Mengikuti prinsip *Application First, Image Second*, mulai dari Debian Stable (mis. Debian Trixie) dengan target kernel tunggal **Linux 7.3 LTS**.

- [ ] **1.1. Kompilasi & Instal Kernel Linux 7.3 LTS**
  - Aktifkan opsi wajib di `router_defconfig`:
    - `CONFIG_NFT_FLOW_OFFLOAD`, `CONFIG_NETKIT`, `CONFIG_XDP_SOCKETS`, `CONFIG_NET_SCH_CAKE`, `CONFIG_IPV6_SEG6_LWTUNNEL`, `CONFIG_MPLS_ROUTING`, `CONFIG_WIREGUARD`, `CONFIG_NET_SWITCHDEV`.
  - Bangun paket kernel `.deb` menggunakan `GCC` (kernel), `Clang/LLVM` + `LLD` + `pahole` (dukungan BTF & eBPF CO-RE).
  - Verifikasi hasil boot: `uname -r` menampilkan seri `7.3.x` dan `/sys/kernel/btf/vmlinux` tersedia.
- [ ] **1.2. Terapkan Tuning Kernel (`/etc/sysctl.d/99-router-forwarding.conf`)**
  - Aktifkan `ip_forward`, IPv6 forwarding, `tcp_l3mdev_accept`, `udp_l3mdev_accept`.
  - Setel `rp_filter = 0` untuk mendukung routing asimetris multi-WAN/BGP tanpa membuang paket sah.
  - Sesuaikan `nf_conntrack_max`, `rmem_max`/`wmem_max`, `default_qdisc = cake`, dan ambang ARP/NDP (`gc_thresh1/2/3`).
- [ ] **1.3. Rekam Baseline Performa Mentah**
  - Ukur throughput L3 murni antar-interface menggunakan `iperf3` atau `Cisco TRex` sebelum firewall/QoS diaktifkan. Catat angka ini sebagai tolok ukur regresi di langkah-langkah berikutnya.

**Kriteria Lulus:** Node boot bersih ke **Linux 7.3 LTS**, forwarding IPv4/IPv6 aktif, dan metrik baseline tersimpan.

---

## Langkah 2 — Switching, VLAN, Firewall & NAT (`nftables`)

- [ ] **2.1. Bangun Bridge VLAN-Aware (Jangan Buat Banyak Bridge Terpisah)**
  - Gunakan satu Linux bridge (`br-lan`) dengan `vlan_filtering 1` (IEEE 802.1Q / QinQ 802.1ad) atau `switchdev`/DSA jika perangkat memiliki ASIC switch terkelola.
  - Pisahkan VLAN manajemen, VLAN pelanggan (`PPPoE`/`IPoE`), dan VLAN transit/server sejak awal.
- [ ] **2.2. Terapkan Ruleset `nftables` Family `inet` (IPv4 + IPv6 Terpadu)**
  - Gunakan `policy drop` pada chain `input` dan `forward`.
  - Buat `named set` bertipe `interval, timeout` untuk *address-list* skala besar (lookup O(1)).
  - **Aturan Logika Bisnis (Pengecualian FastTrack):**
    - Jika node menjalankan `CAKE`/`LibreQoS` untuk membatasi bandwidth pelanggan, **jangan masukkan subnet/interface pelanggan ke `flowtable`**.
    - Jika node juga melayani trafik transit/manajemen yang *tidak* di-shape, batasi aturan `flow add @fasttrack` dengan filter eksplisit (mis. `ip saddr != @shaped_pool ip daddr != @shaped_pool`).
    - Jika tetap memakai `flowtable` pada trafik PPPoE *tanpa* QoS, ikat `devices = { ... }` ke **interface fisik** (bukan virtual `pppoe-*`).
- [ ] **2.3. Konfigurasi NAT44 / CGNAT & Akses Layanan Kontrol**
  - Pastikan port `3799/UDP` (RADIUS CoA), `1812/1813` (Auth/Acct), `830/TCP` (NETCONF), `179/TCP` (BGP), dan `3784/4784/UDP` (BFD) hanya dapat diakses dari IP/subnet terpercaya.
  - Untuk CGNAT (RFC 6598), catat rentang port per pelanggan (*port-block logging*) jika ada kebutuhan kepatuhan hukum/abuse tracking.

**Kriteria Lulus:** Validasi `nft -c -f /etc/nftables.conf` bersih, isolasi antar-VLAN bekerja, dan trafik `@shaped_pool` terkonfirmasi **tidak** masuk ke `flowtable`.

---

## Langkah 3 — Routing Control Plane (`FRRouting` + `mgmtd` + `BFD`)

- [ ] **3.1. Aktifkan Daemon yang Dibutuhkan Saja**
  - Mulai dari `zebra`, `mgmtd` (pusat transaksi northbound FRR), `bgpd`, `ospfd`, dan `bfdd`. Tambahkan `isisd` / `ldpd` hanya jika topologi membutuhkan.
- [ ] **3.2. Terapkan Kebijakan Routing Defensif (RFC 8212)**
  - Tolak prefiks *bogon* dan prefiks milik sendiri pada arah masuk (`in`).
  - Batasi prefiks yang diumumkan ke upstream hanya pada blok sah (`out`).
  - Aktifkan **BFD** pada seluruh sesi peering BGP/OSPF penting (mis. timer `300ms`, multiplier `3`).
- [ ] **3.3. Bangun Uji Otomatis `Containerlab` + `pytest`**
  - Gunakan `kind: frr` native di `Containerlab` (bukan container Linux manual).
  - Buat skenario uji `pytest` menggunakan output terstruktur (`vtysh -c "show ... json"`):
    1. Sesi BGP mencapai status `Established`.
    2. Status BFD peer `Up`.
    3. Simulasikan interface turun -> BGP harus putus cepat (< 2 detik di lab virtual) dan pulih saat link hidup kembali.
  - Selalu akhiri pipeline uji dengan `containerlab destroy --cleanup`.

**Kriteria Lulus:** Seluruh tes `pytest` BGP + BFD hijau di CI/lab dan *Graceful Restart* terverifikasi.

---

## Langkah 4 — Layanan IP Inti (`ISC Kea` + `Unbound` + `Chrony`)

- [ ] **4.1. Sinkronisasi Waktu (`Chrony`) Lebih Dulu**
  - Log audit, sertifikat TLS/IKEv2, validasi DNSSEC, dan *timestamp* akuntansi billing sangat bergantung pada waktu sistem yang akurat.
- [ ] **4.2. DNS Resolver Rekursif & Validasi DNSSEC (`Unbound`)**
  - Layani subnet lokal saja (jangan jadikan *open resolver* ke arah WAN).
  - Aktifkan caching, `qname-minimisation`, dan validasi DNSSEC.
- [ ] **4.3. DHCPv4 & DHCPv6 (`ISC Kea`)**
  - Gunakan format JSON deklaratif dan aktifkan *Control Agent* REST API lokal untuk integrasi dengan Management Plane.
  - Konfigurasikan *lease database* persisten (atau PostgreSQL/MySQL untuk mode HA failover).
  - Siapkan hook/agen DDNS agar *static reservation* dan *dynamic lease* terdaftar di zona lokal `Unbound`.

**Kriteria Lulus:** Klien uji memperoleh IPv4/IPv6, waktu NTP tersinkron, dan DNSSEC memblokir domain signature rusak.

---

## Langkah 5 — Broadband BNG, AAA & Logika Bisnis Billing (`Accel-PPP` + `FreeRADIUS`)

*Tahap ini paling krusial untuk mencegah kesalahan logika bisnis ISP/WISP.*

- [ ] **5.1. Konfigurasi `Accel-PPP` untuk Dual-Stack (`PPPoE` & `IPoE`)**
  - Aktifkan modul: `pppoe`, `ipoe`, `auth_pap`, `auth_chap_md5`, `auth_mschap_v2`, `radius`, `ippool`, `ipv6pool`, `ipv6_dhcp`, `shaper`.
  - Tetapkan MTU/MRU PPPoE `1492` (`min-mtu=1280` untuk keamanan IPv6) dan atur `lcp-echo-interval=20`, `lcp-echo-timeout=120`.
  - Aktifkan delegasi IPv6 (`delegate=<pool>,56`) dan DNS IPv6 agar pelanggan langsung dual-stack.
- [ ] **5.2. Integrasi `FreeRADIUS` dengan Redundansi & Akuntansi Akurat**
  - Daftarkan minimal 2 endpoint server RADIUS (primer + sekunder dengan `fail-timeout` dan `max-fail`) agar restart server billing tidak memutus autentikasi massal.
  - **Wajib aktifkan `Acct-Interim-Interval = 300`** (5 menit) agar pemakaian kuota real-time tercatat walau router mati mendadak.
  - **Pencegahan Bug Billing >4 GB:** pastikan skema SQL/billing menghitung total byte sebagai `(Acct-Input-Gigawords * 2^32) + Acct-Input-Octets` (dan sama untuk *Output*).
  - Pastikan tabel akuntansi SQL menyimpan kolom `framedipaddress` sekaligus `framedipv6prefix` / `delegatedipv6prefix`.
- [ ] **5.3. Logika CoA & Disconnect (RFC 5176 — Port `3799/UDP`)**
  - Aktifkan `dae-server=0.0.0.0:3799,<secret>` di `accel-ppp.conf` (diblokir firewall kecuali dari IP server billing/RADIUS).
  - **Aturan Identifikasi Sesi:** setiap request CoA (ubah paket kecepatan/isolir) atau Disconnect **wajib menyertakan `Acct-Session-Id` atau `Framed-IP-Address`** bersama `User-Name` supaya tidak salah sasaran jika terjadi sesi ganda.
  - Untuk pelanggan menunggak (isolir), terapkan perubahan profil/address-list *walled garden* via CoA tanpa perlu menghentikan sesi jika billing Anda mengandalkan halaman pengingat pembayaran.

**Kriteria Lulus:** Uji 1.000+ sesi simulasi, *interim update* masuk tepat waktu, perhitungan >4 GB akurat, dan CoA ubah kecepatan/isolir berhasil tanpa memutus tunnel (ketika bukan disconnect).

---

## Langkah 6 — QoS & Traffic Shaping (`CAKE` / `LibreQoS`)

- [ ] **6.1. Pilih Strategi Sesuai Skala Pelanggan**
  - **Cabang / < 500 pelanggan:** gunakan `tc` + `CAKE` pada egress dan `IFB` pada ingress (atau `[shaper]` bawaan `Accel-PPP` per sesi).
  - **ISP/WISP skala besar (> 500 pelanggan / hirarki AP-sektor):** gunakan **`LibreQoS`** berbasis eBPF + `CAKE` multi-core dengan `ShapedDevices.csv` / sinkronisasi API dari billing.
- [ ] **6.2. Audit Konflik Jalur Paket (Wajib)**
  - Pastikan aturan `flowtable` dari Langkah 2 **tidak menyentuh** interface/pool pelanggan yang di-shape.
  - Untuk `Accel-PPP`, tentukan satu pemilik *shaping* tunggal (**jangan** menumpuk limiter `Accel-PPP` sekaligus `LibreQoS` di node yang sama karena menyebabkan *double shaping* dan *jitter*).
- [ ] **6.3. Uji Bufferbloat & Keadilan Aliran**
  - Jalankan beban unduh/unggah penuh sembari mengirim ping/ICMP kontinu. Pastikan kenaikan latensi (*bufferbloat*) tetap kecil dan setiap klien mendapat jatah bandwidth proporsional.

**Kriteria Lulus:** Bandwidth riil sesuai profil paket (toleransi overhead enkapsulasi PPPoE/VLAN diperhitungkan) dan tidak ada *traffic leak* yang lolos dari limit.

---

## Langkah 7 — VPN, Hotspot & High Availability

- [ ] **7.1. VPN Standar Industri**
  - **WireGuard (kernel-space):** untuk konektivitas antar-cabang cepat dan *road-warrior*.
  - **strongSwan (IKEv2 / XFRM):** untuk interoperabilitas IPsec korporat dengan vendor lain. Gunakan `swanctl.conf` (hindari `ipsec.conf` lawas).
  - Jangan gunakan EoIP (proprietari MikroTik); gunakan **VXLAN** / **GENEVE** di atas IPsec/WireGuard untuk ekstensi Layer 2.
- [ ] **7.2. Hotspot / Captive Portal (`openNDS`)**
  - Gunakan `openNDS` (RFC 8952, integrasi `nftables`) dan hubungkan autentikasi voucher/kuota ke `FreeRADIUS` yang sama di Langkah 5 agar manajemen pengguna terpusat dalam satu database.
- [ ] **7.3. High Availability Aktif-Pasif (`Keepalived` + `BFD` + `conntrackd`)**
  - Konfigurasikan `Keepalived` dengan pelacakan `BFD` untuk failover VIP sub-detik.
  - Pasang `conntrackd` pada **link heartbeat fisik khusus** berlatensi rendah antar dua node untuk mereplikasi tabel sesi NAT/firewall.
  - Uji cabut daya / matikan interface node utama dan verifikasi koneksi TCP aktif tetap bertahan.

**Kriteria Lulus:** Failover VRRP+BFD terjadi dalam < 1 detik dan layanan VPN/Hotspot beroperasi tanpa bentrok aturan firewall.

---

## Langkah 8 — Management Plane Deklaratif (`YANG` / `Sysrepo` / `Netopeer2` / Web UI)

*Dikerjakan setelah daemon inti terbukti stabil agar skema YANG mencerminkan kebutuhan bisnis nyata.*

- [ ] **8.1. Rancang & Validasi Model YANG**
  - Pakai model standar terlebih dahulu: `ietf-interfaces` (RFC 8343), `openconfig-bgp`, dan modul native `FRR`.
  - Buat modul ekstensi kustom (`minedge-services.yang`) hanya untuk layanan tanpa standar universal (`Accel-PPP`, `CAKE`, `openNDS`, `Kea`).
  - Validasi setiap perubahan skema di CI menggunakan `pyang --strict` dan `yanglint`.
- [ ] **8.2. Aktifkan Transaksi `candidate` -> `running` (`Sysrepo` + `FRR mgmtd`)**
  - Kompilasi/aktifkan plugin *northbound* FRR (`--enable-sysrepo` / `-M sysrepo`) agar perubahan BGP/OSPF dari `Netopeer2` langsung tervalidasi tanpa mengikis teks `vtysh`.
  - Bangun **agent adapter (Go atau Rust)** yang berlangganan *callback* Sysrepo untuk `nftables`, `Kea`, `Accel-PPP`, `CAKE`, `strongSwan`, dan `Keepalived`.
  - Terapkan **dua-fase commit**: jika satu adapter gagal (mis. JSON Kea tidak valid), kembalikan error agar Sysrepo membatalkan seluruh transaksi.
- [ ] **8.3. Fitur Keamanan Operator (`commit-confirm` / Safe Mode)**
  - Sediakan mekanisme *auto-rollback* timer (mis. 5 menit) pada perubahan konfigurasi kritis; jika operator tidak menekan konfirmasi karena terkunci di luar router, konfigurasi sebelumnya otomatis pulih.
- [ ] **8.4. Bangun API & Web Console (Opsional Pengganti WinBox)**
  - Sajikan RESTCONF (HTTP/JSON), gNMI (gRPC), dan Web UI statis (`React` + `TypeScript` + `Vite` di belakang `Caddy`/`Nginx`) yang seluruhnya memanggil Sysrepo—**tidak boleh** ada backend Web UI yang menulis langsung ke `/etc/*` atau mengeksekusi shell arbitrer.

**Kriteria Lulus:** Semua konfigurasi yang salah ditolak sebelum menyentuh daemon aktif, dan *rollback* `commit-confirm` terbukti menyelamatkan akses SSH/manajemen.

---

## Langkah 9 — Telemetri Off-Box & Hardening Keamanan

- [ ] **9.1. Ekspor Flow & Metrik ke Luar Perangkat (Off-Box)**
  - Jalankan `pmacct` untuk mengekspor **IPFIX (RFC 7011)** atau **sFlow v5** ke kolektor eksternal (analitik billing, deteksi DDoS, kepatuhan).
  - Alirkan metrik CPU, memori, interface, sesi `Accel-PPP`, dan state BGP via `gNMI` atau `node_exporter` ke Prometheus + Grafana eksternal.
  - **Jangan** jalankan database *time-series* berat di disk flash router untuk mencegah keausan media penyimpanan.
- [ ] **9.2. Hardening Unit `systemd` & Akses Admin**
  - Terapkan isolasi `NoNewPrivileges=true`, `ProtectSystem=strict`, `PrivateTmp=true`, dan kapabilitas Linux minimal pada setiap daemon.
  - Wajibkan autentikasi SSH berbasis kunci + RBAC pada NETCONF/Web UI, dan catat *audit trail* setiap commit beserta Transaction ID dan identitas operator.

**Kriteria Lulus:** Seluruh metrik kritis & log audit terkumpul di server monitoring eksternal; pemindaian port eksternal hanya membuka layanan yang disengaja.

---

## Langkah 10 — Packaging Immutable A/B (`mkosi` + `ukify` + `systemd-sysupdate`)

*Langkah terakhir untuk mengubah tumpukan aplikasi menjadi firmware appliance plug-and-play setara perangkat router komersial.*

- [ ] **10.1. Kemas Aplikasi Menjadi Paket `.deb` Versi Tetap**
  - Bangun seluruh adapter, modul YANG, konfigurasi default, dan Web UI statis di dalam container *reproducible* (`BuildKit`/`Podman`).
- [ ] **10.2. Susun Konfigurasi `mkosi` & Partisi A/B (`mkosi.repart/`)**
  - Konfigurasikan `mkosi.conf` berbasis Debian + paket kernel **Linux 7.3 LTS** + paket `.deb` Anda.
  - Definisikan partisi di `mkosi.repart/`:
    - `10-esp.conf`: EFI System Partition (`systemd-boot` + UKI).
    - `30-root-a.conf` & `40-root-b.conf`: dua slot rootfs *read-only*.
    - `50-var.conf`: penyimpanan persisten untuk `/config` (Sysrepo startup), kunci TLS/SSH, dan lease state.
- [ ] **10.3. Tanda Tangani UKI (`ukify`) & Aktifkan Pembaruan Atomik (`systemd-sysupdate`)**
  - Gabungkan kernel **Linux 7.3 LTS**, `initrd`, dan `cmdline` menjadi satu binary `.efi` bertanda tangan Secure Boot agar *command line* tidak dapat dimodifikasi tanpa merusak tanda tangan.
  - Siapkan aturan `sysupdate.d/50-root.conf` agar router mengunduh rilis baru ke **slot tidak aktif**, mengubah prioritas boot, lalu menunggu *health-check* (koneksi dasar + daemon inti sehat) sebelum menandai slot sebagai berhasil.
- [ ] **10.4. Uji Simulasi Pembaruan Gagal di `QEMU/KVM`**
  - Jalankan image hasil build di VM `QEMU/KVM`, lakukan upgrade ke image uji yang sengaja dirusak, dan pastikan *bootloader* otomatis melakukan *rollback* ke slot sebelumnya tanpa intervensi manual.

**Kriteria Lulus:** Satu file image dapat di-boot langsung ke bare-metal x86/VM, update A/B berjalan atomik, dan *rollback* otomatis berfungsi 100%.

---

## Referensi Tambahan untuk Langkah Eksekusi & Logika Bisnis

1. **[Linux Kernel Documentation — Netfilter Flowtable Offload & PPPoE](https://www.kernel.org/doc/html/latest/networking/nf_flowtable.html)** — Detail teknis jalur pintas `flowtable`, pengikatan device fisik untuk PPPoE, dan bypass `tc`.
2. **[LibreQoS Documentation — Shaping Architecture & Bakery/CAKE](https://libreqos.io/)** — Rekomendasi arsitektur shaping ISP multi-core dan pemisahan dari *hardware/flowtable offload*.
3. **[FRRouting Docs — `mgmtd` & Northbound Transactional CLI/Sysrepo](https://docs.frrouting.org/)** — Alur datastore `candidate` -> `running`, mode `configure private`, dan `-M sysrepo`.
4. **[Accel-PPP & RFC 5176 CoA / Dual-Stack BNG Best Practices](https://accel-ppp.readthedocs.io/)** — Konfigurasi PPPoE/IPoE, `ipv6_dhcp` PD, `Acct-Interim-Interval`, dan `dae-server` CoA.
5. **[`mkosi` & `systemd-sysupdate` / `ukify` Documentation](https://www.freedesktop.org/software/systemd/man/latest/systemd-sysupdate.html)** — Standar modern pembuatan image Debian *immutable* A/B, Unified Kernel Image (UKI), dan pembaruan atomik.
6. **[Containerlab — Native `frr` Kind & CI/CD Testing](https://containerlab.dev/manual/kinds/frr/)** — Praktik terbaik simulasi BGP/BFD otomatis dengan `pytest` dan output JSON FRR.

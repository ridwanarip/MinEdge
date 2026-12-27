# minedge — Arsitektur Router All-in-One Berbasis Linux 7.3 LTS

**Monograf Arsitektur Sistem** · **Proyek: `minedge`** · **Edisi Desember 2026** · **Target Kernel: Linux 7.3 LTS**

Rancangan teknis standar industri untuk membangun **minedge**, sistem operasi dan tumpukan perangkat lunak router terpadu dengan kelengkapan fitur setara MikroTik RouterOS melalui pemisahan tegas antara *Management*, *Control*, dan *Data Plane*.

---

## Ringkasan Eksekutif & Keputusan Arsitektur

| Aspek | Keputusan Standar Industri | Catatan |
| :--- | :--- | :--- |
| **Strategi Produk** | *Application First, Image Second* | Bangun sebagai aplikasi di atas Debian + Linux LTS terlebih dahulu, lalu bungkus menjadi *image* *immutable* A/B |
| **Target Kernel** | **Linux 7.3 LTS** | Rilis Okt 2026 · EOL Okt 2028 (ditetapkan resmi sebagai LTS 2026) |
| **Kontrak Konfigurasi** | **YANG 1.1 / OpenConfig** | RFC 7950 · `Sysrepo` (config) terpisah dari *state bus* frekuensi tinggi |
| **Data Plane** | **Hibrida 3-Tingkat** | `nftables` Flowtable · `eBPF / XDP` · `FD.io VPP + DPDK` (*green/blue path*) |
| **Control Plane** | **FRRouting (FRR)** | BGP, OSPF, IS-IS, BFD, MPLS, EVPN, SRv6 |
| **Cakupan Rilis MVP** | **Profil 1: Kernel-Only** | Stabilkan Edge/BNG kernel dulu sebelum Profil 2 (VPP/DPDK) & Wi-Fi |

### Mengapa Tidak Membangun OS dari Nol?

Pendekatan paling efisien dan rendah risiko adalah **bukan menulis distribusi atau kernel Linux dari nol**, melainkan:

1. **Tahap Pengembangan (MVP & Produksi Awal):** Bangun seluruh *Control & Management Plane* (Sysrepo/YANG, adapter **Rust**, FRR, `nftables`, Kea, Accel-PPP, WireGuard, Web UI) sebagai **paket aplikasi bersih** di atas **Debian Stable + Kernel Linux LTS**. Pembaruan keamanan `glibc`, `OpenSSL`, dan paket dasar tetap ditangani repositori distro.
2. **Tahap Appliance (Siap Distribusi Massal):** Setelah arsitektur dan kontrak konfigurasi stabil, kemas paket yang sama menggunakan **`mkosi`** (untuk x86_64/server) atau **`Buildroot`** (untuk ARM64/*embedded*) menjadi *image* ISO/disk **immutable A/B** (*read-only SquashFS* + *rollback* otomatis) agar pengalaman operasional terasa *plug-and-play* seperti perangkat MikroTik.

---

## 1. Arsitektur Berlapis Standar Industri

Pola ini mengikuti pemisahan tanggung jawab (*separation of concerns*) yang digunakan oleh **VyOS**, **SONiC**, dan **DANOS**:

```text
+----------------------------------------------------------------------+
| 01. Management & Presentation Plane                                  |
|     CLI Transaksional | Web UI | NETCONF (830) | RESTCONF | gNMI     |
+----------------------------------+-----------------------------------+
                                   | libnetconf2 / XPath RPC
                                   v
+----------------------------------------------------------------------+
| 02. Configuration & State Plane (Terpisah)                           |
|     Config Store: Sysrepo (running/candidate/startup) + libyang      |
|     High-Frequency State Bus: pub/sub, eBPF ringbuf -> gNMI stream   |
+--------------------+----------------------------------+--------------+
                     | FRR Northbound (-M sysrepo)      | Event callbacks
                     v                                  v
+------------------------------------+  +------------------------------+
| 03. Routing Control Plane          |  | 04. Network Services & HA    |
|     FRRouting (zebra, mgmtd, bgpd, |  |     Accel-PPP | ISC Kea DHCP |
|     ospfd, isisd, bfdd, ldpd)      |  |     Unbound | strongSwan     |
|                                    |  |     FreeRADIUS | Keepalived  |
|                                    |  |     openNDS | pmacct         |
+--------------------+---------------+  +---------------+--------------+
                     | Netlink / FPM                    | IPC / Atomic reload
                     v                                  v
+----------------------------------------------------------------------+
| 05. Hybrid Data Plane                                                |
|     Kernel Fast-Path (nftables flowtable, CAKE/LibreQoS, WireGuard)  |
|     eBPF / XDP & AF_XDP   |   FD.io VPP + DPDK (opsional 25–100G+)   |
+----------------------------------+-----------------------------------+
                                   | Syscalls / devlink / VFIO-PCI
                                   v
+----------------------------------------------------------------------+
| 06. Linux LTS Kernel & Hardware Foundation                           |
|     Linux 7.3 LTS | A/B RootFS | switchdev / DSA | QAT               |
+----------------------------------------------------------------------+
```

### 01. Management & Presentation Plane
- **Peran:** Antarmuka operator, API otomasi, dan RBAC.
- **Tumpukan Teknologi:** CLI Transaksional, Web UI (React/SPA), Netopeer2 (NETCONF), RESTCONF Server, gNMI Agent.
- **Protokol:** `SSH/830` (NETCONF), `HTTPS/443` (RESTCONF), `gRPC/9339` (gNMI).
- **Batas IPC:** `libnetconf2` dan XPath RPC menuju Sysrepo datastore.
- **Alasan Standar:** Semua jalur interaksi manusia maupun otomasi (Terraform, Ansible, controller NOC) berhenti di lapisan ini tanpa menyentuh file daemon secara langsung.
- **Isolasi Kegagalan:** Crash atau beban tinggi pada Web UI maupun gNMI tidak mengganggu *forwarding* paket atau sesi routing.
- **Standar:** RFC 6241 (NETCONF), RFC 8040 (RESTCONF), OpenConfig gNMI.

### 02. Configuration, Transaction & State Plane
- **Peran:** Validasi skema YANG, *commit* atomik, *rollback*, serta pemisahan tegas antara **konfigurasi** dan **state operasional berfrekuensi tinggi**.
- **Tumpukan Teknologi:**
  - **Config Store (*low-frequency*, transaksional):** Sysrepo Datastore + `libyang` + Immutable Config Store (dengan opsi evaluasi **`Clixon`** bila hasil *benchmark* `bulk commit` `Sysrepo` melampaui ambang latensi).
  - **High-Frequency State Bus (ala Junos DDS / Nokia IDB):** kanal *pub/sub* ringan (UNIX socket / eBPF `ringbuf` / streaming collector) yang langsung memasok metrik ke agen gNMI tanpa membebani *write-lock* `Sysrepo`.
- **Protokol:** Datastore `running`, `startup`, `candidate`, `operational` (untuk query terkontrol) + gNMI streaming push.
- **Batas IPC:** *Shared memory* + UNIX domain socket *event callback* untuk perubahan konfigurasi; kanal *non-blocking* terpisah untuk counter paket dan ribuan status sesi PPPoE/IPoE.
- **Alasan Standar:** Menggantikan konfigurasi Linux manual yang tersebar di puluhan file (`/etc/frr`, `/etc/nftables.conf`, `/etc/kea`, `/etc/accel-ppp.conf`). Fitur seperti *Safe Mode* pada MikroTik direalisasikan lewat `commit-confirm` *timer* otomatis, disertai utilitas **`yang-describe`** (ala Cisco IOS XR) agar operator mudah memetakan perintah CLI ke *sensor path* YANG/gNMI.
- **Isolasi Kegagalan:** *Two-phase commit* (`validate` -> `apply` -> `commit`). Jika satu daemon menolak perubahan, seluruh transaksi dibatalkan otomatis; lonjakan metrik operasional tidak pernah mengunci transaksi konfigurasi.
- **Standar:** RFC 7950 (YANG 1.1), RFC 8342 (NMDA).

### 03. Routing Control Plane
- **Peran:** Perhitungan RIB, pertukaran rute, dan deteksi kegagalan link.
- **Tumpukan Teknologi:** FRRouting (FRR) — `zebra`, `mgmtd`, `bgpd`, `ospfd`, `isisd`, `bfdd`, `ldpd`.
- **Protokol:** BGP-4, MP-BGP EVPN, OSPFv2/v3, IS-IS, BFD, LDP, MPLS, SRv6.
- **Batas IPC:** FRR Sysrepo Northbound Plugin (`-M sysrepo`) & Netlink / FPM.
- **Alasan Standar:** Standar *open-source* untuk full Internet routing table (>1 juta prefiks), VRF, dan Route Reflector dengan isolasi proses per protokol.
- **Isolasi Kegagalan:** Mendukung *Graceful Restart* (RFC 4724) sehingga restart daemon `bgpd`/`ospfd` tidak memutus penerusan paket pada entri FIB terakhir.
- **Standar:** RFC 4271 (BGP-4), RFC 5880 (BFD), RFC 8986 (SRv6), RFC 7432 (EVPN).

### 04. Network Services, Access & HA Plane
- **Peran:** Broadband BNG, DHCP, DNS, VPN, Hotspot, QoS, dan Telemetri.
- **Tumpukan Teknologi:** Accel-PPP, ISC Kea DHCP, Unbound DNS, strongSwan (IKEv2), FreeRADIUS, Keepalived, openNDS, pmacct.
- **Protokol:** PPPoE/IPoE, DHCPv4/v6, DNSSEC, IKEv2/XFRM, VRRP+BFD, IPFIX/sFlow.
- **Batas IPC:** Agent adapter YANG -> REST API lokal / IPC / *atomic config reload*.
- **Isolasi Kegagalan:** Setiap layanan berjalan dalam unit `systemd` terpisah dengan pembatasan `cgroups`, `seccomp`, dan kapabilitas minimal (`CAP_NET_ADMIN`).
- **Standar:** RFC 2516 (PPPoE), RFC 8415 (DHCPv6), RFC 7296 (IKEv2), RFC 7011 (IPFIX).

### 05. Hybrid Data Plane
- **Peran:** Penerusan paket kecepatan kawat, NAT, firewall, dan *traffic shaping*.
- **Tumpukan Teknologi:** `nftables` + Flowtables, eBPF/XDP & `AF_XDP`, `tc` + CAKE / LibreQoS, FD.io VPP + DPDK, Linux Bridge / `switchdev`.
- **Batas IPC:** `rtnetlink`, `nfnetlink`, BPF maps, dan VPP binary API (`memif`/`tap`).
- **Isolasi Kegagalan:** Program eBPF diverifikasi ketat oleh *kernel verifier* (bebas *kernel panic*), sedangkan interface VPP dapat diisolasi per NIC fisik (*bifurcated model*).

### 06. Linux LTS Kernel & Hardware Foundation
- **Peran:** Fondasi driver NIC, *offload* perangkat keras, kriptografi, dan OS *immutable*.
- **Tumpukan Teknologi:** Linux 7.3 LTS, Immutable RootFS (A/B), `systemd`, `switchdev` / DSA, AES-NI / QAT.
- **Protokol:** PCIe SR-IOV, RSS/RPS/XPS, NAPI, PTP, Netkit, XFRM Offload.
- **Isolasi Kegagalan:** Partisi ganda A/B dengan *watchdog bootloader* otomatis kembali ke slot kernel sebelumnya apabila boot atau *health-check* gagal.

---

## 2. Target Kernel: Linux 7.3 LTS

Arsitektur ini **dikunci pada satu cabang kernel tunggal: Linux 7.3 LTS** agar pengujian driver NIC, konfigurasi *build* eBPF/XDP, dan siklus tambalan keamanan tetap sederhana serta konsisten.

| Parameter | Nilai |
| :--- | :--- |
| **Versi Target** | **Linux 7.3 LTS** |
| **Status** | LTS Resmi 2026 (ditetapkan oleh Greg Kroah-Hartman) |
| **Tanggal Rilis** | Oktober 2026 |
| **Proyeksi EOL** | Oktober 2028 (siklus awal 2 tahun, dapat diperpanjang) |
| **Keunggulan Utama** | Ratusan perbaikan `net/net-next`, penyempurnaan `nftables` *flowtable*, `netkit`, optimasi SLUB batching multi-queue, dan driver NIC generasi terbaru |

### Opsi Konfigurasi Kernel Wajib

| Flag Kernel | Subsistem | Fungsi |
| :--- | :--- | :--- |
| `CONFIG_NFT_FLOW_OFFLOAD` | Netfilter | *Fast-path* software & hardware offload untuk koneksi *established* (setara FastTrack). |
| `CONFIG_NETKIT` | Container Net | Device L3 berbasis eBPF pengganti `veth` (~37% lebih cepat untuk service terisolasi). |
| `CONFIG_XDP_SOCKETS` | eBPF / XDP | `AF_XDP` *zero-copy* untuk inspeksi paket latensi rendah, IDS, dan DPI. |
| `CONFIG_NET_SCH_CAKE` | Traffic Control | Disiplin antrian CAKE native untuk mitigasi *bufferbloat* dan isolasi aliran otomatis. |
| `CONFIG_IPV6_SEG6_LWTUNNEL` | Routing | Dukungan native SRv6 (RFC 8986) dan enkapsulasi `H.Encaps.Red`. |
| `CONFIG_MPLS_ROUTING` | Routing | Data plane MPLS, L3VPN, dan koordinasi EVPN bersama FRRouting. |
| `CONFIG_WIREGUARD` | Kriptografi | VPN *kernel-space* throughput tinggi dengan overhead minimal. |
| `CONFIG_NET_SWITCHDEV` | Hardware Offload | Delegasi tabel L2/L3 bridge dan rute ke ASIC switch / chip DSA secara langsung. |

---

## 3. Arsitektur Alur Paket Hibrida (3 Tingkat)

### Jalur A — Fast-Path Kernel (`1 – 10+ Gbps`)
**Linux Network Stack + `nftables` Flowtable Offload**
- **Cocok untuk:** Inter-VLAN, NAT44/NAT64, WireGuard, PPPoE Accel-PPP, dan shaping CAKE/LibreQoS.
- **Trade-off:** Saturasi CPU mulai terasa pada trafik paket kecil (64-byte) di atas ~10–15 Gbps tanpa offload NIC atau VPP.
- **Tahapan:**
  1. **NIC Ingress & NAPI Poll** (*Driver & RSS*) — Frame diterima dan disebar ke antrian RX multi-core.
  2. **Lookup Flowtable** (*`nftables` flowtable*) — Aliran *established* melompati conntrack penuh dan filter panjang.
  3. **Slow-Path Policy & NAT** (*Netfilter / conntrack*) — Hanya paket pembuka koneksi yang melewati evaluasi penuh, *named set* O(1), dan SNAT/DNAT.
  4. **FIB Routing / VRF** (*Kernel L3 FIB*) — Pencarian LPM dari tabel yang diprogram FRR zebra via Netlink.
  5. **AQM / Traffic Shaping** (*`tc` CAKE / IFB*) — Pengaturan antrian adil dan eliminasi *bufferbloat* sebelum TX.

### Jalur B — Jalur eBPF / XDP (`10 – 40 Gbps`, pps tinggi)
**Pemrosesan Dini di Ring Buffer Driver via eBPF**
- **Cocok untuk:** Mitigasi DDoS edge, pemrosesan pps ekstrem, load balancing Layer 4, dan sampling telemetri via BPF ringbuf.
- **Trade-off:** Kurang praktis untuk enkapsulasi berlapis atau NAT stateful penuh; umumnya digabung dengan stack kernel via `XDP_PASS`.
- **Tahapan:**
  1. **Driver RX Ring Buffer** (*Native XDP Hook*) — Frame dibaca langsung sebelum alokasi `sk_buff`.
  2. **Parser & Verifier Sandbox** (*eBPF Program*) — Pemeriksaan header L2–L4 yang aman dijamin *kernel verifier*.
  3. **Keputusan Dini** (*XDP Action Engine*) — `XDP_DROP` untuk serangan line-rate, `XDP_TX`/`XDP_REDIRECT` untuk forwarding cepat.
  4. **TC BPF Shaping & Metadata** (*LibreQoS / clsact*) — Pemetaan kelas pelanggan ISP skala besar.
  5. **Fallback `XDP_PASS`** (*Linux Network Stack*) — Trafik kontrol (BGP, OSPF, SSH) dan sesi kompleks masuk ke stack kernel.

### Jalur C — VPP + DPDK (`25 – 100+ Gbps`)
**Vector Packet Processing di User-Space (Kernel-Bypass)**
- **Cocok untuk:** Core/border BGP 100G, agregasi IXP/ISP, CGNAT carrier, tunnel IPsec/SRv6 berkapasitas besar.
- **Trade-off:** Membutuhkan *isolcpus*, `hugepages`, dan NIC kompatibel DPDK (mis. Intel E810, NVIDIA ConnectX-6).
- **Tahapan:**
  1. **DPDK Poll-Mode Driver** (*VFIO-PCI*) — Baca *burst* paket langsung tanpa interupsi OS.
  2. **Pembentukan Vektor Paket** (*VPP Graph Node*) — Hingga 256 paket diproses serentak demi efisiensi cache L1/L2 CPU.
  3. **Sinkronisasi Control Plane** (*`linux-cp`*) — Salin rute FRR zebra dan state interface ke FIB VPP secara otomatis.
  4. **Vector Forwarding** (*VPP IP4/6, NAT, SRv6*) — Lookup `mtrie`, ACL, CGNAT, MPLS pada kecepatan puluhan Mpps.
  5. **TX Burst / Punt ke Kernel** (*`memif` / TAP*) — Paket data langsung keluar; trafik kontrol di-*punt* ke kernel Linux.
- **Kontrak Jalur Hibrida (*Green/Blue Path*, ala VyOS):**
  - **Green Path (VPP-ke-VPP):** Trafik antar-interface yang seluruhnya dimiliki VPP/DPDK. Seluruh forwarding (`mtrie`, NAT, ACL, SRv6) tetap berada di *vector graph user-space* dengan performa *line-rate* penuh tanpa *context switch*.
  - **Blue Path (Lintas VPP-ke-Kernel):** Trafik dari interface VPP menuju layanan *kernel-space* (seperti `Accel-PPP`, `CAKE`, `WireGuard`, atau daemon routing `FRR`/SSH) melalui `linux-cp` / `TAP` / `memif`. Jalur ini dikenai biaya *punt* dan batas performa kernel—karena itu **alokasi interface fisik VPP vs kernel wajib dipisahkan sejak desain topologi**, bukan dicampur sembarangan.

---

## 4. Matriks Paritas Fitur: MikroTik RouterOS vs Standar Industri Linux

| Domain | Kategori | Ekuivalen MikroTik RouterOS | Tumpukan Standar Industri Linux | Standar / RFC | Kematangan |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Routing Dinamis & MPLS** | Forwarding | BGP, OSPF, IS-IS, BFD, MPLS, VRF, EVPN, Routing Filter | **FRRouting (FRR)** — `zebra`, `mgmtd`, `bgpd`, `ospfd`, `isisd`, `bfdd`, `ldpd` | RFC 4271, 5880, 7432, 8986 | Setara Carrier |
| **Firewall, NAT & FastTrack** | Forwarding | IP Firewall Filter, NAT, Mangle, Address-List, FastTrack | **`nftables` + Flowtables + conntrack + Netfilter Sets** | Netfilter Subsystem | Siap Produksi |
| **Switching, VLAN & Agregasi** | Forwarding | Bridge VLAN Filtering, QinQ, LACP Bonding, STP/RSTP | **Linux VLAN-aware Bridge, Bonding, `switchdev` / DSA** | IEEE 802.1Q, 802.1ad, 802.3ad | Siap Produksi |
| **QoS & Manajemen Bandwidth** | Akses & ISP | Simple Queues, Queue Tree (HTB + PCQ), Burst | **`tc` + CAKE (AQM/FQ) + LibreQoS (eBPF)** | RFC 8290 (FQ-CoDel) | Unggul Skala Besar |
| **Broadband BNG & PPP** | Akses & ISP | PPPoE Server, L2TP/PPTP, IPoE, RADIUS CoA/DM | **Accel-PPP (multithreaded) + FreeRADIUS** | RFC 2516, 2865, 5176 | Setara Carrier |
| **VPN Site-to-Site & Remote** | Keamanan & VPN | WireGuard, IPsec IKEv2, GRE, EoIP, VXLAN | **Kernel WireGuard + strongSwan (XFRM) + VXLAN/GRE** | RFC 7296, 7348 | Siap Produksi |
| **Hotspot & Captive Portal** | Akses & ISP | Hotspot Server, Walled Garden, Voucher, User Manager | **openNDS / CoovaChilli + FreeRADIUS + Portal Engine** | RFC 8952 | Siap Produksi |
| **DHCP, DNS & Waktu** | Layanan | DHCPv4/v6 Server, DNS Cache/Static, NTP | **ISC Kea DHCP + Unbound DNS + Chrony NTP** | RFC 8415, 4033, 5905 | Setara Enterprise |
| **High Availability & Failover** | Layanan | VRRP, Netwatch, Recursive Multi-WAN Failover | **Keepalived (VRRP + BFD) + `conntrackd` + FRR BFD** | RFC 5798, 5880 | Setara Carrier |
| **Manajemen Nirkabel (AP)** | Akses & ISP | CAPsMAN (Controller terpusat AP MikroTik) | **`hostapd` / OpenWrt (802.11r/k/v) + Controller Terpusat** | IEEE 802.11r/k/v/ax | Modular |
| **Manajemen, CLI & Otomasi** | Manajemen & Telemetri | WinBox, WebFig, CLI, RouterOS REST/Binary API | **Sysrepo + Netopeer2 + RESTCONF + gNMI + Web Console** | RFC 6241, 7950, 8040 | Melampaui Standar |
| **Observability & Akuntansi** | Manajemen & Telemetri | Torch, Traffic Flow (NetFlow), SNMP, Graphs | **`pmacct` (IPFIX/sFlow) + Prometheus + Grafana + gNMI** | RFC 7011, sFlow v5 | Melampaui Standar |

> **Catatan Trade-off Penting:** EoIP bersifat proprietari MikroTik—gunakan standar industri **VXLAN** atau **GENEVE** di atas IPsec/WireGuard untuk memperluas Layer 2. Selain itu, simpan database telemetri jangka panjang di luar perangkat (*off-box*) agar media penyimpanan flash router tetap awet.

---

## 5. Cetak Biru Konfigurasi & Struktur Sistem

### A. Parameter Tuning Kernel (`/etc/sysctl.d/99-router-forwarding.conf`)

```ini
# Aktifkan penerusan paket L3 & VRF
net.ipv4.ip_forward = 1
net.ipv6.conf.all.forwarding = 1
net.ipv4.tcp_l3mdev_accept = 1
net.ipv4.udp_l3mdev_accept = 1

# Hindari reverse-path drop pada routing asimetris multi-WAN / BGP
net.ipv4.conf.all.rp_filter = 0
net.ipv4.conf.default.rp_filter = 0

# Kapasitas conntrack & batas memori untuk NAT skala besar
net.netfilter.nf_conntrack_max = 1048576
net.netfilter.nf_conntrack_tcp_timeout_established = 43200
net.netfilter.nf_conntrack_tcp_be_liberal = 1

# Antrian & buffer jaringan multi-queue
net.core.default_qdisc = cake
net.core.rmem_max = 67108864
net.core.wmem_max = 67108864
net.core.netdev_max_backlog = 250000
net.core.netdev_budget = 600

# Skala tabel tetangga (ARP/NDP) untuk jaringan akses besar
net.ipv4.neigh.default.gc_thresh1 = 2048
net.ipv4.neigh.default.gc_thresh2 = 4096
net.ipv4.neigh.default.gc_thresh3 = 8192
```

### B. Firewall Stateful & Flowtable Offload (`/etc/nftables.conf`)

```nft
#!/usr/sbin/nft -f
flush ruleset

define WAN_IF = "eth0"
define LAN_IF = "br-lan"

table inet router {
    # Named set untuk address-list skala besar (O(1) lookup)
    set blocked_prefixes {
        type ipv4_addr
        flags interval, timeout
    }

    # Fast-path software/hardware offload untuk aliran established
    flowtable fasttrack {
        hook ingress priority filter
        devices = { $WAN_IF, $LAN_IF }
        flags offload
    }

    chain forward {
        type filter hook forward priority filter; policy drop;

        # Offload koneksi TCP/UDP yang sudah stabil
        ip protocol { tcp, udp } ct state established flow add @fasttrack
        ct state established, related accept
        ct state invalid drop

        ip saddr @blocked_prefixes drop

        # Izinkan LAN menuju WAN
        iifname $LAN_IF oifname $WAN_IF accept
    }

    chain postrouting {
        type nat hook postrouting priority srcnat; policy accept;
        oifname $WAN_IF masquerade
    }
}
```

### C. Control Plane FRRouting dengan BFD (`/etc/frr/frr.conf`)

```text
frr defaults traditional
hostname minedge-01
service integrated-vtysh-config
!
! Kebijakan RFC 8212 (fail-closed): blokir default, bogon, & CGNAT RFC 6598
ip prefix-list PL-DENY-BOGON seq 10 deny 0.0.0.0/0
ip prefix-list PL-DENY-BOGON seq 15 deny 0.0.0.0/8 le 32
ip prefix-list PL-DENY-BOGON seq 20 deny 10.0.0.0/8 le 32
ip prefix-list PL-DENY-BOGON seq 30 deny 100.64.0.0/10 le 32
ip prefix-list PL-DENY-BOGON seq 40 deny 127.0.0.0/8 le 32
ip prefix-list PL-DENY-BOGON seq 50 deny 169.254.0.0/16 le 32
ip prefix-list PL-DENY-BOGON seq 60 deny 172.16.0.0/12 le 32
ip prefix-list PL-DENY-BOGON seq 70 deny 192.168.0.0/16 le 32
ip prefix-list PL-DENY-BOGON seq 80 deny 224.0.0.0/4 le 32
ip prefix-list PL-DENY-BOGON seq 90 deny 240.0.0.0/4 le 32
ip prefix-list PL-DENY-BOGON seq 100 permit 0.0.0.0/0 le 24
!
ip prefix-list PL-LOCAL-OUT seq 10 permit 203.0.113.0/24
ip prefix-list PL-LOCAL-OUT seq 20 deny 0.0.0.0/0 le 32
!
route-map RM-BGP-IN permit 10
 match ip address prefix-list PL-DENY-BOGON
exit
!
route-map RM-BGP-OUT permit 10
 match ip address prefix-list PL-LOCAL-OUT
exit
!
bfd
 profile FAST-EDGE
  detect-multiplier 3
  transmit-interval 300
  receive-interval 300
 exit
exit
!
router bgp 64512
 bgp router-id 10.255.0.1
 neighbor 198.51.100.2 remote-as 64500
 neighbor 198.51.100.2 bfd profile FAST-EDGE
 !
 address-family ipv4 unicast
  network 203.0.113.0/24
  neighbor 198.51.100.2 route-map RM-BGP-IN in
  neighbor 198.51.100.2 route-map RM-BGP-OUT out
 exit-address-family
exit
!
line vty
```

### D. Traffic Shaping Anti-Bufferbloat dengan CAKE (`/usr/local/sbin/apply-cake.sh`)

```bash
#!/usr/bin/env bash
set -euo pipefail

WAN="eth0"
IFB="ifb0"
UP_RATE="950mbit"
DOWN_RATE="950mbit"

# Egress shaping (upload) dengan isolasi per-source IP
tc qdisc replace dev "$WAN" root cake \
  bandwidth "$UP_RATE" besteffort triple-isolate nonat \
  ack-filter wash rtt 20ms

# Ingress shaping (download) via Intermediate Functional Block
ip link add "$IFB" type ifb 2>/dev/null || true
ip link set "$IFB" up

tc qdisc replace dev "$WAN" handle ffff: ingress
tc filter replace dev "$WAN" parent ffff: matchall \
  action mirred egress redirect dev "$IFB"

tc qdisc replace dev "$IFB" root cake \
  bandwidth "$DOWN_RATE" besteffort triple-isolate nonat \
  wash ingress rtt 20ms
```

### E. Tata Letak Repositori & Partisi Immutable A/B

```text
minedge/
├── kernel/                  # Build config & patch terkurasi Linux 7.3 LTS
│   ├── router_defconfig     # Opsi XDP, netkit, flowtable, CAKE, SRv6, MPLS
│   └── signing-keys/        # Kunci Secure Boot / UKI
├── yang-models/             # Kontrak tunggal konfigurasi & state
│   ├── ietf-interfaces.yang # Standar IETF RFC 8343
│   ├── openconfig-bgp.yang  # Vendor-neutral BGP model
│   └── minedge-services.yang # Ekstensi PPPoE, Hotspot, CAKE, Kea
├── adapters/                # Penerjemah Sysrepo -> daemon lokal
│   ├── kea-agent/           # Sinkronisasi JSON Kea Control Agent
│   ├── accel-ppp-agent/     # Reload dinamis & sesi CoA Accel-PPP
│   └── nftables-agent/      # Atomic nft -f dengan rollback otomatis
├── image-builder/           # Pipeline pembuat image A/B (mkosi / Buildroot)
└── partisi-runtime/
    ├── /boot/efi            # systemd-boot + watchdog rollback otomatis
    ├── / (Slot A / Slot B)  # Read-only SquashFS (immutable OS image)
    ├── /config              # Persisten: Sysrepo startup datastore + kunci SSH/TLS
    └── /var/log/telemetry   # Tmpfs/RAM-ring + exporter off-box
```

---

## 6. Profil Perangkat Keras & Penentuan Kapasitas

| Kelas | Target Kapasitas | CPU & RAM | NIC Disarankan | Mode Data Plane |
| :--- | :--- | :--- | :--- | :--- |
| **Edge / Cabang / SOHO** | `1 – 2.5 Gbps` | 4 Core x86 (N100/Atom) atau ARM64 · 4–8 GB RAM | Intel i226-V / i350 (`igc`/`igb`, RSS) | Kernel + `nftables` Flowtable + CAKE |
| **Enterprise / WISP / BNG** | `10 – 25 Gbps` | 8–16 Core (Xeon-D / EPYC) · 32–64 GB ECC RAM | Intel X710 / E810 atau NVIDIA ConnectX-6 Lx (SFP28) | Kernel + Flowtable + XDP DDoS + LibreQoS |
| **Core / Carrier / IXP** | `40 – 100+ Gbps` | 24–64 Core Dual-NUMA · 128 GB+ ECC (`hugepages`) | Intel E810-XXV / ConnectX-6 Dx (QSFP28) / `switchdev` | FD.io VPP + DPDK + FRRouting (`linux-cp`) |

> **Catatan Evolusi Switch Silicon:** `switchdev`/DSA memadai untuk *edge*, agregasi port terbatas, dan perangkat terkelola ringan. Bila **`minedge`** kelak diperluas ke *data-center top-of-rack switch* 100G–800G+, jalur abstraksi *merchant silicon* wajib mengadopsi **OCP SAI** (mengikuti pola **SONiC**).

---

## 7. Toolchain Build, Packaging & CI/CD

| Lapisan Toolchain | Perangkat Standar | Peran |
| :--- | :--- | :--- |
| **Kernel & eBPF** | `GCC`, `Clang/LLVM`, `LLD`, `bpftool`, `libbpf`, `pahole`, `make`, `flex`, `bison` | Kompilasi kernel LTS, BTF metadata, dan program eBPF/XDP CO-RE |
| **OS Image Builder** | `mkosi` + `debootstrap` (x86) · `Buildroot` / `Yocto` (ARM64/embedded) | Mencetak rootfs *immutable* siap boot ISO/disk |
| **Pembaruan A/B & Signing** | `SquashFS`, `ukify`, `systemd-boot`, `sbsign`, `RAUC` / `systemd-sysupdate` / `OSTree` | Pembaruan atomik, Secure Boot, dan *rollback* otomatis |
| **Build System C/C++** | `Meson` + `Ninja`, `CMake`, `Autotools` | Kompilasi DPDK, FD.io VPP, FRR, `libyang`, Sysrepo, Netopeer2, Accel-PPP |
| **YANG & Schema Tooling** | `pyang`, `yanglint`, `sysrepoctl`, `sysrepocfg` | Validasi dan konversi model YANG/OpenConfig |
| **Management & Agent** | **`Rust`** (adapter/gNMI/RESTCONF/API) · `C` (plugin FRR/eBPF/VPP) | Biner statis ringan, aman memori, dan konkurensi tinggi |
| **Web Console** | `TypeScript` + `React` + `Vite` di belakang `Caddy` / `Nginx` | Antarmuka web statis ringan tanpa ketergantungan runtime berat |
| **Packaging & Isolasi** | `Docker` / `Podman` (BuildKit), `dpkg-buildpackage` | Build 100% *reproducible* dan paket `.deb` rapi |
| **Lab & Benchmark** | `Containerlab`, `QEMU/KVM`, `iperf3`, `pktgen`, **Cisco TRex**, `scapy` | Emulasi BGP/EVPN/SRv6 multi-node dan uji *line-rate* pps |
| **Otomasi CI/CD** | `GitHub Actions` / `GitLab CI`, `pytest`, `Ansible`, `Terraform` | Pengujian regresi end-to-end serta kompatibilitas NETCONF/RESTCONF/gNMI |

---

## 8. Peta Jalan Pembangunan (4 Fase / ±24 Minggu)

### Kunci Cakupan MVP (Anti-*Scope Creep*)

- **Profil 1 — MVP Wajib (Edge / BNG Kernel-Only, Fase 01–04):** Selesaikan dan stabilkan `nftables`, `CAKE`/`LibreQoS`, `FRR`, `Kea`, `Unbound`, `Accel-PPP` + `FreeRADIUS`, `strongSwan`/`WireGuard`, `openNDS`, `Sysrepo`/YANG + *high-frequency state bus*, HA `Keepalived`, dan *image immutable* A/B **hingga lulus uji produksi**.
- **Profil 2 — Ekspansi Lanjutan (Pasca-MVP):** Aktifkan **Jalur C (`FD.io VPP + DPDK` dengan pemisahan *Green/Blue Path*)**, *controller* Wi-Fi terpadu (`hostapd`/OpenWrt), serta opsi **OCP SAI** hanya setelah Profil 1 benar-benar stabil.

### Fase 01: Pondasi OS & Data Plane Dasar (Minggu 1–4)
- **Target:** Stabilkan instalasi Debian + Kernel **Linux 7.3 LTS**, tuning `sysctl`, bridge VLAN-aware, serta `nftables` + flowtable.
- **Deliverables:** Skrip penyediaan host, konfigurasi kernel/sysctl terkurasi, profil `nftables` IPv4/IPv6 + NAT44, baseline benchmark `iperf3`/`pktgen`.
- **Kriteria Penerimaan:** Forwarding NAT + flowtable stabil tanpa kebocoran memori conntrack.
- **Risiko Utama:** Memilih NIC non-offload (mis. Realtek murah) menurunkan stabilitas XDP dan menimbulkan *jitter* pps.

### Fase 02: Control Plane FRR, Layanan IP & Akses Broadband (Minggu 5–10)
- **Target:** Integrasikan seluruh daemon inti dalam unit `systemd` terisolasi.
- **Deliverables:** FRRouting (`bgpd`, `ospfd`, `bfdd`, `zebra`), ISC Kea DHCP, Unbound DNSSEC, Chrony, Accel-PPP + FreeRADIUS, strongSwan IKEv2, WireGuard, CAKE.
- **Kriteria Penerimaan:** Konvergensi failover BGP/BFD < 1 detik; simulasi 1.000+ sesi PPPoE dengan akuntansi RADIUS stabil.
- **Risiko Utama:** Konflik kebijakan antara shaping CAKE dan *flowtable bypass* jika tidak dipisahkan sejak awal.

### Fase 03: YANG / NETCONF Management Plane & Transaksi Atomik (Minggu 11–18)
- **Target:** Satukan seluruh daemon di bawah satu kontrak skema YANG.
- **Deliverables:** Sysrepo + Netopeer2 + RESTCONF + gNMI, plugin *northbound* FRR, adapter **Rust** untuk Kea/`nftables`/Accel-PPP, fitur `commit-confirm` (*Safe Mode*), dan Web Console.
- **Kriteria Penerimaan:** Input tidak valid ditolak pada validasi YANG sebelum menyentuh daemon; perubahan yang memutus manajemen otomatis *rollback*.
- **Risiko Utama:** Skema YANG kustom yang terlalu menyimpang dari standar OpenConfig/IETF menghambat otomasi pihak ketiga.

### Fase 04: Packaging Immutable A/B, HA & Telemetri (Minggu 19–24)
- **Target:** Siapkan produk siap distribusi *appliance* skala carrier.
- **Deliverables:** Image builder `mkosi`/`Buildroot` A/B dengan *rollback* bootloader, kluster HA Keepalived (VRRP + BFD) + `conntrackd`, opsi XDP/LibreQoS/VPP, ekspor `pmacct` (IPFIX/sFlow) + Prometheus/Grafana *off-box*.
- **Kriteria Penerimaan:** Uji cabut daya node utama memindahkan trafik dengan gangguan minimal; kegagalan boot slot baru otomatis kembali ke slot lama.
- **Risiko Utama:** Menyimpan database telemetri lokal di disk flash router mempercepat keausan media.

---

## 9. Daftar Referensi & Standar Resmi

1. **[The Linux Kernel Archives — Active Longterm Releases (Linux 7.3 LTS)](https://www.kernel.org/category/releases.html)** — *kernel.org* (2026). Status siklus hidup resmi kernel Linux 7.3 LTS.
2. **[Linux 7.3 Designated as the 2026 LTS Kernel Release](https://www.phoronix.com/)** — *Phoronix* (2026). Konfirmasi penetapan Linux 7.3 sebagai kernel Long-Term Support tahun 2026 oleh Greg Kroah-Hartman.
3. **[BPF-Programmable Network Device (netkit) & XDP Networking Enhancements](https://kernelnewbies.org/)** — *Netdev / arXiv / Kernel Newbies* (2025–2026). Pengganti `veth` berbasis L3 eBPF dan perkembangan `AF_XDP`.
4. **[VyOS Documentation — FRR, nftables Flowtable & VPP Hybrid Dataplane](https://docs.vyos.io/)** — *VyOS Project* (2026). Referensi utama OS router open-source berbasis Debian dengan integrasi hybrid VPP/DPDK.
5. **[FRRouting (FRR) User Guide — Northbound Architecture & Sysrepo Plugin](https://docs.frrouting.org/)** — *FRRouting / Linux Foundation* (2026). Standar *de facto* routing control plane open-source.
6. **[FD.io VPP & DPDK — Vector Packet Processing and Linux-CP Plugin](https://fd.io/)** — *LF Networking (FD.io)* (2026). Arsitektur data plane *user-space kernel-bypass* 25–100+ Gbps.
7. **[Netfilter nftables Wiki — Flowtables & Hardware Offload](https://wiki.nftables.org/)** — *Netfilter Core Team* (2026). Mekanisme *bypass fast-path* koneksi *established* pengganti `iptables` dan FastTrack.
8. **[RFC 7950: The YANG 1.1 Data Modeling Language](https://www.rfc-editor.org/rfc/rfc7950)** — *IETF* (2016). Bahasa pemodelan data formal untuk konfigurasi dan state operasional router.
9. **[RFC 6241 (NETCONF) & RFC 8040 (RESTCONF) Management Protocols](https://www.rfc-editor.org/rfc/rfc6241)** — *IETF* (2011 / 2017). Protokol manajemen transaksional SSH/XML dan API CRUD HTTP/JSON.
10. **[RFC 8986: Segment Routing over IPv6 (SRv6) Network Programming](https://www.rfc-editor.org/rfc/rfc8986)** — *IETF* (2021). Standar rekayasa trafik dan L3VPN carrier modern di kernel Linux dan FRR.
11. **[Sysrepo & Netopeer2 — YANG Configuration Datastore & NETCONF Server](https://www.sysrepo.org/)** — *CESNET / Sysrepo Project* (2026). Implementasi referensi datastore transaksional YANG.
12. **[SONiC & OpenConfig — Disaggregated NOS & gNMI Streaming Telemetry](https://openconfig.net/)** — *Linux Foundation / OpenConfig* (2026). Pola `Config_DB`/`App_DB`, model data vendor-netral, dan telemetri gNMI.
13. **[Accel-PPP & ISC Kea DHCP — High-Performance Broadband & IP Provisioning](https://www.isc.org/kea/)** — *Accel-PPP / ISC* (2026). Server PPPoE/IPoE/L2TP dan DHCPv4/v6 enterprise berkinerja tinggi.
14. **[strongSwan IPsec & Kernel WireGuard Documentation](https://www.strongswan.org/)** — *strongSwan / WireGuard* (2026). VPN IKEv2 XFRM standar korporat dan tunneling kernel-space cepat.
15. **[LibreQoS & CAKE Queue Discipline — ISP Bufferbloat Mitigation](https://libreqos.io/)** — *LibreQoS Project* (2026). Manajemen bandwidth ISP skala besar berbasis eBPF dan CAKE multi-core.
16. **[openNDS, Keepalived (VRRP/BFD), Unbound DNS & pmacct (IPFIX/sFlow)](https://github.com/pmacct/pmacct)** — *Open Source Networking Projects* (2026). Layanan edge lengkap untuk captive portal, failover sub-detik, DNSSEC, dan ekspor flow akuntansi.

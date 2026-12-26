# MinEdge — Spesifikasi Konsol Full-Stack & Paritas Fitur RouterOS/MikroTik

**Proyek:** MinEdge (`MinEdge OS`)  
**Versi:** 1.0  
**Tanggal:** 26 Desember 2026  
**Target Kernel:** Linux 7.3 LTS (x86_64, UEFI)  
**Dokumen Terkait:** `docs/arsitektur-all-in-one-router-linux-lts.md`, `docs/03-kontrak-yang-sysrepo-adapter.md`, `docs/05-status-implementasi.md`

---

## 1. Tujuan & Latar Belakang

Paket sistem operasi dan data plane yang sudah terpasang di `configs/mkosi.conf` serta **8 modul YANG** (`yang/*.yang`) dan **6 adapter** (`adapters/*`) sebenarnya sudah mampu menyediakan fitur router tingkat lanjut setara (dan di beberapa aspek melampaui) **MikroTik RouterOS / Winbox**, termasuk XDP/eBPF *line-rate*, BGP RPKI, NAT64, DNS-over-TLS/HTTPS/QUIC, dan PPPoE BRAS + FreeRADIUS.

Dokumen ini memetakan secara lengkap:
1. **Seluruh kapabilitas yang sudah ada di YANG/Adapter** tetapi belum memiliki form atau halaman di **Web Admin UI** (`webui/public/app.js`).
2. **Fitur tambahan bergaya MikroTik RouterOS** yang paket Linux-nya sudah tersedia di `configs/mkosi.conf`, tetapi perlu perluasan kecil pada skema `yang/*.yang` dan kompilator `adapters/*`.
3. **Alat diagnostik & inspeksi runtime live** (ala **RouteMesh** dan **Winbox Tools**) untuk **Tahap Lanjutan B**, serta penyempurnaan UX responsif agar sidebar navigasi tetap dapat diakses penuh di layar sempit (`< 960px`, termasuk panel preview split-screen).

---

## 2. Arsitektur Navigasi Konsol Penuh (Sidebar & UX Responsif)

### 2.1 Struktur Sidebar Konsol Target

Menyatukan pola navigasi **RouteMesh** (`IBM Plex Sans` + `JetBrains Mono` *slashed-zero tabular-nums*) dengan kelengkapan menu **RouterOS / Winbox**:

```text
MINEDGE CONSOLE
├── MONITORING & DIAGNOSTIK
│   ├── Overview                   (Ringkasan router, rantai DNS, KPI, 6 adapter ACK)
│   ├── BGP RIB & Routing Table    (Inspeksi prefix IPv4/IPv6, RPKI ROA, ECMP)
│   ├── Conntrack & nftables Sets  (Sesi aktif, flowtable, dynamic ssh ban, XDP drop)
│   ├── Domain & DNS Tracer        (Uji query Unbound DNSSEC/DoT/RPZ & cache)
│   └── Runtime Logs & Audit       (Audit Web/CLI /api/router/audit + journal/syslog)
│
├── ROUTING & ANTARMUKA
│   ├── Antarmuka, Bridge & VLAN   (Physical, VLAN 802.1Q, Bonding LACP, VRF, MTU)
│   ├── IP Addressing & ARP        (IPv4/IPv6 statis, DHCP client, ARP/NDP neighbors)
│   ├── Routing Dinamis & Statis   (BGP peers, RPKI cache, OSPF areas, Static, Policy Route)
│   └── High Availability (HA)     (VRRP instances/VIP, conntrackd sync, ECMP probe)
│
├── SECURITY & TRAFFIC
│   ├── Firewall & NAT/Port-Fwd    (Zone-policy, DNAT/Port-Forward, Hairpin, SSH ban, HW Offload)
│   ├── XDP & eBPF Anti-DDoS       (Signed BPF policy, SYN/UDP pps limit, CIDR blocklist)
│   └── QoS & Traffic Shaping      (SQM sch_cake, L4S AccECN, bandwidth limit per interface)
│
├── LAYANAN JARINGAN & VPN
│   ├── DHCPv4, DHCPv6-PD & DNS    (Kea pool/static lease, Kea PD, Unbound DoT/DoH/DoQ/RPZ)
│   ├── VPN (WireGuard, IPsec, PSP)(WG interface/peer CRUD, StrongSwan IKEv2, TCP PSP)
│   ├── NAT64 & UPnP               (Jool NAT64/464XLAT pool6/pool4, sakelar UPnP)
│   └── PPPoE BRAS & RADIUS        (accel-ppp server, RADIUS NAS clients, FreeRADIUS, Captive Portal)
│
├── SISTEM, TRANSAKSI & TOOLS
│   ├── Sistem, Waktu & OTA A/B    (Hostname, TZ, RBAC users, Management ports, Watchdog, Slot A/B)
│   ├── Telemetri & Observability  (Chrony NTP/PTP, rsyslog TLS, pmacct IPFIX, gNMI, kfree_skb)
│   ├── Diagnostic Tools           (Ping, Traceroute, MTR, Bandwidth Test iperf3, Packet Sniffer)
│   ├── Transaksi & Artefak        (Diff YANG, Commit Confirm, Artefak 6 adapter, Rollback)
│   └── Terminal CLI               (CLI interaktif terpadu dengan datastore yang sama)
│
└── DOKUMEN & SKEMA
    ├── Arsitektur OS              (/docs)
    ├── Kontrak YANG               (/docs?doc=yang)
    ├── Spesifikasi Konsol         (/docs?doc=console)
    └── Runbook Lab                (/docs?doc=runbook)
```

### 2.2 Perbaikan UX Viewport Sempit (`< 960px` & Split-Pane Preview)

Pada lebar layar di bawah `960px`:
* Tambahkan tombol **Menu Drawer** di sisi kiri `.topbar` untuk membuka **sidebar lengkap** sebagai *slide-over drawer* (`position: fixed` dengan backdrop), sehingga seluruh grup menu, daftar isi lengkap, tombol **Peran RBAC**, **Keluar**, dan tautan dokumen tetap dapat diakses tanpa memadati viewport.
* Pertahankan bar pintasan cepat horizontal di bawah topbar hanya untuk tab teratas, namun seluruh 18+ halaman dapat diakses kapan saja lewat tombol drawer.

---

## 3. Matriks Paritas Paket Linux vs MikroTik RouterOS vs Status MinEdge

Legenda status:
* **UI Ready** — Sudah ada di YANG, Adapter, dan Web UI.
* **Backend Ready (Perlu UI)** — Sudah ada di `yang/*.yang` dan/atau `adapters/*`, tinggal ditambahkan halaman/form di Web UI & perintah CLI.
* **Paket Siap (Perlu YANG + Adapter + UI)** — Paket Debian sudah ada di `configs/mkosi.conf`, tetapi skema YANG dan kompilator adapter perlu diperluas.
* **Tahap Lanjutan B (Live Runtime)** — Membutuhkan eksekusi langsung di OS/kernel Linux (VM atau hardware), bukan mode simulasi *dry-run*.

### 3.1 Antarmuka & Lapisan Data L2/L3

| Fitur MikroTik / Winbox | Paket Linux (`mkosi.conf`) | Modul YANG & Adapter | Status Saat Ini |
| :--- | :--- | :--- | :--- |
| Physical Ethernet, MTU, Static/DHCP IP | `systemd-networkd`, `iproute2`, `ethtool` | `minedge-netd` | **UI Ready** (dasar) |
| VLAN 802.1Q Trunk/Access | `systemd-networkd`, `iproute2` | `minedge-netd` | **UI Ready** |
| Bridge (STP/VLAN Filtering) & Bonding (LACP 802.3ad) | `systemd-networkd`, `iproute2` | `minedge-netd` | **Paket Siap (Perlu YANG + Adapter + UI)** |
| VRF Routing Isolation | `iproute2`, `systemd-networkd` | `minedge-vpn.yang` (`vrf`), `minedge-netd` | **Sebagian di Backend (Perlu UI)** |
| Interface Link Status / Ethtool / RX-TX Counters | `ethtool`, `iproute2` | `netlink` / sysfs | **Tahap Lanjutan B (Live Runtime)** |

### 3.2 Routing & High Availability

| Fitur MikroTik / Winbox | Paket Linux (`mkosi.conf`) | Modul YANG & Adapter | Status Saat Ini |
| :--- | :--- | :--- | :--- |
| BGP Local ASN, Router ID, RPKI ROA (`rpki-rtrlib`) | `frr`, `frr-rpki-rtrlib` | `minedge-frr` | **UI Ready** (toggle & ASN/RID dasar) |
| BGP Peers / Neighbors, Hold/Keepalive, Prefix-List, Soft Reconfig | `frr` | `minedge-frr` | **Paket Siap (Perlu YANG + Adapter + UI)** |
| OSPF Networks, Areas & Cost | `frr` | `minedge-frr` | **Backend Ready (Perlu UI)** (`ospf.networks`) |
| Static Routes & Policy Routing (`ip rule` / Multi-WAN) | `iproute2`, `frr` | `minedge-netd` / `minedge-frr` | **Paket Siap (Perlu YANG + Adapter + UI)** |
| BGP RIB Inspector (`show ip bgp` / `rpki`) | `frr` (`vtysh -j`) | `Tahap Lanjutan B` | **Tahap Lanjutan B (Live Runtime)** |
| VRRP Instances, VRID, Priority, Preempt, Virtual IPv4/IPv6 | `keepalived` | `minedge-ha.yang`, `minedge-ha` | **Backend Ready (Perlu UI)** |
| Stateful Conntrack Sync (`ftfw`/`notrack`, peer IP) | `conntrack` (`conntrackd`) | `minedge-ha.yang`, `minedge-ha` | **Backend Ready (Perlu UI)** |
| ECMP Multi-WAN Probe (interval, fail threshold, targets) | `iproute2` | `minedge-ha.yang`, `minedge-ha` | **Backend Ready (Perlu UI)** |

### 3.3 Firewall, NAT, XDP/eBPF & QoS

| Fitur MikroTik / Winbox | Paket Linux (`mkosi.conf`) | Modul YANG & Adapter | Status Saat Ini |
| :--- | :--- | :--- | :--- |
| Zone-Based Firewall & Zone-Policy (`accept`/`drop`/`reject`) | `nftables` | `minedge-firewall.yang`, `minedge-fwd` | **UI Ready** |
| Zone <-> Interface Mapping (`zone.interfaces`) | `nftables` | `minedge-firewall.yang`, `minedge-fwd` | **Backend Ready (Perlu UI)** |
| NAT Masquerade IPv4, TCP MSS Clamping, IPv6 Inbound Policy | `nftables` | `minedge-firewall.yang`, `minedge-fwd` | **UI Ready** |
| SSH Brute-Force (`rate`, `burst`, `timeout`) & Log Rate Limit | `nftables` | `minedge-firewall.yang`, `minedge-fwd` | **Backend Ready (Perlu UI)** |
| Flowtable Fastpath & NIC Hardware Offload | `nftables` | `minedge-firewall.yang`, `minedge-fwd` | **Backend Ready (Perlu UI)** (`hardware-offload`) |
| Management Access Ports (`22, 443, 830, 9339`) & Allowed Zones | `nftables` | `minedge-firewall.yang`, `minedge-fwd` | **Backend Ready (Perlu UI)** |
| **DNAT / Port Forwarding** & Hairpin NAT | `nftables` | Belum di YANG | **Paket Siap (Perlu YANG + Adapter + UI)** |
| **Address Lists (`nft` Sets)** & Conntrack Table Inspector | `nftables`, `conntrack` | Belum di YANG | **Paket Siap + Tahap Lanjutan B** |
| XDP Stateless Drop Blocklist & SYN/UDP Rate Limit | `ebpf/` (`xdp_minedge_drop.c`) | `minedge-xdp.yang`, `minedge-fwd` | **UI Ready** (kurang UI `interface` & `require-signed-bpf`) |
| **QoS / Traffic Shaping** (`CAKE`, L4S AccECN, Per-Client Queue) | `iproute2` (`tc`), `sch_cake` (kernel 7.3) | Belum di YANG | **Paket Siap (Perlu YANG + Adapter + UI)** |

### 3.4 Layanan Jaringan inti, VPN & Akses ISP

| Fitur MikroTik / Winbox | Paket Linux (`mkosi.conf`) | Modul YANG & Adapter | Status Saat Ini |
| :--- | :--- | :--- | :--- |
| DHCPv4 Server Pools, Gateway, DNS | `kea-dhcp4-server` | `minedge-services.yang`, `minedge-svcd` | **UI Ready** |
| **DHCPv4 Static Leases** (MAC -> IP Reservation) | `kea-dhcp4-server` | Belum di YANG | **Paket Siap (Perlu YANG + Adapter + UI)** |
| DHCPv6 Prefix Delegation (`pd-interface`, `pd-prefix`, len) | `kea-dhcp6-server` | `minedge-services.yang`, `minedge-svcd` | **Backend Ready (Perlu UI)** |
| Unbound DNS (DNSSEC, DoT, Forwarders) | `unbound`, `dns-root-data` | `minedge-services.yang`, `minedge-svcd` | **UI Ready** |
| Unbound DoH, DoQ, RPZ, Listen Interface & Allow Subnet | `unbound` | `minedge-services.yang`, `minedge-svcd` | **Backend Ready (Perlu UI)** |
| **DNS Static A/AAAA/CNAME Local Records** | `unbound` | Belum di YANG | **Paket Siap (Perlu YANG + Adapter + UI)** |
| Jool NAT64 / 464XLAT (`pool6`, `pool4-address`) & UPnP | `jool-tools` | `minedge-services.yang`, `minedge-svcd` | **Backend Ready (Perlu UI)** |
| WireGuard Interfaces & Peers (Add/Edit/Delete Peers & AllowedIPs) | `wireguard-tools` | `minedge-vpn.yang`, `minedge-svcd` | **Backend Ready (Perlu UI)** (saat ini read-only) |
| StrongSwan IPsec IKEv2 Tunnels (`local-ts`, `remote-ts`) | `strongswan` | `minedge-vpn.yang`, `minedge-svcd` | **Backend Ready (Perlu UI)** |
| TCP Payload Encryption (`PSP` Linux 7.3) | Kernel Linux 7.3 | `minedge-vpn.yang` | **Backend Ready (Perlu UI)** |
| PPPoE BRAS Server (`accel-ppp`: interface, MTU, IP pool, max-sessions) | `accel-ppp` | `minedge-access.yang`, `minedge-svcd` | **Backend Ready (Perlu UI)** |
| RADIUS Clients & Local FreeRADIUS (`nas-client`, Blast-RADIUS guard) | `freeradius`, `accel-ppp` | `minedge-access.yang`, `minedge-svcd` | **Backend Ready (Perlu UI)** |
| Captive Portal / Hotspot Parameters | — | `minedge-access.yang` | **Backend Ready (Perlu UI)** |

### 3.5 Sistem, Telemetri, Audit & Tools Diagnostik

| Fitur MikroTik / Winbox | Paket Linux (`mkosi.conf`) | Modul YANG & Adapter | Status Saat Ini |
| :--- | :--- | :--- | :--- |
| System Identity (`hostname`, `timezone`) | `systemd` | `minedge-system.yang` | **Sebagian di Overview (Perlu Form UI)** |
| Management Ports, Session Timeout, WAN Mgmt Guard, SSH Key-Only, MFA | `openssh-server`, `webui` | `minedge-system.yang` | **Backend Ready (Perlu UI)** |
| RBAC User Management (`5 roles`) & Hardware Watchdog | `systemd`, `webui/lib/auth.mjs` | `minedge-system.yang` | **Backend Ready (Perlu UI)** |
| OTA A/B Slot Status, `systemd-sysupdate` Channel, Boot Tries | `systemd-container` (`sysupdate`) | `minedge-system.yang`, `minedge-healthcheck.sh` | **Backend Ready (Perlu UI)** |
| NTP Chrony Servers, Allowed LAN Subnets & Hardware PTP (`/dev/ptpN`) | `chrony`, `linuxptp` | `minedge-obs` | **Backend Ready (Perlu UI)** |
| Remote Syslog TLS (RFC 5424), IPFIX Collector (`pmacct`), gNMI, `kfree_skb` | `rsyslog`, `pmacct` | `minedge-telemetry.yang`, `minedge-obs` | **Backend Ready (Perlu UI)** |
| Audit Log Konsol Web & CLI | `webui/lib/router-store.mjs` (`/api/router/audit`) | Endpoint API sudah aktif | **Backend Ready (Perlu UI)** |
| Diagnostic Tools: Ping, Traceroute, MTR, `iperf3`, `tcpdump` Torch | `iproute2`, `mtr-tiny`, `iperf3`, `tcpdump` | `Tahap Lanjutan B` | **Tahap Lanjutan B (Live Runtime)** |

---

## 4. Prioritas Pekerjaan Ekspansi Konsol

Agar implementasi terstruktur dan tetap aman mengikuti mekanisme transaksi `sysrepo` (validasi ketat, diff, `commit confirm`, rollback), pengembangan dibagi menjadi **3 fase terurut**:

### Fase U1 — Membuka 100% Fitur YANG & Adapter yang Sudah Ada di Backend + Drawer Responsif
Tanpa mengubah kontrak biner sistem operasi, seluruh fitur yang **sudah tersedia di `yang/*.yang`, `adapters/*`, dan `/api/router/audit`** diberi antarmuka Web UI & perintah CLI yang lengkap:
1. **Navigasi Drawer Responsif (`< 960px`):** tombol menu di topbar membuka sidebar lengkap secara *overlay* pada panel sempit.
2. **Halaman VPN & Akses ISP Penuh:** CRUD WireGuard interfaces + peers, CRUD StrongSwan IPsec IKEv2 tunnels, `accel-ppp` PPPoE server, RADIUS servers & FreeRADIUS NAS clients, serta Captive Portal & TCP PSP toggle.
3. **Halaman Layanan Lengkap:** Kea DHCPv6-PD, Jool NAT64/464XLAT, Unbound DoH/DoQ/RPZ/listen-interface/allow-subnet, serta sakelar UPnP.
4. **Halaman Firewall, XDP & HA Detail:** editor `zone.interfaces`, `ssh-bruteforce` (`rate`, `burst`, `timeout`), `flowtable.hardware-offload`, `log-rate-per-minute`, `management-access`, VRRP instance CRUD (`vrid`, `priority`, `preempt`, `virtual-ipv4/v6`), `conntrack-sync` (`interface`, `local-address`, `peer-address`, `mode`), dan `ecmp-healthcheck` targets.
5. **Halaman Sistem, Telemetri & Audit Log:** editor `minedge-system` (hostname, timezone, management policy, watchdog, OTA settings, daftar user RBAC), editor `minedge-telemetry` + `observability` (Chrony NTP, PTP device, syslog TLS, pmacct IPFIX, gNMI, `kfree_skb`), serta penampil **Audit Log** (`/api/router/audit`) dan ekspor/impor profil JSON terkurung.

### Fase U2 — Perluasan Skema YANG & Kompilator Adapter untuk Fitur Wajib RouterOS
Menambahkan modul yang paket Linux-nya sudah tersedia di `configs/mkosi.conf` tetapi belum dimodelkan di YANG/adapter:
1. **`minedge-firewall.yang` + `minedge-fwd`:** aturan **DNAT / Port Forwarding** (TCP/UDP external port -> internal IP:port, optional source CIDR, hairpin NAT) serta **Address Lists** (`nft` named sets).
2. **`minedge-services.yang` + `minedge-svcd`:** **Static DHCPv4 Leases** (MAC -> IP + hostname di Kea `reservations`) dan **DNS Local Static Host Records** di Unbound (`local-data`).
3. **`minedge-netd` & `minedge-frr`:** tipe antarmuka **`bridge`** (member ports, STP) dan **`bonding`** (802.3ad LACP), **Static Routes** (`destination`, `gateway`, `metric`, `vrf`), **BGP Neighbors/Peers** + **OSPF Networks/Areas** di UI, serta **Policy Routing** (`ip rule`).
4. **Modul QoS (`minedge-qos.yang` / `minedge-fwd`):** antarmuka konfigurasi **`sch_cake`** (`bandwidth-up`, `bandwidth-down`, DiffServ, ACK filter, L4S AccECN).

### Fase U3 — Inspeksi Live & Tools Diagnostik (Bagian dari Tahap Lanjutan B)
Berjalan saat `preview.mjs` dan `minedge-orchestrator.service` dijalankan langsung di image OS / VM MinEdge:
1. **Inspektor Live Read-Only (strict allowlist tanpa shell injection):**
   * **BGP RIB & Route Table Inspector** (`vtysh -c "show bgp summary json"` / `ip -j route show`).
   * **Conntrack & nftables Set Inspector** (`conntrack -L` terpaginasi, `nft -j list set ...`, statistik `bpftool map dump` XDP drop).
   * **Domain & DNS Tracer** (`dig` / `unbound-control lookup` terisolasi).
   * **Live System & A/B Slot Telemetry** (CPU, suhu hwmon, RAM, status NIC `ethtool`, slot aktif `systemd-sysupdate` / status `dm-verity`).
2. **Diagnostic Tools Terkendali:** `ping`, `traceroute`/`mtr` (jumlah hop/paket terbatas), `iperf3` client/server uji lab, dan tangkap paket singkat terfilter (`tcpdump` dengan batas jumlah paket & sanitasi path) khusus peran `super-admin` / `net-ops` / `isp-ops`.

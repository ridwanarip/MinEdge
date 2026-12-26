# MinEdge — Dokumen Arsitektur Sistem: All-in-One Router Berbasis Linux 7.3 LTS

**Proyek:** MinEdge (`MinEdge OS`)  
**Versi Dokumen:** 3.1 (Target Linux 7.3 LTS — Lengkap)  
**Tanggal:** 26 Desember 2026  
**Target Utama:** *All-in-One Router* x86_64 (2.5G–40G) — SMB, Kantor, Edge & ISP/WISP  
**Fondasi Inti:** Linux 7.3 LTS · `mkosi` (UKI / `dm-verity` / UEFI Secure Boot) · A/B *Immutable OS*

---

## 1. Ringkasan Eksekutif

Dokumen ini menetapkan arsitektur produksi **MinEdge**, *all-in-one router* berbasis **Linux 7.3 LTS** dan ***immutable image* (`mkosi`)** yang memadukan performa *fast path* modern, keamanan *secure-by-design*, otomasi berbasis model data, serta kesiapan regulasi industri.

Keputusan arsitektur utama:
- **Kernel:** **Linux 7.3 LTS** (dukungan hingga Oktober 2028) — **AccECN (RFC 9768) aktif *by default***, **Cache-Aware Scheduling (CAS)**, **`sched_ext` *cgroup sub-schedulers***, ***signed* eBPF**, **Landlock UDP**, **AppArmor *compressed policy***, **Intel FRED**, **SLUB *sheaves***, **PSP TCP encryption**, serta pengurangan >140.000 baris kode *legacy*.
- **Build & Installer:** **`mkosi`** (*Unified Kernel Image* / ISO / USB / PXE) dengan **`dm-verity`**, **UEFI Secure Boot**, dan pembaruan ganda **A/B (`systemd-sysupdate` / `RAUC`)**.
- **Data Plane:** **`nftables` + *Flowtables*** (*software/hardware offload*) dan **XDP/eBPF** (*signed*), dilengkapi **FQ-CoDel (RFC 8290)** / `sch_cake` dan **L4S + AccECN (RFC 9768)**.
- **Control & All-in-One Services:** **FRR** (BGP/OSPF/IS-IS/EVPN/SRv6/RPKI/BFD), **HA** (VRRP + `conntrackd` + LACP), **L2/Overlay** (VLAN/QinQ/VXLAN/MPLS/NAT64), **PPPoE/RADIUS/Hotspot** (`accel-ppp`), **WireGuard/IPsec**, **Kea DHCP**, **Unbound** (DoT/DoH/DoQ + RPZ), **Suricata/`nDPI`**, **Web UI/CLI** (`sysrepo`), **IPFIX/Syslog TLS**, dan **gNMI/YANG/OpenConfig**.
- **Kepatuhan:** **EU Cyber Resilience Act (EU 2024/2847)**, **ETSI EN 303 645**, **NISTIR 8425A**, dan **RFC 7084 / RFC 6092**.

---

## 2. Target Linux Kernel: Linux 7.3 LTS

Arsitektur ini menetapkan satu target kernel tunggal tanpa *fallback* cabang 6.x maupun 5.x, berdasarkan status resmi [kernel.org](https://www.kernel.org/) (Linux 7.3 resmi ditetapkan LTS pada 22 Desember 2026):

| Versi Kernel | Rilis | Proyeksi EOL | Status & Fitur Utama |
| :--- | :--- | :--- | :--- |
| **Linux 7.3 LTS** | Okt 2026 | **Okt 2028** | **Target tunggal (LTS 2026):** AccECN *default*, CAS, `sched_ext` *cgroup sub-schedulers*, Landlock UDP, AppArmor *compressed policy*, Intel FRED, Rust stabil, *signed BPF*, SLUB *sheaves*, PSP TCP encryption, dan pemangkasan >140 ribu baris kode *legacy*. |

---

## 3. Arsitektur Sistem Berlapis

```text
+-----------------------------------------------------------------------------+
|                    MANAGEMENT & OBSERVABILITY PLANE                         |
|  YANG / OpenConfig | gNMI (gRPC/Protobuf) | NETCONF (830) | RESTCONF        |
|  Web UI / CLI (Commit/Rollback, MFA/OIDC/LDAP) | SSH Key-Only               |
|  IPFIX / sFlow | Syslog TLS (RFC 5424) | eBPF (kfree_skb) | Alert & Diag    |
+------------------------------------+----------------------------------------+
                                     |
+------------------------------------v----------------------------------------+
|                     ALL-IN-ONE CONTROL & SERVICE PLANE                      |
|  Routing & HA : FRR (BGP/OSPF/EVPN/SRv6/RPKI/BFD), keepalived, conntrackd   |
|  Access / ISP : accel-ppp (PPPoE Client/Server), FreeRADIUS, Captive Portal |
|  Core Network : Kea (DHCPv4/v6-PD), Unbound (DoT/DoH/DoQ + RPZ), chrony,    |
|                 DDNS, Wake-on-LAN, StrongSwan (IKEv2), linuxptp (PTP)       |
|  Security     : Suricata IDS/IPS + nDPI (isolated core), Threat/GeoIP feeds |
+------------------------------------+----------------------------------------+
                                     |  (Netlink API / Kernel RIB)
+------------------------------------v----------------------------------------+
|                       LINUX 7.3 LTS (IMMUTABLE A/B)                         |
|  L2/L3/Overlay: Bridge VLAN (802.1Q/QinQ), STP/RSTP, IGMP, LACP, VRF,       |
|                 VXLAN, MPLS, GRE/Geneve, NAT64/464XLAT, WireGuard, PSP      |
|  Scheduler    : Cache-Aware Scheduling (CAS), sched_ext cgroup, PREEMPT_RT  |
|  Filter & QoS : nftables O(1) + Zone/GeoIP/Rate-Limit, Flowtable Offload,   |
|                 tc HTB + FQ-CoDel / sch_cake / L4S (AccECN default)         |
|  Security     : Signed eBPF/XDP, Landlock UDP, AppArmor, Intel FRED, verity |
+------------------------------------+----------------------------------------+
                                     |  (NAPI / Driver Ring / SO_TIMESTAMPING)
+------------------------------------v----------------------------------------+
|                         HARDWARE & ACCELERATION                             |
|  x86_64 Multi-Core | NIC Multi-Queue (XDP Native + PTP PHC) | TPM 2.0       |
+-----------------------------------------------------------------------------+
```

---

## 4. *Data Plane* & *Fast Path*

1. **XDP / eBPF (Lapisan Driver NIC):** menjalankan *bytecode* **eBPF bertanda tangan kriptografis** (*signed BPF*) sebelum alokasi `sk_buff` untuk mitigasi DDoS *stateless* (SYN flood, amplifikasi UDP, *blocklist* BGP Flowspec) dan penghitung telemetri *line-rate*.
2. **`nftables` (Pengganti Penuh `iptables`):** memanfaatkan *sets*, *maps*, dan *concatenations* dengan kompleksitas lookup **O(1)**.
3. **Netfilter *Flowtable*:** alur 5-tuple *established* didorong ke *flowtable* (`flow add @ft`) sehingga melewati traversal *stack* Netfilter melalui *ingress hook* ke `neigh_xmit` (dan dapat di-*offload* ke perangkat keras bila NIC/switch mendukung).
4. **Optimasi Latensi, CPU & Anti-*Bufferbloat* (Linux 7.3 LTS):** **AccECN (RFC 9768) aktif *by default*** untuk menopang **L4S (RFC 9330)**, **SLUB *sheaves*** menekan *lock contention* alokasi paket, **Cache-Aware Scheduling (CAS)** menjaga *thread* pada LLC yang sama, **`sched_ext` *cgroup sub-schedulers*** mengisolasi *data plane* dari beban inspeksi (Suricata/`nDPI`), serta **FQ-CoDel (RFC 8290)** / `sch_cake` mencegah *bufferbloat* (*aliran shaping SQM dikecualikan dari flow offload*).

```nftables
table inet edge_fw {
    flowtable ft {
        hook ingress priority filter
        devices = { wan0, lan1, lan2 }
        # Hapus baris di bawah jika NIC hanya mendukung software flowtable (bukan HW offload)
        flags offload
    }

    chain forward {
        type filter hook forward priority filter; policy drop;

        ct state invalid drop
        ct state established,related flow add @ft accept
        iifname { "lan1", "lan2" } oifname "wan0" accept
    }
}
```

---

## 5. *Control Plane* & Layanan *All-in-One* Lengkap

### 5.1 Routing, *High Availability* & Redundansi
| Domain | Komponen | Standar / RFC | Peran |
| :--- | :--- | :--- | :--- |
| **Dynamic Routing** | **FRRouting (FRR)** | BGP-4, OSPF, IS-IS, EVPN, **RFC 8986 (SRv6)** | Terhubung ke kernel via **Netlink** (pemisahan RIB/FIB). |
| **Keamanan Routing** | RPKI + BGP Policy | **RFC 6811**, **RFC 7454**, **RFC 8955**, **RFC 9234** | Validasi origin ROA, *prefix filter*, *max-prefix*, GTSM, pencegahan *route leak*, Flowspec. |
| **Failover & Link Detection** | **`keepalived` (VRRP)** + **BFD** | VRRP (**RFC 5798**), BFD (**RFC 5880**) | *Gateway failover* aktif-pasif dan deteksi putus link sub-detik. |
| **Sinkronisasi Sesi** | **`conntrackd`** | — | Menyinkronkan tabel koneksi TCP/NAT antar node HA agar sesi tidak terputus saat *failover*. |
| **Redundansi Link & WAN** | **LACP Bonding** + **ECMP** | IEEE 802.3ad, **RFC 7084** | Agregasi link fisik, *load balancing* multi-WAN, PBR, dan *health-check failover*. |

### 5.2 Layer-2, Multicast, *Overlay* & Transisi IPv6
| Domain | Komponen | Standar / RFC | Peran |
| :--- | :--- | :--- | :--- |
| **Switching & VLAN** | VLAN-aware Linux Bridge | IEEE 802.1Q, **802.1ad (QinQ)**, STP/RSTP | Segmentasi port LAN, *trunking*, dan pencegahan *loop* Layer-2. |
| **Multicast / IPTV** | IGMP Snooping / `pim6sd` / `smcrouted` | IGMPv2/v3, MLDv2 | Penerusan trafik multicast/IPTV efisien tanpa *flooding*. |
| **Overlay & Tunneling** | Kernel Tunneling + FRR | **VXLAN (RFC 7348)**, MPLS/L3VPN, GRE, Geneve | Jaringan *overlay* antar cabang, *data center*, dan isolasi VRF *multi-tenant*. |
| **Transisi IPv6** | `systemd-networkd` + **Jool** | **RFC 8200**, **NAT64 / 464XLAT (RFC 6877)** | Dual-stack, DHCPv6-PD, SLAAC, dan interoperabilitas jaringan IPv6-only. |

### 5.3 Akses Broadband, *Hotspot* & Manajemen *Bandwidth*
| Domain | Komponen | Standar / RFC | Peran |
| :--- | :--- | :--- | :--- |
| **PPPoE Client & Server** | **`accel-ppp`** / `pppd` | PPPoE (**RFC 2516**) | Terminasi pelanggan broadband (ISP/WISP) maupun dial-up ke upstream. |
| **AAA / Billing Access** | **FreeRADIUS** client/server | RADIUS (**RFC 2865/2866**), CoA (**RFC 5176**) | Autentikasi pengguna, *accounting* kuota/sesi, dan *rate-limit* dinamis. |
| **Captive Portal / Hotspot** | Portal ringan (*nftables* redirect) | — | Autentikasi tamu, voucher, batas waktu sesi, dan isolasi klien *guest*. |
| **Bandwidth per-User** | **`tc` HTB + FQ-CoDel / `sch_cake`** | **RFC 8290**, **RFC 9330**, **RFC 9768** | Pembagian adil setara *Simple Queue / PCQ* (`dual-srchost` / `dual-dsthost`) bebas *bufferbloat*. |

### 5.4 Layanan Inti, VPN, Keamanan Lanjutan & Utilitas
| Domain | Komponen | Standar / RFC | Peran |
| :--- | :--- | :--- | :--- |
| **VPN & Enkripsi** | **WireGuard**, **StrongSwan** | **RFC 7296 (IKEv2)**, **PSP**, **RFC 8446** | VPN *site-to-site/road-warrior* berlatensi rendah (*in-kernel*) & IPsec *enterprise*. |
| **DHCP / IPAM** | **ISC Kea** | DHCPv4 / DHCPv6-PD | API REST/JSON, *reservation*, dan *high-availability*. |
| **Secure DNS & Filter** | **Unbound** (+ **RPZ** / Sinkhole) | **RFC 7858 (DoT)**, **RFC 8484 (DoH)**, **RFC 9250 (DoQ)** | *DNSSEC validating resolver*, enkripsi *upstream*, serta pemblokiran *malware/phishing/iklan*. |
| **Zona, GeoIP & Anti-Brute-Force** | **`nftables` *dynamic sets*** | — | Segmentasi zona (`WAN`, `LAN`, `DMZ`, `Guest`, `IoT`), blokir negara (*GeoIP*), dan *rate-limit* otomatis. |
| **IDS/IPS & DPI (Opsional)** | **Suricata** + **`nDPI`** | — | Deteksi intrusi, inspeksi *signature*, dan filter aplikasi/SNI pada *core* CPU terisolasi. |
| **Utilitas Jaringan** | **`chrony`**, DDNS client, `etherwake` | NTPv4 (**RFC 5905**) | Server/client NTP lokal, pembaruan DNS dinamis, dan *Wake-on-LAN*. |

---

## 6. Keamanan & Kepatuhan Regulasi (*Secure-by-Design*)

| Regulasi / Standar | Kewajiban Utama | Implementasi pada Arsitektur |
| :--- | :--- | :--- |
| **EU Cyber Resilience Act** (*Reg. (EU) 2024/2847*) | Router = **Class I**; Firewall/IDS = **Class II**; dukungan keamanan min. **5 tahun**, SBOM, pelaporan ENISA | Generasi **SBOM** (*SPDX/CycloneDX*), pemindaian CVE otomatis di CI/CD, *secure-by-default*, pembaruan bertanda tangan. |
| **ETSI EN 303 645** (*& TS 103 701*) | Tanpa *default password* universal, *secure update*, VDP | Kredensial unik per unit / *onboarding* aman, SSH *key-only*, OTA atomik. |
| **NISTIR 8425A** | *Hardening* antarmuka admin, *signed firmware*, *secure reset* | Batas waktu sesi, proteksi *brute-force*, *factory reset* hapus log/token, sakelar UPnP. |
| **RFC 7084 & RFC 6092** | Keamanan dasar IPv6 CE | *Default-drop inbound* pada *firewall* IPv6 & penanganan ICMPv6/ND aman. |

**Kontrol Teknis Inti:**
- **UEFI Secure Boot + TPM 2.0** memverifikasi **Unified Kernel Image (UKI)**.
- **Immutable RootFS (`dm-verity`) + Partisi Ganda A/B** dengan *automatic rollback* bila *boot*/*health check* gagal; **OverlayFS *id-mapped mounts*** (7.3) & **XFS *self-healing*** (7.0) untuk partisi data/log persisten.
- **Cryptographically Signed BPF Programs** untuk integritas XDP/eBPF.
- **Hardening Kernel 7.x:** **Landlock** (termasuk pembatasan UNIX & UDP socket), **AppArmor *compressed policy*** (7.3), **Intel FRED** (*default* pada CPU baru), serta pemangkasan >140.000 baris kode *legacy*.
- **Akses Admin & Data-at-Rest:** AAA terpusat (**RBAC**, **MFA/TOTP**, **OIDC/LDAP/RADIUS/TACACS+**) serta enkripsi konfigurasi tersimpan.

---

## 7. *Observability*, Manajemen, AAA & Diagnostik

- **Model Data & Otomasi:** **YANG (RFC 6020/7950)** + **OpenConfig**, **gNMI** (gRPC/HTTP/2 + mTLS + Protobuf, mode `SAMPLE`/`ON_CHANGE`), **NETCONF (RFC 6241)** (*candidate → commit → rollback*), dan **RESTCONF (RFC 8040)**.
- **Web UI & CLI Terpadu:** antarmuka manajemen tunggal berbasis TLS 1.3 dengan *versioned config backup/restore* terenkripsi dan jadwal *auto-backup*.
- **AAA Admin:** autentikasi **RBAC**, **MFA/TOTP**, serta integrasi **OIDC / LDAP / RADIUS / TACACS+**.
- **Flow Accounting & Logging:** ekspor trafik **IPFIX (RFC 7011) / NetFlow / sFlow** (`pmacct` / `softflowd`), **syslog terenkripsi (RFC 5424 over TLS)**, dan *alerting* insiden (Webhook / SMTP / Telegram).
- **Deep Kernel Observability:** *tracepoints* eBPF pada `kfree_skb` untuk melacak penyebab *packet drop* dan metrik AccECN → Prometheus / OpenTelemetry.
- **Diagnostik Bawaan:** *packet capture* (`tcpdump` / unduh `.pcap`), `ping` / `mtr` / `traceroute`, dan *bandwidth test* terintegrasi (**`iperf3`**).
- **Sinkronisasi Waktu:** **IEEE 1588 PTP** (`linuxptp`: `ptp4l`, `phc2sys`, `SO_TIMESTAMPING` + PHC) untuk pengukuran *one-way delay* sub-mikrodetik.
- **Validasi Performa:** **RFC 2544** + **RFC 9004** (*back-to-back frame*, dijalankan bersamaan dengan trafik *control plane*) serta uji *bufferbloat* (**Flent** RRUL).

### 7.1 Orkestrasi Konfigurasi Tunggal (*Single Source of Truth*)
Untuk mencegah *config drift* antar antarmuka manajemen, seluruh perubahan konfigurasi wajib melewati satu jalur transaksi atomik berbasis **YANG + `sysrepo`**:

```text
  [ Web UI ]   [ CLI ]   [ NETCONF ]   [ RESTCONF ]   [ gNMI ]
       \          |           |             |           /
        +---------+-----------+-------------+----------+
                              |
                              v
          [ sysrepo (YANG Datastore: candidate → running) ]
          Validasi Skema → Transaksi Atomik → Confirmed Rollback
                              |
       +----------------------+----------------------+
       v                      v                      v
[ Adapter FRR /       [ Adapter nftables /   [ Adapter Kea / Unbound /
  networkd / HA ]       tc / XDP maps ]        accel-ppp / keepalived ]
```

- **Nol *Config Drift*:** tidak ada layanan yang diubah manual langsung di file lokal; setiap *adapter/subscriber* menerima *diff* tervalidasi dari `sysrepo`.
- **Atomic & *Confirmed Rollback*:** jika salah satu *adapter* gagal menerapkan konfigurasi atau sesi manajemen terputus sebelum konfirmasi (`commit confirm`), seluruh transaksi otomatis dikembalikan ke *running config* sebelumnya.

### 7.2 Resiliensi Operasional & *Crash Recovery*
- **Hardware Watchdog:** terhubung ke `systemd` (`RuntimeWatchdogSec`) agar perangkat melakukan *reboot* otomatis bila kernel atau *daemon* inti macet (*hang*).
- **Akses *Out-of-Band* & *Recovery Mode*:** *serial console* aktif (`ttyS0`, 115200 bps) dan dukungan **BMC/IPMI** (pada kelas *enterprise*) untuk pemulihan tanpa bergantung pada antarmuka jaringan utama.
- **Analisis *Crash* (`kdump`):** *crash kernel* terisolasi menyimpan *dump* (`vmcore`) ke partisi log persisten agar akar masalah kernel/driver dapat diaudit tanpa kehilangan jejak.
- **Boot-Counting & *Auto-Rollback* A/B:** setelah pembaruan **A/B**, `systemd-bless-boot` hanya menandai partisi baru sebagai *good* bila *health check* jaringan (link, FRR, DNS, agen manajemen) lulus; bila gagal setelah batas percobaan, *bootloader* otomatis kembali ke slot sebelumnya.

---

## 8. *Toolchain*, *Build* & *Installer*

### 8.1 *Toolchain* Inti
| Lapisan | Alat Standar | Fungsi |
| :--- | :--- | :--- |
| **Kernel & BPF** | **Clang/LLVM** (`-target bpf`), **`lld`**, **`pahole`**, **`libbpf`**, **`bpftool`**, *(opsional **`rustc` ≥ 1.85.0** + **`bindgen` ≥ 0.71.1**)* | Kompilasi kernel 7.3 LTS/eBPF, *ThinLTO*, BTF (`vmlinux.h`), CO-RE, serta Rust for Linux stabil (non-*experimental*). |
| **Build & Installer** | **`mkosi`** (*systemd*) | Membangun ISO/USB/PXE *installer*, **UKI**, `dm-verity`, dan partisi **A/B** secara deklaratif. |
| **OTA, Recovery & Signing** | **`systemd-sysupdate` / `RAUC`**, **`systemd-bless-boot`**, **`kdump-tools`**, **`sbsigntool`**, **`tpm2-tools`**, **`veritysetup`** | Pembaruan atomik A/B, *boot-counting*, *crash dump*, penandatanganan UKI/BPF, TPM 2.0. |
| **SBOM & Audit** | **`Syft`**, **`Trivy`** | Generasi SBOM (*SPDX/CycloneDX*) & pemindaian CVE di CI/CD. |
| **Networking & Access** | **`iproute2`**, **`nftables`**, **`ethtool`**, **`wireguard-tools`**, **`accel-ppp`**, **`freeradius`**, **`keepalived`**, **`conntrack-tools`**, **`jool`**, **`chrony`**, **`linuxptp`** | Konfigurasi kernel, PPPoE/RADIUS, HA/VRRP, NAT64, NTP, PTP. |
| **Mgmt & Accounting** | **`libyang`**, **`sysrepo`**, **`netopeer2`**, **`gNMIc`**, **`pmacct` / `softflowd`**, **`rsyslog` / Vector**, **`mtr`**, **`tcpdump`** | NETCONF/RESTCONF, gNMI, IPFIX/sFlow, syslog TLS, diagnostik. |
| **Pengujian & CI** | **Cisco TRex**, **`iperf3`**, **Flent**, **QEMU/KVM**, **GitLab CI / GitHub Actions** | Uji RFC 2544/9004, *bufferbloat*, *boot/integration test* otomatis. |

### 8.2 Spesifikasi Perangkat Keras Referensi (x86_64)
| Parameter | SMB / Branch (2.5G–10G) | Enterprise / Edge (10G–40G) |
| :--- | :--- | :--- |
| **CPU** | x86_64 4–8 core (AES-NI / AVX2) | x86_64 12–24+ core (*isolcpus* data/control plane) |
| **RAM** | 8–16 GB ECC | 32–64 GB ECC |
| **Storage** | NVMe Industrial (partisi A/B, PLP) | Dual NVMe RAID-1 (partisi A/B) |
| **NIC** | 2.5G/10G multi-queue (XDP native + PTP PHC) | 10G/25G/40G multi-queue (XDP native + PTP PHC) |
| **Keamanan HW** | **TPM 2.0** + UEFI Secure Boot | **TPM 2.0** + UEFI Secure Boot + BMC terisolasi |

---

## 9. Perbandingan dengan Router Industri Lainnya

| Platform / NOS | Kernel / OS | *Control Plane* | Akselerasi *Data Plane* | Firewall & QoS | Manajemen & *Telemetry* | Lisensi | Segmen Utama |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **MinEdge** | **Linux 7.3 LTS** (EOL Okt 2028) | Modular Linux (FRR via Netlink, `sched_ext` *cgroup*) | **XDP/eBPF** (*signed*), `nftables` Flowtable, CAS | `nftables` O(1), FQ-CoDel / CAKE, **L4S + AccECN (*default*)** | **YANG/OpenConfig, gNMI**, NETCONF/RESTCONF, eBPF | *Open-source* (bebas *lock-in*, siap EU CRA) | *All-in-one* 2.5G–40G, ISP/SMB kustom |
| **OpenWrt (25.12)** | Linux **6.12 LTS** | `netifd`, `procd` | `fw4` + *flowtable* SW/HW (PPE/WED) | `nftables` (`fw4`), SQM (`cake`/`fq_codel`) | UCI, LuCI, `ubus`, JSON-RPC | *Open-source* (GPL) | SOHO, Wi-Fi, *embedded* ARM |
| **VyOS** | Linux **6.6.x** (Debian) | Debian + FRR | Kernel forwarding, `nftables` | `nftables`, tc QoS | CLI ala Junos, REST, gRPC | *Open-source* (rolling) / Langganan (LTS) | Router virtual & x86 SMB/branch |
| **MikroTik RouterOS v7** | Linux **5.6.3** (*backport* manual) | Monolitik *proprietary* | FastTrack & *L3HW offload* | *Engine* internal, HTB/PCQ/CAKE | WinBox, CLI, REST, SNMP | *Proprietary* | WISP, ISP kecil–menengah, SMB |
| **OPNsense** | **FreeBSD** (14.x → 15.x) | PHP/Python + `configd` + FRR | Stack FreeBSD, *netmap* | **`pf`**, `dummynet`/FQ-CoDel | Web UI, REST API, plugin Prometheus | *Open-source* (BSD) | Firewall/router SMB & *enterprise* x86 |
| **Cisco IOS XE** | Linux termodifikasi | `IOSd` + *microservices* | **UADP / Silicon One ASIC** | ZBFW / NGFW, HQoS hardware | NETCONF/RESTCONF, **gNMI/OpenConfig** | *Proprietary* + langganan | *Enterprise campus/branch/edge* |
| **Juniper Junos OS** | **FreeBSD** *hardened* | Isolasi daemon (`rpd`, `dcd`, `mgd`) | **Trio / Express ASIC** (PFE) | Filter ASIC, CoS hardware | CLI transaksional, NETCONF, **gNMI** | *Proprietary* | *Service provider* / *carrier-grade* |
| **Fortinet FortiOS** | Linux monolitik | Terpadu + Quagga/FRR | **SPU ASIC** (NPx / CPx) | NGFW/IPS/TLS DPI, SD-WAN | FortiManager, REST API | *Proprietary* + FortiGuard | NGFW & *Secure SD-WAN* |
| **SONiC** | **Debian Linux** | Docker container + **Redis DB** | **SAI** ke *merchant silicon* / VPP | ACL ASIC, PFC/ECN *data center* | **gNMI/OpenConfig**, REST, SNMP | *Open-source* | *Hyperscale data center* |

**Ringkasan *Trade-Off*:**
- **Vs *Open-Source* Existing (OpenWrt / VyOS / OPNsense):** unggul pada **kernel 7.3 LTS** (AccECN *default*, CAS, `sched_ext` *cgroup*, Landlock UDP, Intel FRED, *signed eBPF*, PSP, pengurangan >140 ribu baris kode *legacy*), keamanan ***immutable* `mkosi` + A/B**, dan kepatuhan **gNMI / SBOM / EU CRA** sejak desain awal.
- **Vs Vendor *Carrier* (Cisco / Juniper / Fortinet):** unggul di biaya *white-box*, transparansi audit, dan tanpa *vendor lock-in*; namun untuk inspeksi TLS multi-ratus Gbps atau port 400G/800G, ASIC *custom* vendor atau **SONiC + SAI** tetap lebih tepat.

---

## 10. Peta Jalan Implementasi

> *Pelacak progres rinci per komponen dan log capaian tersedia di `docs/05-status-implementasi.md`, peta konsol penuh di `docs/07-spesifikasi-konsol-full-stack.md`, dan audit standar industri di `docs/08-audit-arsitektur-dan-standar-industri.md`.*

1. **Fase 1 — OS, `mkosi` & Keamanan Dasar** *(Artefak & CI Siap — menunggu build image Linux 7.3 LTS)*: kunci **Linux 7.3 LTS** (aktifkan CAS, `sched_ext` *cgroup*, Landlock UDP, AppArmor terkompresi, Intel FRED), susun konfigurasi `mkosi` (UKI, `dm-verity`, UEFI Secure Boot/TPM 2.0), update A/B + `systemd-bless-boot`, *hardware watchdog*, `ttyS0`, `kdump`, serta generasi SBOM (`Syft`/`Trivy`) di CI/CD.
2. **Fase 2 — *Data Plane*, Routing & HA** *(Prototipe Kompilator, XDP & Skema YANG Selesai)*: aktifkan `nftables` + *flowtable* + zona/GeoIP, *signed* XDP filter, `tc` HTB/FQ-CoDel/`sch_cake`/L4S AccECN, FRR (BGP/OSPF/IS-IS/EVPN/RPKI/BFD), `keepalived`/`conntrackd`, LACP, VLAN/QinQ/VXLAN, dan NAT64.
3. **Fase 3 — Layanan *All-in-One*** *(Skema YANG & Kompilator `svcd` Selesai)*: integrasikan WireGuard/StrongSwan, Kea DHCP, Unbound (DoT/DoH/DoQ + RPZ), `accel-ppp`/FreeRADIUS/Hotspot, `chrony`, DDNS, dan opsi Suricata/`nDPI` pada *core* terisolasi.
4. **Fase 4 — Orkestrasi, *Observability* & Validasi** *(Orkestrator, Web Admin UI, CLI, Prototipe `obs` & Lab Harness Siap — menunggu integrasi `sysrepo` live & uji lab)*: integrasikan *single source of truth* YANG/`sysrepo` + *adapter*, `netopeer2`, gNMI, Web UI/CLI + MFA/OIDC, IPFIX/sFlow, syslog TLS, diagnostik, lalu verifikasi **RFC 2544 / RFC 9004** (TRex + PHC PTP), **Flent**, uji *failover*/A/B *rollback*, dan audit **ETSI EN 303 645 / NISTIR 8425A / EU CRA**.

---

## 11. Daftar Referensi Resmi

### Kernel, *Build* & *Toolchain*
- **Linux Kernel Releases (LTS & EOL):** https://www.kernel.org/
- **Linux 7.0 – 7.3 Changelog (AccECN Default, FRED, Legacy Purge, CAS, `sched_ext` cgroup, Landlock UDP):** https://kernelnewbies.org/Linux_7.0 | https://kernelnewbies.org/Linux_7.1 | https://kernelnewbies.org/Linux_7.2 | https://kernelnewbies.org/Linux_7.3
- **Rust for Linux (`rustc` ≥ 1.85.0):** https://rust-for-linux.com/
- **Netfilter Flowtables:** https://docs.kernel.org/networking/nf_flowtable.html
- **eBPF / CO-RE / `libbpf` / `bpftool`:** https://ebpf.io/
- **`mkosi` (`systemd`):** https://github.com/systemd/mkosi
- **RAUC (Atomic A/B OTA):** https://rauc.io/

### Standar IETF (RFC)
- **RFC 2544** & **RFC 9004** — *Benchmarking Methodology*: https://www.rfc-editor.org/rfc/rfc2544
- **RFC 5424** (Syslog), **RFC 5798** (VRRP), **RFC 5880** (BFD), **RFC 5905** (NTPv4), **RFC 7011** (IPFIX)
- **RFC 6092** & **RFC 7084** — *IPv6 CE Router & Basic Security*: https://www.rfc-editor.org/rfc/rfc7084
- **RFC 6241** (NETCONF), **RFC 7950** (YANG 1.1), **RFC 8040** (RESTCONF)
- **RFC 6811** (RPKI): https://www.rfc-editor.org/rfc/rfc6811, **RFC 9234** (BGP Route Leak Prevention)
- **RFC 6877** (464XLAT), **RFC 7348** (VXLAN), **RFC 2516** (PPPoE), **RFC 2865/2866/5176** (RADIUS/CoA)
- **RFC 7296** (IKEv2), **RFC 7454** (BGP Ops Security), **RFC 8200** (IPv6), **RFC 8446** (TLS 1.3)
- **RFC 7858** (DoT), **RFC 8484** (DoH): https://www.rfc-editor.org/rfc/rfc8484, **RFC 9250** (DoQ)
- **RFC 8290** (FQ-CoDel), **RFC 8955** (BGP Flowspec): https://www.rfc-editor.org/rfc/rfc8955, **RFC 8986** (SRv6): https://www.rfc-editor.org/rfc/rfc8986
- **RFC 9330** (L4S): https://www.rfc-editor.org/rfc/rfc9330, **RFC 9768** (AccECN): https://www.rfc-editor.org/rfc/rfc9768

### Regulasi, Manajemen & Pembanding Industri
- **EU Cyber Resilience Act (Regulation (EU) 2024/2847):** https://cyberresilienceact.eu/
- **ETSI EN 303 645 / TS 103 701** & **NISTIR 8425A:** https://www.nist.gov/
- **OpenConfig & gNMI:** https://www.openconfig.net/
- **IEEE 1588 PTP (`linuxptp`):** `ptp4l` / `phc2sys` / `SO_TIMESTAMPING`
- **Pembanding:** [OpenWrt](https://openwrt.org/) · [VyOS](https://vyos.io/) · [MikroTik](https://mikrotik.com/) · [OPNsense](https://opnsense.org/) · [SONiC](https://github.com/sonic-net/SONiC)

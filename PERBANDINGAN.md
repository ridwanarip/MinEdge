# minedge — Perbandingan Arsitektur dengan Router & NOS Industri

**Evaluasi Komparatif** · **Proyek: `minedge`** · **Edisi Desember 2026** · **Pembanding Utama: `ARSITEKTUR.md` (Linux 7.3 LTS)**

Dokumen ini membandingkan rancangan **minedge (Router All-in-One berbasis Linux 7.3 LTS)** terhadap **11 platform router dan Network Operating System (NOS)** yang telah teruji di industri—mulai dari kelas *carrier/hyperscale* komersial, *open-source disaggregated*, hingga *all-in-one* SMB/ISP dan *embedded*.

---

## Ringkasan Posisi Strategis

Arsitektur dalam `ARSITEKTUR.md` **tidak dirancang untuk menggantikan router ASIC 51,2 Tbps** di *backbone* operator raksasa, melainkan menempati celah strategis (*sweet spot*) berikut:

- **Jauh lebih terbuka dan modern** dibandingkan **MikroTik RouterOS v7** (basis kernel terkunci `5.6.3`, API/UI proprietari, monolit tertutup).
- **Lebih lengkap untuk skenario *all-in-one* ISP / BNG / Enterprise** dibandingkan **VyOS**, **Netgate TNSR**, maupun **SONiC** (karena menyatukan `Accel-PPP`, `FreeRADIUS`, `LibreQoS`, `ISC Kea`, `Unbound`, `openNDS`, `strongSwan`, dan `pmacct` dalam satu kontrak YANG).
- **Secara pola desain (*separation of concerns*) sejajar** dengan NOS modern (**Nokia SR Linux**, **Juniper Junos OS Evolved**, **Cisco IOS XR eXR**, **Arista EOS**) yang sama-sama memisahkan *Management*, *Control*, dan *Data Plane* di atas Linux—namun **belum menyamai** kematangan ekosistem *merchant/custom ASIC*, *multi-chassis clustering*, dan *ISSU* kelas vendor *Tier-1*.

---

## 1. Perbandingan Fondasi OS, State Engine & Model Konfigurasi

| Platform | Basis OS / Kernel | *State & Config Datastore* | Model Data & API Otomasi | Strategi *Upgrade* / Isolasi |
| :--- | :--- | :--- | :--- | :--- |
| **minedge** | **Debian + Linux 7.3 LTS** | **Sysrepo** (`libyang`, `running`/`candidate`) | **YANG 1.1**, OpenConfig, NETCONF, RESTCONF, gNMI | *Immutable* A/B (`mkosi` + `ukify` + `systemd-sysupdate`) |
| **Cisco IOS XR (eXR)** | Hardened Linux (containerized) | **SysDB** (in-memory transactional) | Native XR YANG + OpenConfig, NETCONF, gNMI/gRPC | ISSU, container process restart, *patch* paket RPM |
| **Junos OS Evolved** | Native Linux + IMA | **DDS** (*Distributed Data Store*, pub/sub) | Native Junos YANG + OpenConfig, NETCONF, gNMI/JTI | *Atomic image*, restart daemon independen |
| **Arista EOS** | Hardened Linux | **Sysdb** (in-memory transactional) | Adapter OpenConfig/YANG, **eAPI (JSON-RPC)**, gNMI | Proses *user-space* terisolasi, *Smart System Upgrade* |
| **Nokia SR Linux** | Unmodified Linux | **IDB** (pub/sub + Protocol Buffers) | **YANG-native** (CLI dibangkitkan dari YANG), gNMI, JSON-RPC | Container microservice, **NDK** (*NetOps Dev Kit*) |
| **VyOS (+ VPP)** | Debian Linux | `vyos-1x` + pohon config Python/OCaml | CLI commit/rollback, HTTP/GraphQL API (terbatas YANG) | Partisi *image-based* ganda, *reboot rollback* |
| **Netgate TNSR** | Linux | **Clixon** (YANG transactional engine) | **YANG**, NETCONF, RESTCONF, CLI | Paket distro terkelola |
| **SONiC** | Debian Linux | **Redis** (`CONFIG_DB`, `APPL_DB`, `STATE_DB`, `ASIC_DB`) | OpenConfig/SONiC YANG (sebagian via adapter), gNMI | Containerized microservice per fitur |
| **DANOS** | Debian Linux | **`configd`** (YANG transactional) | **YANG**, NETCONF, RESTCONF, CLI | Image/paket Debian berbasis Vyatta |
| **MikroTik RouterOS v7** | **Linux `5.6.3`** (*pinned* + *backport*) | Database internal proprietari | CLI, **WinBox**, WebFig, REST/Binary API | Paket `.npk` tunggal (belum A/B *immutable* penuh) |
| **OPNsense** | FreeBSD | XML terpusat + backend Python MVC | Web GUI (PHP/Phalcon), REST API | *Snapshot* ZFS / pembaruan paket teruji |
| **OpenWrt** | Embedded Linux (`musl`/`glibc`) | **UCI** (`/etc/config/`) + `procd`/`ubus` | LuCI Web UI, `rpcd`/ubus JSON-RPC | *Sysupgrade* image flash ringan (`SquashFS` + overlay) |

---

## 2. Perbandingan Data Plane, Control Plane & Kelengkapan Fitur

| Platform | Routing Control Plane | Arsitektur Data Plane Utama | Akselerasi / *Hardware Offload* | Kekuatan *All-in-One* (BNG / QoS / VPN / Hotspot) |
| :--- | :--- | :--- | :--- | :--- |
| **minedge** | **FRRouting** (`mgmtd`, BGP/EVPN/SRv6) | Hibrida 3-tingkat: `nftables` + **eBPF/XDP** + **VPP/DPDK** | `flowtable`, `switchdev`/DSA, DPDK | **Sangat lengkap** (Accel-PPP, Kea, CAKE/LibreQoS, openNDS, strongSwan/WG) |
| **Cisco IOS XR** | Proprietary XR stack (teruji carrier) | **Silicon One** / NP / ASR9K / NCS | ASIC khusus (*custom merchant*), SRv6 | Kuat di carrier core/BNG skala masif, tidak untuk *hot-spot*/SOHO |
| **Junos OS Evolved** | Routing daemon `rpd` (warisan Junos) | **Trio / Express** ASIC | Hardware ASIC skala Tbps | Kuat di PTX/MX/ACX *carrier*, BNG/MX sangat matang |
| **Arista EOS** | Proprietary EOS agents | Broadcom Trident/Tomahawk/Jericho ASIC | ASIC *line-rate* + CloudVision | Fokus DC/Cloud/Campus/WAN; minim fitur BNG/Hotspot |
| **Nokia SR Linux** | Modular app (BGP/IS-IS/EVPN) | Nokia FP / merchant ASIC | ASIC DC/fabric | Fokus modern *data center fabric*; bukan BNG/SMB |
| **VyOS (+ VPP)** | **FRRouting** | Kernel `nftables` + **VPP hybrid** (*green/blue path*) | `flowtable`, DPDK/VPP opsional | Lengkap untuk edge/VPN/routing; BNG/Hotspot/LibreQoS terbatas |
| **Netgate TNSR** | **FRRouting** | **FD.io VPP + DPDK** murni (*user-space*) | DPDK Poll-Mode + IPsec kripto | Sangat cepat untuk routing/CGNAT/IPsec; tidak ada Hotspot/CAKE per-klien |
| **SONiC** | **FRRouting** (dalam container) | ASIC switch via **OCP SAI** (`swss`/`syncd`) | Broadcom, Marvell, Nvidia, Cisco ASIC | Fokus *switching* DC & *AI fabric*; bukan router BNG/all-in-one |
| **DANOS** | **FRRouting** | **DPDK** + **FAL** (*Forwarding Abstraction Layer*) | *White-box* x86 & ASIC komersial | Fokus *telecom edge/cell-site*; ekosistem komunitas lebih kecil |
| **MikroTik RouterOS v7** | Engine routing v7 internal (proprietari) | Kernel `5.6.3` + **FastTrack** + **L3HW** | Switch ASIC Marvell/Realtek (seri CRS/CCR2216) | **Paling praktis *turnkey*** (PPPoE, Queue, Hotspot, WinBox, CAPsMAN) |
| **OPNsense** | Plugin **FRRouting** (opsional) | FreeBSD **`PF`** + `dummynet`/`altq` | Fokus x86 software (tanpa DPDK default) | Kuat di firewall/IDS (Suricata, Zenarmor); BNG lemah |
| **OpenWrt** | `bird`/`frr` (opsional) | Linux `nftables` + *flow offload* | Offload SoC (MediaTek PPE, Qualcomm NSS) | Sangat kuat di Wi-Fi/AP/SOHO; kurang untuk BGP full-table/BNG besar |

---

## 3. Analisis Mendalam Per Kelompok

### A. Dibanding Router Komersial Carrier (Cisco IOS XR, Junos OS Evolved, Arista EOS, Nokia SR Linux)
- **Persamaan Kunci:** Arsitektur kita sudah mengikuti prinsip yang tepat: kernel Linux modern, pemisahan *control* vs *data plane*, penggunaan model **YANG/OpenConfig**, API streaming **gNMI**, serta isolasi proses (mirip model *container/microservice* IOS XR dan SR Linux).
- **Perbedaan Filosofi *State Engine*:**
  - **Cisco IOS XR (`SysDB`)** dan **Arista (`Sysdb`)** memakai database transaksional internal buatan sendiri yang sangat kencang untuk jutaan objek, tetapi tertutup (*vendor lock-in*).
  - **Junos OS Evolved (`DDS`)** dan **Nokia SR Linux (`IDB`)** menggunakan pola *publish-subscribe* asinkron agar daemon benar-benar terlepas satu sama lain dan telemetri streaming gNMI minim *overhead*.
  - **Arsitektur kita (`Sysrepo`)** unggul di **kepatuhan standar YANG/RFC terbuka**, tetapi akan lebih lambat saat menerima *bulk commit* masif dibanding `Sysdb`/`IDB`.
- **Gap Nyata:** Kita **belum** memiliki abstraksi ASIC skala Tbps (seperti *Silicon One*, *Trio*, atau *Jericho*), *multi-chassis clustering*, maupun **Non-Stop Routing (NSR) / In-Service Software Upgrade (ISSU)** tanpa putus koneksi BGP/data sama sekali.

### B. Dibanding Router Open-Source / Disaggregated Linux (VyOS, Netgate TNSR, SONiC, DANOS)
Ini adalah **kelompok pembanding terdekat** dengan dokumen kita:
- **vs VyOS:** VyOS adalah cetak biru paling dekat untuk OS router berbasis Debian + FRR + `nftables` + VPP. Keunggulan VyOS adalah kematangan CLI dan komunitasnya, serta desain **jalur *green* (VPP-ke-VPP) dan *blue* (lintas VPP-kernel)**. Keunggulan rancangan kita: **kontrak YANG/Sysrepo/gNMI lebih murni** sejak awal, paket **BNG/QoS ISP** (`Accel-PPP` + `LibreQoS` + `FreeRADIUS`) terintegrasi penuh, dan target kernel dikunci tegas ke **Linux 7.3 LTS**.
- **vs Netgate TNSR:** TNSR membuktikan kombinasi **VPP + DPDK + FRR + strongSwan + YANG (`Clixon`)** sangat tangguh untuk routing/IPsec puluhan hingga ratusan Gbps. Namun TNSR memfokuskan diri pada jalur *user-space* murni, sehingga kurang fleksibel untuk fitur *all-in-one* berbasis kernel seperti `CAKE`, `openNDS` Hotspot, dan `Accel-PPP`.
- **vs SONiC:** SONiC merajai *data center* berkat **Redis (`CONFIG_DB`/`APPL_DB`/`STATE_DB`/`ASIC_DB`)** dan **OCP SAI** untuk memprogram ASIC berbagai vendor. Namun Redis **tidak menegakkan skema/tipe data secara native** seperti YANG/`libyang`, sehingga berisiko memicu inkonsistensi (*eventual consistency*) dan rumit untuk *debugging* router *all-in-one* skala ISP/enterprise.
- **vs DANOS:** Sama-sama memakai Debian + YANG (`configd`) + FRR + DPDK. Namun pengembangan DANOS lebih berfokus pada kebutuhan *telecom white-box* operator besar (dengan *Forwarding Abstraction Layer* / FAL) sehingga kurang membumi bagi tim kecil dibanding tumpukan `mkosi` + `Sysrepo` + `Accel-PPP`.

### C. Dibanding Platform All-in-One SMB / Firewall / Embedded (MikroTik RouterOS v7, OPNsense, OpenWrt)
- **vs MikroTik RouterOS v7:**
  - **Kernel:** RouterOS v7 masih bertumpu pada **Linux `5.6.3`** (dengan *backport* driver dan WireGuard) demi menjaga kompatibilitas lintas arsitektur legacy (MIPSBE, MMIPS, TILE, ARM, x86). Arsitektur kita langsung memanfaatkan **Linux 7.3 LTS** dengan `nftables` *flowtable*, `netkit`, `AF_XDP`, dan eBPF CO-RE native.
  - **BNG & Skala QoS:** Pada RouterOS v7, badai koneksi ulang ribuan sesi PPPoE (*setup storm*) membebani satu core CPU tertentu dan antrian HTB besar menarik trafik kembali ke CPU. Arsitektur kita memakai **Accel-PPP multithreaded** dan **LibreQoS (eBPF + CAKE multi-core)** untuk distribusi beban lebih merata.
  - **Keunggulan MikroTik yang Belum Tertandingi Langsung:** Kematangan **pengalaman operator (*WinBox*)**, ekosistem perangkat keras siap pakai dari harga terjangkau hingga seri CCR, *controller* Wi-Fi **CAPsMAN**, serta integrasi satu vendor yang sudah diuji bertahun-tahun.
- **vs OPNsense:** OPNsense sangat unggul sebagai **firewall perimeter & IDS/IPS** (`Suricata`, `Zenarmor`, GUI matang, ZFS *snapshot*), tetapi basis **FreeBSD `PF`** dan model konfigurasi XML-nya bukan pilihan utama untuk BNG/PPPoE besar, eBPF/XDP, maupun telemetri gNMI/SRv6.
- **vs OpenWrt:** OpenWrt tak terkalahkan di perangkat *embedded* Wi-Fi dan SoC kecil (`musl`, `procd`, `uci`, `ubus`), namun tidak dirancang sebagai *platform* x86 *core/BNG* dengan *full-table* BGP, VPP/DPDK, maupun transaksi NETCONF/YANG penuh.

---

## 4. Audit Jujur: Kelebihan & Gap minedge

### Kelebihan Utama
1. **Kernel Modern & Standar Terbuka:** Terkunci di **Linux 7.3 LTS** tanpa *vendor lock-in* (bebas memilih *hardware* x86/ARM64 dengan NIC mainline).
2. **Paritas Fitur Terluas di Kelas Open-Source:** Menggabungkan fungsi router enterprise, firewall, BNG ISP, QoS anti-*bufferbloat*, Hotspot, HA, hingga telemetri gNMI dalam satu desain kohesif.
3. **Model Operasional Modern:** Kontrak tunggal **YANG 1.1**, *commit-confirm* (*Safe Mode*), *immutable* A/B dengan `ukify` + `systemd-sysupdate`, dan telemetri *off-box*.

### Gap & Risiko Nyata Dibanding Router Industri
1. **Beban `Sysrepo` + `libyang` pada Skala Besar:** Validasi YANG sangat ketat bagus untuk mencegah salah konfigurasi, namun bisa menjadi *bottleneck* saat mendorong ribuan/ratusan ribu baris aturan atau rute sekaligus (*bulk commit*).
2. **Tidak Ada Abstraksi ASIC Setara `SAI` / `FAL`:** `switchdev`/DSA sangat baik untuk port terbatas dan SoC/NIC modern, tetapi belum setara **OCP SAI** untuk *switch fabric* 400G/800G.
3. **Beban Integrasi & Pengujian Multi-Daemon:** Berbeda dari MikroTik/Cisco/Juniper (satu vendor menguji seluruh *stack*), kita menggabungkan 10+ proyek *open-source* dengan siklus rilis berbeda—rawan regresi interaksi antar-subsistem (contoh: `nftables flowtable` vs `CAKE`).
4. **Belum Setara *Hitless* ISSU / NSR Carrier:** Pembaruan A/B dengan *reboot rollback* sangat aman untuk *edge*/BNG, tetapi bukan pengganti *hitless software upgrade* multi-engine di *core carrier*.
5. **Ekosistem UX & Wi-Fi:** Antarmuka Web Console setara WinBox dan *controller* AP terpadu setara CAPsMAN masih harus dibangun atau diintegrasikan secara terpisah.

---

## 5. Rekomendasi Penyempurnaan untuk `ARSITEKTUR.md`

Berdasarkan pelajaran langsung dari arsitektur industri di atas, berikut **5 peningkatan prioritas** yang layak dipertimbangkan pada iterasi berikutnya:

1. **Pisahkan *Config Store* dari *High-Frequency State Bus* (Pelajaran dari Junos DDS & Nokia IDB):** Biarkan `Sysrepo` mengelola konfigurasi transaksional (*low-frequency*, tervalidasi ketat), sementara metrik dan state sesi tinggi (ribuan status PPPoE/counter) dialirkan melalui *ringbuf*/gNMI/*pub-sub* ringan agar `Sysrepo` tidak kewalahan.
2. **Adopsi Pola *Green/Blue Path* ala VyOS pada Jalur C (VPP):** Dokumentasikan secara eksplisit aturan trafik *VPP-ke-VPP* (*green path*) vs lintas *VPP-ke-kernel* (*blue path*) saat mode hibrida diaktifkan agar tidak terjadi penurunan performa tak terduga.
3. **Tambahkan Perkakas `yang-describe` & Evaluasi `Clixon` vs `Sysrepo`:** Tiru fitur `yang-describe` Cisco IOS XR agar operator mudah memetakan sintaks CLI ke *sensor path* YANG/gNMI, dan uji *benchmark* `bulk commit` `Sysrepo` sejak awal (bila terasa berat, **Clixon** seperti di Netgate TNSR layak menjadi opsi cadangan).
4. **Sertakan Opsi Jalur *Switch Silicon* (SAI) Jika Masuk Kelas DC Fabric:** Jika suatu saat proyek menargetkan *top-of-rack switch* 100G–800G+, siapkan jalur integrasi *merchant silicon* melalui **OCP SAI**, bukan mengandalkan `switchdev` saja.
5. **Kunci Cakupan MVP Pertama (Hindari *Scope Creep*):** Karena kelemahan terbesar rancangan *all-in-one* adalah kompleksitas integrasi 10+ daemon, rilis **Profil 1 (Edge/BNG Kernel-Only)** hingga stabil penuh sebelum mengaktifkan **Profil 2 (VPP/DPDK)** atau *controller* Wi-Fi.

---

## 6. Referensi Utama

1. **[Cisco IOS XR — Model-Driven Programmability, gNMI & SysDB](https://www.cisco.com/)** — Arsitektur container Linux eXR, SysDB, OpenConfig, dan `yang-describe`.
2. **[Juniper Networks (HPE) — Junos OS Evolved & Distributed Data Store (DDS)](https://www.juniper.net/)** — Migrasi FreeBSD ke native Linux, IMA, dan pub/sub DDS.
3. **[Arista Networks — EOS & Sysdb Architecture](https://www.arista.com/)** — Desain database transaksional in-memory `Sysdb`, eAPI, dan EOS SDK.
4. **[Nokia SR Linux — IDB, YANG-Native CLI & NDK Documentation](https://www.nokia.com/)** — Arsitektur pub/sub Protocol Buffers, manajemen YANG-native, dan microservice NDK.
5. **[VyOS Project — Hybrid VPP/DPDK Dataplane Documentation](https://docs.vyos.io/)** — Pola *green/blue path* antara kernel Linux dan FD.io VPP.
6. **[Netgate TNSR — VPP, DPDK, FRR & Clixon Architecture](https://www.netgate.com/)** — Integrasi data plane *user-space* dengan manajemen YANG `Clixon`.
7. **[SONiC Foundation — Redis `CONFIG_DB` & OCP SAI Architecture](https://sonicfoundation.dev/)** — Disagregasi switch *data center* berbasis container dan *Switch Abstraction Interface*.
8. **[DANOS Project — Linux Foundation Disaggregated NOS](https://danosproject.org/)** — Desain Debian + `configd` YANG + DPDK/FAL untuk *telecom edge*.
9. **[MikroTik RouterOS v7 Documentation — Kernel, FastTrack & Routing v7](https://help.mikrotik.com/)** — Basis kernel `5.6.3`, *FastTrack*, dan arsitektur L3HW/BNG.
10. **[OPNsense Documentation — FreeBSD PF & MVC Architecture](https://docs.opnsense.org/)** & **[OpenWrt Wiki — `uci`, `procd` & `ubus`](https://openwrt.org/docs/techref/start)** — Referensi pembanding firewall *enterprise* dan *embedded* Linux.

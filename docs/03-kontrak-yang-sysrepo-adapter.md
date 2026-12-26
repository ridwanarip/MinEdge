# MinEdge — Kontrak Model Data YANG, `sysrepo` & *Adapter* Layanan

**Proyek:** MinEdge (`MinEdge OS`)  
**Versi:** 1.0  
**Standar Acuan:** YANG 1.1 (RFC 7950) · OpenConfig · NETCONF (RFC 6241) · RESTCONF (RFC 8040) · gNMI  
**Dokumen Induk:** `docs/arsitektur-all-in-one-router-linux-lts.md`

---

## 1. Prinsip *Single Source of Truth*

Seluruh antarmuka manajemen **MinEdge** (Web UI, CLI, NETCONF, RESTCONF, dan gNMI) **dilarang** menyunting file konfigurasi layanan secara langsung. Semua perubahan wajib masuk melalui **`sysrepo`** sebagai *datastore* terpusat berbasis skema **YANG 1.1**:

```text
  [ Web UI ]   [ CLI ]   [ NETCONF ]   [ RESTCONF ]   [ gNMI ]
       \          |           |             |           /
        +---------+-----------+-------------+----------+
                              │
                              ▼
             [ sysrepo (candidate → running → startup) ]
             Validasi Skema → Priority Order → Confirmed Rollback
                              │
         ┌────────────────────┼────────────────────┐
         ▼                    ▼                    ▼
  [ minedge-netd ]    [ minedge-fwd ]     [ minedge-svcd ]
  networkd, VLAN,     nftables, tc/CAKE,  FRR, Kea, Unbound,
  LACP, VXLAN, VRF    XDP maps, GeoIP     accel-ppp, keepalived
```

---

## 2. Alur Transaksi Atomik & *Confirmed Rollback*

| Tahap | Perilaku Wajib |
| :--- | :--- |
| **1. `edit` (`candidate`)** | Perubahan ditampung di *datastore* `candidate`; layanan aktif belum terganggu. |
| **2. `validate`** | `libyang` memverifikasi tipe data, rentang IP/VLAN/ASN, serta *must/when* lintas modul. |
| **3. `commit` (*priority order*)** | `sysrepo` memicu *subscriber* sesuai urutan dependensi: (1) Interface/VLAN/VRF → (2) Firewall/`nftables`/XDP → (3) Routing/FRR/HA → (4) Layanan Akses/DNS/DHCP/VPN → (5) Telemetry/Accounting. |
| **4. *Rollback* Otomatis** | Jika **satu** *adapter* mengembalikan error pada fase `CHANGE`, `sysrepo` otomatis mengirim `ABORT` ke semua *adapter* lain dan memulihkan *running config* sebelumnya. |
| **5. `commit confirm <detik>`** | Untuk perubahan jarak jauh berisiko (WAN/firewall/SSH), transaksi dikembalikan otomatis bila tidak ada konfirmasi dalam batas waktu (mis. 120 detik). |
| **6. `persist` (`startup`)** | Setelah sukses dan dikonfirmasi, *snapshot* terenkripsi disimpan ke partisi `STATE` dengan nomor revisi untuk audit dan *restore*. |

---

## 3. Hierarki Modul YANG `MinEdge`

### 3.1 Model Standar (Netral-Vendor / OpenConfig)
- `openconfig-interfaces` — antarmuka fisik, VLAN (802.1Q/QinQ), LACP, MTU.
- `openconfig-network-instance` — VRF, *static route*, BGP, OSPF, IS-IS, EVPN, BFD, SRv6.
- `openconfig-routing-policy` — *prefix-set*, *as-path-set*, RPKI origin validation (RFC 6811), RFC 9234.
- `openconfig-acl` — pemetaan ACL dasar dan penghitung *hit*.
- `openconfig-qos` — *classifier*, *scheduler*, FQ-CoDel / `sch_cake` / L4S AccECN.
- `openconfig-system` — *hostname*, NTP (`chrony`), DNS, AAA, syslog TLS, sertifikat.

### 3.2 Modul Ekstensi Khusus `MinEdge` (`minedge-*.yang` — 8 Modul)
- `minedge-system.yang` — identitas perangkat, zona waktu, kebijakan manajemen, *watchdog*, OTA A/B, dan akun/RBAC.
- `minedge-firewall.yang` — zona (`wan`, `lan`, `dmz`, `guest`, `iot`), *dynamic rate-limit*, GeoIP, *flowtable* SW/HW.
- `minedge-xdp.yang` — daftar blokir *stateless*, *rate-limit* SYN/UDP, penandatanganan & status program eBPF.
- `minedge-vpn.yang` — *peer* WireGuard (termasuk integrasi VRF), tunnel StrongSwan IKEv2, opsi PSP.
- `minedge-access.yang` — PPPoE client/server (`accel-ppp`), profil FreeRADIUS/CoA, Captive Portal/Hotspot.
- `minedge-services.yang` — Kea DHCPv4/DHCPv6-PD, Unbound DoT/DoH/DoQ + RPZ, Jool NAT64/464XLAT, DDNS, Wake-on-LAN.
- `minedge-ha.yang` — grup VRRP (`keepalived`), sinkronisasi `conntrackd`, *health check* ECMP multi-WAN.
- `minedge-telemetry.yang` — kolektor IPFIX/sFlow, *alerting* Webhook/SMTP/Telegram, eBPF `kfree_skb` counters.

> *Catatan Audit:* Penyelarasan tambahan yang direkomendasikan (`ietf-interfaces`/`ietf-routing` RFC 8343/8349, `frr-reload.py`, *persistent* `confirmed-commit`, dan WireGuard native `systemd-networkd`) dicatat di `docs/08-audit-arsitektur-dan-standar-industri.md` (`A1`–`A4`).

---

## 4. Kontrak *Adapter* Layanan

| *Adapter* | Prioritas | Mekanisme *Apply* | Mekanisme *Operational State* (`SR_DS_OPERATIONAL`) |
| :--- | :---: | :--- | :--- |
| **`minedge-netd`** | 10 | Render unit `.netdev`/`.network` → `networkctl reload` / Netlink | Status link, SFP DOM, LACP, VLAN, neighbor. |
| **`minedge-fwd`** | 20 | Transaksi atomik `nft -f` + `tc` batch + update **BPF map** via `libbpf` | Counter aturan, entri *flowtable*, *drop* XDP, statistik antrean CAKE/FQ-CoDel. |
| **`minedge-frr`** | 30 | `vtysh` / `mgmtd` FRR + Netlink RIB/FIB | Status *peer* BGP/OSPF/IS-IS/BFD, status RPKI ROA, jumlah *prefix*. |
| **`minedge-ha`** | 40 | Reload `keepalived` & `conntrackd` | Role VRRP (`MASTER`/`BACKUP`), jumlah sesi tersinkron. |
| **`minedge-svcd`** | 50 | API REST Kea, `unbound-control`, `swanctl`, `accel-cmd`, `chronyc` | *Lease* DHCP aktif, *cache hit* DNS, *peer* WireGuard/IPsec, sesi PPPoE/Hotspot. |
| **`minedge-obs`** | 60 | Update config `pmacct`, `rsyslog`/Vector, `ptp4l` | *Offset* PTP (`phc2sys`), status pengiriman syslog/IPFIX, `kfree_skb` top reasons. |

### Aturan Wajib Setiap *Adapter*
1. **Idempoten:** menerapkan konfigurasi yang sama berulang kali tidak boleh memutus koneksi aktif (*hitless reload* sebisa mungkin).
2. **Validasi Pra-*Apply*:** jalankan cek sintaks lokal (mis. `nft -c -f`, `unbound-checkconf`) di fase `SR_EV_CHANGE` sebelum menukar konfigurasi aktif.
3. **Timeout Ketat:** setiap *adapter* wajib menyelesaikan perubahan dalam ≤ 10 detik agar transaksi HA/CI tidak menggantung.
4. **Isolasi Keamanan (Linux 7.3 LTS):** setiap *adapter* berjalan sebagai *service* terpisah dengan hak minimum (`CAP_NET_ADMIN` / `CAP_BPF` seperlunya), dibatasi **Landlock** (termasuk UDP socket) dan **AppArmor *compressed policy***.

---

## 5. Kontrak Akses AAA & RBAC

| Peran (`Role`) | Hak Akses YANG / CLI / Web UI |
| :--- | :--- |
| **`super-admin`** | Baca/tulis penuh, kelola kunci Secure Boot/OTA, *factory reset*, manajemen pengguna. |
| **`net-ops`** | Baca/tulis modul jaringan, routing, firewall, QoS, VPN; tanpa akses *upgrade* OS/reset. |
| **`isp-ops`** | Baca/tulis khusus `minedge-access` (PPPoE/RADIUS/Hotspot/bandwidth per-user) & diagnostik. |
| **`sec-auditor`** | Hanya baca konfigurasi, syslog, IPFIX, dan unduh `.pcap` yang disanitasi (tanpa edit). |
| **`telemetry-ro`** | Akun mTLS khusus kolektor **gNMI** (`SAMPLE` / `ON_CHANGE` *operational state*). |

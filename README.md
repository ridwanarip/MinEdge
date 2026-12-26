# minedge

Proyek router *all-in-one* berbasis standar industri yang dikunci pada kernel tunggal **Linux 7.3 LTS**.

## Dokumentasi Utama

Jalankan pratinjau web lokal:

```bash
node preview.mjs
# buka http://localhost:3000
```

- `ARSITEKTUR.md` — Cetak biru arsitektur 6 lapis, pemisahan *Config Store* vs *High-Frequency State Bus*, jalur hibrida *Green/Blue Path*, serta kunci cakupan MVP **Profil 1 (Kernel-Only)**.
- `URUTAN_KERJA.md` — Checklist eksekusi Langkah 0–10 lengkap dengan kriteria lulus dan aturan pencegahan konflik logika bisnis.
- `PERBANDINGAN.md` — Evaluasi komparatif `minedge` terhadap 11 router/NOS industri (Cisco IOS XR, Junos OS Evolved, Arista EOS, Nokia SR Linux, VyOS, Netgate TNSR, SONiC, DANOS, MikroTik RouterOS v7, OPNsense, OpenWrt).

## Struktur Scaffold Langkah 0

- `kernel/router_defconfig` — Fragmen Kconfig Linux 7.3 LTS (`nftables` flowtable, `eBPF`/`XDP`/`netkit`, `CAKE`, `SRv6`, `MPLS`, `WireGuard`, `PPPoE`, `switchdev`, `VFIO`).
- `configs/sysctl/99-minedge-forwarding.conf` — Parameter tuning forwarding kernel.
- `configs/ipam/plan.yaml` — Rencana IPAM, VLAN, ASN, CGNAT RFC 6598 (`100.64.0.0/16`), IPv6 `/56` PD, dan allowlist RADIUS/CoA.
- `configs/frr/` — Konfigurasi `minedge-01` & `isp-upstream-01` (`zebra`, `bgpd`, `ospfd`, `bfdd`, `mgmtd`).
- `yang-models/minedge-services.yang` — Skema awal YANG 1.1 dengan validasi anti-konflik *flowtable* vs `LibreQoS`.
- `topologies/lab-bgp-bfd.clab.yml` — Topologi `Containerlab` dengan tag image tetap.
- `tests/test_bgp_bfd.py` — Uji regresi `pytest` berbasis output JSON FRR.

## Langkah 1 — Kernel Build & Verifikasi Host

- `kernel/build-kernel.sh` — Otomasi build paket `.deb` kernel **Linux 7.3 LTS** (`merge_config.sh`, `clang`/`lld`/`pahole`, dukungan `--dry-run`).
- `scripts/verify-host.sh` — Verifikasi `uname -r`, BTF (`/sys/kernel/btf/vmlinux`), `sysctl`, flag Kconfig, dan opsional baseline `--iperf-server`.

```bash
./kernel/build-kernel.sh --source-dir /path/to/linux-7.3 --dry-run
./scripts/verify-host.sh
```

## Langkah 2 — Data Plane (`nftables`, Bridge VLAN, `CAKE`)

- `configs/nftables/minedge.nft` — Firewall *policy drop*, named sets O(1), ICMPv6 ND/PMTUD, TCP MSS clamping, allowlist UDP `3799` (CoA), dan `flowtable` transit yang mengecualikan trafik CGNAT/BNG/`pppoe-*`.
- `configs/network/10-minedge-bridge.sh` — Konfigurasi idempoten *single VLAN-aware bridge* `br-lan` (VLAN `10`, `200`, `300`).
- `scripts/apply-cake.sh` — Pembentukan trafik `CAKE` + `IFB` (egress/ingress) dengan guard otomatis agar tidak bertumpuk dengan `LibreQoS` (`lqosd`).

```bash
nft -c -f configs/nftables/minedge.nft
TRUNK_IF=eth2 sudo ./configs/network/10-minedge-bridge.sh
WAN=eth0 UP_RATE=100mbit DOWN_RATE=100mbit sudo ./scripts/apply-cake.sh
```

## Validator Kontrak IPAM / CGNAT / CoA / Fast-Path

- `adapters/validator/validate_contract.py` — Validator kebijakan *fail-closed* (kunci kernel `7.3-lts`, kunci MVP `profil-1-kernel-only`, CGNAT dalam RFC 6598, deteksi *overlap* IPv4/IPv6, ukuran IPv6 PD, allowlist CoA non-kosong & non-`/0`, anti-konflik `flowtable` vs QoS/`pppoe-*`).
- `tests/test_validator.py` — Suite `unittest` (14 kasus uji).

```bash
python3 -m unittest tests/test_validator.py -v
python3 adapters/validator/validate_contract.py --yaml configs/ipam/plan.yaml
```

## Menjalankan Uji Lab (di mesin dengan Docker & Containerlab)

```bash
containerlab deploy -t topologies/lab-bgp-bfd.clab.yml
pytest tests/test_bgp_bfd.py
containerlab destroy -t topologies/lab-bgp-bfd.clab.yml --cleanup
```


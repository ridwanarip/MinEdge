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

## Menjalankan Uji Lab (di mesin dengan Docker & Containerlab)

```bash
containerlab deploy -t topologies/lab-bgp-bfd.clab.yml
pytest tests/test_bgp_bfd.py
containerlab destroy -t topologies/lab-bgp-bfd.clab.yml --cleanup
```

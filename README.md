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

## Validator Kontrak IPAM / CGNAT / CoA / Fast-Path (Rust)

- `adapters/rust/minedge-agent/src/contract.rs` & `src/config_io.rs` — Validator kebijakan *fail-closed* (kunci kernel `7.3-lts`, kunci MVP `profil-1-kernel-only`, CGNAT dalam RFC 6598, deteksi *overlap* IPv4/IPv6, ukuran IPv6 PD, allowlist CoA non-kosong & non-`/0`, anti-konflik `flowtable` vs QoS/`pppoe-*`) dengan dukungan input `--json` dan `--yaml` tanpa dependensi eksternal.

```bash
cargo test --manifest-path adapters/rust/minedge-agent/Cargo.toml
cargo run --manifest-path adapters/rust/minedge-agent/Cargo.toml -- validate-contract --yaml configs/ipam/plan.yaml
```

## Langkah 3 — Routing Control Plane (`FRRouting` + `BFD`)

- `adapters/rust/minedge-agent/src/frr.rs` — Auditor statis RFC 8212 (tolak `no bgp ebgp-requires-policy`, wajib blokir `0.0.0.0/0` & `100.64.0.0/10`, wajib `route-map` in/out & `bfd profile`).
- `tests/test_bgp_bfd.py` — Uji `Containerlab`/`pytest` termasuk failover BFD `< 2.5s` dan pemulihan sesi.

## Langkah 4 — Layanan IP Inti (`Chrony`, `Unbound`, `ISC Kea 3.x`)

- `configs/chrony/chrony.conf` — Sinkronisasi NTP hanya untuk subnet internal.
- `configs/unbound/minedge.conf` — Resolver rekursif dual-stack dengan DNSSEC, `qname-minimisation`, `chroot: ""`, dan `access-control` anti-*open resolver*.
- `configs/kea/kea-dhcp4.conf` & `kea-dhcp6.conf` — JSON **Kea 3.x** (`control-sockets` list, `id` subnet wajib, parameter DDNS di scope global).

## Langkah 5 — BNG, AAA & Billing (`Accel-PPP`, `FreeRADIUS`, Gigawords)

- `configs/accel-ppp/accel-ppp.conf` — Dual-stack `PPPoE`/`IPoE`, MTU `1492`, `/56` PD, 2 server RADIUS redundan, `acct-interim-interval=300` + `jitter=60`, `dae-server` terikat ke IP manajemen `10.250.0.1:3799`.
- `configs/freeradius/clients.conf` — Template NAS dengan mitigasi *BlastRADIUS* (`require_message_authenticator = yes`).
- `configs/freeradius/sql_gigawords_view.sql` — View SQL 64-bit anti-bug kuota >4 GB & kolom IPv6 PD.
- `adapters/rust/minedge-agent/src/billing.rs` — Kalkulator byte RFC 2869 Gigawords (`u128` anti-overflow) & builder CoA RFC 5176 aman (wajib `Acct-Session-Id`/`Framed-IP-Address`).
- `tests/test_steps_3_4_5.py` — Suite `unittest` konsistensi konfigurasi Langkah 4–5 & lintas file.

```bash
cargo run --manifest-path adapters/rust/minedge-agent/Cargo.toml -- audit-frr configs/frr/minedge-01.conf
python3 -m unittest tests/test_steps_3_4_5.py -v
```

## Langkah 6 — QoS Skala Besar (`LibreQoS`) & Audit Konflik

- `configs/libreqos/lqos.conf` & `ShapedDevices.csv.example` — Template **LibreQoS v1.5+** (16 kolom dengan `SQM Override`) untuk >500 pelanggan.
- `scripts/audit-qos.sh` — Auditor konflik *double shaping* (`LibreQoS` vs `CAKE` vs `[shaper]` `Accel-PPP`) dan bypass `flowtable`.

## Langkah 7 — VPN, Hotspot & High Availability

- `configs/wireguard/wg0.conf` & `configs/swanctl/minedge-ikev2.conf` — Template WireGuard kernel-space & **strongSwan `swanctl.conf`** AEAD (`aes256gcm16-prfsha384-x25519`).
- `configs/opennds/opennds.conf` — Captive portal RFC 8952 di `br-lan.300` terhubung ke `FreeRADIUS`.
- `configs/ha/keepalived.conf`, `conntrackd.conf` & `minedge-ha-notify.sh` — HA aktif-pasif VRRP + BFD + replikasi FTFW pada link fisik khusus `eth3`.

## Langkah 8 — Management Plane, RESTCONF RFC 8040 & Web Console

- `adapters/rust/minedge-agent/` — Engine **Rust** (`std`-only, Edition 2024, tanpa dependensi eksternal) untuk validator kontrak (`--json`/`--yaml`), auditor kebijakan FRR RFC 8212, kalkulator Gigawords/CoA RFC 2869/5176, renderer (`nftables`, `kea4`, `apply-cake.sh`, YANG JSON), *two-phase commit* & *auto-rollback* `commit-confirm` (`persist-id` & `cancel-commit`) dengan persistensi JSON atomik penuh (`0600` + `fchmod` + `sync_all` + `rename`), serta server **RESTCONF RFC 8040** (`minedge-agent serve`, `409 Conflict` saat *confirmed-commit* aktif, wajib *bearer token* pada bind non-loopback).
- `configs/systemd/minedge-agent.service` & `minedge-agent-rollback.{service,timer}` — Unit *hardened* dan watchdog `check-rollback` tiap 15 detik agar rollback bertahan lintas restart.
- `console.mjs` & `/console` di `preview.mjs` — Web Console ringan (audit kontrak repo, proxy opsional `/api/restconf/*` via `MINEDGE_RESTCONF_URL`, kalkulator Gigawords 64-bit, generator CoA RFC 5176).
- `scripts/test-restconf-live.sh` — Uji *end-to-end* server RESTCONF live (`401`, `409 Conflict`, `persist-id`, auto-rollback, confirm, audit log).
- `tests/test_steps_6_7_8.py` & `tests/test_services_e2e.py` — Suite `unittest` artefak QoS, VPN, HA, openNDS, dan keselarasan lintas subsistem.

```bash
./scripts/audit-qos.sh
./scripts/test-restconf-live.sh
python3 -m unittest tests/test_steps_6_7_8.py tests/test_services_e2e.py -v
```

## Langkah 9 — Telemetri Off-Box & Hardening `systemd`

- `configs/pmacct/pmacctd.conf` — Eksportir IPFIX v10 *off-box* (`pcap_filter: not port 4739`, tanpa DB lokal di flash).
- `configs/systemd/minedge-hardening.conf` — Drop-in hardening `systemd` (*least privilege*).
- `scripts/audit-hardening.sh` — Audit kepatuhan *off-box* dan hardening daemon.

## Langkah 10 — Packaging Immutable A/B (`mkosi` + `ukify` + `systemd-sysupdate`)

- `image-builder/mkosi.conf` — Build image Debian Trixie + paket kernel **Linux 7.3 LTS** (`PackageDirectories=packages-7.3-lts`) + UKI.
- `image-builder/mkosi.repart/` — Partisi `ESP`, slot root A *read-only* `erofs` (`minedge_root_0.1.0`), slot B standby (`_empty`), dan `/var` persisten.
- `image-builder/sysupdate.d/` — File `.transfer` terverifikasi (`Verify=yes`, `InstancesMax=2`, *boot assessment* `TriesLeft=3`).
- `image-builder/build-image.sh` — Helper build dengan dukungan `--dry-run`.
- `tests/test_steps_9_10.py` — Suite `unittest` (5 kasus uji).

```bash
./scripts/audit-hardening.sh
./image-builder/build-image.sh --dry-run
python3 -m unittest tests/test_steps_9_10.py -v
```

## Otomasi Audit, CI, Rilis & Runbook Host Lab

- `scripts/run-all-checks.sh` — Audit terpadu (`bash -n`, adapter **Rust** `minedge-agent` + `cargo test`, QoS/Hardening/`swanctl`, dry-run kernel/image/`.deb`, 24 test Python, dan validasi `nft`/`pyang --strict`/`yanglint`/`kea-dhcp4`/`kea-dhcp6`/`unbound-checkconf`/`keepalived`). Tambahkan `--strict` di CI/host build penuh.
- `.github/workflows/ci.yml` — Pipeline GitHub Actions (`validate` + `bgp-bfd-lab` Containerlab `pytest`) yang sudah mencakup `clippy -D warnings`, `yanglint` 3.x (valid + 2 negatif + hasil render), `test-restconf-live.sh`, build `.deb` (`minedge-agent_0.1.0_amd64.deb`), dan `node --check preview.mjs console.mjs`.
- `.github/workflows/release-artifacts.yml` — Pipeline rilis (`workflow_dispatch` / tag `v*`) dengan `actions/upload-artifact@v6` & `download-artifact@v8` untuk build `.deb` + `SHA256SUMS`, validasi layout `mkosi`/`sysupdate` A/B, dan publikasi GitHub Release.
- `packaging/deb/build-minedge-agent-deb.sh` — Builder paket `.deb` (`minedge-agent`, `minedge-agent.service`, `minedge-agent-rollback.{service,timer}`, `/etc/minedge/plan.yaml`).
- `image-builder/test-qemu-ab.sh` — Uji boot & *rollback* image immutable A/B di `QEMU/KVM` memakai OVMF 4M Debian Trixie dengan salinan `OVMF_VARS_4M.fd` per-VM.
- `RUNBOOK_LAB.md` — Panduan *end-to-end* di host build Debian Trixie.
- `adapters/rust/minedge-agent/src/transaction.rs` mendukung `state_path` untuk persistensi atomik JSON penuh (`0600`, `sync_all` + `rename`) berbasis **UTC epoch** agar *auto-rollback* `commit-confirm` bertahan lintas restart/reboot.

## Catatan Status Implementasi (Terakhir Diverifikasi: CI Run #17)

- **Sudah selesai & teruji di CI (`skipped=0`):** validator kontrak, auditor FRR RFC 8212, kalkulator Gigawords/CoA, renderer, engine `commit-confirm` (`persist-id`/`cancel-commit`), server RESTCONF RFC 8040 live test, watchdog `systemd`, Web Console `/console`, 40 test Rust, 24 test Python, `bgp-bfd-lab` (5/5 `pytest`), dan build `.deb` (334K).
- **Belum selesai (tahap integrasi host lab & produksi):**
  1. Hook *apply/reload/rollback* daemon hidup di `minedge-agent` (`nft -f`, Kea control socket, `accel-cmd`, `swanctl`, FRR `-M sysrepo` / `Sysrepo` + `Netopeer2`).
  2. TLS/mTLS, RBAC multi-pengguna, server gNMI (gRPC), DDNS Kea→Unbound aktif, dan CRUD operasional penuh pada Web Console.
  3. Uji nyata di VM/bare-metal: tag rilis `v0.1.0` (`release-artifacts.yml`), boot Kernel 7.3 LTS, uji beban/failover layanan Langkah 4–7, serta build & uji rollback image `mkosi` A/B di `QEMU/KVM`.
  4. Profil 2 (`FD.io VPP + DPDK`, Wi-Fi controller, OCP SAI) sengaja ditunda pasca-MVP.

```bash
./scripts/run-all-checks.sh
```

## Menjalankan Uji Lab (di mesin dengan Docker & Containerlab)

```bash
containerlab deploy -t topologies/lab-bgp-bfd.clab.yml
pytest tests/test_bgp_bfd.py
containerlab destroy -t topologies/lab-bgp-bfd.clab.yml --cleanup
```


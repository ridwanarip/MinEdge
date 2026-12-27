# RUNBOOK_LAB.md — Panduan Uji End-to-End Host Lab Debian Trixie (`minedge` Profil 1)

Panduan singkat untuk menjalankan seluruh verifikasi runtime yang tidak bisa dijalankan di container pratinjau.

## 1. Persiapan Host Build Debian Trixie

```bash
sudo apt-get update
sudo apt-get install -y \
  build-essential clang lld pahole flex bison bc dpkg-dev \
  nftables iproute2 tcpdump iperf3 \
  rustc cargo pyang unbound dns-root-data keepalived \
  kea-dhcp4-server kea-dhcp6-server \
  mkosi systemd-ukify systemd-repart qemu-system-x86 ovmf
```

> **Catatan versi ISC Kea:** Debian Trixie *main* menyediakan **Kea 2.6.3**, sedangkan konfigurasi `minedge` memakai sintaks **Kea 3.x** (`control-sockets` list). Pada Debian Trixie, pasang **Kea 3.0.3+** dari `trixie-backports` (`sudo apt-get install -t trixie-backports kea-dhcp4-server kea-dhcp6-server`) atau repositori resmi ISC Cloudsmith `kea-3-0`. Ubuntu 26.04 LTS (runner CI `ubuntu-latest`) sudah menyertakan **Kea 3.0.3** langsung.

Jalankan audit ketat:

```bash
./scripts/run-all-checks.sh --strict
```

## 2. Langkah 1 — Build & Verifikasi Kernel Linux 7.3 LTS

```bash
./kernel/build-kernel.sh --source-dir /usr/src/linux-7.3
sudo dpkg -i /usr/src/linux-image-7.3*-minedge_*.deb
sudo cp configs/sysctl/99-minedge-forwarding.conf /etc/sysctl.d/
sudo sysctl --system
sudo reboot
./scripts/verify-host.sh --iperf-server <IP_SERVER_IPERF>
```

## 3. Langkah 2 & 6 — Bridge VLAN, Firewall `nftables`, dan QoS

```bash
nft -c -f configs/nftables/minedge.nft
TRUNK_IF=eth2 sudo ./configs/network/10-minedge-bridge.sh
WAN=eth0 UP_RATE=950mbit DOWN_RATE=950mbit NAT_MODE=nat sudo ./scripts/apply-cake.sh
./scripts/audit-qos.sh --wan eth0
```

> Bila node menjalankan **LibreQoS** (`lqosd`), hapus blok `flowtable` di `minedge.nft`, jangan jalankan `apply-cake.sh`, dan biarkan modul `shaper` di `accel-ppp.conf` nonaktif.

## 4. Langkah 3 — Uji Otomatis `Containerlab` + BGP/BFD

```bash
containerlab deploy -t topologies/lab-bgp-bfd.clab.yml
pytest tests/test_bgp_bfd.py -v
containerlab destroy -t topologies/lab-bgp-bfd.clab.yml --cleanup
```

## 5. Langkah 4, 5 & 7 — Validasi Daemon Inti

```bash
kea-dhcp4 -t configs/kea/kea-dhcp4.conf
kea-dhcp6 -t configs/kea/kea-dhcp6.conf
unbound-checkconf configs/unbound/minedge.conf
keepalived -t -f configs/ha/keepalived.conf
sudo swanctl --load-conns --file configs/swanctl/minedge-ikev2.conf
```

> Pastikan seluruh placeholder `<REPLACE_WITH_...>` di `accel-ppp.conf`, `clients.conf`, `wg0.conf`, dan `minedge-ikev2.conf` diisi dari secret manager sebelum produksi.

## 6. Langkah 9 & 10 — Build Image Immutable A/B & Uji Rollback `QEMU/KVM`

```bash
mkdir -p image-builder/packages-7.3-lts
cp /usr/src/linux-image-7.3*-minedge_*.deb image-builder/packages-7.3-lts/
./image-builder/build-image.sh
./image-builder/test-qemu-ab.sh --image image-builder/out/minedge.raw
```

Uji *rollback*: dorong rilis uji yang sengaja dirusak ke server update (bertanda tangan GPG untuk `Verify=yes`), pastikan `systemd-sysupdate` menulis ke slot `_empty`, reboot, lalu verifikasi `systemd-boot` mengembalikan boot ke slot sebelumnya setelah `TriesLeft=3` habis.

## 7. Langkah 8 — Uji Live RESTCONF RFC 8040, Watchdog Rollback & Web Console

```bash
# Uji otomatis server RESTCONF (401, 409 Conflict, persist-id, auto-rollback, audit-log)
./scripts/test-restconf-live.sh

# Build & pasang paket .deb minedge-agent (termasuk rollback timer 15s)
./packaging/deb/build-minedge-agent-deb.sh --out-dir /tmp/minedge-deb
sudo dpkg -i /tmp/minedge-deb/minedge-agent_*.deb
sudo systemctl enable --now minedge-agent.service minedge-agent-rollback.timer

# Jalankan server RESTCONF lokal (loopback) + Web Console proxy
export MINEDGE_RESTCONF_TOKEN="<RANDOM_TOKEN>"
minedge-agent serve --bind 127.0.0.1:8080 --state /var/lib/minedge-agent/tx_state.json --token-env MINEDGE_RESTCONF_TOKEN &
MINEDGE_RESTCONF_URL=http://127.0.0.1:8080 node preview.mjs
# buka http://localhost:3000/console
```

> Catatan keamanan: bind non-loopback pada `minedge-agent serve` wajib memakai `--token-env`, dan produksi harus ditaruh di belakang reverse proxy HTTPS/mTLS dengan RBAC.


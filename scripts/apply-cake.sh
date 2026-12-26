#!/usr/bin/env bash
# minedge — Penerapan CAKE Anti-Bufferbloat (Profil 1: Cabang/Edge < 500 pelanggan)
# PERINGATAN: Jangan dijalankan bersamaan dengan LibreQoS atau accel-shaper pada node
# yang sama agar tidak terjadi double shaping.

set -euo pipefail

WAN="${WAN:-eth0}"
IFB="${IFB:-ifb0}"
UP_RATE="${UP_RATE:-950mbit}"
DOWN_RATE="${DOWN_RATE:-950mbit}"
# Gunakan "pppoe-ptm" untuk VDSL, atau "overhead 44" / "overhead 32" untuk PPPoE FTTH + VLAN.
OVERHEAD="${OVERHEAD:-pppoe-ptm}"
RTT="${RTT:-20ms}"
# Wajib "nat" bila WAN menjalankan NAT44/CGNAT agar triple-isolate adil per pelanggan.
NAT_MODE="${NAT_MODE:-nat}"

if systemctl is-active --quiet lqosd 2>/dev/null; then
  echo "ERROR: LibreQoS (lqosd) sedang aktif. Batalkan CAKE lokal untuk mencegah double shaping." >&2
  exit 1
fi

if command -v nft >/dev/null 2>&1; then
  if nft list flowtables 2>/dev/null | grep -qE "devices = \{[^}]*\b${WAN}\b"; then
    echo "ERROR: nftables flowtable masih terpasang pada ${WAN}. Nonaktifkan flowtable agar CAKE tidak terlewati." >&2
    exit 1
  fi
fi

if ! ip link show "${WAN}" >/dev/null 2>&1; then
  echo "ERROR: Interface WAN tidak ditemukan: ${WAN}" >&2
  exit 1
fi

# Egress shaping (upload) dengan isolasi per-host (memakai NAT_MODE=nat untuk CGNAT)
tc qdisc replace dev "${WAN}" root cake \
  bandwidth "${UP_RATE}" besteffort triple-isolate "${NAT_MODE}" \
  ${OVERHEAD} ack-filter wash rtt "${RTT}"

# Ingress shaping (download) via Intermediate Functional Block
if ! ip link show "${IFB}" >/dev/null 2>&1; then
  ip link add "${IFB}" type ifb
fi
ip link set "${IFB}" up

tc qdisc replace dev "${WAN}" handle ffff: ingress
tc filter replace dev "${WAN}" parent ffff: matchall \
  action mirred egress redirect dev "${IFB}"

tc qdisc replace dev "${IFB}" root cake \
  bandwidth "${DOWN_RATE}" besteffort triple-isolate "${NAT_MODE}" \
  ${OVERHEAD} wash ingress rtt "${RTT}"

echo "CAKE aktif pada ${WAN} (up=${UP_RATE}, down=${DOWN_RATE}, nat_mode=${NAT_MODE}, overhead=${OVERHEAD}, rtt=${RTT})."

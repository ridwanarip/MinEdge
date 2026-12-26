#!/usr/bin/env bash
# minedge — Setup Single VLAN-Aware Bridge (br-lan) & Subinterface (Langkah 2.1)
# Hindari membuat banyak bridge terpisah; gunakan satu bridge dengan vlan_filtering=1.
#
# Contoh:
#   TRUNK_IF=eth2 sudo ./configs/network/10-minedge-bridge.sh

set -euo pipefail

BRIDGE="${BRIDGE:-br-lan}"
TRUNK_IF="${TRUNK_IF:-eth2}"
MGMT_VLAN=10
BNG_VLAN=200
HOTSPOT_VLAN=300

if ! ip link show "${TRUNK_IF}" >/dev/null 2>&1; then
  echo "ERROR: Interface trunk tidak ditemukan: ${TRUNK_IF}" >&2
  exit 1
fi

if ! ip link show "${BRIDGE}" >/dev/null 2>&1; then
  ip link add name "${BRIDGE}" type bridge vlan_filtering 1 vlan_default_pvid 1
else
  ip link set dev "${BRIDGE}" type bridge vlan_filtering 1
fi

ip link set dev "${TRUNK_IF}" master "${BRIDGE}"
ip link set dev "${TRUNK_IF}" up
ip link set dev "${BRIDGE}" up

# Daftarkan VLAN trunk pada bridge & port fisik
for vid in "${MGMT_VLAN}" "${BNG_VLAN}" "${HOTSPOT_VLAN}"; do
  bridge vlan add vid "${vid}" dev "${TRUNK_IF}"
  bridge vlan add vid "${vid}" dev "${BRIDGE}" self
done

# Buat subinterface L3 terisolasi
create_svi() {
  local vid="$1"
  local cidr="$2"
  local dev="${BRIDGE}.${vid}"
  if ! ip link show "${dev}" >/dev/null 2>&1; then
    ip link add link "${BRIDGE}" name "${dev}" type vlan id "${vid}"
  fi
  ip addr replace "${cidr}" dev "${dev}"
  ip link set dev "${dev}" up
}

create_svi "${MGMT_VLAN}" "10.250.0.1/24"
create_svi "${HOTSPOT_VLAN}" "10.251.0.1/22"

# VLAN 200 (BNG PPPoE) dibiarkan tanpa IPv4 agar diikat oleh Accel-PPP
if ! ip link show "${BRIDGE}.${BNG_VLAN}" >/dev/null 2>&1; then
  ip link add link "${BRIDGE}" name "${BRIDGE}.${BNG_VLAN}" type vlan id "${BNG_VLAN}"
fi
ip link set dev "${BRIDGE}.${BNG_VLAN}" up

echo "Bridge VLAN-aware ${BRIDGE} aktif (VLAN ${MGMT_VLAN}, ${BNG_VLAN}, ${HOTSPOT_VLAN})."

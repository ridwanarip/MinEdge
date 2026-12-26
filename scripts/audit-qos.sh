#!/usr/bin/env bash
# minedge — Audit Anti-Double Shaping & Jalur Paket QoS (Langkah 6.2)
# Mendeteksi konflik antara LibreQoS, CAKE lokal, nftables flowtable, dan Accel-PPP shaper.
#
# Penggunaan:
#   ./scripts/audit-qos.sh
#   ./scripts/audit-qos.sh --wan eth0 --accel-conf configs/accel-ppp/accel-ppp.conf

set -euo pipefail

WAN="${WAN:-eth0}"
ACCEL_CONF="configs/accel-ppp/accel-ppp.conf"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --wan) WAN="${2:-}"; shift 2 ;;
    --accel-conf) ACCEL_CONF="${2:-}"; shift 2 ;;
    *) echo "Argumen tidak dikenal: $1" >&2; exit 1 ;;
  esac
done

LQOS_ACTIVE=0
CAKE_ACTIVE=0
FLOWTABLE_ACTIVE=0
ACCEL_SHAPER_ON=0
CONFLICTS=0

if systemctl is-active --quiet lqosd 2>/dev/null; then
  LQOS_ACTIVE=1
fi

if command -v tc >/dev/null 2>&1; then
  if tc qdisc show dev "${WAN}" 2>/dev/null | grep -q "qdisc cake"; then
    CAKE_ACTIVE=1
  fi
fi

if command -v nft >/dev/null 2>&1; then
  if nft list flowtables 2>/dev/null | grep -qE "devices = \{[^}]*\b${WAN}\b"; then
    FLOWTABLE_ACTIVE=1
  fi
fi

if [[ -f "${ACCEL_CONF}" ]] && grep -qE '^\s*shaper\s*$' "${ACCEL_CONF}"; then
  ACCEL_SHAPER_ON=1
fi

echo "Status QoS (${WAN}): lqosd=${LQOS_ACTIVE} cake=${CAKE_ACTIVE} flowtable=${FLOWTABLE_ACTIVE} accel_shaper=${ACCEL_SHAPER_ON}"

SHAPER_COUNT=$((LQOS_ACTIVE + CAKE_ACTIVE + ACCEL_SHAPER_ON))
if [[ "${SHAPER_COUNT}" -gt 1 ]]; then
  echo "[FAIL] Double shaping terdeteksi: pilih SATU pemilik shaping (LibreQoS, CAKE, atau Accel-PPP shaper)." >&2
  CONFLICTS=1
fi

if [[ "${FLOWTABLE_ACTIVE}" -eq 1 && "${SHAPER_COUNT}" -ge 1 ]]; then
  echo "[FAIL] nftables flowtable aktif bersamaan dengan QoS pada ${WAN} — shaping akan terlewati." >&2
  CONFLICTS=1
fi

if [[ "${CONFLICTS}" -ne 0 ]]; then
  exit 1
fi
echo "[OK]   Tidak ada konflik double shaping atau bypass flowtable."

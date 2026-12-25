#!/usr/bin/env bash
# MinEdge OS — Post-Boot Healthcheck & Slot Blessing
# Memverifikasi layanan inti sebelum menandai slot OS A/B sebagai "good".
set -euo pipefail

REQUIRED_UNITS=(
  "systemd-networkd.service"
  "nftables.service"
)

ENABLED_REQUIRED_UNITS=(
  "frr.service"
  "unbound.service"
  "sysrepo-plugind.service"
  "netopeer2-server.service"
)

log() {
  echo "[minedge-healthcheck] $*"
}

fail() {
  echo "[minedge-healthcheck] GAGAL: $*" >&2
  exit 1
}

log "Memulai verifikasi kesehatan slot aktif..."

# 1. Pastikan seluruh layanan inti wajib selalu aktif
for unit in "${REQUIRED_UNITS[@]}"; do
  if ! systemctl is-active --quiet "$unit"; then
    fail "unit wajib tidak aktif: $unit"
  fi
  log "OK: $unit aktif"
done

# 2. Layanan yang diaktifkan (enabled) wajib berjalan; unit yang sengaja nonaktif tidak memicu rollback palsu
for unit in "${ENABLED_REQUIRED_UNITS[@]}"; do
  if systemctl list-unit-files --no-legend "$unit" >/dev/null 2>&1; then
    if systemctl is-enabled --quiet "$unit" 2>/dev/null; then
      if ! systemctl is-active --quiet "$unit"; then
        fail "unit enabled gagal aktif: $unit"
      fi
      log "OK: $unit aktif"
    else
      log "SKIP: $unit tidak enabled"
    fi
  fi
done

# 3. Verifikasi tabel firewall dasar MinEdge termuat
if ! command -v nft >/dev/null 2>&1; then
  fail "binary nft tidak ditemukan"
fi
if ! nft list table inet minedge >/dev/null 2>&1; then
  fail "tabel nftables 'inet minedge' belum termuat"
fi
log "OK: tabel nftables 'inet minedge' aktif"

# 4. Pastikan setidaknya ada satu link jaringan non-loopback yang terdeteksi
if ! ip -br link show | awk '$1 != "lo" { found=1 } END { exit !found }'; then
  fail "tidak ada antarmuka jaringan fisik/virtual non-loopback"
fi
log "OK: antarmuka jaringan terdeteksi"

# 5. Tandai slot boot saat ini sebagai sehat (commit slot A/B) bila boot-counting aktif
if command -v systemd-bless-boot >/dev/null 2>&1; then
  boot_status="$(systemd-bless-boot status 2>/dev/null || true)"
  case "$boot_status" in
    indeterminate|good|bad)
      systemd-bless-boot good
      log "Slot OS aktif ditandai 'good' melalui systemd-bless-boot."
      ;;
    *)
      log "SKIP: boot-counting tidak aktif (status='${boot_status:-none}'); tidak memanggil systemd-bless-boot good."
      ;;
  esac
else
  log "SKIP: systemd-bless-boot tidak tersedia."
fi

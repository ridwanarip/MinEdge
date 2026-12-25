#!/usr/bin/env bash
# MinEdge OS — Secure Factory Reset (NISTIR 8425A / ETSI EN 303 645)
# Menghancurkan kunci enkripsi LUKS2/TPM2 serta memformat ulang STATE & LOG_CRASH
# tanpa menyentuh slot OS immutable (ROOT_A/B, VERITY_A/B, ESP).
set -euo pipefail

STATE_LABEL="STATE"
LOG_LABEL="LOG_CRASH"
CONFIRM_FLAG="${1:-}"

usage() {
  cat <<'EOF'
Penggunaan: minedge-factory-reset.sh --confirm-destroy-data

PERINGATAN: Perintah ini menghapus permanen seluruh konfigurasi sysrepo,
sertifikat, kunci VPN, kredensial pengguna, dan log lokal.
EOF
}

if [[ "$CONFIRM_FLAG" != "--confirm-destroy-data" ]]; then
  usage
  exit 2
fi

if [[ "${EUID}" -ne 0 ]]; then
  echo "Harus dijalankan sebagai root." >&2
  exit 1
fi

STATE_DEV="$(blkid -t PARTLABEL="${STATE_LABEL}" -o device 2>/dev/null || blkid -L "${STATE_LABEL}" 2>/dev/null || true)"
LOG_DEV="$(blkid -t PARTLABEL="${LOG_LABEL}" -o device 2>/dev/null || blkid -L "${LOG_LABEL}" 2>/dev/null || true)"

if [[ -z "${STATE_DEV}" ]]; then
  echo "Partisi berlabel ${STATE_LABEL} tidak ditemukan." >&2
  exit 1
fi

echo "[minedge-reset] Menghentikan layanan yang menggunakan partisi STATE..."
systemctl stop sysrepo-plugind.service netopeer2-server.service frr.service unbound.service rsyslog.service chrony.service 2>/dev/null || true

# 1. Lepas mount bila aktif
umount /var/lib/minedge /etc/minedge 2>/dev/null || true

# 2. Hapus header/keyslot LUKS2 (crypto-shredding) agar data lama tidak bisa dipulihkan
if cryptsetup isLuks "${STATE_DEV}" 2>/dev/null; then
  echo "[minedge-reset] Menghapus seluruh keyslot LUKS2 pada ${STATE_DEV}..."
  cryptsetup erase --batch-mode "${STATE_DEV}"
fi

# 3. Hapus binding TPM2 bila tersedia
if command -v tpm2_clear >/dev/null 2>&1; then
  echo "[minedge-reset] Membersihkan objek TPM2 yang terikat..."
  tpm2_clear || echo "[minedge-reset] Peringatan: tpm2_clear tidak dapat dijalankan otomatis." >&2
fi

# 4. Bersihkan tanda tangan filesystem STATE & LOG_CRASH (akan diformat ulang XFS saat boot)
wipefs --all "${STATE_DEV}"
if [[ -n "${LOG_DEV}" ]]; then
  umount /var/log 2>/dev/null || true
  echo "[minedge-reset] Membersihkan partisi ${LOG_LABEL} (${LOG_DEV})..."
  wipefs --all "${LOG_DEV}"
fi

echo "[minedge-reset] Factory reset selesai. Silakan reboot perangkat untuk onboarding ulang."

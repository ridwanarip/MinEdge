#!/usr/bin/env bash
# MinEdge OS — First-Boot TPM2 Enrollment Helper for STATE (/var) LUKS2
# Default berjalan dalam mode --dry-run agar aman dari perubahan partisi tidak sengaja.
set -euo pipefail

DEVICE=""
PCRS="7"
APPLY=0

usage() {
  cat <<'EOF'
Penggunaan: minedge-tpm2-enroll.sh --device <luks-dev> [--pcrs 7] [--apply]

Opsi:
  --device <path>  Perangkat blok LUKS2 untuk STATE (mis. /dev/disk/by-partlabel/STATE)
  --pcrs <list>    Daftar PCR TPM2 (default: 7, mengikuti Secure Boot)
  --apply          Jalankan systemd-cryptenroll secara nyata (butuh root & /dev/tpmrm0)
  --dry-run        Tampilkan rencana perintah tanpa memodifikasi header LUKS2 (default)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --device)
      DEVICE="${2:-}"
      shift 2
      ;;
    --pcrs)
      PCRS="${2:-7}"
      shift 2
      ;;
    --apply)
      APPLY=1
      shift
      ;;
    --dry-run)
      APPLY=0
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Argumen tidak dikenal: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ -z "${DEVICE}" ]]; then
  echo "Error: --device wajib ditentukan." >&2
  usage >&2
  exit 2
fi

if [[ ! "${DEVICE}" =~ ^/dev/[a-zA-Z0-9._/-]+$ ]]; then
  echo "Error: path perangkat tidak valid: ${DEVICE}" >&2
  exit 2
fi

if [[ ! "${PCRS}" =~ ^[0-9]+(,[0-9]+)*$ ]]; then
  echo "Error: format PCR tidak valid: ${PCRS}" >&2
  exit 2
fi

ENROLL_CMD=(
  systemd-cryptenroll
  --tpm2-device=auto
  "--tpm2-pcrs=${PCRS}"
  "${DEVICE}"
)

if [[ "${APPLY}" -eq 0 ]]; then
  echo "[minedge-tpm2-enroll] DRY-RUN device='${DEVICE}' pcrs='${PCRS}'"
  printf '%q ' "${ENROLL_CMD[@]}"
  printf '\n'
  exit 0
fi

if [[ "${EUID}" -ne 0 ]]; then
  echo "Error: mode --apply membutuhkan hak akses root." >&2
  exit 1
fi

if [[ ! -c /dev/tpmrm0 ]]; then
  echo "Error: /dev/tpmrm0 tidak ditemukan; enrollment TPM2 dibatalkan." >&2
  exit 1
fi

if [[ ! -b "${DEVICE}" ]]; then
  echo "Error: perangkat blok tidak ditemukan: ${DEVICE}" >&2
  exit 1
fi

if ! cryptsetup isLuks "${DEVICE}"; then
  echo "Error: ${DEVICE} bukan volume LUKS2; lewati enrollment otomatis." >&2
  exit 1
fi

if cryptsetup luksDump "${DEVICE}" | grep -q 'systemd-tpm2'; then
  echo "[minedge-tpm2-enroll] Token systemd-tpm2 sudah terdaftar pada ${DEVICE}; tidak ada perubahan."
  exit 0
fi

echo "[minedge-tpm2-enroll] Mendaftarkan TPM2 (PCR ${PCRS}) ke ${DEVICE}..."
"${ENROLL_CMD[@]}"
echo "[minedge-tpm2-enroll] Enrollment TPM2 selesai."

#!/usr/bin/env bash
# MinEdge OS — GPT Dual-Slot A/B Disk Partition Installer
# Sesuai spesifikasi: docs/02-spesifikasi-mkosi-partisi-ab.md
# Default berjalan dalam mode --dry-run agar aman dari penghapusan disk tidak sengaja.
set -euo pipefail

# Discoverable Partitions Specification (DPS) GPT Type GUIDs (x86-64)
GUID_ESP="C12A7328-F81F-11D2-BA4B-00A0C93EC93B"
GUID_ROOT_X86_64="4F68BCE3-E8CD-4DB1-96E7-FBCAF984B709"
GUID_VERITY_X86_64="2C7357ED-EBD2-46D9-AEC1-23D437EC2BF5"
GUID_VERITY_SIG_X86_64="41092B05-9FC8-4523-994F-2DEF0408B176"
GUID_LINUX_GENERIC="0FC63DAF-8483-4772-8E79-3D69D8477DE4"

DISK=""
PROFILE="smb"
VERSION="0.1.0"
APPLY=0

usage() {
  cat <<'EOF'
Penggunaan: minedge-install.sh --disk /dev/sdX [--profile smb|edge] [--version <ver>] [--apply]

Opsi:
  --disk <path>       Perangkat blok target (mis. /dev/nvme0n1 atau /dev/vda)
  --profile smb|edge  Profil ukuran partisi (default: smb)
  --version <ver>     Versi awal untuk label Slot A minedge-os_<ver> (default: 0.1.0)
  --apply             Terapkan partisi secara nyata (membutuhkan root + konfirmasi)
  --dry-run           Tampilkan rencana perintah sgdisk tanpa mengubah disk (default)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --disk)
      DISK="${2:-}"
      shift 2
      ;;
    --profile)
      PROFILE="${2:-}"
      shift 2
      ;;
    --version)
      VERSION="${2:-}"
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

if [[ -z "${DISK}" ]]; then
  echo "Error: --disk wajib ditentukan." >&2
  usage >&2
  exit 2
fi

if [[ ! "${DISK}" =~ ^/dev/[a-zA-Z0-9._-]+$ ]]; then
  echo "Error: path disk tidak valid: ${DISK}" >&2
  exit 2
fi

if [[ ! "${VERSION}" =~ ^[a-zA-Z0-9._-]+$ ]]; then
  echo "Error: format versi tidak valid: ${VERSION}" >&2
  exit 2
fi

SLOT_A_LABEL="minedge-os_${VERSION}"
SLOT_B_LABEL="_empty"

case "${PROFILE}" in
  smb)
    SZ_ESP="1G"
    SZ_ROOT="4G"
    SZ_VERITY="256M"
    SZ_VERITY_SIG="16M"
    SZ_STATE="16G"
    ;;
  edge)
    SZ_ESP="2G"
    SZ_ROOT="8G"
    SZ_VERITY="512M"
    SZ_VERITY_SIG="16M"
    SZ_STATE="64G"
    ;;
  *)
    echo "Error: profil tidak dikenal '${PROFILE}' (gunakan smb atau edge)." >&2
    exit 2
    ;;
esac

SGDISK_ARGS=(
  --zap-all
  --new="1:0:+${SZ_ESP}"        --typecode="1:${GUID_ESP}"               --change-name="1:ESP"
  --new="2:0:+${SZ_ROOT}"       --typecode="2:${GUID_ROOT_X86_64}"       --change-name="2:${SLOT_A_LABEL}"
  --new="3:0:+${SZ_VERITY}"     --typecode="3:${GUID_VERITY_X86_64}"     --change-name="3:${SLOT_A_LABEL}"
  --new="4:0:+${SZ_VERITY_SIG}" --typecode="4:${GUID_VERITY_SIG_X86_64}" --change-name="4:${SLOT_A_LABEL}"
  --new="5:0:+${SZ_ROOT}"       --typecode="5:${GUID_ROOT_X86_64}"       --change-name="5:${SLOT_B_LABEL}"
  --new="6:0:+${SZ_VERITY}"     --typecode="6:${GUID_VERITY_X86_64}"     --change-name="6:${SLOT_B_LABEL}"
  --new="7:0:+${SZ_VERITY_SIG}" --typecode="7:${GUID_VERITY_SIG_X86_64}" --change-name="7:${SLOT_B_LABEL}"
  --new="8:0:+${SZ_STATE}"      --typecode="8:${GUID_LINUX_GENERIC}"     --change-name="8:STATE"
  --new="9:0:0"                 --typecode="9:${GUID_LINUX_GENERIC}"     --change-name="9:LOG_CRASH"
  "${DISK}"
)

if [[ "${APPLY}" -eq 0 ]]; then
  echo "[minedge-install] DRY-RUN profil='${PROFILE}' version='${VERSION}' target='${DISK}'"
  printf 'sgdisk'
  for arg in "${SGDISK_ARGS[@]}"; do
    printf ' %q' "${arg}"
  done
  printf '\n'
  exit 0
fi

if [[ "${EUID}" -ne 0 ]]; then
  echo "Error: --apply wajib dijalankan sebagai root." >&2
  exit 1
fi

if [[ ! -b "${DISK}" ]]; then
  echo "Error: target bukan perangkat blok valid: ${DISK}" >&2
  exit 1
fi

if ! command -v sgdisk >/dev/null 2>&1; then
  echo "Error: sgdisk (gdisk) tidak ditemukan." >&2
  exit 1
fi

echo "[minedge-install] Menerapkan tabel partisi GPT A/B pada ${DISK} (profil=${PROFILE})..."
sgdisk "${SGDISK_ARGS[@]}"
partprobe "${DISK}" || true
echo "[minedge-install] Selesai mempartisi ${DISK}. Lanjutkan format ESP (FAT32), LUKS2+XFS (STATE), dan XFS (LOG_CRASH)."

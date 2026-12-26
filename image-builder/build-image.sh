#!/usr/bin/env bash
# minedge — Helper Build Image Immutable A/B (mkosi + ukify + Linux 7.3 LTS, Langkah 10)
# Contoh:
#   ./image-builder/build-image.sh --dry-run
#   ./image-builder/build-image.sh --deb-dir /var/cache/minedge-kernel-7.3

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEB_DIR="${SCRIPT_DIR}/packages-7.3-lts"
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --deb-dir) DEB_DIR="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) echo "Penggunaan: $0 [--deb-dir <dir>] [--dry-run]"; exit 0 ;;
    *) echo "Argumen tidak dikenal: $1" >&2; exit 1 ;;
  esac
done

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[DRY-RUN] mkosi_conf=${SCRIPT_DIR}/mkosi.conf"
  echo "[DRY-RUN] repart_dir=${SCRIPT_DIR}/mkosi.repart"
  echo "[DRY-RUN] sysupdate_dir=${SCRIPT_DIR}/sysupdate.d"
  echo "[DRY-RUN] kernel_deb_dir=${DEB_DIR} (wajib berisi paket Linux 7.3 LTS .deb)"
  exit 0
fi

for bin in mkosi ukify systemd-repart; do
  if ! command -v "${bin}" >/dev/null 2>&1; then
    echo "ERROR: Tool belum terpasang: ${bin}" >&2
    exit 1
  fi
done

if [[ ! -d "${DEB_DIR}" ]] || ! ls "${DEB_DIR}"/linux-image-7.3*.deb >/dev/null 2>&1; then
  echo "ERROR: Paket .deb kernel Linux 7.3 LTS tidak ditemukan di ${DEB_DIR}" >&2
  exit 1
fi

mkosi --directory="${SCRIPT_DIR}" build

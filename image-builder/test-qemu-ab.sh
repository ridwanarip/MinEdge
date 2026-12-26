#!/usr/bin/env bash
# minedge — Uji Boot & Rollback Image Immutable A/B di QEMU/KVM (Debian Trixie, Langkah 10.4)
# Menggunakan salinan per-VM dari OVMF_VARS_4M.fd agar template sistem tidak termodifikasi.
#
# Contoh:
#   ./image-builder/test-qemu-ab.sh --image image-builder/out/minedge.raw --dry-run
#   ./image-builder/test-qemu-ab.sh --image image-builder/out/minedge.raw --secure-boot

set -euo pipefail

IMAGE=""
VARS_COPY="/tmp/minedge-OVMF_VARS_4M.fd"
OVMF_CODE="/usr/share/OVMF/OVMF_CODE_4M.fd"
OVMF_VARS="/usr/share/OVMF/OVMF_VARS_4M.fd"
MEM="${MEM:-4G}"
CPUS="${CPUS:-4}"
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --image) IMAGE="${2:-}"; shift 2 ;;
    --vars-copy) VARS_COPY="${2:-}"; shift 2 ;;
    --secure-boot)
      OVMF_CODE="/usr/share/OVMF/OVMF_CODE_4M.ms.fd"
      OVMF_VARS="/usr/share/OVMF/OVMF_VARS_4M.ms.fd"
      shift
      ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) echo "Penggunaan: $0 --image <minedge.raw> [--vars-copy <file>] [--secure-boot] [--dry-run]"; exit 0 ;;
    *) echo "Argumen tidak dikenal: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "${IMAGE}" ]]; then
  echo "ERROR: --image wajib diisi." >&2
  exit 1
fi

ACCEL_FLAGS=()
if [[ -e /dev/kvm && -w /dev/kvm ]]; then
  ACCEL_FLAGS+=(-enable-kvm -cpu host)
else
  ACCEL_FLAGS+=(-cpu qemu64)
fi

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[DRY-RUN] image=${IMAGE}"
  echo "[DRY-RUN] ovmf_code=${OVMF_CODE}"
  echo "[DRY-RUN] ovmf_vars_template=${OVMF_VARS} -> copy=${VARS_COPY}"
  echo "[DRY-RUN] accel=${ACCEL_FLAGS[*]} mem=${MEM} cpus=${CPUS}"
  exit 0
fi

for bin in qemu-system-x86_64; do
  if ! command -v "${bin}" >/dev/null 2>&1; then
    echo "ERROR: Tool belum terpasang: ${bin}" >&2
    exit 1
  fi
done

for f in "${IMAGE}" "${OVMF_CODE}" "${OVMF_VARS}"; do
  if [[ ! -f "${f}" ]]; then
    echo "ERROR: File tidak ditemukan: ${f}" >&2
    exit 1
  fi
done

if [[ ! -f "${VARS_COPY}" ]]; then
  cp "${OVMF_VARS}" "${VARS_COPY}"
  chmod 644 "${VARS_COPY}"
fi

exec qemu-system-x86_64 \
  -machine q35 \
  -m "${MEM}" \
  -smp "${CPUS}" \
  "${ACCEL_FLAGS[@]}" \
  -nographic \
  -drive "if=pflash,format=raw,readonly=on,file=${OVMF_CODE}" \
  -drive "if=pflash,format=raw,file=${VARS_COPY}" \
  -drive "if=virtio,format=raw,file=${IMAGE}" \
  -netdev user,id=mgmt0,hostfwd=tcp:127.0.0.1:2222-:22 \
  -device virtio-net-pci,netdev=mgmt0

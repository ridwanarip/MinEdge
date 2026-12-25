#!/usr/bin/env bash
# MinEdge OS — QEMU/KVM Boot & A/B Auto-Rollback Smoke Test Harness
# Default berjalan dalam mode --dry-run agar aman di lingkungan tanpa KVM/OVMF.
set -euo pipefail

IMAGE=""
DISK_VARS=""
CPU_MODEL="host"
OVMF_CODE="/usr/share/OVMF/OVMF_CODE_4M.secboot.fd"
OVMF_VARS="/usr/share/OVMF/OVMF_VARS_4M.ms.fd"
MEMORY_MB=4096
CPUS=4
RUN=0

usage() {
  cat <<'EOF'
Penggunaan: qemu-ab-smoke.sh --image <minedge-os.raw> [--mem 4096] [--cpus 4] [--ovmf-code <fd>] [--ovmf-vars <fd>] [--run]

Opsi:
  --image <path>      Path image disk hasil build mkosi (UEFI GPT A/B)
  --mem <MB>          Alokasi RAM VM (default: 4096)
  --cpus <N>          Jumlah vCPU VM (default: 4)
  --ovmf-code <path>  Path firmware OVMF_CODE (default: secboot 4M)
  --ovmf-vars <path>  Path template OVMF_VARS (akan disalin ke file sementara saat --run)
  --run               Jalankan VM QEMU (default: --dry-run)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --image)
      IMAGE="${2:-}"
      shift 2
      ;;
    --mem)
      MEMORY_MB="${2:-4096}"
      shift 2
      ;;
    --cpus)
      CPUS="${2:-4}"
      shift 2
      ;;
    --ovmf-code)
      OVMF_CODE="${2:-}"
      shift 2
      ;;
    --ovmf-vars)
      OVMF_VARS="${2:-}"
      shift 2
      ;;
    --run)
      RUN=1
      shift
      ;;
    --dry-run)
      RUN=0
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

if [[ -z "${IMAGE}" ]]; then
  echo "Error: --image wajib ditentukan." >&2
  usage >&2
  exit 2
fi

if [[ "${RUN}" -eq 1 && ( ! -r /dev/kvm || ! -w /dev/kvm ) ]]; then
  CPU_MODEL="qemu64"
fi

if [[ "${RUN}" -eq 1 ]]; then
  if [[ ! -f "${OVMF_CODE}" && -f /usr/share/OVMF/OVMF_CODE_4M.fd ]]; then
    OVMF_CODE="/usr/share/OVMF/OVMF_CODE_4M.fd"
  fi
  if [[ ! -f "${OVMF_VARS}" && -f /usr/share/OVMF/OVMF_VARS_4M.fd ]]; then
    OVMF_VARS="/usr/share/OVMF/OVMF_VARS_4M.fd"
  fi
  if [[ ! -f "${OVMF_CODE}" || ! -f "${OVMF_VARS}" ]]; then
    echo "Error: firmware OVMF tidak ditemukan (${OVMF_CODE}, ${OVMF_VARS})." >&2
    exit 1
  fi
  DISK_VARS="$(mktemp /tmp/minedge-ovmf-vars.XXXXXX.fd)"
  cp "${OVMF_VARS}" "${DISK_VARS}"
  cleanup_ovmf_vars() {
    rm -f "${DISK_VARS}"
  }
  trap cleanup_ovmf_vars EXIT
else
  DISK_VARS="${OVMF_VARS}"
fi

QEMU_ARGS=(
  -machine "q35,smm=on,accel=kvm:tcg"
  -cpu "${CPU_MODEL}"
  -smp "${CPUS}"
  -m "${MEMORY_MB}"
  -nographic
  -serial mon:stdio
  -drive "if=pflash,format=raw,readonly=on,file=${OVMF_CODE}"
  -drive "if=pflash,format=raw,file=${DISK_VARS}"
  -drive "file=${IMAGE},format=raw,if=virtio"
  -device "virtio-net-pci,netdev=wan0"
  -netdev "user,id=wan0"
  -device "virtio-net-pci,netdev=lan0"
  -netdev "user,id=lan0"
  -watchdog-action reset
)

if [[ "${RUN}" -eq 0 ]]; then
  echo "[qemu-ab-smoke] DRY-RUN image='${IMAGE}' mem=${MEMORY_MB}M cpus=${CPUS}"
  printf 'qemu-system-x86_64'
  for arg in "${QEMU_ARGS[@]}"; do
    printf ' %q' "${arg}"
  done
  printf '\n'
  exit 0
fi

if ! command -v qemu-system-x86_64 >/dev/null 2>&1; then
  echo "Error: qemu-system-x86_64 tidak ditemukan." >&2
  exit 1
fi

qemu-system-x86_64 "${QEMU_ARGS[@]}"

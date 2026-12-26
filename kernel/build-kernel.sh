#!/usr/bin/env bash
# minedge — Skrip Build Kernel Linux 7.3 LTS (.deb) + Dukungan BTF/eBPF CO-RE
# Contoh penggunaan:
#   ./kernel/build-kernel.sh --source-dir /usr/src/linux-7.3
#   ./kernel/build-kernel.sh --source-dir /usr/src/linux-7.3 --dry-run

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FRAGMENT="${SCRIPT_DIR}/router_defconfig"
SOURCE_DIR=""
DRY_RUN=0
JOBS="$(nproc 2>/dev/null || echo 4)"
LOCALVERSION="-minedge"
USE_LLVM="${USE_LLVM:-1}"
MAKE_FLAGS=()
if [[ "${USE_LLVM}" -eq 1 ]]; then
  MAKE_FLAGS+=(LLVM=1)
fi

usage() {
  cat <<EOF
Penggunaan: $0 --source-dir <path-kernel-7.3> [--fragment <file>] [--jobs <N>] [--dry-run]
Env: USE_LLVM=1 (default: pakai clang/lld) atau USE_LLVM=0 (gcc)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --source-dir) SOURCE_DIR="${2:-}"; shift 2 ;;
    --fragment) FRAGMENT="${2:-}"; shift 2 ;;
    --jobs) JOBS="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Argumen tidak dikenal: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ -z "${SOURCE_DIR}" ]]; then
  echo "ERROR: --source-dir wajib diisi (arahkan ke source tree Linux 7.3 LTS)." >&2
  exit 1
fi

if [[ ! -f "${FRAGMENT}" ]]; then
  echo "ERROR: Fragmen Kconfig tidak ditemukan: ${FRAGMENT}" >&2
  exit 1
fi

check_deps() {
  local missing=()
  local deps=(make pahole flex bison bc dpkg-buildpackage)
  if [[ "${USE_LLVM}" -eq 1 ]]; then
    deps+=(clang lld)
  else
    deps+=(gcc)
  fi
  for bin in "${deps[@]}"; do
    if ! command -v "${bin}" >/dev/null 2>&1; then
      missing+=("${bin}")
    fi
  done
  if [[ ${#missing[@]} -gt 0 ]]; then
    echo "ERROR: Dependensi build belum terpasang: ${missing[*]}" >&2
    exit 1
  fi
}

check_kernel_version() {
  local ver
  ver="$(make -s -C "${SOURCE_DIR}" kernelversion)"
  if [[ ! "${ver}" =~ ^7\.3(\.|-|$) ]]; then
    echo "ERROR: Target kernel minedge dikunci ke Linux 7.3 LTS, ditemukan: ${ver}" >&2
    exit 1
  fi
  echo "Kernel terverifikasi: Linux ${ver}"
}

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[DRY-RUN] source_dir=${SOURCE_DIR}"
  echo "[DRY-RUN] fragment=${FRAGMENT}"
  echo "[DRY-RUN] localversion=${LOCALVERSION}"
  echo "[DRY-RUN] llvm=${USE_LLVM}"
  echo "[DRY-RUN] jobs=${JOBS}"
  echo "[DRY-RUN] Langkah: defconfig -> merge_config.sh -> olddefconfig -> bindeb-pkg"
  exit 0
fi

check_deps
if [[ ! -f "${SOURCE_DIR}/Makefile" ]]; then
  echo "ERROR: Bukan source tree kernel valid: ${SOURCE_DIR}" >&2
  exit 1
fi
check_kernel_version

if [[ ! -f "${SOURCE_DIR}/.config" ]]; then
  make -C "${SOURCE_DIR}" "${MAKE_FLAGS[@]}" defconfig
fi

"${SOURCE_DIR}/scripts/kconfig/merge_config.sh" -m -O "${SOURCE_DIR}" "${SOURCE_DIR}/.config" "${FRAGMENT}"
make -C "${SOURCE_DIR}" "${MAKE_FLAGS[@]}" olddefconfig
make -C "${SOURCE_DIR}" "${MAKE_FLAGS[@]}" -j"${JOBS}" LOCALVERSION="${LOCALVERSION}" bindeb-pkg

echo "Selesai. Paket .deb kernel Linux 7.3 LTS tersedia di direktori induk ${SOURCE_DIR}."

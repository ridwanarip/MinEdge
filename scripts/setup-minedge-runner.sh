#!/usr/bin/env bash
# MinEdge OS — Self-Hosted Runner Preflight & Bootstrap (`minedge-builder`)
# Memeriksa prasyarat hardware/paket/kunci pada host builder Linux 7.3 LTS dan
# (opsional) mendaftarkan GitHub Actions self-hosted runner tanpa menyimpan secret.
set -euo pipefail

MODE="check"
RUNNER_DIR="${RUNNER_DIR:-/opt/actions-runner}"
RUNNER_NAME="${RUNNER_NAME:-$(hostname -s)-minedge-builder}"
RUNNER_LABELS="self-hosted,linux,x64,minedge-builder"
GITHUB_REPO_URL="${GITHUB_REPO_URL:-}"
RUNNER_TOKEN="${RUNNER_TOKEN:-}"
RUNNER_VERSION="${RUNNER_VERSION:-2.323.0}"
DRY_RUN=0

usage() {
  cat <<'EOF'
Penggunaan: setup-minedge-runner.sh [--check | --install-runner] [--dry-run]

Opsi:
  --check            Verifikasi kernel, KVM, RAM, disk, paket build, dan path kunci (default)
  --install-runner   Unduh & daftarkan GitHub Actions runner dengan label minedge-builder
                     (wajib env: GITHUB_REPO_URL, RUNNER_TOKEN)
  --dry-run          Tampilkan perintah tanpa mengunduh atau menjalankan registrasi
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --check)
      MODE="check"
      shift
      ;;
    --install-runner)
      MODE="install"
      shift
      ;;
    --dry-run)
      DRY_RUN=1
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

REQUIRED_BINS=(
  mkosi
  systemd-repart
  ukify
  mkfs.erofs
  cryptsetup
  sgdisk
  clang
  llc
  bpftool
  qemu-system-x86_64
  swtpm
  sysrepocfg
  sysrepoctl
)

run_preflight() {
  local errors=0
  local warnings=0

  echo "[minedge-runner] === Preflight Host Builder ==="
  local kernel
  kernel="$(uname -r)"
  echo "  kernel       : ${kernel}"
  if [[ "${kernel}" != 7.3.* ]]; then
    echo "  [WARN] Kernel bukan Linux 7.3 LTS (diperlukan untuk verifier eBPF produksi)." >&2
    warnings=$((warnings + 1))
  fi

  local arch
  arch="$(uname -m)"
  echo "  arch         : ${arch}"
  if [[ "${arch}" != "x86_64" ]]; then
    echo "  [FAIL] Arsitektur wajib x86_64 (ditemukan: ${arch})." >&2
    errors=$((errors + 1))
  fi

  if [[ -r /dev/kvm && -w /dev/kvm ]]; then
    echo "  /dev/kvm     : OK (read/write)"
  else
    echo "  [FAIL] /dev/kvm tidak tersedia atau tidak bisa diakses." >&2
    errors=$((errors + 1))
  fi

  local mem_kb mem_gb
  mem_kb="$(awk '/MemTotal:/ {print $2}' /proc/meminfo)"
  mem_gb=$((mem_kb / 1024 / 1024))
  echo "  RAM          : ${mem_gb} GiB (min: 16 GiB)"
  if [[ "${mem_gb}" -lt 16 ]]; then
    echo "  [WARN] RAM di bawah rekomendasi 16 GiB." >&2
    warnings=$((warnings + 1))
  fi

  local disk_gb
  disk_gb="$(df -BG --output=avail . | tail -n 1 | tr -dc '0-9')"
  echo "  disk avail   : ${disk_gb} GiB (min: 80 GiB)"
  if [[ "${disk_gb}" -lt 80 ]]; then
    echo "  [WARN] Ruang disk kosong di bawah rekomendasi 80 GiB." >&2
    warnings=$((warnings + 1))
  fi

  echo "[minedge-runner] === Paket Wajib ==="
  for bin in "${REQUIRED_BINS[@]}"; do
    if command -v "${bin}" >/dev/null 2>&1; then
      echo "  [OK]   ${bin} -> $(command -v "${bin}")"
    else
      echo "  [FAIL] ${bin} belum terpasang." >&2
      errors=$((errors + 1))
    fi
  done

  echo "[minedge-runner] === Variabel & Path Kunci Produksi (opsional saat check lokal) ==="
  for var in MINEDGE_KERNEL_PKG MINEDGE_SB_KEY_PATH MINEDGE_SB_CERT_PATH MINEDGE_VERITY_KEY_PATH MINEDGE_VERITY_CERT_PATH; do
    local val="${!var:-}"
    if [[ -z "${val}" ]]; then
      echo "  [MISS] ${var} belum di-set"
    elif [[ "${var}" == *_PATH && ! -r "${val}" ]]; then
      echo "  [FAIL] ${var} tidak dapat dibaca: ${val}" >&2
      errors=$((errors + 1))
    else
      echo "  [OK]   ${var}"
    fi
  done

  echo "[minedge-runner] Ringkasan: ${errors} error, ${warnings} peringatan."
  if [[ "${errors}" -ne 0 && "${DRY_RUN}" -eq 0 ]]; then
    exit 1
  fi
}

install_runner() {
  if [[ -z "${GITHUB_REPO_URL}" || -z "${RUNNER_TOKEN}" ]]; then
    echo "Error: GITHUB_REPO_URL dan RUNNER_TOKEN wajib di-set di environment untuk --install-runner." >&2
    exit 2
  fi

  local tarball="actions-runner-linux-x64-${RUNNER_VERSION}.tar.gz"
  local url="https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/${tarball}"

  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[dry-run] mkdir -p ${RUNNER_DIR}"
    echo "[dry-run] curl -fsSL -o ${RUNNER_DIR}/${tarball} ${url}"
    echo "[dry-run] tar xzf ${RUNNER_DIR}/${tarball} -C ${RUNNER_DIR}"
    echo "[dry-run] ${RUNNER_DIR}/config.sh --unattended --url ${GITHUB_REPO_URL} --token <REDACTED> --name ${RUNNER_NAME} --labels ${RUNNER_LABELS}"
    echo "[dry-run] sudo ${RUNNER_DIR}/svc.sh install && sudo ${RUNNER_DIR}/svc.sh start"
    return
  fi

  run_preflight
  mkdir -p "${RUNNER_DIR}"
  curl -fsSL -o "${RUNNER_DIR}/${tarball}" "${url}"
  tar xzf "${RUNNER_DIR}/${tarball}" -C "${RUNNER_DIR}"
  rm -f "${RUNNER_DIR}/${tarball}"
  "${RUNNER_DIR}/config.sh" \
    --unattended \
    --url "${GITHUB_REPO_URL}" \
    --token "${RUNNER_TOKEN}" \
    --name "${RUNNER_NAME}" \
    --labels "${RUNNER_LABELS}"
  echo "[minedge-runner] Registrasi selesai. Aktifkan service dengan: sudo ${RUNNER_DIR}/svc.sh install && sudo ${RUNNER_DIR}/svc.sh start"
}

if [[ "${MODE}" == "check" ]]; then
  run_preflight
else
  install_runner
fi

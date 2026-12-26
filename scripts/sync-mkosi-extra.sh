#!/usr/bin/env bash
# MinEdge OS — Stage Single-Source Repo Artifacts into mkosi ExtraTree Overlay
# Menghindari duplikasi file di git dengan menyalin configs/, systemd/, scripts/,
# yang/, adapters/, orchestrator/, dan docs/ ke direktori staging build (default: build/mkosi.extra).
set -euo pipefail

DEST="build/mkosi.extra"
DRY_RUN=0
VERIFY=0

usage() {
  cat <<'EOF'
Penggunaan: sync-mkosi-extra.sh [--dest <dir>] [--dry-run] [--verify]

Opsi:
  --dest <dir>   Direktori output staging overlay (default: build/mkosi.extra)
  --dry-run      Tampilkan daftar pemetaan tanpa menyalin file
  --verify       Verifikasi bahwa seluruh target wajib tersedia di <dir>
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dest)
      DEST="${2:-}"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --verify)
      VERIFY=1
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

if [[ -z "${DEST}" || "${DEST}" == "/" ]]; then
  echo "Error: --dest tidak valid: '${DEST}'" >&2
  exit 2
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

stage_file() {
  local src="${REPO_ROOT}/$1"
  local rel_dst="$2"
  local mode="$3"
  if [[ ! -f "${src}" ]]; then
    echo "Error: sumber tidak ditemukan: $1" >&2
    exit 1
  fi
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[dry-run] (${mode}) $1 -> ${DEST}/${rel_dst}"
    return
  fi
  install -D -m "${mode}" "${src}" "${DEST}/${rel_dst}"
}

stage_dir() {
  local src="${REPO_ROOT}/$1"
  local rel_dst="$2"
  if [[ ! -d "${src}" ]]; then
    echo "Error: direktori sumber tidak ditemukan: $1" >&2
    exit 1
  fi
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[dry-run] (dir) $1/ -> ${DEST}/${rel_dst}/"
    return
  fi
  mkdir -p "${DEST}/${rel_dst}"
  cp -a "${src}/." "${DEST}/${rel_dst}/"
}

if [[ "${DRY_RUN}" -eq 0 ]]; then
  rm -rf "${DEST}"
  mkdir -p "${DEST}"
fi

# 1. Static rootfs overlay files committed under mkosi.extra/
stage_dir "mkosi.extra" ""

# 2. Single-source configs (Phase 1 baseline)
stage_file "configs/nftables-baseline.conf" "etc/nftables.conf" "0644"
stage_file "configs/sysctl-router.conf" "etc/sysctl.d/90-minedge-router.conf" "0644"

# 3. systemd units & A/B sysupdate transfers
stage_file "systemd/minedge-healthcheck.service" "etc/systemd/system/minedge-healthcheck.service" "0644"
for transfer in "${REPO_ROOT}"/systemd/sysupdate.d/*.transfer; do
  name="$(basename "${transfer}")"
  stage_file "systemd/sysupdate.d/${name}" "etc/sysupdate.d/${name}" "0644"
done

# 4. Operational scripts (executable)
stage_file "scripts/minedge-healthcheck.sh" "usr/libexec/minedge/minedge-healthcheck.sh" "0755"
stage_file "scripts/minedge-factory-reset.sh" "usr/libexec/minedge/minedge-factory-reset.sh" "0755"
stage_file "scripts/minedge-install.sh" "usr/libexec/minedge/minedge-install.sh" "0755"
stage_file "scripts/minedge-tpm2-enroll.sh" "usr/libexec/minedge/minedge-tpm2-enroll.sh" "0755"

# 5. YANG schemas, adapters & transaction orchestrator
stage_dir "yang" "usr/share/minedge/yang"
stage_dir "ebpf" "usr/share/minedge/ebpf"
stage_dir "adapters" "usr/libexec/minedge/adapters"
stage_dir "orchestrator" "usr/libexec/minedge/orchestrator"
stage_dir "cli" "usr/libexec/minedge/cli"
stage_dir "webui" "usr/libexec/minedge/webui"

# 6. Architecture docs referenced by systemd Documentation= lines
stage_dir "docs" "usr/share/doc/minedge"

if [[ "${VERIFY}" -eq 1 && "${DRY_RUN}" -eq 0 ]]; then
  REQUIRED_PATHS=(
    "etc/nftables.conf"
    "etc/sysctl.d/90-minedge-router.conf"
    "etc/ssh/sshd_config.d/10-minedge-hardening.conf"
    "etc/apparmor.d/usr.libexec.minedge.adapters"
    "etc/systemd/system.conf.d/10-minedge-watchdog.conf"
    "etc/systemd/journald.conf.d/10-minedge.conf"
    "etc/systemd/resolved.conf.d/10-minedge.conf"
    "etc/unbound/unbound.conf.d/10-minedge.conf"
    "etc/systemd/system/var-lib-unbound.mount"
    "etc/systemd/system/minedge-unbound-state-init.service"
    "etc/systemd/system/minedge-etc-overlay-init.service"
    "etc/systemd/system/etc.mount"
    "etc/systemd/system/serial-getty@ttyS0.service.d/10-minedge.conf"
    "etc/systemd/network/10-minedge-rename.link.example"
    "etc/systemd/system/unbound.service.d/10-minedge.conf"
    "etc/systemd/system/minedge-healthcheck.service"
    "etc/systemd/system/minedge-orchestrator.service"
    "etc/systemd/system/minedge-tpm2-enroll.service"
    "etc/sysupdate.d/10-minedge-root.transfer"
    "usr/lib/systemd/system-preset/10-minedge.preset"
    "usr/libexec/minedge/minedge-healthcheck.sh"
    "usr/libexec/minedge/minedge-factory-reset.sh"
    "usr/libexec/minedge/minedge-install.sh"
    "usr/libexec/minedge/minedge-tpm2-enroll.sh"
    "usr/libexec/minedge/orchestrator/orchestrator.mjs"
    "usr/libexec/minedge/orchestrator/lib/deploy.mjs"
    "usr/libexec/minedge/orchestrator/lib/sysrepo-bridge.mjs"
    "usr/libexec/minedge/cli/minedge-cli.mjs"
    "usr/libexec/minedge/webui/lib/api.mjs"
    "usr/share/minedge/yang/minedge-firewall.yang"
    "usr/share/doc/minedge/02-spesifikasi-mkosi-partisi-ab.md"
  )
  for p in "${REQUIRED_PATHS[@]}"; do
    if [[ ! -e "${DEST}/${p}" ]]; then
      echo "Error verifikasi: file wajib hilang: ${DEST}/${p}" >&2
      exit 1
    fi
  done
  for sh_file in \
    "usr/libexec/minedge/minedge-healthcheck.sh" \
    "usr/libexec/minedge/minedge-factory-reset.sh" \
    "usr/libexec/minedge/minedge-install.sh" \
    "usr/libexec/minedge/minedge-tpm2-enroll.sh"; do
    if [[ ! -x "${DEST}/${sh_file}" ]]; then
      echo "Error verifikasi: skrip tidak executable: ${DEST}/${sh_file}" >&2
      exit 1
    fi
  done
  echo "[sync-mkosi-extra] VERIFY OK: seluruh file wajib & izin eksekusi valid di ${DEST}"
elif [[ "${DRY_RUN}" -eq 0 ]]; then
  echo "[sync-mkosi-extra] Staging selesai di ${DEST}"
fi

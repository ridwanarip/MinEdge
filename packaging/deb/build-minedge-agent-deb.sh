#!/usr/bin/env bash
# minedge — Builder Paket Debian (.deb) untuk Rust minedge-agent (siap untuk mkosi PackageDirectories)
# Penggunaan:
#   ./packaging/deb/build-minedge-agent-deb.sh --dry-run
#   ./packaging/deb/build-minedge-agent-deb.sh --out-dir image-builder/packages-7.3-lts

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CRATE_DIR="${ROOT_DIR}/adapters/rust/minedge-agent"
OUT_DIR="${ROOT_DIR}/image-builder/packages-7.3-lts"
VERSION="0.1.0"
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out-dir) OUT_DIR="${2:-}"; shift 2 ;;
    --version) VERSION="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) echo "Penggunaan: $0 [--out-dir <dir>] [--version <semver>] [--dry-run]"; exit 0 ;;
    *) echo "Argumen tidak dikenal: $1" >&2; exit 1 ;;
  esac
done

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[DRY-RUN] crate_dir=${CRATE_DIR}"
  echo "[DRY-RUN] out_dir=${OUT_DIR}"
  echo "[DRY-RUN] package=minedge-agent_${VERSION}_amd64.deb"
  echo "[DRY-RUN] isi: /usr/bin/minedge-agent, /usr/lib/systemd/system/minedge-agent.service, /usr/lib/systemd/system/minedge-agent-rollback.{service,timer}, /etc/minedge/plan.yaml"
  exit 0
fi

for bin in cargo dpkg-deb dpkg; do
  if ! command -v "${bin}" >/dev/null 2>&1; then
    echo "ERROR: Tool belum terpasang: ${bin}" >&2
    exit 1
  fi
done

ARCH="$(dpkg --print-architecture)"
STAGE="$(mktemp -d)"
trap 'rm -rf "${STAGE}"' EXIT

# Gunakan hardening linker (RELRO/BIND_NOW) untuk binary rilis
RUSTFLAGS="${RUSTFLAGS:--C link-arg=-Wl,-z,relro,-z,now}" \
  cargo build --release --manifest-path "${CRATE_DIR}/Cargo.toml"

install -D -m 0755 "${CRATE_DIR}/target/release/minedge-agent" "${STAGE}/usr/bin/minedge-agent"
install -D -m 0644 "${ROOT_DIR}/configs/systemd/minedge-agent.service" "${STAGE}/usr/lib/systemd/system/minedge-agent.service"
install -D -m 0644 "${ROOT_DIR}/configs/systemd/minedge-agent-rollback.service" "${STAGE}/usr/lib/systemd/system/minedge-agent-rollback.service"
install -D -m 0644 "${ROOT_DIR}/configs/systemd/minedge-agent-rollback.timer" "${STAGE}/usr/lib/systemd/system/minedge-agent-rollback.timer"
install -D -m 0644 "${ROOT_DIR}/configs/ipam/plan.yaml" "${STAGE}/etc/minedge/plan.yaml"
install -D -m 0644 "${ROOT_DIR}/README.md" "${STAGE}/usr/share/doc/minedge-agent/README.md"

mkdir -p "${STAGE}/DEBIAN"
cat > "${STAGE}/DEBIAN/control" <<EOF
Package: minedge-agent
Version: ${VERSION}
Section: net
Priority: optional
Architecture: ${ARCH}
Maintainer: minedge Project <ops@minedge.local>
Description: Hardened Rust contract validator, renderer, and transaction agent for minedge (Profil 1)
EOF

cat > "${STAGE}/DEBIAN/conffiles" <<EOF
/etc/minedge/plan.yaml
EOF

mkdir -p "${OUT_DIR}"
DEB_PATH="${OUT_DIR}/minedge-agent_${VERSION}_${ARCH}.deb"
dpkg-deb --build --root-owner-group "${STAGE}" "${DEB_PATH}"
echo "[OK]   Built ${DEB_PATH}"

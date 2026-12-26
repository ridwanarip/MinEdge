#!/usr/bin/env bash
# minedge — Skrip Audit Terpadu (CI & Pre-Release Host Lab)
# Penggunaan:
#   ./scripts/run-all-checks.sh
#   ./scripts/run-all-checks.sh --strict   # gagal bila tool opsional tidak tersedia

set -euo pipefail

STRICT=0
if [[ "${1:-}" == "--strict" ]]; then
  STRICT=1
fi

SKIPPED=0
skip_or_fail() {
  local msg="$1"
  if [[ "${STRICT}" -eq 1 ]]; then
    echo "[FAIL] ${msg} (--strict aktif)" >&2
    exit 1
  fi
  echo "[SKIP] ${msg}"
  SKIPPED=$((SKIPPED + 1))
}

echo "=== 1. Sintaks Skrip Shell ==="
bash -n \
  kernel/build-kernel.sh \
  scripts/verify-host.sh \
  configs/network/10-minedge-bridge.sh \
  scripts/apply-cake.sh \
  scripts/audit-qos.sh \
  scripts/audit-hardening.sh \
  configs/ha/minedge-ha-notify.sh \
  image-builder/build-image.sh \
  image-builder/test-qemu-ab.sh \
  scripts/run-all-checks.sh
echo "[OK]   Semua skrip shell lolos bash -n"

echo "=== 2. Audit Kebijakan Statis (FRR, QoS, Hardening) ==="
python3 adapters/validator/check_frr_policy.py configs/frr/minedge-01.conf
bash ./scripts/audit-qos.sh
bash ./scripts/audit-hardening.sh

echo "=== 3. Dry-Run Build Kernel 7.3 LTS & Image A/B ==="
bash ./kernel/build-kernel.sh --source-dir /tmp/linux-7.3 --dry-run
bash ./image-builder/build-image.sh --dry-run
bash ./image-builder/test-qemu-ab.sh --image /tmp/minedge.raw --dry-run

echo "=== 4. Unit Test Suite ==="
python3 -m unittest \
  tests/test_validator.py \
  tests/test_steps_3_4_5.py \
  tests/test_steps_6_7_8.py \
  tests/test_steps_9_10.py -v

echo "=== 5. Pengecekan Tool Opsional (Host Lab / CI Lengkap) ==="
if python3 -c "import yaml" >/dev/null 2>&1; then
  python3 adapters/validator/validate_contract.py --yaml configs/ipam/plan.yaml
else
  skip_or_fail "PyYAML belum terpasang (validasi configs/ipam/plan.yaml dilewati)"
fi

if command -v nft >/dev/null 2>&1; then
  NFT_CMD='ip link add eth0 type dummy 2>/dev/null || true; ip link add eth1 type dummy 2>/dev/null || true; nft -c -f configs/nftables/minedge.nft 2>&1'
  if [[ "$(id -u)" -eq 0 ]]; then
    if command -v unshare >/dev/null 2>&1; then
      unshare -rn sh -c "${NFT_CMD}" || { echo "[FAIL] nft -c -f gagal (root/unshare)" >&2; exit 1; }
    else
      nft -c -f configs/nftables/minedge.nft 2>&1 || { echo "[FAIL] nft -c -f gagal (root)" >&2; exit 1; }
    fi
    echo "[OK]   nft -c -f configs/nftables/minedge.nft"
  elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    if command -v unshare >/dev/null 2>&1; then
      sudo -n unshare -rn sh -c "${NFT_CMD}" || { echo "[FAIL] nft -c -f gagal (sudo/unshare)" >&2; exit 1; }
    else
      sudo -n nft -c -f configs/nftables/minedge.nft 2>&1 || { echo "[FAIL] nft -c -f gagal (sudo)" >&2; exit 1; }
    fi
    echo "[OK]   nft -c -f configs/nftables/minedge.nft"
  else
    skip_or_fail "nft membutuhkan CAP_NET_ADMIN/sudo untuk validasi -c"
  fi
else
  skip_or_fail "nft belum terpasang"
fi

if command -v pyang >/dev/null 2>&1; then
  pyang --strict yang-models/minedge-services.yang
  echo "[OK]   pyang --strict yang-models/minedge-services.yang"
else
  skip_or_fail "pyang belum terpasang"
fi

if command -v kea-dhcp4 >/dev/null 2>&1; then
  kea-dhcp4 -t configs/kea/kea-dhcp4.conf
  echo "[OK]   kea-dhcp4 -t configs/kea/kea-dhcp4.conf"
else
  skip_or_fail "kea-dhcp4 belum terpasang"
fi

rm -rf tests/__pycache__ adapters/validator/__pycache__ adapters/billing/__pycache__ adapters/mgmt/__pycache__
echo "=== Selesai (skipped=${SKIPPED}) ==="

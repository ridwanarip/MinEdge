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
  scripts/audit-swanctl.sh \
  configs/ha/minedge-ha-notify.sh \
  image-builder/build-image.sh \
  image-builder/test-qemu-ab.sh \
  packaging/deb/build-minedge-agent-deb.sh \
  scripts/test-restconf-live.sh \
  scripts/run-all-checks.sh
echo "[OK]   Semua skrip shell lolos bash -n"

echo "=== 2. Audit Kebijakan Statis (QoS, Hardening & Adapter Rust) ==="
if command -v cargo >/dev/null 2>&1; then
  cargo run --quiet --manifest-path adapters/rust/minedge-agent/Cargo.toml -- audit-frr configs/frr/minedge-01.conf
  cargo run --quiet --manifest-path adapters/rust/minedge-agent/Cargo.toml -- validate-contract --yaml configs/ipam/plan.yaml
else
  skip_or_fail "cargo belum terpasang (audit FRR & kontrak Rust dilewati)"
fi
bash ./scripts/audit-qos.sh
bash ./scripts/audit-hardening.sh
bash ./scripts/audit-swanctl.sh

echo "=== 3. Dry-Run Build Kernel 7.3 LTS, Image A/B & Paket .deb ==="
bash ./kernel/build-kernel.sh --source-dir /tmp/linux-7.3 --dry-run
bash ./image-builder/build-image.sh --dry-run
bash ./image-builder/test-qemu-ab.sh --image /tmp/minedge.raw --dry-run
bash ./packaging/deb/build-minedge-agent-deb.sh --dry-run

echo "=== 4. Test Suite (Rust Adapters + Python Config Checks) ==="
if command -v cargo >/dev/null 2>&1; then
  cargo test --manifest-path adapters/rust/minedge-agent/Cargo.toml
else
  skip_or_fail "cargo belum terpasang (unit test Rust minedge-agent dilewati)"
fi
python3 -m unittest \
  tests/test_steps_3_4_5.py \
  tests/test_steps_6_7_8.py \
  tests/test_steps_9_10.py \
  tests/test_services_e2e.py -v

echo "=== 5. Pengecekan Tool Opsional (Host Lab / CI Lengkap) ==="

run_nft_check() {
  local prefix=()
  if [[ "$(id -u)" -ne 0 ]]; then
    if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
      prefix=(sudo -n)
    else
      skip_or_fail "nft membutuhkan CAP_NET_ADMIN/sudo untuk validasi -c"
      return 0
    fi
  fi

  local ns="minedge-ci-$$"
  local out=""
  local rc=0

  if command -v ip >/dev/null 2>&1 && "${prefix[@]}" ip netns add "${ns}" >/dev/null 2>&1; then
    "${prefix[@]}" ip netns exec "${ns}" ip link add eth0 type dummy 2>&1 || echo "[WARN] gagal membuat dummy eth0 di netns ${ns}" >&2
    "${prefix[@]}" ip netns exec "${ns}" ip link add eth1 type dummy 2>&1 || echo "[WARN] gagal membuat dummy eth1 di netns ${ns}" >&2
    "${prefix[@]}" ip netns exec "${ns}" ip link set eth0 up 2>&1 || true
    "${prefix[@]}" ip netns exec "${ns}" ip link set eth1 up 2>&1 || true
    if out="$("${prefix[@]}" ip netns exec "${ns}" nft -c -f configs/nftables/minedge.nft 2>&1)"; then
      echo "[OK]   nft -c -f configs/nftables/minedge.nft"
    else
      rc=$?
      echo "[FAIL] nft -c -f gagal di netns ${ns} (rc=${rc}, $(nft --version 2>/dev/null || echo 'nft unknown')):" >&2
      [[ -n "${out}" ]] && echo "${out}" >&2
    fi
    "${prefix[@]}" ip netns del "${ns}" >/dev/null 2>&1 || true
    return "${rc}"
  fi

  if command -v unshare >/dev/null 2>&1; then
    local nft_cmd='ip link add eth0 type dummy 2>&1 || true; ip link add eth1 type dummy 2>&1 || true; ip link set eth0 up 2>&1 || true; ip link set eth1 up 2>&1 || true; nft -c -f configs/nftables/minedge.nft 2>&1'
    if out="$("${prefix[@]}" unshare -n sh -c "${nft_cmd}" 2>&1)"; then
      echo "[OK]   nft -c -f configs/nftables/minedge.nft"
      return 0
    else
      rc=$?
      echo "[FAIL] nft -c -f gagal via unshare -n (rc=${rc}, $(nft --version 2>/dev/null || echo 'nft unknown')):" >&2
      [[ -n "${out}" ]] && echo "${out}" >&2
      return "${rc}"
    fi
  fi

  if out="$("${prefix[@]}" nft -c -f configs/nftables/minedge.nft 2>&1)"; then
    echo "[OK]   nft -c -f configs/nftables/minedge.nft"
    return 0
  else
    rc=$?
    echo "[FAIL] nft -c -f gagal (rc=${rc}, $(nft --version 2>/dev/null || echo 'nft unknown')):" >&2
    [[ -n "${out}" ]] && echo "${out}" >&2
    return "${rc}"
  fi
}

if command -v nft >/dev/null 2>&1; then
  run_nft_check || exit 1
else
  skip_or_fail "nft belum terpasang"
fi

if command -v pyang >/dev/null 2>&1; then
  pyang --strict yang-models/minedge-services.yang
  echo "[OK]   pyang --strict yang-models/minedge-services.yang"
else
  skip_or_fail "pyang belum terpasang"
fi

run_yanglint_checks() {
  local yang_dir=""
  for cand in \
    /usr/share/yang/modules/ietf \
    /usr/share/yang/modules/libyang \
    /usr/share/yang \
    /usr/local/share/yang/modules/ietf; do
    if [[ -f "${cand}/ietf-inet-types.yang" ]]; then
      yang_dir="${cand}"
      break
    fi
  done
  if [[ -z "${yang_dir}" ]] && command -v python3 >/dev/null 2>&1; then
    yang_dir="$(python3 -c '
import os, sys, sysconfig, site
roots = [
    sys.prefix,
    sys.base_prefix,
    sysconfig.get_path("data"),
    site.getuserbase(),
]
try:
    import pyang
    pdir = os.path.dirname(pyang.__file__)
    roots.extend([pdir, os.path.dirname(pdir)])
except Exception:
    pass
subpaths = (
    os.path.join("share", "yang", "modules", "ietf"),
    os.path.join("share", "yang", "modules"),
    os.path.join("modules", "ietf"),
    "ietf",
)
for r in roots:
    if not r:
        continue
    for sub in subpaths:
        cand = os.path.join(r, sub)
        if os.path.isfile(os.path.join(cand, "ietf-inet-types.yang")):
            print(cand)
            raise SystemExit(0)
' 2>/dev/null || true)"
  fi
  if [[ -z "${yang_dir}" ]]; then
    skip_or_fail "ietf-inet-types.yang tidak ditemukan untuk yanglint"
    return 0
  fi

  # Pada libyang3 (yanglint 3.x), strict data parsing adalah perilaku default (-n menonaktifkannya).
  local out=""
  if out="$(timeout 15 yanglint -t config -p "${yang_dir}" yang-models/minedge-services.yang yang-models/examples/valid-profil-1.json </dev/null 2>&1)"; then
    echo "[OK]   yanglint valid: yang-models/examples/valid-profil-1.json"
  else
    echo "[FAIL] yanglint menolak instance valid (yang_dir=${yang_dir}):" >&2
    [[ -n "${out}" ]] && echo "${out}" >&2
    return 1
  fi

  for bad in \
    yang-models/examples/invalid-libreqos-flowtable.json \
    yang-models/examples/invalid-bng-no-coa-allowlist.json; do
    if out="$(timeout 15 yanglint -t config -p "${yang_dir}" yang-models/minedge-services.yang "${bad}" </dev/null 2>&1)"; then
      echo "[FAIL] yanglint seharusnya menolak instance invalid: ${bad}" >&2
      return 1
    elif [[ "${out}" == *"Invalid option"* ]]; then
      echo "[FAIL] error opsi CLI yanglint saat menguji ${bad}: ${out}" >&2
      return 1
    else
      echo "[OK]   yanglint menolak instance invalid: ${bad}"
    fi
  done
  return 0
}

if command -v yanglint >/dev/null 2>&1; then
  run_yanglint_checks || exit 1
else
  skip_or_fail "yanglint belum terpasang"
fi

run_kea_check() {
  local bin="$1"
  local conf="$2"
  local abs_conf="$conf"
  if command -v realpath >/dev/null 2>&1; then
    abs_conf="$(realpath "${conf}")"
  elif [[ "${conf}" != /* ]]; then
    abs_conf="${PWD}/${conf}"
  fi

  local prefix=()
  if [[ "$(id -u)" -ne 0 ]] && command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    prefix=(sudo -n)
  fi

  local ns=""
  local exec_prefix=("${prefix[@]}")
  if ({ [[ "$(id -u)" -eq 0 ]] || [[ ${#prefix[@]} -gt 0 ]]; }) && command -v ip >/dev/null 2>&1; then
    local candidate_ns="minedge-kea-$$"
    if "${prefix[@]}" ip netns add "${candidate_ns}" >/dev/null 2>&1; then
      ns="${candidate_ns}"
      "${prefix[@]}" ip netns exec "${ns}" ip link set lo up 2>/dev/null || true
      "${prefix[@]}" ip netns exec "${ns}" ip link add br-lan type bridge vlan_filtering 1 2>/dev/null || true
      "${prefix[@]}" ip netns exec "${ns}" ip link set br-lan up 2>/dev/null || true
      "${prefix[@]}" ip netns exec "${ns}" ip link add link br-lan name br-lan.10 type vlan id 10 2>/dev/null || true
      "${prefix[@]}" ip netns exec "${ns}" ip addr add 10.250.0.1/24 dev br-lan.10 2>/dev/null || true
      "${prefix[@]}" ip netns exec "${ns}" ip -6 addr add 2001:db8:fa::1/64 dev br-lan.10 nodad 2>/dev/null || true
      "${prefix[@]}" ip netns exec "${ns}" ip link set br-lan.10 up 2>/dev/null || true
      "${prefix[@]}" ip netns exec "${ns}" ip link add link br-lan name br-lan.300 type vlan id 300 2>/dev/null || true
      "${prefix[@]}" ip netns exec "${ns}" ip addr add 10.251.0.1/22 dev br-lan.300 2>/dev/null || true
      "${prefix[@]}" ip netns exec "${ns}" ip link set br-lan.300 up 2>/dev/null || true
      exec_prefix=("${prefix[@]}" ip netns exec "${ns}")
    fi
  fi

  cleanup_kea_ns() {
    if [[ -n "${ns}" ]]; then
      "${prefix[@]}" ip netns del "${ns}" >/dev/null 2>&1 || true
    fi
  }

  local out=""
  local rc=0
  if out="$("${exec_prefix[@]}" "${bin}" -t "${abs_conf}" 2>&1)"; then
    cleanup_kea_ns
    echo "[OK]   ${bin} -t ${conf}"
    return 0
  else
    rc=$?
  fi

  # Ubuntu's AppArmor profile for kea-dhcp4/kea-dhcp6 restricts config reads to /etc/kea/**.
  if [[ "${out}" == *"Unable to open file"* ]] && [[ -d /etc/kea ]] && { [[ "$(id -u)" -eq 0 ]] || [[ ${#prefix[@]} -gt 0 ]]; }; then
    local staged="/etc/kea/.minedge-ci-$$-$(basename "${conf}")"
    local kea_user=""
    if id _kea >/dev/null 2>&1; then
      kea_user="_kea"
    fi

    if [[ -n "${kea_user}" ]]; then
      if "${prefix[@]}" install -o "${kea_user}" -g "${kea_user}" -m 0640 "${abs_conf}" "${staged}" 2>/dev/null; then
        local run_as=()
        if command -v runuser >/dev/null 2>&1; then
          run_as=("${exec_prefix[@]}" runuser -u "${kea_user}" --)
        elif command -v sudo >/dev/null 2>&1 && sudo -n -u "${kea_user}" true 2>/dev/null; then
          run_as=("${exec_prefix[@]}" sudo -n -u "${kea_user}")
        fi
        if [[ ${#run_as[@]} -gt 0 ]]; then
          if out="$("${run_as[@]}" "${bin}" -t "${staged}" 2>&1)"; then
            "${prefix[@]}" rm -f "${staged}" 2>/dev/null || true
            cleanup_kea_ns
            echo "[OK]   ${bin} -t ${conf} (staged in /etc/kea as ${kea_user})"
            return 0
          else
            rc=$?
          fi
        fi
      fi
    fi

    # Fallback: stage readable by root inside /etc/kea if _kea context wasn't permitted.
    if [[ "${out}" == *"Unable to open file"* ]] || [[ "${out}" == *"Permission denied"* ]]; then
      if "${prefix[@]}" install -o root -g root -m 0644 "${abs_conf}" "${staged}" 2>/dev/null; then
        if out="$("${exec_prefix[@]}" "${bin}" -t "${staged}" 2>&1)"; then
          "${prefix[@]}" rm -f "${staged}" 2>/dev/null || true
          cleanup_kea_ns
          echo "[OK]   ${bin} -t ${conf} (staged in /etc/kea)"
          return 0
        else
          rc=$?
        fi
      fi
    fi
    "${prefix[@]}" rm -f "${staged}" 2>/dev/null || true
  fi

  cleanup_kea_ns
  echo "[FAIL] ${bin} -t ${conf} gagal (rc=${rc}, $("${bin}" -V 2>/dev/null | head -n 1 || echo "${bin} version unknown")):" >&2
  [[ -n "${out}" ]] && echo "${out}" >&2
  return "${rc}"
}

if command -v kea-dhcp4 >/dev/null 2>&1; then
  run_kea_check kea-dhcp4 configs/kea/kea-dhcp4.conf || exit 1
else
  skip_or_fail "kea-dhcp4 belum terpasang"
fi

if command -v kea-dhcp6 >/dev/null 2>&1; then
  run_kea_check kea-dhcp6 configs/kea/kea-dhcp6.conf || exit 1
else
  skip_or_fail "kea-dhcp6 belum terpasang"
fi

if command -v unbound-checkconf >/dev/null 2>&1; then
  if out="$(unbound-checkconf configs/unbound/minedge.conf 2>&1)"; then
    echo "[OK]   unbound-checkconf configs/unbound/minedge.conf"
  else
    rc=$?
    echo "[FAIL] unbound-checkconf configs/unbound/minedge.conf gagal (rc=${rc}):" >&2
    [[ -n "${out}" ]] && echo "${out}" >&2
    exit "${rc}"
  fi
else
  skip_or_fail "unbound-checkconf belum terpasang"
fi

run_keepalived_check() {
  local prefix=()
  if [[ "$(id -u)" -ne 0 ]]; then
    if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
      prefix=(sudo -n)
    fi
  fi

  local ns="minedge-ka-$$"
  local out=""
  local rc=0

  if ([[ "$(id -u)" -eq 0 ]] || [[ ${#prefix[@]} -gt 0 ]]) && command -v ip >/dev/null 2>&1 && "${prefix[@]}" ip netns add "${ns}" >/dev/null 2>&1; then
    "${prefix[@]}" ip netns exec "${ns}" ip link set lo up 2>/dev/null || true
    "${prefix[@]}" ip netns exec "${ns}" ip link add eth3 type dummy 2>/dev/null || true
    "${prefix[@]}" ip netns exec "${ns}" ip addr add 10.250.20.1/30 dev eth3 2>/dev/null || true
    "${prefix[@]}" ip netns exec "${ns}" ip link set eth3 up 2>/dev/null || true
    "${prefix[@]}" ip netns exec "${ns}" ip link add br-lan type bridge vlan_filtering 1 2>/dev/null || true
    "${prefix[@]}" ip netns exec "${ns}" ip link set br-lan up 2>/dev/null || true
    "${prefix[@]}" ip netns exec "${ns}" ip link add link br-lan name br-lan.10 type vlan id 10 2>/dev/null || true
    "${prefix[@]}" ip netns exec "${ns}" ip addr add 10.250.0.1/24 dev br-lan.10 2>/dev/null || true
    "${prefix[@]}" ip netns exec "${ns}" ip link set br-lan.10 up 2>/dev/null || true
    if out="$("${prefix[@]}" ip netns exec "${ns}" keepalived -t -f configs/ha/keepalived.conf --log-console 2>&1)"; then
      echo "[OK]   keepalived -t -f configs/ha/keepalived.conf"
    else
      rc=$?
      echo "[FAIL] keepalived -t -f gagal di netns ${ns} (rc=${rc}):" >&2
      [[ -n "${out}" ]] && echo "${out}" >&2
    fi
    "${prefix[@]}" ip netns del "${ns}" >/dev/null 2>&1 || true
    return "${rc}"
  fi

  if out="$(keepalived -t -f configs/ha/keepalived.conf --log-console 2>&1)"; then
    echo "[OK]   keepalived -t -f configs/ha/keepalived.conf"
    return 0
  else
    rc=$?
    echo "[FAIL] keepalived -t -f gagal (rc=${rc}):" >&2
    [[ -n "${out}" ]] && echo "${out}" >&2
    return "${rc}"
  fi
}

if command -v keepalived >/dev/null 2>&1; then
  run_keepalived_check || exit 1
else
  skip_or_fail "keepalived belum terpasang"
fi

rm -rf tests/__pycache__
echo "=== Selesai (skipped=${SKIPPED}) ==="

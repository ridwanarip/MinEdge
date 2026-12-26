#!/usr/bin/env bash
# minedge — Verifikasi Host Linux 7.3 LTS & Baseline Forwarding (Langkah 1)
# Penggunaan:
#   ./scripts/verify-host.sh
#   ./scripts/verify-host.sh --iperf-server 198.51.100.2

set -euo pipefail

IPERF_SERVER=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --iperf-server) IPERF_SERVER="${2:-}"; shift 2 ;;
    *) echo "Argumen tidak dikenal: $1" >&2; exit 1 ;;
  esac
done

FAIL=0
pass() { printf "[OK]   %s\n" "$1"; }
warn() { printf "[WARN] %s\n" "$1"; }
fail() { printf "[FAIL] %s\n" "$1"; FAIL=1; }

KVER="$(uname -r)"
if [[ "${KVER}" =~ ^7\.3(\.|-|$) ]]; then
  pass "Kernel sesuai target minedge: ${KVER}"
else
  fail "Kernel bukan Linux 7.3 LTS (ditemukan: ${KVER})"
fi

if [[ -e /sys/kernel/btf/vmlinux ]]; then
  pass "Metadata BTF tersedia (/sys/kernel/btf/vmlinux) untuk eBPF CO-RE"
else
  fail "Metadata BTF tidak ditemukan (/sys/kernel/btf/vmlinux)"
fi

check_sysctl() {
  local key="$1"
  local expected="$2"
  local val
  val="$(sysctl -n "${key}" 2>/dev/null || echo "")"
  if [[ "${val}" == "${expected}" ]]; then
    pass "sysctl ${key} = ${val}"
  else
    fail "sysctl ${key} = '${val}' (ekspektasi: '${expected}')"
  fi
}

check_sysctl net.ipv4.ip_forward 1
check_sysctl net.ipv6.conf.all.forwarding 1
check_sysctl net.ipv4.conf.all.rp_filter 0
check_sysctl net.ipv4.tcp_l3mdev_accept 1
check_sysctl net.ipv4.udp_l3mdev_accept 1
check_sysctl net.core.default_qdisc cake

CFG_READER=""
if [[ -r /proc/config.gz ]]; then
  CFG_READER="zcat /proc/config.gz"
elif [[ -r "/boot/config-${KVER}" ]]; then
  CFG_READER="cat /boot/config-${KVER}"
fi

if [[ -n "${CFG_READER}" ]]; then
  for flag in \
    CONFIG_NFT_FLOW_OFFLOAD \
    CONFIG_NETKIT \
    CONFIG_XDP_SOCKETS \
    CONFIG_NET_SCH_CAKE \
    CONFIG_IPV6_SEG6_LWTUNNEL \
    CONFIG_MPLS_ROUTING \
    CONFIG_WIREGUARD \
    CONFIG_NET_SWITCHDEV; do
    if ${CFG_READER} | grep -qE "^${flag}=(y|m)$"; then
      pass "Kernel flag aktif: ${flag}"
    else
      fail "Kernel flag hilang/nonaktif: ${flag}"
    fi
  done
else
  warn "File config kernel tidak ditemukan (/proc/config.gz atau /boot/config-${KVER}); skip cek flag."
fi

if [[ -n "${IPERF_SERVER}" ]]; then
  if command -v iperf3 >/dev/null 2>&1; then
    echo "--- Baseline iperf3 ke ${IPERF_SERVER} (10 detik, 4 stream) ---"
    iperf3 -c "${IPERF_SERVER}" -t 10 -P 4 --json
  else
    warn "iperf3 belum terpasang; baseline throughput dilewati."
  fi
fi

if [[ "${FAIL}" -ne 0 ]]; then
  echo "Verifikasi host gagal. Periksa item [FAIL] di atas." >&2
  exit 1
fi
echo "Verifikasi host Linux 7.3 LTS lulus."

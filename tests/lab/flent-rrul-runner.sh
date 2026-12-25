#!/usr/bin/env bash
# MinEdge OS — Flent RRUL Bufferbloat Test Runner
# Sesuai docs/04-rencana-uji-dan-kepatuhan.md (target kenaikan latensi <= +5 ms).
set -euo pipefail

HOST=""
PROFILE="1gbps"
LENGTH_SEC=60
OUT_DIR="build/flent"
RUN=0

usage() {
  cat <<'EOF'
Penggunaan: flent-rrul-runner.sh --host <netperf-server> [--profile 100mbps|1gbps|2.5gbps] [--length 60] [--run]
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host)
      HOST="${2:-}"
      shift 2
      ;;
    --profile)
      PROFILE="${2:-1gbps}"
      shift 2
      ;;
    --length)
      LENGTH_SEC="${2:-60}"
      shift 2
      ;;
    --out-dir)
      OUT_DIR="${2:-build/flent}"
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

if [[ -z "${HOST}" ]]; then
  echo "Error: --host wajib ditentukan." >&2
  usage >&2
  exit 2
fi

case "${PROFILE}" in
  100mbps|1gbps|2.5gbps) ;;
  *)
    echo "Error: profil tidak dikenal '${PROFILE}'." >&2
    exit 2
    ;;
esac

FLENT_ARGS=(
  rrul
  -p all_scaled
  -l "${LENGTH_SEC}"
  -H "${HOST}"
  -t "minedge-${PROFILE}-accecn"
  -o "${OUT_DIR}/minedge-${PROFILE}.png"
)

if [[ "${RUN}" -eq 0 ]]; then
  echo "[flent-rrul] DRY-RUN profile='${PROFILE}' host='${HOST}' length=${LENGTH_SEC}s"
  printf 'flent'
  for arg in "${FLENT_ARGS[@]}"; do
    printf ' %q' "${arg}"
  done
  printf '\n'
  exit 0
fi

if ! command -v flent >/dev/null 2>&1; then
  echo "Error: binary flent tidak ditemukan." >&2
  exit 1
fi

mkdir -p "${OUT_DIR}"
exec flent "${FLENT_ARGS[@]}"

#!/usr/bin/env bash
# minedge — Hook Transisi State Keepalived -> conntrackd (Langkah 7.3)
# Dipanggil otomatis oleh Keepalived: minedge-ha-notify.sh <master|backup|fault>

set -euo pipefail

STATE="${1:-}"
case "${STATE}" in
  master)
    conntrackd -c   # commit external cache ke kernel
    conntrackd -f   # flush internal/external cache lama
    conntrackd -R   # resync dengan kernel
    conntrackd -B   # kirim bulk update jika perlu
    ;;
  backup)
    conntrackd -t   # pendekkan timeout sesi kernel yang belum committed
    conntrackd -n   # minta resync dari node MASTER
    ;;
  fault)
    conntrackd -t
    ;;
  *)
    echo "Penggunaan: $0 <master|backup|fault>" >&2
    exit 1
    ;;
esac

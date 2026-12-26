#!/usr/bin/env bash
# minedge — Audit Telemetri Off-Box & Hardening Keamanan (Langkah 9)

set -euo pipefail

PMACCT_CONF="${PMACCT_CONF:-configs/pmacct/pmacctd.conf}"
HARDENING_CONF="${HARDENING_CONF:-configs/systemd/minedge-hardening.conf}"
FAIL=0

pass() { printf "[OK]   %s\n" "$1"; }
fail() { printf "[FAIL] %s\n" "$1"; FAIL=1; }

if [[ -f "${PMACCT_CONF}" ]]; then
  if grep -qE '^plugins:\s*nfprobe\s*$' "${PMACCT_CONF}"; then
    pass "pmacct hanya memakai plugin off-box (nfprobe)"
  else
    fail "pmacct tidak terkunci ke plugin nfprobe off-box"
  fi
  if grep -qE 'sqlite|mysql|pgsql|memory' "${PMACCT_CONF}"; then
    fail "pmacct memakai penyimpanan lokal pada router"
  else
    pass "pmacct bebas penyimpanan database lokal di flash router"
  fi
else
  fail "File tidak ditemukan: ${PMACCT_CONF}"
fi

if [[ -f "${HARDENING_CONF}" ]]; then
  for opt in NoNewPrivileges=true ProtectSystem=strict PrivateTmp=true ProtectHome=true LockPersonality=true; do
    if grep -qE "^${opt}$" "${HARDENING_CONF}"; then
      pass "systemd hardening aktif: ${opt}"
    else
      fail "systemd hardening kurang: ${opt}"
    fi
  done
else
  fail "File tidak ditemukan: ${HARDENING_CONF}"
fi

exit "${FAIL}"

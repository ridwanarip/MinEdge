#!/usr/bin/env bash
# minedge — Audit Statis & Kebijakan Kriptografi strongSwan swanctl (Langkah 7.1)
# Catatan: strongSwan 5.9/6.0 tidak menyediakan flag offline `swanctl -t/--dry-run`.
# Skrip ini memvalidasi struktur blok `{ }`, menolak sintaks lawas ipsec.conf,
# dan memastikan proposal AEAD + DH/KEM modern aktif. Jika socket VICI charon
# tersedia pada host lab, validasi live via `swanctl --load-conns -f` juga dijalankan.

set -euo pipefail

SWANCTL_CONF="${SWANCTL_CONF:-configs/swanctl/minedge-ikev2.conf}"
FAIL=0

pass() { printf "[OK]   %s\n" "$1"; }
fail() { printf "[FAIL] %s\n" "$1" >&2; FAIL=1; }

if [[ ! -f "${SWANCTL_CONF}" ]]; then
  fail "File tidak ditemukan: ${SWANCTL_CONF}"
  exit 1
fi

python3 - "${SWANCTL_CONF}" <<'PY' || FAIL=1
import re, sys

path = sys.argv[1]
text = open(path, encoding="utf-8").read()
code_lines = []
for raw in text.splitlines():
    stripped = raw.strip()
    if not stripped or stripped.startswith("#"):
        continue
    code_lines.append(stripped)

joined = "\n".join(code_lines)

errors = []

# 1. Keseimbangan kurung kurawal blok swanctl.conf
depth = 0
for ln, raw in enumerate(text.splitlines(), 1):
    line = raw.split("#", 1)[0]
    for ch in line:
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth < 0:
                errors.append(f"Kurung kurawal tutup berlebih pada baris {ln}")
if depth != 0:
    errors.append(f"Kurung kurawal tidak seimbang (sisa depth={depth})")

# 2. Tolak direktif lawas ipsec.conf
for legacy_pat, label in (
    (r"(?m)^\s*conn\s+", "conn (ipsec.conf lawas)"),
    (r"\bikelifetime\s*=", "ikelifetime (ipsec.conf lawas)"),
    (r"(?m)^\s*esp\s*=", "esp= (ipsec.conf lawas)"),
    (r"(?m)^\s*ike\s*=", "ike= (ipsec.conf lawas)"),
):
    if re.search(legacy_pat, joined):
        errors.append(f"Ditemukan sintaks lawas: {label}")

# 3. Wajib IKEv2 & parameter siklus hidup modern
if not re.search(r"(?m)^\s*connections\s*\{", joined):
    errors.append("Blok 'connections {' tidak ditemukan")
if not re.search(r"(?m)^\s*version\s*=\s*2\s*$", joined):
    errors.append("Wajib menggunakan IKEv2 ('version = 2')")
for req_key in ("rekey_time", "start_action", "dpd_action"):
    if not re.search(rf"(?m)^\s*{req_key}\s*=", joined):
        errors.append(f"Parameter wajib hilang: {req_key}")

# 4. Verifikasi proposal AEAD + DH/KEM modern & tolak kripto lemah
weak_tokens = re.compile(r"\b(md5|sha1|prfsha1|3des|des|aes128cbc|aes256cbc|modp768|modp1024|modp1536|modp2048)\b", re.I)
prop_lines = re.findall(r"(?m)^\s*(?:esp_)?proposals\s*=\s*(.+)$", joined)
if len(prop_lines) < 2:
    errors.append("Wajib mendefinisikan 'proposals' (IKE) dan 'esp_proposals' (Child SA)")
for prop in prop_lines:
    low = prop.lower()
    if weak_tokens.search(low):
        errors.append(f"Proposal kriptografi lemah terdeteksi: {prop}")
    if not any(aead in low for aead in ("aes256gcm16", "chacha20poly1305")):
        errors.append(f"Proposal wajib memakai AEAD modern (aes256gcm16/chacha20poly1305): {prop}")
    if not any(dh in low for dh in ("x25519", "curve25519", "ecp384", "ecp521", "mlkem")):
        errors.append(f"Proposal wajib memakai DH/KEM modern (x25519/ecp384/mlkem): {prop}")

if errors:
    for err in errors:
        print(f"[FAIL] {err}", file=sys.stderr)
    sys.exit(1)

print(f"[OK]   {path} lolos audit sintaks & kriptografi IKEv2 AEAD/X25519")
PY

if command -v swanctl >/dev/null 2>&1 && [[ -S /run/charon.vici ]]; then
  if out="$(swanctl --load-conns -f "${SWANCTL_CONF}" 2>&1)"; then
    pass "swanctl --load-conns -f ${SWANCTL_CONF}"
  else
    fail "swanctl --load-conns -f gagal: ${out}"
  fi
fi

exit "${FAIL}"

"""Auditor kebijakan statis FRRouting (RFC 8212, anti-bogon/CGNAT & BFD) untuk minedge.

Penggunaan:
    python3 adapters/validator/check_frr_policy.py configs/frr/minedge-01.conf
"""

from __future__ import annotations

import json
import re
import sys


def audit_frr_config(text: str) -> list[str]:
    """Memvalidasi teks konfigurasi FRR; mengembalikan daftar temuan (kosong = lulus)."""
    errors: list[str] = []
    active_lines = [
        line.strip()
        for line in text.splitlines()
        if line.strip() and not line.strip().startswith("!")
    ]
    joined = "\n".join(active_lines)

    # 1. Wajib menjaga RFC 8212 (tidak boleh menonaktifkan ebgp-requires-policy)
    if re.search(r"^\s*no\s+bgp\s+ebgp-requires-policy\b", joined, re.MULTILINE):
        errors.append("RFC 8212 dilanggar: 'no bgp ebgp-requires-policy' ditemukan.")

    # 2. Wajib menolak default route & CGNAT RFC 6598 pada prefix-list masuk
    if not re.search(r"ip prefix-list \S+ .*deny 0\.0\.0\.0/0\b", joined):
        errors.append("Prefix-list belum memblokir default route 0.0.0.0/0.")
    if not re.search(r"ip prefix-list \S+ .*deny 100\.64\.0\.0/10\b", joined):
        errors.append("Prefix-list belum memblokir CGNAT RFC 6598 (100.64.0.0/10).")

    # 3. Wajib memasang route-map inbound & outbound pada BGP
    if not re.search(r"neighbor \S+ route-map \S+ in\b", joined):
        errors.append("BGP neighbor belum memasang route-map arah 'in' (RFC 8212).")
    if not re.search(r"neighbor \S+ route-map \S+ out\b", joined):
        errors.append("BGP neighbor belum memasang route-map arah 'out' (RFC 8212).")

    # 4. Wajib mengaktifkan BFD profile dengan detect-multiplier & transmit-interval
    if not re.search(r"^bfd\b", joined, re.MULTILINE):
        errors.append("Blok konfigurasi BFD tidak ditemukan.")
    if not re.search(r"neighbor \S+ bfd(\s+profile\s+\S+)?\b", joined):
        errors.append("BGP neighbor belum mengaktifkan BFD.")
    if not re.search(r"detect-multiplier\s+\d+", joined):
        errors.append("Profil BFD belum menetapkan detect-multiplier.")
    if not re.search(r"transmit-interval\s+\d+", joined):
        errors.append("Profil BFD belum menetapkan transmit-interval.")

    return errors


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    if len(args) != 1:
        print(json.dumps({"valid": False, "errors": ["Gunakan: check_frr_policy.py <file.conf>"]}))
        return 1
    try:
        with open(args[0], "r", encoding="utf-8") as fh:
            content = fh.read()
    except OSError as exc:
        print(json.dumps({"valid": False, "errors": [str(exc)]}, ensure_ascii=False))
        return 1

    errors = audit_frr_config(content)
    print(json.dumps({"valid": len(errors) == 0, "errors": errors}, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


if __name__ == "__main__":
    sys.exit(main())

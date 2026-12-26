"""Helper akuntansi kuota RFC 2869 Gigawords (>4 GB) & builder CoA RFC 5176 minedge.

Mencegah dua bug bisnis paling mahal di BNG/ISP:
1. Counter rollover 32-bit pada sesi >4 GB (wajib pakai Gigawords * 2^32 + Octets).
2. CoA/Disconnect salah sasaran pada sesi ganda (wajib sertakan Acct-Session-Id atau Framed-IP-Address).
"""

from __future__ import annotations

import ipaddress

UINT32_MOD = 1 << 32  # 4_294_967_296


def compute_total_bytes(octets: int, gigawords: int = 0) -> int:
    """Menghitung total byte 64-bit dari pasangan Octets + Gigawords."""
    if not isinstance(octets, int) or isinstance(octets, bool) or octets < 0:
        raise ValueError(f"octets harus integer >= 0 (ditemukan: {octets!r})")
    if not isinstance(gigawords, int) or isinstance(gigawords, bool) or gigawords < 0:
        raise ValueError(f"gigawords harus integer >= 0 (ditemukan: {gigawords!r})")
    if octets >= UINT32_MOD:
        raise ValueError(f"octets melebihi batas uint32 ({octets} >= {UINT32_MOD}); cek field gigawords")
    return (gigawords * UINT32_MOD) + octets


def compute_session_usage(
    acct_input_octets: int,
    acct_input_gigawords: int,
    acct_output_octets: int,
    acct_output_gigawords: int,
) -> dict[str, int]:
    """Mengembalikan ringkasan penggunaan input, output, dan total byte."""
    in_bytes = compute_total_bytes(acct_input_octets, acct_input_gigawords)
    out_bytes = compute_total_bytes(acct_output_octets, acct_output_gigawords)
    return {
        "total_input_bytes": in_bytes,
        "total_output_bytes": out_bytes,
        "total_bytes": in_bytes + out_bytes,
    }


def build_coa_request(
    username: str,
    acct_session_id: str | None = None,
    framed_ip: str | None = None,
    nas_ip: str | None = None,
    attributes: dict[str, str] | None = None,
) -> dict[str, str]:
    """Menyusun atribut CoA/Disconnect aman agar tidak salah sasaran pada sesi ganda."""
    if not username or not username.strip():
        raise ValueError("User-Name wajib diisi untuk request CoA/Disconnect.")

    session_id = (acct_session_id or "").strip()
    ip_str = (framed_ip or "").strip()
    if not session_id and not ip_str:
        raise ValueError(
            "CoA/Disconnect wajib menyertakan Acct-Session-Id atau Framed-IP-Address untuk mencegah salah sasaran."
        )

    payload: dict[str, str] = {"User-Name": username.strip()}
    if session_id:
        payload["Acct-Session-Id"] = session_id
    if ip_str:
        ipaddress.ip_address(ip_str)
        payload["Framed-IP-Address"] = ip_str
    if nas_ip:
        ipaddress.ip_address(nas_ip.strip())
        payload["NAS-IP-Address"] = nas_ip.strip()
    if attributes:
        for key, value in attributes.items():
            payload[str(key)] = str(value)
    return payload

"""Validator kontrak IPAM, CGNAT RFC 6598, CoA fail-closed & konflik fast-path minedge.

Dapat dipakai sebagai modul Python (pre-commit hook adapter Sysrepo / CI) maupun CLI:
    python3 adapters/validator/validate_contract.py --json path/to/config.json
    python3 adapters/validator/validate_contract.py --yaml configs/ipam/plan.yaml

Tidak memiliki dependensi wajib (PyYAML bersifat opsional untuk membaca file .yaml).
"""

from __future__ import annotations

import argparse
import ipaddress
import json
import sys
from typing import Any

RFC6598_NET = ipaddress.ip_network("100.64.0.0/10")
VALID_PROFILES_MVP = {"profil-1-kernel-only"}
VALID_QOS_ENGINES = {"none", "cake", "accel-shaper", "libreqos"}


def _parse_network(cidr: str, field: str, errors: list[str]):
    try:
        return ipaddress.ip_network(cidr, strict=False)
    except ValueError as exc:
        errors.append(f"{field}: CIDR tidak valid '{cidr}' ({exc})")
        return None


def validate_contract(config: dict[str, Any], allow_profil_2: bool = False) -> list[str]:
    """Mengembalikan daftar error validasi (kosong berarti lulus)."""
    errors: list[str] = []

    # 1. Kunci kernel tunggal Linux 7.3 LTS
    kernel_target = config.get("kernel_target")
    if kernel_target != "7.3-lts":
        errors.append(
            f"kernel_target harus '7.3-lts' (ditemukan: {kernel_target!r})"
        )

    # 2. Kunci cakupan MVP Profil 1
    profile = config.get("profile")
    if not allow_profil_2 and profile not in VALID_PROFILES_MVP:
        errors.append(
            f"profile '{profile}' di luar cakupan MVP (wajib 'profil-1-kernel-only' atau gunakan --allow-profil-2)"
        )

    # 3. Kumpulkan subnet IPv4/IPv6 untuk pemeriksaan overlap
    v4_allocs: list[tuple[str, ipaddress.IPv4Network]] = []
    v6_allocs: list[tuple[str, ipaddress.IPv6Network]] = []

    def register_cidr(label: str, raw: str | None) -> None:
        if not raw:
            return
        net = _parse_network(raw, label, errors)
        if net is None:
            return
        if isinstance(net, ipaddress.IPv4Network):
            v4_allocs.append((label, net))
        else:
            v6_allocs.append((label, net))

    mgmt = config.get("management") or {}
    register_cidr("management.ipv4", mgmt.get("ipv4"))
    register_cidr("management.ipv6", mgmt.get("ipv6"))

    loopbacks = config.get("loopbacks") or {}
    register_cidr("loopbacks.ipv4_pool", loopbacks.get("ipv4_pool"))

    seen_vlan_ids: set[int] = set()
    for vlan in config.get("vlans") or []:
        if not isinstance(vlan, dict):
            continue
        vid = vlan.get("id")
        if isinstance(vid, int):
            if vid in seen_vlan_ids:
                errors.append(f"VLAN ID duplikat terdeteksi: {vid}")
            seen_vlan_ids.add(vid)
        if vid == mgmt.get("vlan_id"):
            continue
        register_cidr(f"vlans[{vid}].ipv4", vlan.get("ipv4"))
        register_cidr(f"vlans[{vid}].ipv6", vlan.get("ipv6"))

    # 4. Validasi CGNAT RFC 6598 (100.64.0.0/10) & IPv6 PD
    sub_pools = config.get("subscriber_pools") or {}
    cgnat_cfg = sub_pools.get("cgnat_ipv4") or {}
    cgnat_prefix = cgnat_cfg.get("prefix")
    if cgnat_prefix:
        cgnat_net = _parse_network(cgnat_prefix, "subscriber_pools.cgnat_ipv4.prefix", errors)
        if isinstance(cgnat_net, ipaddress.IPv4Network):
            if not cgnat_net.subnet_of(RFC6598_NET):
                errors.append(
                    f"subscriber_pools.cgnat_ipv4.prefix '{cgnat_prefix}' wajib berada di dalam RFC 6598 (100.64.0.0/10)"
                )
            v4_allocs.append(("subscriber_pools.cgnat_ipv4.prefix", cgnat_net))
        elif cgnat_net is not None:
            errors.append("subscriber_pools.cgnat_ipv4.prefix harus berupa prefiks IPv4")

    pd_cfg = sub_pools.get("ipv6_pd") or {}
    pd_block = pd_cfg.get("global_block")
    pd_size = pd_cfg.get("delegation_size")
    if pd_block:
        pd_net = _parse_network(pd_block, "subscriber_pools.ipv6_pd.global_block", errors)
        if isinstance(pd_net, ipaddress.IPv6Network):
            v6_allocs.append(("subscriber_pools.ipv6_pd.global_block", pd_net))
            if pd_size is not None:
                if not isinstance(pd_size, int) or not (48 <= pd_size <= 64):
                    errors.append("subscriber_pools.ipv6_pd.delegation_size harus antara 48..64")
                elif pd_size <= pd_net.prefixlen:
                    errors.append(
                        f"delegation_size (/{pd_size}) harus lebih panjang dari global_block (/{pd_net.prefixlen})"
                    )
        elif pd_net is not None:
            errors.append("subscriber_pools.ipv6_pd.global_block harus berupa prefiks IPv6")

    # Deteksi overlap antar-subnet
    for i in range(len(v4_allocs)):
        label_a, net_a = v4_allocs[i]
        for label_b, net_b in v4_allocs[i + 1 :]:
            if net_a.overlaps(net_b):
                errors.append(f"Overlap IPv4 terdeteksi: {label_a} ({net_a}) vs {label_b} ({net_b})")

    for i in range(len(v6_allocs)):
        label_a, net_a = v6_allocs[i]
        for label_b, net_b in v6_allocs[i + 1 :]:
            if net_a.overlaps(net_b):
                errors.append(f"Overlap IPv6 terdeteksi: {label_a} ({net_a}) vs {label_b} ({net_b})")

    # 5. Validasi AAA / RADIUS & CoA fail-closed
    aaa = config.get("aaa") or {}
    bng_enabled = bool((config.get("bng") or {}).get("enabled", False))
    radius_servers = aaa.get("radius_servers") or []
    coa_enabled = bool(aaa.get("coa_enabled", True))
    coa_allowlist = aaa.get("coa_allowlist_cidrs") or []

    if bng_enabled and not radius_servers:
        errors.append("aaa.radius_servers wajib berisi minimal 1 server saat BNG aktif")
    for srv in radius_servers:
        try:
            ipaddress.ip_address(str(srv))
        except ValueError:
            errors.append(f"aaa.radius_servers: alamat IP tidak valid '{srv}'")

    if coa_enabled and (bng_enabled or coa_allowlist):
        if not coa_allowlist:
            errors.append("aaa.coa_allowlist_cidrs wajib diisi saat BNG & CoA (UDP 3799) aktif")
        for cidr in coa_allowlist:
            net = _parse_network(cidr, "aaa.coa_allowlist_cidrs", errors)
            if net is not None and net.prefixlen == 0:
                errors.append(f"Celah keamanan: coa_allowlist tidak boleh /0 ('{cidr}')")

    # 6. Validasi konflik fast-path flowtable vs QoS
    fastpath = config.get("fastpath") or {}
    flowtable_on = bool(fastpath.get("flowtable_enabled", False))
    bypass_devices = fastpath.get("bypass_devices") or []
    qos_cfg = config.get("qos") or {}
    qos_engine = qos_cfg.get("engine", "cake")
    qos_interface = qos_cfg.get("interface")

    if qos_engine not in VALID_QOS_ENGINES:
        errors.append(f"qos.engine tidak dikenal: '{qos_engine}'")

    if flowtable_on:
        if not bypass_devices:
            errors.append("fastpath.bypass_devices wajib diisi interface fisik saat flowtable aktif")
        for dev in bypass_devices:
            if str(dev).startswith("ppp"):
                errors.append(
                    f"fastpath.bypass_devices tidak boleh memakai interface virtual PPPoE: '{dev}'"
                )
        if qos_engine == "libreqos":
            errors.append("Konflik logika bisnis: matikan flowtable global saat memakai LibreQoS")
        if qos_engine in {"cake", "accel-shaper"} and bng_enabled:
            errors.append(
                "Konflik logika bisnis: trafik pelanggan BNG yang di-shape tidak boleh melewati flowtable"
            )
        if qos_engine == "cake" and qos_interface and qos_interface in bypass_devices:
            errors.append(
                f"Konflik logika bisnis: flowtable tidak boleh terpasang pada interface CAKE '{qos_interface}'"
            )

    if cgnat_cfg.get("flowtable_bypass") is True and qos_engine != "none":
        errors.append(
            "Konflik logika bisnis: subscriber_pools.cgnat_ipv4.flowtable_bypass tidak boleh true saat QoS aktif"
        )

    return errors


def _load_file(path: str, is_yaml: bool) -> dict[str, Any]:
    with open(path, "r", encoding="utf-8") as fh:
        if not is_yaml:
            return json.load(fh)
        try:
            import yaml  # type: ignore
        except ImportError as exc:
            raise RuntimeError(
                "PyYAML tidak terpasang. Instal 'pyyaml' atau gunakan input --json."
            ) from exc
        data = yaml.safe_load(fh)
        if not isinstance(data, dict):
            raise ValueError("Isi file YAML harus berupa mapping objek tingkat atas.")
        return data


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validator kontrak konfigurasi minedge")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--json", dest="json_path", help="Path file konfigurasi JSON")
    group.add_argument("--yaml", dest="yaml_path", help="Path file konfigurasi YAML (butuh PyYAML)")
    parser.add_argument("--allow-profil-2", action="store_true", help="Izinkan profil di luar MVP Profil 1")
    args = parser.parse_args(argv)

    try:
        if args.json_path:
            payload = _load_file(args.json_path, is_yaml=False)
        else:
            payload = _load_file(args.yaml_path, is_yaml=True)
    except (OSError, ValueError, RuntimeError) as exc:
        print(json.dumps({"valid": False, "errors": [str(exc)]}, ensure_ascii=False, indent=2))
        return 1

    errors = validate_contract(payload, allow_profil_2=args.allow_profil_2)
    print(json.dumps({"valid": len(errors) == 0, "errors": errors}, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


if __name__ == "__main__":
    sys.exit(main())

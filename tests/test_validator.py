"""Unit tests untuk validator kontrak IPAM/CGNAT/CoA/Fast-Path minedge.

Jalankan:
    python3 -m unittest tests/test_validator.py -v
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "adapters", "validator")))

from validate_contract import validate_contract  # noqa: E402


def base_valid_config() -> dict:
    return {
        "project": "minedge",
        "kernel_target": "7.3-lts",
        "profile": "profil-1-kernel-only",
        "management": {
            "vlan_id": 10,
            "ipv4": "10.250.0.0/24",
            "ipv6": "2001:db8:fa::/64",
        },
        "loopbacks": {"ipv4_pool": "10.255.0.0/24"},
        "vlans": [
            {"id": 10, "ipv4": "10.250.0.0/24"},
            {"id": 20, "ipv4": "10.250.20.0/30"},
            {"id": 100, "ipv4": "198.51.100.0/30", "ipv6": "2001:db8:100::/126"},
            {"id": 300, "ipv4": "10.251.0.0/22"},
        ],
        "subscriber_pools": {
            "cgnat_ipv4": {"prefix": "100.64.0.0/16", "flowtable_bypass": False},
            "ipv6_pd": {"global_block": "2001:db8:1000::/40", "delegation_size": 56},
        },
        "bng": {"enabled": True},
        "aaa": {
            "radius_servers": ["10.250.0.50"],
            "coa_enabled": True,
            "coa_allowlist_cidrs": ["10.250.0.50/32"],
        },
        "qos": {"engine": "cake"},
        "fastpath": {"flowtable_enabled": False, "bypass_devices": []},
    }


class TestMinedgeValidator(unittest.TestCase):
    def test_valid_baseline_passes(self):
        self.assertEqual(validate_contract(base_valid_config()), [])

    def test_rejects_non_7_3_kernel(self):
        cfg = base_valid_config()
        cfg["kernel_target"] = "6.12-lts"
        errs = validate_contract(cfg)
        self.assertTrue(any("7.3-lts" in e for e in errs))

    def test_rejects_profil_2_without_flag(self):
        cfg = base_valid_config()
        cfg["profile"] = "profil-2-vpp-dpdk"
        self.assertTrue(any("MVP" in e for e in validate_contract(cfg)))
        self.assertEqual(validate_contract(cfg, allow_profil_2=True), [])

    def test_rejects_cgnat_outside_rfc6598(self):
        cfg = base_valid_config()
        cfg["subscriber_pools"]["cgnat_ipv4"]["prefix"] = "192.168.100.0/24"
        self.assertTrue(any("RFC 6598" in e for e in validate_contract(cfg)))

    def test_detects_ipv4_overlap(self):
        cfg = base_valid_config()
        cfg["vlans"].append({"id": 99, "ipv4": "10.250.0.128/25"})
        self.assertTrue(any("Overlap IPv4" in e for e in validate_contract(cfg)))

    def test_detects_ipv6_overlap(self):
        cfg = base_valid_config()
        cfg["vlans"].append({"id": 101, "ipv6": "2001:db8:1000:ff00::/56"})
        self.assertTrue(any("Overlap IPv6" in e for e in validate_contract(cfg)))

    def test_rejects_invalid_ipv6_pd_size(self):
        cfg = base_valid_config()
        cfg["subscriber_pools"]["ipv6_pd"]["global_block"] = "2001:db8:1000::/56"
        cfg["subscriber_pools"]["ipv6_pd"]["delegation_size"] = 56
        self.assertTrue(any("delegation_size" in e for e in validate_contract(cfg)))

    def test_rejects_empty_coa_allowlist_and_wildcard(self):
        cfg = base_valid_config()
        cfg["aaa"]["coa_allowlist_cidrs"] = []
        self.assertTrue(any("coa_allowlist" in e for e in validate_contract(cfg)))

        cfg["aaa"]["coa_allowlist_cidrs"] = ["0.0.0.0/0"]
        self.assertTrue(any("/0" in e for e in validate_contract(cfg)))

    def test_rejects_flowtable_with_bng_shaper_and_pppoe_dev(self):
        cfg = base_valid_config()
        cfg["fastpath"] = {"flowtable_enabled": True, "bypass_devices": ["pppoe-01"]}
        errs = validate_contract(cfg)
        self.assertTrue(any("pppoe" in e for e in errs))
        self.assertTrue(any("BNG" in e for e in errs))

    def test_rejects_flowtable_with_libreqos(self):
        cfg = base_valid_config()
        cfg["qos"]["engine"] = "libreqos"
        cfg["fastpath"] = {"flowtable_enabled": True, "bypass_devices": ["eth0", "eth1"]}
        self.assertTrue(any("LibreQoS" in e for e in validate_contract(cfg)))

    def test_rejects_cgnat_flowtable_bypass_with_active_qos(self):
        cfg = base_valid_config()
        cfg["subscriber_pools"]["cgnat_ipv4"]["flowtable_bypass"] = True
        self.assertTrue(any("flowtable_bypass" in e for e in validate_contract(cfg)))

    def test_rejects_duplicate_vlan_id(self):
        cfg = base_valid_config()
        cfg["vlans"].append({"id": 300, "ipv4": "10.252.0.0/24"})
        self.assertTrue(any("duplikat" in e for e in validate_contract(cfg)))

    def test_rejects_invalid_radius_server_ip(self):
        cfg = base_valid_config()
        cfg["aaa"]["radius_servers"] = ["not-an-ip"]
        self.assertTrue(any("alamat IP tidak valid" in e for e in validate_contract(cfg)))

    def test_rejects_flowtable_on_cake_interface_without_bng(self):
        cfg = base_valid_config()
        cfg["bng"]["enabled"] = False
        cfg["qos"] = {"engine": "cake", "interface": "eth0"}
        cfg["fastpath"] = {"flowtable_enabled": True, "bypass_devices": ["eth0", "eth1"]}
        self.assertTrue(any("interface CAKE" in e for e in validate_contract(cfg)))


if __name__ == "__main__":
    unittest.main()

"""Unit tests untuk artefak Langkah 3, 4, dan 5 minedge.

Jalankan:
    python3 -m unittest tests/test_steps_3_4_5.py -v
"""

import json
import os
import re
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "adapters", "validator"))
sys.path.insert(0, os.path.join(ROOT, "adapters", "billing"))

from accounting import build_coa_request, compute_session_usage, compute_total_bytes  # noqa: E402
from check_frr_policy import audit_frr_config  # noqa: E402


def read_text(rel_path: str) -> str:
    with open(os.path.join(ROOT, rel_path), "r", encoding="utf-8") as fh:
        return fh.read()


class TestLangkah3FrrPolicy(unittest.TestCase):
    def test_minedge_frr_config_passes_policy_audit(self):
        self.assertEqual(audit_frr_config(read_text("configs/frr/minedge-01.conf")), [])

    def test_rejects_disabled_rfc8212(self):
        bad = read_text("configs/frr/minedge-01.conf") + "\nno bgp ebgp-requires-policy\n"
        self.assertTrue(any("RFC 8212" in e for e in audit_frr_config(bad)))

    def test_rejects_missing_cgnat_deny(self):
        bad = read_text("configs/frr/minedge-01.conf").replace("100.64.0.0/10", "192.0.2.0/24")
        self.assertTrue(any("100.64.0.0/10" in e for e in audit_frr_config(bad)))

    def test_rejects_missing_bfd(self):
        bad = "\n".join(
            line for line in read_text("configs/frr/minedge-01.conf").splitlines() if "bfd" not in line
        )
        self.assertTrue(any("BFD" in e for e in audit_frr_config(bad)))


class TestLangkah4CoreIpServices(unittest.TestCase):
    def test_kea_dhcp4_is_kea3_compliant_and_matches_plan(self):
        data = json.loads(read_text("configs/kea/kea-dhcp4.conf"))["Dhcp4"]
        self.assertIn("control-sockets", data)
        self.assertIsInstance(data["control-sockets"], list)
        self.assertNotIn("control-socket", data)
        self.assertIn("ddns-qualifying-suffix", data)
        subnets = data["subnet4"]
        self.assertGreaterEqual(len(subnets), 2)
        seen_ids = set()
        for sub in subnets:
            self.assertIn("id", sub)
            self.assertNotIn(sub["id"], seen_ids)
            seen_ids.add(sub["id"])
        cidrs = {s["subnet"] for s in subnets}
        self.assertIn("10.250.0.0/24", cidrs)
        self.assertIn("10.251.0.0/22", cidrs)

    def test_kea_dhcp6_is_kea3_compliant(self):
        data = json.loads(read_text("configs/kea/kea-dhcp6.conf"))["Dhcp6"]
        self.assertIn("control-sockets", data)
        self.assertIsInstance(data["control-sockets"], list)
        self.assertNotIn("control-socket", data)
        self.assertTrue(all("id" in s for s in data["subnet6"]))
        self.assertEqual(data["subnet6"][0]["subnet"], "2001:db8:fa::/64")

    def test_unbound_prevents_open_resolver_and_enables_dnssec(self):
        cfg = read_text("configs/unbound/minedge.conf")
        self.assertIn('chroot: ""', cfg)
        self.assertIn("interface: 2001:db8:fa::1", cfg)
        self.assertIn("access-control: 2001:db8:fa::/64 allow", cfg)
        self.assertIn("access-control: 2001:db8:1000::/40 allow", cfg)
        self.assertIn("access-control: 0.0.0.0/0 refuse", cfg)
        self.assertIn("access-control: ::0/0 refuse", cfg)
        self.assertIn("qname-minimisation: yes", cfg)
        self.assertIn("auto-trust-anchor-file:", cfg)
        self.assertNotIn("interface: 0.0.0.0", cfg)


class TestLangkah5BngBilling(unittest.TestCase):
    def test_accel_ppp_hardening_and_redundancy(self):
        cfg = read_text("configs/accel-ppp/accel-ppp.conf")
        self.assertIn("mtu=1492", cfg)
        self.assertIn("min-mtu=1280", cfg)
        self.assertIn("acct-interim-interval=300", cfg)
        self.assertIn("acct-interim-jitter=60", cfg)
        self.assertIn("require-nas-identification=1", cfg)
        self.assertNotIn("dae-server=0.0.0.0:", cfg)
        self.assertIn("dae-server=10.250.0.1:3799,", cfg)
        radius_servers = re.findall(r"^server=", cfg, re.MULTILINE)
        self.assertGreaterEqual(len(radius_servers), 2)
        self.assertIn("delegate=2001:db8:1000::/40,56", cfg)
        self.assertIn("ip-pool=cgnat-pool", cfg)
        self.assertIn("gw-ip-address=100.64.0.1/16", cfg)

    def test_freeradius_blastradius_mitigation(self):
        cfg = read_text("configs/freeradius/clients.conf")
        self.assertGreaterEqual(cfg.count("require_message_authenticator = yes"), 2)

    def test_gigawords_over_4gb_accuracy(self):
        # 3 * 2^32 + 500 = 12_884_902_388 byte (~12 GB)
        self.assertEqual(compute_total_bytes(500, 3), 12_884_902_388)
        usage = compute_session_usage(1024, 2, 2048, 5)
        self.assertEqual(usage["total_input_bytes"], 2 * (1 << 32) + 1024)
        self.assertEqual(usage["total_output_bytes"], 5 * (1 << 32) + 2048)
        self.assertEqual(usage["total_bytes"], usage["total_input_bytes"] + usage["total_output_bytes"])

    def test_gigawords_rejects_invalid_inputs(self):
        with self.assertRaises(ValueError):
            compute_total_bytes(-1, 0)
        with self.assertRaises(ValueError):
            compute_total_bytes(1 << 32, 0)
        with self.assertRaises(ValueError):
            compute_total_bytes(0, -2)

    def test_coa_builder_requires_session_or_ip(self):
        with self.assertRaises(ValueError):
            build_coa_request(username="budi@minedge")
        payload = build_coa_request(
            username="budi@minedge",
            acct_session_id="sess-001",
            framed_ip="100.64.0.25",
            nas_ip="10.255.0.1",
        )
        self.assertEqual(payload["Acct-Session-Id"], "sess-001")
        self.assertEqual(payload["Framed-IP-Address"], "100.64.0.25")


class TestCrossFileConsistency(unittest.TestCase):
    def test_nftables_matches_services_and_backup_coa(self):
        nft = read_text("configs/nftables/minedge.nft")
        plan = read_text("configs/ipam/plan.yaml")
        self.assertIn("10.250.0.50/32", nft)
        self.assertIn("10.250.0.51/32", nft)
        self.assertIn("10.250.0.51", plan)
        # DNS (53), NTP (123), DHCPv6-PD (547) dan interface ppp*/ipoe* wajib diizinkan
        self.assertIn("udp dport { 53, 123 } accept", nft)
        self.assertIn("udp dport 547 accept", nft)
        self.assertIn('"ipoe*"', nft)
        self.assertIn('"ppp*"', nft)


if __name__ == "__main__":
    unittest.main()

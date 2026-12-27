"""Unit tests artefak konfigurasi Langkah 4, 5, dan konsistensi lintas file minedge.

Catatan: uji unit validator FRR RFC 8212 & akuntansi Gigawords/CoA telah dipindah ke
crate Rust `adapters/rust/minedge-agent/` (`src/frr.rs` & `src/billing.rs`).
"""

import json
import os
import re
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def read_text(rel_path: str) -> str:
    with open(os.path.join(ROOT, rel_path), "r", encoding="utf-8") as fh:
        return fh.read()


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

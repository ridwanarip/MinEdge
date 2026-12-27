"""Unit tests artefak konfigurasi Langkah 6 dan 7 minedge.

Catatan: uji unit engine transaksi & `commit-confirm` telah dipindah ke crate Rust
`adapters/rust/minedge-agent/src/transaction.rs`.
"""

import csv
import io
import os
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def read_text(rel_path: str) -> str:
    with open(os.path.join(ROOT, rel_path), "r", encoding="utf-8") as fh:
        return fh.read()


class TestLangkah6QoS(unittest.TestCase):
    def test_libreqos_shaped_devices_has_16_columns(self):
        rows = list(csv.reader(io.StringIO(read_text("configs/libreqos/ShapedDevices.csv.example"))))
        self.assertGreaterEqual(len(rows), 2)
        self.assertEqual(len(rows[0]), 16)
        self.assertEqual(len(rows[1]), 16)
        self.assertEqual(rows[0][15], "SQM Override")
        self.assertIn("100.64.", rows[1][6])


class TestLangkah7VpnHaOpenNds(unittest.TestCase):
    def test_swanctl_uses_modern_aead_and_x25519(self):
        cfg = read_text("configs/swanctl/minedge-ikev2.conf")
        self.assertIn("aes256gcm16-prfsha384-x25519", cfg)
        self.assertIn("version = 2", cfg)
        for weak in ("sha1", "modp1024", "3des"):
            self.assertNotIn(weak, cfg)

    def test_ha_keepalived_conntrackd_and_nft_alignment(self):
        ka = read_text("configs/ha/keepalived.conf")
        ct = read_text("configs/ha/conntrackd.conf")
        nft = read_text("configs/nftables/minedge.nft")
        self.assertIn("interface eth3", ka)
        self.assertIn("unicast_src_ip 10.250.20.1", ka)
        self.assertIn("MINEDGE_HA_BFD weight -50", ka)
        self.assertIn("Interface eth3", ct)
        self.assertIn("Port 3780", ct)
        self.assertIn("iifname $HA_IF udp dport { 3780, 3784, 3785, 4784 } accept", nft)
        self.assertIn("udp dport { 500, 4500, 51820 } accept", nft)
        self.assertIn("ip protocol esp accept", nft)
        self.assertIn('iifname "wg0"', nft)
        self.assertIn("meta ipsec exists", nft)
        self.assertIn("rt ipsec exists", nft)
        self.assertIn("tcp dport 2050 accept", nft)

    def test_opennds_links_to_radius_and_hotspot_interface(self):
        cfg = read_text("configs/opennds/opennds.conf")
        self.assertIn("gatewayinterface 'br-lan.300'", cfg)
        self.assertIn("gatewayaddress '10.251.0.1'", cfg)
        self.assertIn("binauth", cfg)


if __name__ == "__main__":
    unittest.main()

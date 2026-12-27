"""Unit tests untuk artefak Langkah 6, 7, dan 8 minedge.

Jalankan:
    python3 -m unittest tests/test_steps_6_7_8.py -v
"""

import csv
import io
import os
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "adapters", "mgmt"))
sys.path.insert(0, os.path.join(ROOT, "tests"))

from test_validator import base_valid_config  # noqa: E402
from transaction import TransactionManager  # noqa: E402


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


class TestLangkah8TransactionManager(unittest.TestCase):
    def test_rejects_invalid_candidate_before_calling_adapters(self):
        applied = []
        txm = TransactionManager(
            base_valid_config(),
            apply_hooks={"nft": lambda c: applied.append(c)},
        )
        bad = base_valid_config()
        bad["subscriber_pools"]["cgnat_ipv4"]["prefix"] = "192.168.50.0/24"
        res = txm.commit(bad, operator="admin")
        self.assertFalse(res.ok)
        self.assertEqual(res.status, "rejected")
        self.assertEqual(applied, [])

    def test_rejects_invalid_frr_before_applying(self):
        applied = []
        txm = TransactionManager(
            base_valid_config(),
            apply_hooks={"frr": lambda c: applied.append(c)},
        )
        bad_frr = read_text("configs/frr/minedge-01.conf") + "\nno bgp ebgp-requires-policy\n"
        res = txm.commit(base_valid_config(), operator="admin", frr_config_text=bad_frr)
        self.assertFalse(res.ok)
        self.assertEqual(res.status, "rejected")
        self.assertEqual(applied, [])

    def test_rolls_back_when_one_adapter_fails(self):
        calls = []

        def ok_hook(cfg):
            calls.append(("nft", cfg["aaa"]["acct_interim_interval_sec"]))

        def fail_hook(_cfg):
            calls.append(("kea", "fail"))
            raise RuntimeError("kea JSON syntax error")

        def untouched_hook(_cfg):
            calls.append(("accel", "should-not-run"))

        base = base_valid_config()
        base["aaa"]["acct_interim_interval_sec"] = 300
        txm = TransactionManager(
            base,
            apply_hooks={"nft": ok_hook, "kea": fail_hook, "accel": untouched_hook},
        )
        cand = base_valid_config()
        cand["aaa"]["acct_interim_interval_sec"] = 600
        res = txm.commit(cand, operator="admin")
        self.assertFalse(res.ok)
        self.assertEqual(res.status, "rolled_back")
        self.assertEqual(txm.running["aaa"]["acct_interim_interval_sec"], 300)
        self.assertEqual(calls, [("nft", 600), ("kea", "fail"), ("nft", 300)])

    def test_commit_confirm_and_auto_rollback_on_timeout(self):
        now = [100.0]
        seen = []
        base = base_valid_config()
        base["aaa"]["acct_interim_interval_sec"] = 300
        txm = TransactionManager(
            base,
            apply_hooks={"accel": lambda c: seen.append(c["aaa"]["acct_interim_interval_sec"])},
            clock=lambda: now[0],
        )
        cand = base_valid_config()
        cand["aaa"]["acct_interim_interval_sec"] = 600

        res = txm.commit(cand, operator="admin", confirm_timeout_sec=300)
        self.assertTrue(res.ok)
        self.assertEqual(res.status, "awaiting_confirm")
        self.assertTrue(txm.has_pending_confirm)

        # Belum kedaluwarsa pada +100 detik
        now[0] = 200.0
        self.assertIsNone(txm.rollback_if_expired())

        # Kedaluwarsa pada +301 detik -> otomatis rollback ke 300
        now[0] = 401.0
        rb = txm.rollback_if_expired()
        self.assertIsNotNone(rb)
        self.assertEqual(rb.status, "rolled_back")
        self.assertEqual(txm.running["aaa"]["acct_interim_interval_sec"], 300)
        self.assertEqual(seen, [600, 300])

    def test_commit_confirm_persists_when_confirmed_in_time(self):
        now = [0.0]
        base = base_valid_config()
        base["aaa"]["acct_interim_interval_sec"] = 300
        txm = TransactionManager(base, clock=lambda: now[0])
        cand = base_valid_config()
        cand["aaa"]["acct_interim_interval_sec"] = 600

        txm.commit(cand, operator="admin", confirm_timeout_sec=300)
        now[0] = 60.0
        conf = txm.confirm(operator="admin")
        self.assertTrue(conf.ok)
        self.assertEqual(conf.status, "confirmed")
        self.assertFalse(txm.has_pending_confirm)
        self.assertEqual(txm.running["aaa"]["acct_interim_interval_sec"], 600)

    def test_persist_and_recover_commit_confirm_across_restart(self):
        import stat
        import tempfile

        now = [1_760_000_000.0]
        with tempfile.TemporaryDirectory() as tmpdir:
            state_file = os.path.join(tmpdir, "tx_state.json")
            base = base_valid_config()
            base["aaa"]["acct_interim_interval_sec"] = 300
            txm1 = TransactionManager(base, clock=lambda: now[0], state_path=state_file)

            cand = base_valid_config()
            cand["aaa"]["acct_interim_interval_sec"] = 600
            res = txm1.commit(cand, operator="admin", confirm_timeout_sec=300)
            self.assertEqual(res.status, "awaiting_confirm")

            # Pastikan file state bermode 0600 (tidak world-readable)
            mode = stat.S_IMODE(os.stat(state_file).st_mode)
            self.assertEqual(mode, 0o600)

            # Simulasi restart proses setelah 301 detik (instance baru membaca state_file)
            now[0] = 1_760_000_301.0
            rolled_to = []
            txm2 = TransactionManager(
                base,
                apply_hooks={"accel": lambda c: rolled_to.append(c["aaa"]["acct_interim_interval_sec"])},
                clock=lambda: now[0],
                state_path=state_file,
            )
            self.assertTrue(txm2.has_pending_confirm)
            rb = txm2.rollback_if_expired()
            self.assertIsNotNone(rb)
            self.assertEqual(rb.status, "rolled_back")
            self.assertEqual(txm2.running["aaa"]["acct_interim_interval_sec"], 300)
            self.assertEqual(rolled_to, [300])


if __name__ == "__main__":
    unittest.main()

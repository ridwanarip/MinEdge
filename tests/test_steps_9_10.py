"""Unit tests untuk artefak Langkah 9 & 10 minedge.

Jalankan:
    python3 -m unittest tests/test_steps_9_10.py -v
"""

import os
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def read_text(rel_path: str) -> str:
    with open(os.path.join(ROOT, rel_path), "r", encoding="utf-8") as fh:
        return fh.read()


class TestLangkah9TelemetryHardening(unittest.TestCase):
    def test_pmacct_is_offbox_ipfix_v10_with_loop_filter(self):
        cfg = read_text("configs/pmacct/pmacctd.conf")
        self.assertIn("plugins: nfprobe", cfg)
        self.assertIn("nfprobe_version: 10", cfg)
        self.assertIn("nfprobe_receiver: 10.250.0.60:4739", cfg)
        self.assertIn("nfprobe_source_ip: 10.255.0.1", cfg)
        self.assertIn("not port 4739", cfg)
        for local_db in ("sqlite", "mysql", "pgsql"):
            self.assertNotIn(local_db, cfg)

    def test_systemd_hardening_dropin(self):
        cfg = read_text("configs/systemd/minedge-hardening.conf")
        for opt in (
            "NoNewPrivileges=true",
            "ProtectSystem=strict",
            "PrivateTmp=true",
            "ProtectHome=true",
            "RestrictSUIDSGID=true",
            "LockPersonality=true",
        ):
            self.assertIn(opt, cfg)

    def test_minedge_agent_service_hardening(self):
        cfg = read_text("configs/systemd/minedge-agent.service")
        for opt in (
            "DynamicUser=true",
            "StateDirectory=minedge-agent",
            "NoNewPrivileges=true",
            "ProtectSystem=strict",
            "PrivateDevices=true",
            "MemoryDenyWriteExecute=true",
            "CapabilityBoundingSet=",
            "SystemCallFilter=@system-service",
        ):
            self.assertIn(opt, cfg)

    def test_yang_instance_examples_are_valid_json(self):
        import json

        valid = json.loads(read_text("yang-models/examples/valid-profil-1.json"))
        root = valid["minedge-services:minedge-services"]
        self.assertFalse(root["fastpath"]["flowtable-enabled"])
        self.assertEqual(root["qos"]["engine"], "cake")
        self.assertEqual(root["bng"]["cgnat-pool"], "100.64.0.0/16")

        bad_qos = json.loads(read_text("yang-models/examples/invalid-libreqos-flowtable.json"))
        bad_root = bad_qos["minedge-services:minedge-services"]
        self.assertTrue(bad_root["fastpath"]["flowtable-enabled"])
        self.assertEqual(bad_root["qos"]["engine"], "libreqos")

        bad_coa = json.loads(read_text("yang-models/examples/invalid-bng-no-coa-allowlist.json"))
        bad_bng = bad_coa["minedge-services:minedge-services"]["bng"]
        self.assertTrue(bad_bng["enabled"])
        self.assertNotIn("coa-allowlist", bad_bng["radius"])


class TestLangkah10ImmutableImage(unittest.TestCase):
    def test_mkosi_uses_trixie_uki_and_package_directories(self):
        cfg = read_text("image-builder/mkosi.conf")
        self.assertIn("Release=trixie", cfg)
        self.assertIn("Bootloader=systemd-boot", cfg)
        self.assertNotIn("Bootable=yes", cfg)
        self.assertIn("UnifiedKernelImages=unsigned", cfg)
        self.assertNotIn("UnifiedKernelImages=yes", cfg)
        self.assertIn("PackageDirectories=packages-7.3-lts", cfg)
        self.assertNotIn("ExtraTrees=", cfg)

    def test_repart_ab_layout_uses_erofs_and_empty_standby(self):
        root_a = read_text("image-builder/mkosi.repart/30-root-a.conf")
        root_b = read_text("image-builder/mkosi.repart/40-root-b.conf")
        var_p = read_text("image-builder/mkosi.repart/50-var.conf")
        self.assertIn("Format=erofs", root_a)
        self.assertIn("ReadOnly=yes", root_a)
        self.assertIn("Label=minedge_root_0.1.0", root_a)
        self.assertIn("Label=_empty", root_b)
        self.assertIn("GrowFileSystem=yes", var_p)

    def test_sysupdate_transfers_verify_and_assess_boot(self):
        root_tr = read_text("image-builder/sysupdate.d/50-root.transfer")
        uki_tr = read_text("image-builder/sysupdate.d/60-uki.transfer")
        self.assertIn("Verify=yes", root_tr)
        self.assertIn("InstancesMax=2", root_tr)
        self.assertNotIn("CurrentSymlink=", root_tr)
        self.assertIn("Verify=yes", uki_tr)
        self.assertIn("TriesLeft=3", uki_tr)
        self.assertIn("InstancesMax=2", uki_tr)


if __name__ == "__main__":
    unittest.main()

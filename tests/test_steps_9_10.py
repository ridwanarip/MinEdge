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

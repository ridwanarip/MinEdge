"""Uji end-to-end keselarasan lintas subsistem minedge (Langkah 4–10).

Memvalidasi invarian logika bisnis dari referensi terbaru:
- Kea 3.0.x (DHCPv4/v6) + Unbound DNSSEC & anti-open-resolver
- Accel-PPP + FreeRADIUS + RFC 2869 Gigawords (>4 GB) + RFC 5176 CoA
- CAKE / nftables flowtable bypass exclusion
- Keepalived + BFD bobot negatif + conntrackd FTFW di link HA khusus
- systemd-sysupdate + Automatic Boot Assessment (TriesLeft=3, ProtectVersion=%A)
- systemd hardening & watchdog rollback commit-confirm
"""

import json
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent


def read_text(rel_path: str) -> str:
    return (ROOT / rel_path).read_text(encoding="utf-8")


class TestKeaAndUnboundAlignment(unittest.TestCase):
    def test_kea_control_sockets_and_dns_match_unbound(self):
        kea4 = json.loads(read_text("configs/kea/kea-dhcp4.conf"))["Dhcp4"]
        kea6 = json.loads(read_text("configs/kea/kea-dhcp6.conf"))["Dhcp6"]
        unbound = read_text("configs/unbound/minedge.conf")

        self.assertIsInstance(kea4["control-sockets"], list)
        self.assertIsInstance(kea6["control-sockets"], list)
        self.assertEqual(kea4["ddns-qualifying-suffix"], "minedge.local")
        self.assertEqual(kea6["ddns-qualifying-suffix"], "minedge.local")

        # Seluruh DNS server yang dibagikan Kea wajib di-bind & diizinkan di Unbound.
        for subnet in kea4["subnet4"]:
            for opt in subnet.get("option-data", []):
                if opt["name"] == "domain-name-servers":
                    self.assertIn(f"interface: {opt['data']}", unbound)
        for subnet in kea6["subnet6"]:
            for opt in subnet.get("option-data", []):
                if opt["name"] == "dns-servers":
                    self.assertIn(f"interface: {opt['data']}", unbound)

        self.assertIn("access-control: 0.0.0.0/0 refuse", unbound)
        self.assertIn("access-control: ::0/0 refuse", unbound)
        self.assertIn("qname-minimisation: yes", unbound)
        self.assertIn('auto-trust-anchor-file: "/var/lib/unbound/root.key"', unbound)


class TestBngRadiusAndCoa(unittest.TestCase):
    def test_accel_ppp_interim_jitter_dual_radius_and_dae(self):
        accel = read_text("configs/accel-ppp/accel-ppp.conf")
        nft = read_text("configs/nftables/minedge.nft")

        m_int = re.search(r"^acct-interim-interval=(\d+)$", accel, re.MULTILINE)
        self.assertIsNotNone(m_int)
        interval = int(m_int.group(1))
        self.assertGreaterEqual(interval, 60)
        self.assertLessEqual(interval, 900)

        m_jit = re.search(r"^acct-interim-jitter=(\d+)$", accel, re.MULTILINE)
        self.assertIsNotNone(m_jit)
        self.assertGreater(int(m_jit.group(1)), 0)

        servers = re.findall(r"^server=([^,\s]+)", accel, re.MULTILINE)
        self.assertGreaterEqual(len(servers), 2)
        self.assertIn(",backup", accel)

        m_dae = re.search(r"^dae-server=([^,\s]+)", accel, re.MULTILINE)
        self.assertIsNotNone(m_dae)
        self.assertFalse(m_dae.group(1).startswith("0.0.0.0"))
        self.assertTrue(m_dae.group(1).endswith(":3799"))

        self.assertIn("min-mtu=1280", accel)
        self.assertIn("mtu=1492", accel)
        self.assertIn("ip saddr @coa_allowlist_v4 udp dport 3799 accept", nft)

    def test_sql_gigawords_view_handles_64bit_and_ipv6_pd(self):
        sql = read_text("configs/freeradius/sql_gigawords_view.sql").lower()
        self.assertIn("4294967296", sql)
        self.assertIn("acctinputgigawords", sql)
        self.assertIn("acctoutputgigawords", sql)
        self.assertIn("acctsessionid", sql)
        self.assertIn("framedipv6prefix", sql)
        self.assertIn("delegatedipv6prefix", sql)


class TestHaFailoverConsistency(unittest.TestCase):
    def test_keepalived_conntrackd_and_nftables_agree(self):
        ka = read_text("configs/ha/keepalived.conf")
        ct = read_text("configs/ha/conntrackd.conf")
        nft = read_text("configs/nftables/minedge.nft")

        self.assertRegex(ka, r"MINEDGE_HA_BFD\s+weight\s+-\d+")
        self.assertIn("unicast_src_ip 10.250.20.1", ka)
        self.assertIn("10.250.20.2", ka)
        self.assertIn("interface eth3", ka)

        self.assertIn("Mode FTFW", ct)
        self.assertIn("Interface eth3", ct)
        self.assertIn("IPv4_address 10.250.20.1", ct)
        self.assertIn("IPv4_Destination_Address 10.250.20.2", ct)
        self.assertIn("Port 3780", ct)
        self.assertIn("NetlinkBufferSize 2097152", ct)

        self.assertIn("iifname $HA_IF ip protocol vrrp accept", nft)
        self.assertIn("3780", nft)
        self.assertIn("3784", nft)


class TestSystemdAndImmutableAb(unittest.TestCase):
    def test_rollback_watchdog_service_and_timer(self):
        svc = read_text("configs/systemd/minedge-agent-rollback.service")
        tmr = read_text("configs/systemd/minedge-agent-rollback.timer")
        for directive in (
            "NoNewPrivileges=true",
            "ProtectSystem=strict",
            "PrivateTmp=true",
            "ProtectHome=true",
            "LockPersonality=true",
            "check-rollback",
        ):
            self.assertIn(directive, svc)
        self.assertIn("Unit=minedge-agent-rollback.service", tmr)
        self.assertIn("OnUnitActiveSec=", tmr)

    def test_sysupdate_automatic_boot_assessment(self):
        mkosi = read_text("image-builder/mkosi.conf")
        root_tr = read_text("image-builder/sysupdate.d/50-root.transfer")
        uki_tr = read_text("image-builder/sysupdate.d/60-uki.transfer")

        for pkg in ("systemd-boot", "systemd-repart", "systemd-sysupdate"):
            self.assertIn(pkg, mkosi)
        self.assertIn("ProtectVersion=%A", root_tr)
        self.assertIn("Verify=yes", root_tr)
        self.assertIn("InstancesMax=2", root_tr)

        self.assertIn("ProtectVersion=%A", uki_tr)
        self.assertIn("TriesLeft=3", uki_tr)
        self.assertIn("Verify=yes", uki_tr)
        self.assertIn("InstancesMax=2", uki_tr)


class TestWebConsoleAndSecrets(unittest.TestCase):
    def test_console_module_present_and_no_pat_in_repo_configs(self):
        console_js = read_text("console.mjs")
        preview_js = read_text("preview.mjs")
        self.assertIn("/console", preview_js)
        self.assertIn("/api/restconf/", preview_js)
        self.assertIn("409 Conflict", console_js)
        self.assertIn("4294967296n", console_js)
        for rel in ("console.mjs", "preview.mjs", ".github/workflows/ci.yml"):
            self.assertNotIn("github_pat_", read_text(rel))


if __name__ == "__main__":
    unittest.main()

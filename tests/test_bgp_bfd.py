"""Pengujian otomatis BGP & BFD untuk topologi Containerlab minedge.

Jalankan setelah `containerlab deploy -t topologies/lab-bgp-bfd.clab.yml`:
    pytest tests/test_bgp_bfd.py
"""

import json
import subprocess
import pytest

MINEDGE_CONTAINER = "clab-minedge-lab-minedge-01"
UPSTREAM_CONTAINER = "clab-minedge-lab-isp-upstream-01"


def vtysh_json(container: str, command: str):
    cmd = ["docker", "exec", container, "vtysh", "-c", f"{command} json"]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=10)
    if proc.returncode != 0:
        pytest.fail(f"Gagal menjalankan {cmd}: {proc.stderr.strip()}")
    return json.loads(proc.stdout)


def test_bgp_session_established():
    data = vtysh_json(MINEDGE_CONTAINER, "show bgp ipv4 unicast summary")
    peers = data.get("peers", {})
    assert "198.51.100.2" in peers, f"Peer 198.51.100.2 tidak ditemukan: {peers.keys()}"
    assert peers["198.51.100.2"].get("state") == "Established"


def test_bfd_peer_up():
    peers = vtysh_json(MINEDGE_CONTAINER, "show bfd peers")
    matched = [p for p in peers if p.get("peer") == "198.51.100.2"]
    assert matched, "Sesi BFD ke 198.51.100.2 tidak ditemukan"
    assert matched[0].get("status") == "up"


def test_upstream_receives_client_prefix():
    routes = vtysh_json(UPSTREAM_CONTAINER, "show ip route 203.0.113.0/24")
    assert "203.0.113.0/24" in routes, "Upstream belum menerima prefiks 203.0.113.0/24"


def test_no_bogon_or_cgnat_leaked():
    for forbidden in ("10.255.0.1/32", "100.64.0.0/16"):
        routes = vtysh_json(UPSTREAM_CONTAINER, f"show ip route {forbidden}")
        assert forbidden not in routes, f"Kebocoran prefiks terlarang (RFC 8212): {forbidden}"

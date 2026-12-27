#!/usr/bin/env bash
# minedge — Uji Live End-to-End RESTCONF (RFC 8040) & Commit-Confirm Auto-Rollback
# Penggunaan:
#   ./scripts/test-restconf-live.sh

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="${ROOT_DIR}/adapters/rust/minedge-agent/Cargo.toml"

for bin in cargo python3; do
  if ! command -v "${bin}" >/dev/null 2>&1; then
    echo "[SKIP] ${bin} belum terpasang"
    exit 0
  fi
done

TMP_DIR="$(mktemp -d)"
STATE_FILE="${TMP_DIR}/tx_state.json"
RENDER_DIR="${TMP_DIR}/rendered"
SERVER_LOG="${TMP_DIR}/server.log"
export MINEDGE_RESTCONF_TOKEN="ci-ephemeral-token-$$"

PORT="$(python3 -c '
import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
print(s.getsockname()[1])
s.close()
')"

cargo build --quiet --manifest-path "${MANIFEST}"
BIN="${ROOT_DIR}/adapters/rust/minedge-agent/target/debug/minedge-agent"

"${BIN}" serve \
  --bind "127.0.0.1:${PORT}" \
  --state "${STATE_FILE}" \
  --render-dir "${RENDER_DIR}" \
  --token-env MINEDGE_RESTCONF_TOKEN \
  >"${SERVER_LOG}" 2>&1 &
PID=$!

cleanup() {
  kill "${PID}" >/dev/null 2>&1 || true
  wait "${PID}" >/dev/null 2>&1 || true
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

python3 - "${PORT}" "${MINEDGE_RESTCONF_TOKEN}" <<'PY'
import json
import sys
import time
import urllib.error
import urllib.request

port = int(sys.argv[1])
token = sys.argv[2]
base = f"http://127.0.0.1:{port}"

def req(method, path, body=None, auth=True):
    headers = {}
    if auth:
        headers["Authorization"] = f"Bearer {token}"
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/yang-data+json"
    r = urllib.request.Request(f"{base}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read().decode("utf-8"))

# Tunggu server siap
for _ in range(40):
    try:
        code, data = req("GET", "/health", auth=False)
        if code == 200 and data.get("status") == "ok":
            break
    except Exception:
        time.sleep(0.1)
else:
    raise RuntimeError("Server RESTCONF tidak siap tepat waktu")

# 1. Fail-closed auth check
code, _ = req("GET", "/restconf/data/minedge-services:minedge", auth=False)
assert code == 401, f"Harusnya 401 tanpa bearer token, dapat {code}"

# 2. Ambil baseline running config
code, running_wrap = req("GET", "/restconf/data/minedge-services:minedge")
assert code == 200
cfg = running_wrap["minedge-services:minedge"]
assert cfg["aaa"]["acct_interim_interval_sec"] == 300

# 3. Validate menolak CGNAT RFC 1918
bad_cfg = json.loads(json.dumps(cfg))
bad_cfg["subscriber_pools"]["cgnat_ipv4"]["prefix"] = "192.168.10.0/24"
code, val_out = req("POST", "/restconf/operations/ietf-netconf:validate", {"input": {"config": bad_cfg}})
assert code == 400 and not val_out["ietf-netconf:output"]["valid"], (code, val_out)

# 4. Commit-confirm timeout 2s dengan persist-id
cand = json.loads(json.dumps(cfg))
cand["aaa"]["acct_interim_interval_sec"] = 600
code, c_out = req("POST", "/restconf/operations/ietf-netconf:commit", {
    "ietf-netconf:input": {
        "confirmed": True,
        "confirm-timeout": 2,
        "persist": "ci-tok-1",
        "operator": "ci-runner",
        "config": cand,
    }
})
assert code == 200 and c_out["ietf-netconf:output"]["status"] == "awaiting-confirm", (code, c_out)

# 5. RFC 8040 §1.4: commit tumpang tindih wajib 409 Conflict
code, _ = req("POST", "/restconf/operations/ietf-netconf:commit", {
    "input": {"config": cand}
})
assert code == 409, f"Commit tumpang tindih harus 409 Conflict, dapat {code}"

# 6. Wrong persist-id saat cancel-commit wajib 409 Conflict
code, _ = req("POST", "/restconf/operations/ietf-netconf:cancel-commit", {
    "input": {"persist-id": "salah"}
})
assert code == 409, f"cancel-commit persist-id salah harus 409 Conflict, dapat {code}"

# 7. Tunggu auto-rollback > 2 detik
time.sleep(2.4)
code, status_out = req("GET", "/restconf/data/minedge-services:tx-status")
assert code == 200 and status_out["minedge-services:tx-status"]["pending-confirm"] is None, status_out
code, after_rb = req("GET", "/restconf/data/minedge-services:minedge")
assert after_rb["minedge-services:minedge"]["aaa"]["acct_interim_interval_sec"] == 300

# 8. Commit-confirm lalu confirm eksplisit
code, _ = req("POST", "/restconf/operations/ietf-netconf:commit", {
    "input": {"confirmed": True, "confirm-timeout": 30, "persist": "ci-tok-2", "config": cand}
})
assert code == 200
code, conf_out = req("POST", "/restconf/operations/ietf-netconf:commit", {
    "input": {"persist-id": "ci-tok-2"}
})
assert code == 200 and conf_out["ietf-netconf:output"]["status"] == "confirmed", conf_out
code, after_ok = req("GET", "/restconf/data/minedge-services:minedge")
assert after_ok["minedge-services:minedge"]["aaa"]["acct_interim_interval_sec"] == 600

# 9. Pastikan audit-log mencatat siklus transaksi
code, log_out = req("GET", "/restconf/data/minedge-services:audit-log")
assert code == 200
actions = [e["action"] for e in log_out["minedge-services:audit-log"]]
assert "awaiting_confirm" in actions and "rolled_back" in actions and "confirmed" in actions, actions

print("[OK]   RESTCONF RFC 8040 live test passed (401, 409 conflict, persist-id, auto-rollback, confirm, audit-log)")
PY

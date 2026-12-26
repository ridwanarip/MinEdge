import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { RouterStore } from '../../webui/lib/router-store.mjs';
import { executeCliCommand, tokenizeCommand } from '../lib/engine.mjs';

const execFileAsync = promisify(execFile);

async function withTempStore(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'minedge-cli-test-'));
  const store = new RouterStore({ runtimeDir: dir });
  try {
    await store.init();
    return await fn(store, dir);
  } finally {
    store.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('tokenizeCommand handles quotes, escapes, and rejects unclosed quotes', () => {
  assert.deepEqual(tokenizeCommand('commit --note "add vlan20 & xdp"'), [
    'commit',
    '--note',
    'add vlan20 & xdp',
  ]);
  assert.throws(() => tokenizeCommand('set system.hostname "unclosed'), /belum ditutup/);
});

test('interactive CLI engine executes show, set, interface, firewall, xdp, validate, commit, rollback', async () => {
  await withTempStore(async (store) => {
    const status = await executeCliCommand(store, 'show status');
    assert.match(status.output, /Hostname\s*:\s*minedge-lab01/);

    await executeCliCommand(store, 'set minedge-system:system.hostname edge-core01');
    await executeCliCommand(store, 'interface add vlan30 vlan 192.168.30.1/24 --parent lan0 --vlan 30 --mtu 1500');
    await executeCliCommand(store, 'firewall rule add dmz-to-iot dmz iot accept');
    await executeCliCommand(store, 'xdp block 203.0.113.0/24');

    const diff = await executeCliCommand(store, 'show diff');
    assert.match(diff.output, /minedge-core01|edge-core01/);
    assert.match(diff.output, /203\.0\.113\.0\/24/);

    const valid = await executeCliCommand(store, 'validate');
    assert.match(valid.output, /LULUS untuk 6 adapter/);

    const artifacts = await executeCliCommand(store, 'show artifacts xdp-map-plan.json');
    assert.match(artifacts.output, /203\.0\.113\.0\/24/);

    const pending = await executeCliCommand(store, 'commit --confirm 60 --note "via cli"');
    assert.match(pending.output, /pending confirm/);

    const confirmed = await executeCliCommand(store, 'confirm');
    assert.match(confirmed.output, /revisi #2/);

    const rb = await executeCliCommand(store, 'rollback 1');
    assert.match(rb.output, /revisi baru #3/);
    const snap = await store.getSnapshot();
    assert.equal(snap.running['minedge-system:system'].hostname, 'minedge-lab01');
  });
});

test('interactive CLI blocks prototype pollution keys and enforces RBAC roles', async () => {
  await withTempStore(async (store) => {
    await assert.rejects(
      () => executeCliCommand(store, 'set __proto__.polluted true'),
      /terlarang/
    );
    await assert.rejects(
      () => executeCliCommand(store, 'xdp block 192.0.2.0/24', { role: 'sec-auditor' }),
      /read-only/
    );
    await assert.rejects(
      () => executeCliCommand(store, 'commit', { role: 'telemetry-ro' }),
      /read-only/
    );
    // isp-ops may modify minedge-access and commit
    await executeCliCommand(store, 'set minedge-access:access.pppoe-server.service-name my-pppoe', {
      role: 'isp-ops',
    });
    await executeCliCommand(store, 'commit --note "isp update"', { role: 'isp-ops' });
  });
});

test('minedge-cli.mjs --exec runs cleanly in batch mode', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'minedge-cli-bin-'));
  try {
    const stateFile = path.join(dir, 'state.json');
    const cliPath = path.resolve('cli/minedge-cli.mjs');
    const { stdout } = await execFileAsync('node', [
      cliPath,
      '--state',
      stateFile,
      '--exec',
      'show status',
      '--exec',
      'validate',
    ]);
    assert.match(stdout, /Revisi Aktif\s*:\s*#1/);
    assert.match(stdout, /Validasi pra-apply LULUS/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

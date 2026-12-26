import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { deepMerge, SysrepoOrchestrator } from '../lib/transaction.mjs';

const BASELINE_PATH = new URL('../../yang/examples/baseline-config.json', import.meta.url);
const FULLSTACK_PATH = new URL('../../yang/examples/full-stack-config.json', import.meta.url);

function createSpyAdapter(id, priority, handlers = {}) {
  return {
    id,
    priority,
    prepare(config) {
      if (handlers.prepare) return handlers.prepare(config);
      return { [`${id}.conf`]: `${id}=${JSON.stringify(config)}\n` };
    },
    async apply(artifacts, ctx) {
      if (handlers.apply) return handlers.apply(artifacts, ctx);
    },
    async abort(prev, ctx) {
      if (handlers.abort) return handlers.abort(prev, ctx);
    },
  };
}

test('runs all matching real adapters in priority order 10 -> 60 on merged YANG examples', async () => {
  const baseline = JSON.parse(await fs.readFile(BASELINE_PATH, 'utf8'));
  const fullStack = JSON.parse(await fs.readFile(FULLSTACK_PATH, 'utf8'));
  const merged = deepMerge(baseline, fullStack);
  merged.interfaces = [{ name: 'lan0', kind: 'physical', addresses: ['192.168.10.1/24'] }];
  merged.routing = { hostname: 'minedge-lab01', bgp: { enabled: true, localAsn: 65001, routerId: '192.0.2.1' } };

  const orch = new SysrepoOrchestrator();
  orch.editCandidate(merged);
  const res = await orch.commit({ actor: 'admin', role: 'super-admin' });

  assert.equal(res.ok, true);
  assert.equal(res.revision, 1);
  assert.deepEqual(
    res.adapters.map((a) => [a.priority, a.id]),
    [
      [10, 'minedge-netd'],
      [20, 'minedge-fwd'],
      [30, 'minedge-frr'],
      [40, 'minedge-ha'],
      [50, 'minedge-svcd'],
      [60, 'minedge-obs'],
    ]
  );
  const fwdEntry = res.adapters.find((a) => a.id === 'minedge-fwd');
  assert.ok(fwdEntry.files.some((f) => f.file === 'minedge.nft'));
  assert.ok(fwdEntry.files.some((f) => f.file === 'xdp-map-plan.json'));
  assert.match(orch.activeArtifacts.get('minedge-obs')['chrony.conf'], /allow 192\.168\.10\.0\/24/);
  assert.equal(orch.getStatus().revision, 1);
  orch.dispose();
});

test('aborts previously applied adapters in reverse priority order when one fails', async () => {
  const events = [];
  const adapters = [
    createSpyAdapter('a10', 10, {
      apply: () => events.push('apply:10'),
      abort: () => events.push('abort:10'),
    }),
    createSpyAdapter('a40', 40, {
      apply: () => {
        events.push('apply:40');
        throw new Error('simulated reload failure');
      },
      abort: () => events.push('abort:40'),
    }),
    createSpyAdapter('a20', 20, {
      apply: () => events.push('apply:20'),
      abort: () => events.push('abort:20'),
    }),
    createSpyAdapter('a30', 30, {
      apply: () => events.push('apply:30'),
      abort: () => events.push('abort:30'),
    }),
  ];

  const orch = new SysrepoOrchestrator({ adapters, initialConfig: { v: 1 } });
  orch.editCandidate({ v: 2 });

  await assert.rejects(
    () => orch.commit({ actor: 'ops' }),
    /simulated reload failure/
  );

  assert.deepEqual(events, [
    'apply:10',
    'apply:20',
    'apply:30',
    'apply:40',
    'abort:30',
    'abort:20',
    'abort:10',
  ]);
  assert.deepEqual(orch.running, { v: 1 });
  assert.equal(orch.revision, 0);
  orch.dispose();
});

test('enforces strict per-adapter timeout and triggers rollback', async () => {
  const aborted = [];
  const adapters = [
    createSpyAdapter('fast', 10, {
      abort: () => aborted.push('fast'),
    }),
    createSpyAdapter('slow', 20, {
      apply: () => new Promise((resolve) => setTimeout(resolve, 200)),
    }),
  ];

  const orch = new SysrepoOrchestrator({
    adapters,
    adapterTimeoutMs: 30,
    initialConfig: { safe: true },
  });
  orch.editCandidate({ safe: false });

  await assert.rejects(
    () => orch.commit(),
    /Timeout adapter 'slow'/
  );
  assert.deepEqual(aborted, ['fast']);
  assert.deepEqual(orch.running, { safe: true });
  orch.dispose();
});

test('commit confirm persists on confirm() and auto-rolls back on timeout', async () => {
  const aborted = [];
  let autoRolledBack = false;
  const adapters = [
    createSpyAdapter('netd', 10, { abort: () => aborted.push('netd') }),
    createSpyAdapter('fwd', 20, { abort: () => aborted.push('fwd') }),
  ];

  const orch = new SysrepoOrchestrator({
    adapters,
    initialConfig: { step: 0 },
    onAutoRollback: () => { autoRolledBack = true; },
  });

  // Scenario 1: confirmed commit persists to startup
  orch.editCandidate({ step: 1 });
  const pending1 = await orch.commit({ confirmTimeoutSec: 5, actor: 'netops' });
  assert.equal(pending1.pendingConfirm, true);
  assert.deepEqual(orch.startup, { step: 0 });
  const confirmed = orch.confirm();
  assert.equal(confirmed.persisted, true);
  assert.deepEqual(orch.startup, { step: 1 });

  // Scenario 2: unconfirmed commit rolls back automatically when timer expires
  orch.editCandidate({ step: 2 });
  const pending2 = await orch.commit({ confirmTimeoutSec: 1, actor: 'netops' });
  assert.equal(pending2.pendingConfirm, true);
  assert.deepEqual(orch.running, { step: 2 });

  await orch._handleConfirmTimeout(orch.pendingConfirm);
  assert.equal(autoRolledBack, true);
  assert.deepEqual(aborted, ['fwd', 'netd']);
  assert.deepEqual(orch.running, { step: 1 });
  assert.deepEqual(orch.startup, { step: 1 });
  orch.dispose();
});

test('enforces RBAC role restrictions across modules', async () => {
  const baseline = JSON.parse(await fs.readFile(BASELINE_PATH, 'utf8'));
  const orch = new SysrepoOrchestrator({ initialConfig: baseline });

  // Read-only roles rejected
  orch.editCandidate(baseline);
  await assert.rejects(() => orch.commit({ role: 'sec-auditor' }), /read-only/);
  await assert.rejects(() => orch.commit({ role: 'telemetry-ro' }), /read-only/);

  // isp-ops may only touch minedge-access and triggers minedge-svcd compilation
  const accessOnly = deepMerge(baseline, {
    'minedge-access:access': {
      'pppoe-server': { enabled: true, interface: ['lan0'], 'ip-pool': '100.64.0.0/16' },
    },
  });
  orch.editCandidate(accessOnly);
  const okIsp = await orch.commit({ role: 'isp-ops' });
  assert.equal(okIsp.ok, true);
  const svcdPlan = okIsp.adapters.find((a) => a.id === 'minedge-svcd');
  assert.ok(svcdPlan, 'minedge-svcd should run for minedge-access changes');
  assert.ok(svcdPlan.files.some((f) => f.file === 'accel-ppp.conf'));

  const fwChange = deepMerge(accessOnly, { 'minedge-firewall:firewall': { 'log-rate-per-minute': 10 } });
  orch.editCandidate(fwChange);
  await assert.rejects(() => orch.commit({ role: 'isp-ops' }), /isp-ops/);

  // net-ops may edit firewall, not RBAC or OTA update
  const okNet = await orch.commit({ role: 'net-ops' });
  assert.equal(okNet.ok, true);

  const rbacChange = deepMerge(fwChange, {
    'minedge-system:system': { rbac: { user: [{ username: 'evil', role: 'super-admin', enabled: true }] } },
  });
  orch.editCandidate(rbacChange);
  await assert.rejects(() => orch.commit({ role: 'net-ops' }), /RBAC/);

  // super-admin allowed
  const okSuper = await orch.commit({ role: 'super-admin' });
  assert.equal(okSuper.ok, true);

  // net-ops blocked from system.management & watchdog
  const mgmtChange = deepMerge(rbacChange, {
    'minedge-system:system': { management: { 'wan-management-enabled': true } },
  });
  orch.editCandidate(mgmtChange);
  await assert.rejects(() => orch.commit({ role: 'net-ops' }), /keamanan manajemen/);

  const wdChange = deepMerge(rbacChange, {
    'minedge-system:system': { watchdog: { enabled: false } },
  });
  orch.editCandidate(wdChange);
  await assert.rejects(() => orch.commit({ role: 'net-ops' }), /watchdog/);

  // rollback enforces RBAC role when provided
  await assert.rejects(() => orch.rollback(1, { role: 'sec-auditor' }), /read-only/);
  orch.dispose();
});

test('pre-apply validation failure aborts before any adapter apply runs', async () => {
  let applyCalled = false;
  const adapters = [
    createSpyAdapter('netd', 10, {
      apply: () => { applyCalled = true; },
    }),
    createSpyAdapter('bad', 20, {
      prepare: () => { throw new Error('invalid syntax'); },
    }),
  ];

  const orch = new SysrepoOrchestrator({ adapters, initialConfig: { ok: true } });
  orch.editCandidate({ ok: false });

  await assert.rejects(() => orch.commit(), /invalid syntax/);
  assert.equal(applyCalled, false);
  assert.deepEqual(orch.running, { ok: true });
  orch.dispose();
});

test('supports explicit rollback to an earlier revision', async () => {
  const orch = new SysrepoOrchestrator({
    adapters: [createSpyAdapter('cfg', 10)],
  });

  orch.editCandidate({ version: 'v1' });
  await orch.commit({ actor: 'admin' });
  orch.editCandidate({ version: 'v2' });
  await orch.commit({ actor: 'admin' });
  assert.deepEqual(orch.running, { version: 'v2' });

  const rb = await orch.rollback(1);
  assert.equal(rb.ok, true);
  assert.equal(rb.revision, 3);
  assert.deepEqual(orch.running, { version: 'v1' });
  orch.dispose();
});

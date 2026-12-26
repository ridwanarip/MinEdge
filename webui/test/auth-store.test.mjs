import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AuthService } from '../lib/auth.mjs';
import { RouterStore } from '../lib/router-store.mjs';
import { createApiHandler } from '../lib/api.mjs';

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'minedge-webui-test-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('AuthService supports first-run bootstrap lock, scrypt verification, bearer tokens, and privilege escalation guard', async () => {
  await withTempDir(async (dir) => {
    const auth = new AuthService({ runtimeDir: dir, envPasscodeGetter: () => '' });
    assert.deepEqual(await auth.getStatus(), {
      setupRequired: true,
      envConfigured: false,
      minPasscodeLength: 8,
    });

    await assert.rejects(() => auth.bootstrapAdminPasscode('short'), /minimal 8/);
    await auth.bootstrapAdminPasscode('MinEdge!2026');
    await assert.rejects(() => auth.bootstrapAdminPasscode('AnotherPass!1'), /sudah pernah diaktifkan/);

    const statusAfter = await auth.getStatus();
    assert.equal(statusAfter.setupRequired, false);

    await assert.rejects(
      () => auth.login({ username: 'admin', role: 'super-admin', passcode: 'wrong-pass' }),
      /salah/
    );

    const session = await auth.login({ username: 'admin', role: 'super-admin', passcode: 'MinEdge!2026' });
    assert.ok(session.token);
    assert.equal(session.user.role, 'super-admin');
    assert.deepEqual(auth.verifyBearerToken(`Bearer ${session.token}`)?.role, 'super-admin');
    assert.equal(auth.verifyBearerToken('Bearer tampered.token'), null);

    // super-admin can switch down without passcode
    const netOps = await auth.switchRole({
      currentUser: session.user,
      requestedRole: 'net-ops',
      passcode: '',
    });
    assert.equal(netOps.user.role, 'net-ops');

    // restricted role cannot escalate back to super-admin without valid passcode
    await assert.rejects(
      () => auth.switchRole({ currentUser: netOps.user, requestedRole: 'super-admin', passcode: 'wrong' }),
      /Verifikasi kata sandi/
    );
    const escalated = await auth.switchRole({
      currentUser: netOps.user,
      requestedRole: 'super-admin',
      passcode: 'MinEdge!2026',
    });
    assert.equal(escalated.user.role, 'super-admin');
  });
});

test('AuthService honors MINEDGE_ADMIN_PASSCODE override over local hash', async () => {
  await withTempDir(async (dir) => {
    const auth = new AuthService({
      runtimeDir: dir,
      envPasscodeGetter: () => 'EnvOverride!2026',
    });
    assert.deepEqual(await auth.getStatus(), {
      setupRequired: false,
      envConfigured: true,
      minPasscodeLength: 8,
    });
    await assert.rejects(() => auth.bootstrapAdminPasscode('Fallback!123'), /variabel lingkungan/);
    const session = await auth.login({ role: 'net-ops', passcode: 'EnvOverride!2026' });
    assert.equal(session.user.role, 'net-ops');
  });
});

test('RouterStore seeds baseline+full-stack, persists revisions, supports confirm/cancel & confined export', async () => {
  await withTempDir(async (dir) => {
    const store = new RouterStore({ runtimeDir: dir });
    const snap1 = await store.getSnapshot();
    assert.equal(snap1.revision, 1);
    assert.equal(snap1.candidateValidation.ok, true);
    assert.equal(snap1.adapterOrder.length, 6);

    // Edit candidate -> add VLAN interface
    const next = structuredClone(snap1.candidate);
    next.interfaces.push({
      name: 'vlan20',
      kind: 'vlan',
      parent: 'lan0',
      vlanId: 20,
      addresses: ['192.168.20.1/24'],
      mtu: 1500,
    });
    const snapDiff = await store.updateCandidate(next, { role: 'net-ops' });
    assert.equal(snapDiff.hasChanges, true);

    // sec-auditor read-only check blocks mutation
    await assert.rejects(() => store.discardCandidate({ role: 'sec-auditor' }), /read-only/);

    // Commit confirm -> confirm -> persist across reload
    const pending = await store.commit({ actor: 'admin', role: 'net-ops', confirmTimeoutSec: 30 });
    assert.equal(pending.commit.pendingConfirm, true);
    const confirmed = await store.confirm({ role: 'net-ops' });
    assert.equal(confirmed.confirm.revision, 2);

    // Confined export blocks traversal
    await assert.rejects(() => store.exportConfig('../../escape.json'), /di luar direktori/);
    const exp = await store.exportConfig('backup.json');
    assert.ok(exp.bytes > 100);
    store.dispose();

    // Re-open store from disk
    const reloaded = new RouterStore({ runtimeDir: dir });
    const snap2 = await reloaded.getSnapshot();
    assert.equal(snap2.revision, 2);
    assert.ok(snap2.running.interfaces.some((i) => i.name === 'vlan20'));
    reloaded.dispose();
  });
});

test('API handler enforces bearer auth and role-based access control', async () => {
  await withTempDir(async (dir) => {
    const authService = new AuthService({ runtimeDir: dir, envPasscodeGetter: () => '' });
    const routerStore = new RouterStore({ runtimeDir: dir });
    const handler = createApiHandler({ authService, routerStore });

    async function invoke(method, pathname, body = null, token = null) {
      let status = 0;
      let headers = {};
      let rawBody = '';
      const payloadStr = body ? JSON.stringify(body) : '';
      const req = {
        method,
        headers: token ? { authorization: `Bearer ${token}` } : {},
        async *[Symbol.asyncIterator]() {
          if (payloadStr) yield Buffer.from(payloadStr, 'utf8');
        },
      };
      const res = {
        writeHead(code, hdrs) {
          status = code;
          headers = hdrs;
        },
        end(txt) {
          rawBody = txt;
        },
      };
      await handler(req, res, new URL(`http://localhost:3000${pathname}`));
      return { status, headers, data: JSON.parse(rawBody) };
    }

    // Protected route blocked before login
    const unauth = await invoke('GET', '/api/router/state');
    assert.equal(unauth.status, 401);

    // Bootstrap & login as sec-auditor
    await invoke('POST', '/api/auth/bootstrap', { passcode: 'StrongPass!99' });
    const loginAudit = await invoke('POST', '/api/auth/login', {
      username: 'auditor',
      role: 'sec-auditor',
      passcode: 'StrongPass!99',
    });
    assert.equal(loginAudit.status, 200);

    // Read works, mutation via API or CLI denied for sec-auditor
    const stateRes = await invoke('GET', '/api/router/state', null, loginAudit.data.token);
    assert.equal(stateRes.status, 200);
    const cliShow = await invoke('POST', '/api/router/cli', { command: 'show status' }, loginAudit.data.token);
    assert.equal(cliShow.status, 200);
    const cliMutate = await invoke('POST', '/api/router/cli', { command: 'xdp block 203.0.113.0/24' }, loginAudit.data.token);
    assert.equal(cliMutate.status, 403);
    // Role escalation attempt inside web CLI blocked
    const cliEscalate = await invoke('POST', '/api/router/cli', { command: 'role super-admin' }, loginAudit.data.token);
    assert.equal(cliEscalate.status, 403);

    routerStore.dispose();
  });
});

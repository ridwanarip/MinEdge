import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createDefaultAdapters } from '../lib/adapters.mjs';
import {
  createDeployApplyHooks,
  createSysrepoClient,
  MINEDGE_YANG_MODULES,
  resolveReloadCommands,
  syncFromSysrepo,
} from '../lib/sysrepo-bridge.mjs';
import { SysrepoOrchestrator } from '../lib/transaction.mjs';

describe('sysrepo daemon bridge & atomic deploy hooks', () => {
  it('validates YANG module and datastore names against strict allowlists', async () => {
    const client = createSysrepoClient({
      execFileFn: async () => ({ stdout: '{}', stderr: '' }),
    });
    await assert.rejects(() => client.exportModule('evil;id'), /tidak diizinkan/);
    await assert.rejects(
      () => client.exportModule('minedge-firewall', { datastore: 'bogus' }),
      /tidak valid/
    );
    await assert.rejects(
      () => client.importConfig('minedge-system', [], { datastore: 'candidate' }),
      /objek JSON/
    );
  });

  it('exports and merges modules via sysrepocfg without shell invocation', async () => {
    const calls = [];
    const client = createSysrepoClient({
      execFileFn: async (bin, args, opts) => {
        calls.push({ bin, args, opts });
        if (args.includes('minedge-system')) {
          return { stdout: JSON.stringify({ 'minedge-system:system': { hostname: 'edge-01' } }), stderr: '' };
        }
        if (args.includes('minedge-obs') || args.includes('minedge-telemetry')) {
          return { stdout: JSON.stringify({ ntpServers: ['192.0.2.123'] }), stderr: '' };
        }
        if (args[0] === '-I') {
          return { stdout: '', stderr: '' };
        }
        if (args[0] === '-C') {
          return { stdout: '', stderr: '' };
        }
        return { stdout: '{}', stderr: '' };
      },
    });

    const merged = await client.exportAll({
      datastore: 'running',
      modules: ['minedge-system', 'minedge-telemetry'],
    });
    assert.equal(merged['minedge-system:system'].hostname, 'edge-01');
    assert.deepEqual(merged.ntpServers, ['192.0.2.123']);
    assert.deepEqual(calls[0].args, ['-X', '-d', 'running', '-f', 'json', '-m', 'minedge-system']);

    await client.importConfig('minedge-system', { 'minedge-system:system': { hostname: 'edge-02' } });
    assert.equal(calls[2].args[0], '-I');
    assert.match(calls[2].opts.stdin, /edge-02/);

    await client.copyDatastore('candidate', 'running');
    assert.deepEqual(calls[3].args, ['-C', 'candidate', '-d', 'running']);
    assert.equal(MINEDGE_YANG_MODULES.length, 8);
  });

  it('writes atomically, rolls back previous disk content on reload failure, and cleans up on abort', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'minedge-bridge-'));
    try {
      const chronyPath = path.join(tmpRoot, 'etc/chrony/chrony.conf');
      await fs.mkdir(path.dirname(chronyPath), { recursive: true });
      await fs.writeFile(chronyPath, 'pool old.example iburst\n', 'utf8');

      // Simulate reload failure -> existing file must be restored
      const failingHooks = createDeployApplyHooks({
        rootDir: tmpRoot,
        dryRun: false,
        reload: true,
        execFileFn: async () => {
          throw new Error('systemctl reload failed');
        },
      });
      await assert.rejects(
        () => failingHooks.apply('minedge-obs', { 'chrony.conf': 'pool new.example iburst\n' }),
        /systemctl reload failed/
      );
      assert.equal(await fs.readFile(chronyPath, 'utf8'), 'pool old.example iburst\n');

      // Successful apply + explicit abort must restore existing file and remove new file
      const reloaded = [];
      const okHooks = createDeployApplyHooks({
        rootDir: tmpRoot,
        dryRun: false,
        reload: true,
        execFileFn: async (bin, args) => {
          reloaded.push(`${bin} ${args.join(' ')}`);
          return { stdout: '', stderr: '' };
        },
      });
      const res = await okHooks.apply('minedge-obs', {
        'chrony.conf': 'pool updated.example iburst\n',
        'rsyslog-minedge.conf': '# new syslog rule\n',
      });
      assert.equal(res.written, 2);
      assert.equal(res.reloaded.length, 2);
      assert.equal(await fs.readFile(chronyPath, 'utf8'), 'pool updated.example iburst\n');

      await okHooks.abort('minedge-obs', undefined);
      assert.equal(await fs.readFile(chronyPath, 'utf8'), 'pool old.example iburst\n');
      await assert.rejects(() => fs.access(path.join(tmpRoot, 'etc/rsyslog.d/60-minedge.conf')));
      assert.equal(reloaded.length, 4);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('scopes reloads to changed artifacts, recovers partial reload failure, and avoids nft -c on deleted new main config', async () => {
    assert.deepEqual(resolveReloadCommands('minedge-svcd', ['unbound.conf']), [
      ['unbound-checkconf'],
      ['systemctl', 'reload-or-restart', 'unbound.service'],
    ]);
    assert.deepEqual(resolveReloadCommands('minedge-svcd', ['swanctl.conf', 'wg0.conf']), [
      ['swanctl', '--load-all'],
      ['systemctl', 'reload-or-restart', 'wg-quick@wg0.service'],
    ]);
    assert.deepEqual(
      resolveReloadCommands('minedge-fwd', ['minedge.nft'], { deletedFiles: ['minedge.nft'] }),
      []
    );

    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'minedge-partial-'));
    try {
      const chronyPath = path.join(tmpRoot, 'etc/chrony/chrony.conf');
      await fs.mkdir(path.dirname(chronyPath), { recursive: true });
      await fs.writeFile(chronyPath, 'pool old.example iburst\n', 'utf8');

      const cmds = [];
      let failRsyslog = true;
      const hooks = createDeployApplyHooks({
        rootDir: tmpRoot,
        dryRun: false,
        reload: true,
        execFileFn: async (bin, args) => {
          const joined = `${bin} ${args.join(' ')}`;
          cmds.push(joined);
          if (failRsyslog && joined.includes('rsyslog.service')) {
            throw new Error('rsyslog reload boom');
          }
          return { stdout: '', stderr: '' };
        },
      });

      await assert.rejects(
        () =>
          hooks.apply('minedge-obs', {
            'chrony.conf': 'pool broken.example iburst\n',
            'rsyslog-minedge.conf': '# broken\n',
          }),
        /rsyslog reload boom/
      );
      assert.equal(await fs.readFile(chronyPath, 'utf8'), 'pool old.example iburst\n');
      // chrony.service must be reloaded again after restoring backup
      assert.deepEqual(cmds, [
        'systemctl reload-or-restart chrony.service',
        'systemctl reload-or-restart rsyslog.service',
        'systemctl reload-or-restart chrony.service',
      ]);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('syncs running datastore through SysrepoOrchestrator with RBAC and atomic staging', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'minedge-sync-'));
    try {
      const client = createSysrepoClient({
        execFileFn: async (_bin, args) => {
          if (args.includes('minedge-telemetry')) {
            return {
              stdout: JSON.stringify({
                'minedge-telemetry:telemetry': {
                  ntpServers: ['192.0.2.123'],
                },
              }),
              stderr: '',
            };
          }
          return { stdout: '{}', stderr: '' };
        },
      });

      const hooks = createDeployApplyHooks({ rootDir: tmpRoot, dryRun: false, reload: false });
      const orchestrator = new SysrepoOrchestrator({ adapters: createDefaultAdapters(hooks) });

      await assert.rejects(
        () =>
          syncFromSysrepo({
            client,
            orchestrator,
            datastore: 'running',
            modules: ['minedge-telemetry'],
            role: 'telemetry-ro',
            dryRun: false,
          }),
        /read-only/
      );

      const result = await syncFromSysrepo({
        client,
        orchestrator,
        datastore: 'running',
        modules: ['minedge-telemetry'],
        role: 'net-ops',
        dryRun: false,
      });
      assert.equal(result.ok, true);
      assert.equal(result.sourceDatastore, 'running');
      assert.equal(result.adapters[0].id, 'minedge-obs');
      const chrony = await fs.readFile(path.join(tmpRoot, 'etc/chrony/chrony.conf'), 'utf8');
      assert.match(chrony, /192\.0\.2\.123/);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });
});

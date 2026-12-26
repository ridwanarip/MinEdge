import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { applyDeployment, planDeployment, resolveArtifactTarget } from '../lib/deploy.mjs';

describe('orchestrator Debian Trixie deploy mapper', () => {
  it('maps chrony.conf to /etc/chrony/chrony.conf and isolates generated unbound config', () => {
    assert.deepEqual(resolveArtifactTarget('minedge-obs', 'chrony.conf'), {
      target: 'etc/chrony/chrony.conf',
      mode: 0o644,
    });
    assert.deepEqual(resolveArtifactTarget('minedge-svcd', 'unbound.conf'), {
      target: 'etc/unbound/unbound.conf.d/20-minedge-generated.conf',
      mode: 0o644,
    });
    assert.deepEqual(resolveArtifactTarget('minedge-svcd', 'wg0.conf'), {
      target: 'etc/wireguard/wg0.conf',
      mode: 0o600,
    });
    assert.deepEqual(resolveArtifactTarget('minedge-netd', '10-wan0.network'), {
      target: 'etc/systemd/network/10-wan0.network',
      mode: 0o644,
    });
  });

  it('rejects path traversal and unknown artifact mappings', () => {
    assert.throws(() => resolveArtifactTarget('minedge-obs', '../chrony.conf'), /tidak valid/);
    assert.throws(() => resolveArtifactTarget('minedge-obs', 'unknown.bin'), /Tidak ada pemetaan/);
  });

  it('plans dry-run without touching disk and writes atomically when dryRun=false', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'minedge-deploy-'));
    try {
      const bundle = {
        'minedge-obs': {
          'chrony.conf': 'pool time.cloudflare.com iburst\n',
          'rsyslog-minedge.conf': '# remote syslog\n',
        },
        'minedge-svcd': {
          'wg0.conf': '[Interface]\nPrivateKey = placeholder\n',
        },
      };

      const dry = await applyDeployment(bundle, { rootDir: tmpRoot, dryRun: true });
      assert.equal(dry.dryRun, true);
      assert.equal(dry.written, 0);
      await assert.rejects(() => fs.access(path.join(tmpRoot, 'etc/chrony/chrony.conf')));

      const applied = await applyDeployment(bundle, { rootDir: tmpRoot, dryRun: false });
      assert.equal(applied.dryRun, false);
      assert.equal(applied.written, 3);

      const chrony = await fs.readFile(path.join(tmpRoot, 'etc/chrony/chrony.conf'), 'utf8');
      assert.match(chrony, /time\.cloudflare\.com/);
      const wgStat = await fs.stat(path.join(tmpRoot, 'etc/wireguard/wg0.conf'));
      assert.equal(wgStat.mode & 0o777, 0o600);
      assert.equal(planDeployment(bundle, tmpRoot).length, 3);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('maps XDP plan, sets Debian daemon ownership metadata, and renders accel-ppp secrets on deploy', async () => {
    assert.deepEqual(resolveArtifactTarget('minedge-fwd', 'xdp-map-plan.json'), {
      target: 'var/lib/minedge/xdp-map-plan.json',
      mode: 0o640,
    });
    assert.deepEqual(resolveArtifactTarget('minedge-frr', 'frr.conf'), {
      target: 'etc/frr/frr.conf',
      mode: 0o640,
      owner: 'frr',
      group: 'frr',
    });
    assert.deepEqual(resolveArtifactTarget('minedge-svcd', 'kea-dhcp4.conf'), {
      target: 'etc/kea/kea-dhcp4.conf',
      mode: 0o640,
      owner: 'root',
      group: '_kea',
    });
    assert.deepEqual(resolveArtifactTarget('minedge-svcd', 'freeradius-clients.conf'), {
      target: 'etc/freeradius/3.0/clients.d/minedge.conf',
      mode: 0o640,
      owner: 'root',
      group: 'freerad',
    });

    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'minedge-deploy-secrets-'));
    try {
      const res = await applyDeployment(
        {
          'minedge-fwd': { 'xdp-map-plan.json': '{"enabled":true}\n' },
          'minedge-svcd': { 'accel-ppp.conf': 'dae-server=0.0.0.0:3799,@MINEDGE_RADIUS_DAE_SECRET@\n' },
        },
        {
          rootDir: tmpRoot,
          dryRun: false,
          accelPppSecrets: { MINEDGE_RADIUS_DAE_SECRET: 'super-dae-secret' },
          strictSecrets: true,
        }
      );
      assert.equal(res.written, 2);
      const accel = await fs.readFile(path.join(tmpRoot, 'etc/accel-ppp.conf'), 'utf8');
      assert.match(accel, /dae-server=0\.0\.0\.0:3799,super-dae-secret/);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });
});

// MinEdge OS — sysrepo Daemon Bridge & Atomic Deploy/Rollback Hooks
// Menghubungkan SysrepoOrchestrator dengan daemon sysrepo nyata melalui CLI resmi
// `sysrepocfg` (tanpa shell injection) serta hook penulisan atomik `deploy.mjs`
// dan reload layanan ber-allowlist.

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { planDeployment, resolveArtifactTarget } from './deploy.mjs';
import { deepMerge } from './transaction.mjs';

export const MINEDGE_YANG_MODULES = Object.freeze([
  'minedge-system',
  'minedge-firewall',
  'minedge-ha',
  'minedge-vpn',
  'minedge-services',
  'minedge-access',
  'minedge-xdp',
  'minedge-telemetry',
]);

const ALLOWED_MODULES = new Set(MINEDGE_YANG_MODULES);

export const VALID_DATASTORES = new Set(['running', 'candidate', 'startup']);

export const DEFAULT_SYSREPO_TIMEOUT_MS = 10_000;
export const DEFAULT_RELOAD_TIMEOUT_MS = 10_000;

// Allowlist perintah validasi/reload tanpa shell per adapter (prioritas 10 -> 60).
export const SERVICE_RELOAD_ALLOWLIST = Object.freeze({
  'minedge-netd': Object.freeze([
    Object.freeze(['networkctl', 'reload']),
  ]),
  'minedge-fwd': Object.freeze([
    Object.freeze(['nft', '-c', '-f', '/etc/nftables.conf']),
    Object.freeze(['nft', '-f', '/etc/nftables.conf']),
  ]),
  'minedge-frr': Object.freeze([
    Object.freeze(['systemctl', 'reload-or-restart', 'frr.service']),
  ]),
  'minedge-ha': Object.freeze([
    Object.freeze(['systemctl', 'reload-or-restart', 'keepalived.service']),
    Object.freeze(['systemctl', 'reload-or-restart', 'conntrackd.service']),
  ]),
  'minedge-svcd': Object.freeze([
    Object.freeze(['unbound-checkconf']),
    Object.freeze(['systemctl', 'reload-or-restart', 'unbound.service']),
    Object.freeze(['systemctl', 'reload-or-restart', 'kea-dhcp4-server.service']),
  ]),
  'minedge-obs': Object.freeze([
    Object.freeze(['systemctl', 'reload-or-restart', 'chrony.service']),
    Object.freeze(['systemctl', 'reload-or-restart', 'rsyslog.service']),
  ]),
});

function defaultExecFile(bin, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      bin,
      args,
      {
        timeout: options.timeoutMs ?? DEFAULT_SYSREPO_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        shell: false,
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = stderr?.trim() || stdout?.trim() || err.message;
          const wrapped = new Error(`Gagal menjalankan ${bin} ${args.join(' ')}: ${detail}`);
          wrapped.cause = err;
          wrapped.code = err.code;
          reject(wrapped);
          return;
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      }
    );
    if (options.stdin !== undefined && child.stdin) {
      child.stdin.write(String(options.stdin));
      child.stdin.end();
    }
  });
}

function assertModuleName(moduleName) {
  if (typeof moduleName !== 'string' || !ALLOWED_MODULES.has(moduleName)) {
    throw new Error(`Modul YANG tidak diizinkan atau tidak dikenal: '${moduleName}'.`);
  }
}

function assertDatastore(datastore) {
  if (typeof datastore !== 'string' || !VALID_DATASTORES.has(datastore)) {
    throw new Error(`Datastore sysrepo tidak valid: '${datastore}' (gunakan running|candidate|startup).`);
  }
}

export function createSysrepoClient(options = {}) {
  const execFn = options.execFileFn ?? defaultExecFile;
  const sysrepocfgBin = options.sysrepocfgBin ?? 'sysrepocfg';
  const sysrepoctlBin = options.sysrepoctlBin ?? 'sysrepoctl';
  const timeoutMs = options.timeoutMs ?? DEFAULT_SYSREPO_TIMEOUT_MS;

  return {
    async isAvailable() {
      try {
        await execFn(sysrepocfgBin, ['--version'], { timeoutMs });
        return true;
      } catch {
        return false;
      }
    },

    async listInstalledModules() {
      const { stdout } = await execFn(sysrepoctlBin, ['-l'], { timeoutMs });
      return stdout
        .split('\n')
        .map((line) => line.split('|')[0]?.trim())
        .filter((name) => name && ALLOWED_MODULES.has(name));
    },

    async exportModule(moduleName, { datastore = 'running' } = {}) {
      assertModuleName(moduleName);
      assertDatastore(datastore);
      const { stdout } = await execFn(
        sysrepocfgBin,
        ['-X', '-d', datastore, '-f', 'json', '-m', moduleName],
        { timeoutMs }
      );
      const trimmed = stdout.trim();
      if (!trimmed) return {};
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`Output JSON sysrepo untuk modul '${moduleName}' bukan objek valid.`);
      }
      return parsed;
    },

    async exportAll({ datastore = 'running', modules = MINEDGE_YANG_MODULES } = {}) {
      assertDatastore(datastore);
      let merged = {};
      for (const mod of modules) {
        assertModuleName(mod);
        const data = await this.exportModule(mod, { datastore });
        merged = deepMerge(merged, data);
      }
      return merged;
    },

    async importConfig(moduleName, payload, { datastore = 'candidate' } = {}) {
      assertModuleName(moduleName);
      assertDatastore(datastore);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error(`Payload impor untuk modul '${moduleName}' harus berupa objek JSON.`);
      }
      await execFn(
        sysrepocfgBin,
        ['-I', '-d', datastore, '-f', 'json', '-m', moduleName],
        {
          timeoutMs,
          stdin: JSON.stringify(payload),
        }
      );
      return { ok: true, module: moduleName, datastore };
    },

    async copyDatastore(source, target) {
      assertDatastore(source);
      assertDatastore(target);
      await execFn(sysrepocfgBin, ['-C', source, '-d', target], { timeoutMs });
      return { ok: true, source, target };
    },
  };
}

async function readFileOrNull(filePath) {
  try {
    return await fs.readFile(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

async function writeAtomicFile(absPath, content, mode) {
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  const tmpPath = `${absPath}.minedge-tmp-${process.pid}`;
  await fs.writeFile(tmpPath, content, { mode });
  await fs.rename(tmpPath, absPath);
  await fs.chmod(absPath, mode);
}

async function restoreBackups(backups) {
  for (let i = backups.length - 1; i >= 0; i -= 1) {
    const entry = backups[i];
    if (entry.prev === null) {
      await fs.rm(entry.absPath, { force: true });
    } else {
      await writeAtomicFile(entry.absPath, entry.prev, entry.mode);
    }
  }
}

async function runAdapterReload(adapterId, execFn, timeoutMs) {
  const commands = SERVICE_RELOAD_ALLOWLIST[adapterId];
  if (!commands || commands.length === 0) return [];
  const executed = [];
  for (const argv of commands) {
    const [bin, ...args] = argv;
    await execFn(bin, args, { timeoutMs });
    executed.push(argv.join(' '));
  }
  return executed;
}

export function createDeployApplyHooks(options = {}) {
  const rootDir = options.rootDir ?? '/';
  const dryRun = options.dryRun ?? true;
  const reload = options.reload ?? false;
  const execFn = options.execFileFn ?? defaultExecFile;
  const reloadTimeoutMs = options.reloadTimeoutMs ?? DEFAULT_RELOAD_TIMEOUT_MS;
  const stateStore = options.stateStore ?? new Map();
  const backupStore = new Map();

  return {
    stateStore,

    async apply(adapterId, artifacts) {
      const plan = planDeployment({ [adapterId]: artifacts }, rootDir);
      if (dryRun) {
        stateStore.set(adapterId, artifacts);
        return {
          applied: true,
          dryRun: true,
          written: 0,
          reloaded: [],
        };
      }

      const backups = [];
      try {
        for (const item of plan) {
          const prev = await readFileOrNull(item.absPath);
          backups.push({ absPath: item.absPath, prev, mode: item.mode });
          await writeAtomicFile(item.absPath, Buffer.from(item.content, 'utf8'), item.mode);
        }
        const reloaded = reload ? await runAdapterReload(adapterId, execFn, reloadTimeoutMs) : [];
        backupStore.set(adapterId, backups);
        stateStore.set(adapterId, artifacts);
        return {
          applied: true,
          dryRun: false,
          written: plan.length,
          reloaded,
        };
      } catch (err) {
        await restoreBackups(backups);
        throw err;
      }
    },

    async abort(adapterId, previousArtifacts) {
      if (dryRun) {
        if (previousArtifacts === undefined || previousArtifacts === null) {
          stateStore.delete(adapterId);
        } else {
          stateStore.set(adapterId, previousArtifacts);
        }
        return { aborted: true, dryRun: true };
      }

      const backups = backupStore.get(adapterId);
      if (backups) {
        await restoreBackups(backups);
        backupStore.delete(adapterId);
      } else if (previousArtifacts && typeof previousArtifacts === 'object') {
        const resolvedRoot = path.resolve(rootDir);
        for (const [fileName, content] of Object.entries(previousArtifacts)) {
          const { target, mode } = resolveArtifactTarget(adapterId, fileName);
          const absPath = path.resolve(resolvedRoot, target);
          if (absPath !== resolvedRoot && !absPath.startsWith(`${resolvedRoot}${path.sep}`)) {
            throw new Error(`Path rollback keluar dari rootDir: ${absPath}`);
          }
          await writeAtomicFile(absPath, Buffer.from(String(content), 'utf8'), mode);
        }
      }

      if (previousArtifacts === undefined || previousArtifacts === null) {
        stateStore.delete(adapterId);
      } else {
        stateStore.set(adapterId, previousArtifacts);
      }

      const reloaded = reload ? await runAdapterReload(adapterId, execFn, reloadTimeoutMs) : [];
      return { aborted: true, dryRun: false, reloaded };
    },
  };
}

export async function syncFromSysrepo({
  client,
  orchestrator,
  datastore = 'running',
  modules = MINEDGE_YANG_MODULES,
  role = null,
  confirmTimeoutSec = 0,
  actor = 'sysrepo-sync',
  dryRun = true,
} = {}) {
  if (!client || typeof client.exportAll !== 'function') {
    throw new Error('Client sysrepo tidak valid.');
  }
  if (!orchestrator || typeof orchestrator.commit !== 'function') {
    throw new Error('Instance SysrepoOrchestrator tidak valid.');
  }

  const config = await client.exportAll({ datastore, modules });
  if (Object.keys(config).length === 0) {
    throw new Error(`Datastore sysrepo '${datastore}' tidak mengembalikan konfigurasi MinEdge apa pun.`);
  }

  orchestrator.editCandidate(config);
  const result = await orchestrator.commit({
    dryRun,
    role,
    confirmTimeoutSec,
    actor,
    note: `sysrepo sync (${datastore})`,
  });

  return {
    ...result,
    sourceDatastore: datastore,
    modules,
  };
}

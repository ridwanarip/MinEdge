// MinEdge OS — sysrepo Daemon Bridge & Atomic Deploy/Rollback Hooks
// Menghubungkan SysrepoOrchestrator dengan daemon sysrepo nyata melalui CLI resmi
// `sysrepocfg` (tanpa shell injection) serta hook penulisan atomik `deploy.mjs`
// dan reload layanan ber-allowlist.

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { renderAccelPppSecrets } from '../../adapters/minedge-svcd/lib/compiler.mjs';
import { applyArtifactOwnership, planDeployment, resolveArtifactTarget } from './deploy.mjs';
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

const WG_IFACE_RE = /^[a-zA-Z0-9._-]{1,15}$/;

// Drop-in directories: saat file dihapus selama abort, daemon tetap perlu di-reload agar drop-in dilepas.
const DROPIN_ARTIFACTS = new Set([
  'unbound.conf',
  'swanctl.conf',
  'freeradius-clients.conf',
  'rsyslog-minedge.conf',
]);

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
    Object.freeze(['swanctl', '--load-all']),
    Object.freeze(['systemctl', 'reload-or-restart', 'accel-ppp.service']),
    Object.freeze(['systemctl', 'reload-or-restart', 'freeradius.service']),
  ]),
  'minedge-obs': Object.freeze([
    Object.freeze(['systemctl', 'reload-or-restart', 'chrony.service']),
    Object.freeze(['systemctl', 'reload-or-restart', 'rsyslog.service']),
    Object.freeze(['systemctl', 'reload-or-restart', 'pmacctd.service']),
  ]),
});

export function resolveReloadCommands(adapterId, fileNames = null, { deletedFiles = [] } = {}) {
  if (!Array.isArray(fileNames)) {
    return SERVICE_RELOAD_ALLOWLIST[adapterId] ?? [];
  }
  const deleted = new Set(deletedFiles);
  const cmds = [];
  const seen = new Set();
  const add = (argv) => {
    const key = argv.join('\0');
    if (!seen.has(key)) {
      seen.add(key);
      cmds.push(argv);
    }
  };

  for (const fileName of fileNames) {
    const wasDeleted = deleted.has(fileName);
    const isDropIn = DROPIN_ARTIFACTS.has(fileName) ||
      (adapterId === 'minedge-netd' && (fileName.endsWith('.network') || fileName.endsWith('.netdev')));
    if (wasDeleted && !isDropIn) {
      continue;
    }

    if (adapterId === 'minedge-netd' && (fileName.endsWith('.network') || fileName.endsWith('.netdev'))) {
      add(['networkctl', 'reload']);
    } else if (adapterId === 'minedge-fwd' && fileName === 'minedge.nft') {
      add(['nft', '-c', '-f', '/etc/nftables.conf']);
      add(['nft', '-f', '/etc/nftables.conf']);
    } else if (adapterId === 'minedge-frr' && fileName === 'frr.conf') {
      add(['systemctl', 'reload-or-restart', 'frr.service']);
    } else if (adapterId === 'minedge-ha') {
      if (fileName === 'keepalived.conf') add(['systemctl', 'reload-or-restart', 'keepalived.service']);
      else if (fileName === 'conntrackd.conf') add(['systemctl', 'reload-or-restart', 'conntrackd.service']);
    } else if (adapterId === 'minedge-svcd') {
      if (fileName === 'unbound.conf') {
        add(['unbound-checkconf']);
        add(['systemctl', 'reload-or-restart', 'unbound.service']);
      } else if (fileName === 'kea-dhcp4.conf') {
        add(['systemctl', 'reload-or-restart', 'kea-dhcp4-server.service']);
      } else if (fileName === 'swanctl.conf') {
        add(['swanctl', '--load-all']);
      } else if (fileName === 'accel-ppp.conf') {
        add(['systemctl', 'reload-or-restart', 'accel-ppp.service']);
      } else if (fileName === 'freeradius-clients.conf') {
        add(['systemctl', 'reload-or-restart', 'freeradius.service']);
      } else if (fileName.endsWith('.conf') && fileName !== 'jool-nat64.json') {
        const iface = fileName.slice(0, -'.conf'.length);
        if (WG_IFACE_RE.test(iface)) {
          add(['systemctl', 'reload-or-restart', `wg-quick@${iface}.service`]);
        }
      }
    } else if (adapterId === 'minedge-obs') {
      if (fileName === 'chrony.conf') add(['systemctl', 'reload-or-restart', 'chrony.service']);
      else if (fileName === 'rsyslog-minedge.conf') add(['systemctl', 'reload-or-restart', 'rsyslog.service']);
      else if (fileName === 'pmacctd.conf') add(['systemctl', 'reload-or-restart', 'pmacctd.service']);
    }
  }

  return cmds;
}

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

async function writeAtomicFile(absPath, content, mode, ownership = {}) {
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  const tmpPath = `${absPath}.minedge-tmp-${process.pid}`;
  await fs.writeFile(tmpPath, content, { mode });
  await fs.rename(tmpPath, absPath);
  await fs.chmod(absPath, mode);
  await applyArtifactOwnership(absPath, ownership);
}

async function restoreBackups(backups) {
  for (let i = backups.length - 1; i >= 0; i -= 1) {
    const entry = backups[i];
    if (entry.prev === null) {
      await fs.rm(entry.absPath, { force: true });
    } else {
      await writeAtomicFile(entry.absPath, entry.prev, entry.mode, entry);
    }
  }
}

async function runCommands(commands, execFn, timeoutMs, { onExecuted } = {}) {
  if (!commands || commands.length === 0) return [];
  const executed = [];
  for (const argv of commands) {
    const [bin, ...args] = argv;
    await execFn(bin, args, { timeoutMs });
    executed.push(argv.join(' '));
    if (onExecuted) onExecuted(argv);
  }
  return executed;
}

export function createDeployApplyHooks(options = {}) {
  const rootDir = options.rootDir ?? '/';
  const dryRun = options.dryRun ?? true;
  const reload = options.reload ?? false;
  const execFn = options.execFileFn ?? defaultExecFile;
  const reloadTimeoutMs = options.reloadTimeoutMs ?? DEFAULT_RELOAD_TIMEOUT_MS;
  const accelPppSecrets = options.accelPppSecrets ?? null;
  const strictSecrets = options.strictSecrets ?? false;
  const stateStore = options.stateStore ?? new Map();
  const backupStore = new Map();

  return {
    stateStore,

    async apply(adapterId, artifacts) {
      const plan = planDeployment({ [adapterId]: artifacts }, rootDir).map((item) => {
        if (accelPppSecrets && item.fileName === 'accel-ppp.conf') {
          return {
            ...item,
            content: renderAccelPppSecrets(item.content, accelPppSecrets, { strict: strictSecrets }),
          };
        }
        return item;
      });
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
      const succeededReloadArgvs = [];
      try {
        for (const item of plan) {
          const prev = await readFileOrNull(item.absPath);
          backups.push({
            fileName: item.fileName,
            absPath: item.absPath,
            prev,
            mode: item.mode,
            owner: item.owner,
            group: item.group,
          });
          await writeAtomicFile(
            item.absPath,
            Buffer.from(item.content, 'utf8'),
            item.mode,
            item
          );
        }
        const fileNames = plan.map((i) => i.fileName);
        const commands = reload ? resolveReloadCommands(adapterId, fileNames) : [];
        const reloaded = await runCommands(commands, execFn, reloadTimeoutMs, {
          onExecuted: (argv) => succeededReloadArgvs.push(argv),
        });
        backupStore.set(adapterId, { backups, fileNames });
        stateStore.set(adapterId, artifacts);
        return {
          applied: true,
          dryRun: false,
          written: plan.length,
          reloaded,
        };
      } catch (err) {
        await restoreBackups(backups);
        if (succeededReloadArgvs.length > 0) {
          const deleted = backups.filter((b) => b.prev === null).map((b) => b.fileName);
          const rollbackCmds = resolveReloadCommands(
            adapterId,
            backups.map((b) => b.fileName),
            { deletedFiles: deleted }
          ).filter((argv) => succeededReloadArgvs.some((s) => s.join('\0') === argv.join('\0')));
          for (const argv of rollbackCmds) {
            try {
              await execFn(argv[0], argv.slice(1), { timeoutMs: reloadTimeoutMs });
            } catch {
              // Best-effort daemon reload during rollback
            }
          }
        }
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

      const stored = backupStore.get(adapterId);
      let fileNames = null;
      let deletedFiles = [];

      if (stored) {
        await restoreBackups(stored.backups);
        fileNames = stored.fileNames;
        deletedFiles = stored.backups.filter((b) => b.prev === null).map((b) => b.fileName);
        backupStore.delete(adapterId);
      } else if (previousArtifacts && typeof previousArtifacts === 'object') {
        const resolvedRoot = path.resolve(rootDir);
        fileNames = Object.keys(previousArtifacts);
        for (const [fileName, content] of Object.entries(previousArtifacts)) {
          const { target, mode, owner, group } = resolveArtifactTarget(adapterId, fileName);
          const absPath = path.resolve(resolvedRoot, target);
          if (absPath !== resolvedRoot && !absPath.startsWith(`${resolvedRoot}${path.sep}`)) {
            throw new Error(`Path rollback keluar dari rootDir: ${absPath}`);
          }
          const rendered = accelPppSecrets && fileName === 'accel-ppp.conf'
            ? renderAccelPppSecrets(String(content), accelPppSecrets, { strict: strictSecrets })
            : String(content);
          await writeAtomicFile(absPath, Buffer.from(rendered, 'utf8'), mode, { owner, group });
        }
      }

      if (previousArtifacts === undefined || previousArtifacts === null) {
        stateStore.delete(adapterId);
      } else {
        stateStore.set(adapterId, previousArtifacts);
      }

      const commands = reload ? resolveReloadCommands(adapterId, fileNames, { deletedFiles }) : [];
      const reloaded = await runCommands(commands, execFn, reloadTimeoutMs);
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
  waitForConfirm = false,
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
    waitForConfirm,
    actor,
    note: `sysrepo sync (${datastore})`,
  });

  return {
    ...result,
    sourceDatastore: datastore,
    modules,
  };
}

// MinEdge OS — Persistent Router Datastore & Orchestrator Facade
// Menghubungkan Web Admin UI & CLI Interaktif ke SysrepoOrchestrator dan 6 adapter layanan.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDefaultAdapters, createInMemoryApplyHooks } from '../../orchestrator/lib/adapters.mjs';
import { deepMerge, SysrepoOrchestrator, VALID_ROLES } from '../../orchestrator/lib/transaction.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const BASELINE_EXAMPLE = path.join(REPO_ROOT, 'yang/examples/baseline-config.json');
const FULLSTACK_EXAMPLE = path.join(REPO_ROOT, 'yang/examples/full-stack-config.json');

export const READ_ONLY_ROLES = new Set(['sec-auditor', 'telemetry-ro']);

function clone(val) {
  return val === undefined ? undefined : structuredClone(val);
}

function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

export function computeConfigDiff(running, candidate, prefix = '') {
  const diffs = [];
  const left = isPlainObject(running) ? running : {};
  const right = isPlainObject(candidate) ? candidate : {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);

  for (const key of [...keys].sort()) {
    const nextPath = prefix ? `${prefix}.${key}` : key;
    const hasLeft = Object.prototype.hasOwnProperty.call(left, key);
    const hasRight = Object.prototype.hasOwnProperty.call(right, key);
    const vLeft = left[key];
    const vRight = right[key];

    if (!hasLeft && hasRight) {
      diffs.push({ path: nextPath, kind: 'added', before: undefined, after: clone(vRight) });
      continue;
    }
    if (hasLeft && !hasRight) {
      diffs.push({ path: nextPath, kind: 'removed', before: clone(vLeft), after: undefined });
      continue;
    }
    if (isPlainObject(vLeft) && isPlainObject(vRight)) {
      diffs.push(...computeConfigDiff(vLeft, vRight, nextPath));
      continue;
    }
    if (JSON.stringify(vLeft) !== JSON.stringify(vRight)) {
      diffs.push({ path: nextPath, kind: 'changed', before: clone(vLeft), after: clone(vRight) });
    }
  }
  return diffs;
}

export async function loadDefaultSeedConfig() {
  const [baselineRaw, fullStackRaw] = await Promise.all([
    fs.readFile(BASELINE_EXAMPLE, 'utf8'),
    fs.readFile(FULLSTACK_EXAMPLE, 'utf8'),
  ]);
  const merged = deepMerge(JSON.parse(baselineRaw), JSON.parse(fullStackRaw));
  if (!Array.isArray(merged.interfaces)) {
    merged.interfaces = [
      {
        name: 'wan0',
        kind: 'physical',
        dhcp: true,
        acceptRa: true,
        mtu: 1500,
      },
      {
        name: 'lan0',
        kind: 'physical',
        addresses: ['192.168.10.1/24'],
        mtu: 1500,
      },
      {
        name: 'dmz0',
        kind: 'physical',
        addresses: ['10.10.20.1/24'],
        mtu: 1500,
      },
    ];
  }
  if (!merged.routing) {
    merged.routing = {
      hostname: merged['minedge-system:system']?.hostname ?? 'minedge-lab01',
      rpki: {
        enabled: false,
        caches: [{ host: '192.0.2.10', port: 3323, preference: 1 }],
      },
      bfd: {
        enabled: true,
        minTxMs: 300,
        minRxMs: 300,
        multiplier: 3,
      },
      bgp: {
        enabled: false,
        localAsn: 65001,
        routerId: '192.0.2.1',
        ebgpRequiresPolicy: true,
        neighbors: [],
        networksIpv4: ['192.168.10.0/24'],
      },
      ospf: {
        enabled: false,
        routerId: '192.0.2.1',
        networks: [{ prefix: '192.168.10.0/24', area: '0.0.0.0' }],
        passiveInterfaces: ['lan0'],
      },
    };
  }
  return merged;
}

export function resolveConfinedPath(targetPath, baseDir) {
  if (typeof targetPath !== 'string' || targetPath.trim().length === 0) {
    throw new Error('Nama file wajib diisi.');
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, targetPath.trim());
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)) {
    throw new Error(`Path di luar direktori yang diizinkan ditolak: ${targetPath}`);
  }
  return resolvedTarget;
}

export class RouterStore {
  constructor(options = {}) {
    this.runtimeDir = path.resolve(
      options.runtimeDir ?? process.env.MINEDGE_RUNTIME_DIR ?? path.join(REPO_ROOT, '.minedge-runtime')
    );
    this.stateFile = options.stateFile
      ? path.resolve(options.stateFile)
      : path.join(this.runtimeDir, 'router-state.json');
    this.artifactStore = new Map();
    this.orchestrator = null;
    this._initialized = false;
  }

  async init() {
    if (this._initialized) return;
    await fs.mkdir(path.dirname(this.stateFile), { recursive: true, mode: 0o700 });

    let saved = null;
    try {
      const raw = await fs.readFile(this.stateFile, 'utf8');
      saved = JSON.parse(raw);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }

    const seed = saved?.running ?? (await loadDefaultSeedConfig());
    const hooks = createInMemoryApplyHooks(this.artifactStore);
    this.orchestrator = new SysrepoOrchestrator({
      adapters: createDefaultAdapters(hooks),
      initialConfig: seed,
      onAutoRollback: () => {
        this._persist().catch(() => {});
      },
    });

    if (saved) {
      this.orchestrator.running = clone(saved.running);
      this.orchestrator.startup = clone(saved.startup ?? saved.running);
      this.orchestrator.candidate = clone(saved.candidate ?? saved.running);
      this.orchestrator.revision = Number.isInteger(saved.revision) ? saved.revision : 0;
      this.orchestrator.history = Array.isArray(saved.history) ? clone(saved.history) : [];
      this.orchestrator.auditLog = Array.isArray(saved.auditLog) ? clone(saved.auditLog) : [];
      try {
        const prepared = this.orchestrator.validate(this.orchestrator.running);
        for (const item of prepared) {
          this.orchestrator.activeArtifacts.set(item.adapter.id, clone(item.artifacts));
          this.artifactStore.set(item.adapter.id, clone(item.artifacts));
        }
      } catch {
        // Keep running state even if validation flags an issue on loaded snapshot
      }
    } else {
      // Seed initial revision #1 cleanly
      await this.orchestrator.commit({
        actor: 'system-seed',
        role: 'super-admin',
        note: 'Konfigurasi awal baseline + full-stack MinEdge',
      });
      await this._persist();
    }

    this._initialized = true;
  }

  async _persist() {
    await fs.mkdir(path.dirname(this.stateFile), { recursive: true, mode: 0o700 });
    const payload = {
      version: 1,
      updatedAt: new Date().toISOString(),
      revision: this.orchestrator.revision,
      running: this.orchestrator.running,
      startup: this.orchestrator.startup,
      candidate: this.orchestrator.candidate,
      history: this.orchestrator.history,
      auditLog: this.orchestrator.auditLog,
    };
    const tmpPath = `${this.stateFile}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await fs.rename(tmpPath, this.stateFile);
  }

  _assertMutableRole(role) {
    if (!role) return;
    if (!VALID_ROLES.has(role)) {
      throw new Error(`Peran RBAC tidak dikenal: ${role}`);
    }
    if (READ_ONLY_ROLES.has(role)) {
      throw new Error(`Akses ditolak: peran '${role}' hanya memiliki hak baca (read-only).`);
    }
  }

  previewArtifacts(config = this.orchestrator.candidate) {
    const prepared = this.orchestrator.validate(config);
    const adapters = [];
    const artifactsByFile = [];
    for (const item of prepared) {
      const files = Object.entries(item.artifacts).map(([file, content]) => ({
        adapter: item.adapter.id,
        file,
        bytes: Buffer.byteLength(String(content), 'utf8'),
        content: String(content),
      }));
      adapters.push({
        id: item.adapter.id,
        priority: item.adapter.priority,
        fileCount: files.length,
        files: files.map(({ file, bytes }) => ({ file, bytes })),
      });
      artifactsByFile.push(...files);
    }
    return { ok: true, adapters, artifactsByFile };
  }

  async getSnapshot() {
    await this.init();
    const diff = computeConfigDiff(this.orchestrator.running, this.orchestrator.candidate);
    let candidateValidation;
    try {
      const preview = this.previewArtifacts(this.orchestrator.candidate);
      candidateValidation = { ok: true, error: null, ...preview };
    } catch (err) {
      candidateValidation = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        adapters: [],
        artifactsByFile: [],
      };
    }

    const activeArtifacts = [];
    for (const adapter of this.orchestrator.adapters) {
      const map = this.orchestrator.activeArtifacts.get(adapter.id);
      if (!map) continue;
      for (const [file, content] of Object.entries(map)) {
        activeArtifacts.push({
          adapter: adapter.id,
          priority: adapter.priority,
          file,
          bytes: Buffer.byteLength(String(content), 'utf8'),
          content: String(content),
        });
      }
    }

    const status = this.orchestrator.getStatus();
    return {
      revision: status.revision,
      hasPendingConfirm: status.hasPendingConfirm,
      pendingDeadline: status.pendingDeadline,
      pendingTimeoutSec: this.orchestrator.pendingConfirm?.timeoutSec ?? 0,
      hasChanges: diff.length > 0,
      diff,
      running: clone(this.orchestrator.running),
      candidate: clone(this.orchestrator.candidate),
      startup: clone(this.orchestrator.startup),
      adapterOrder: status.adapterOrder,
      activeArtifacts,
      candidateValidation,
      history: clone(this.orchestrator.history)
        .slice(-25)
        .reverse()
        .map((h) => ({
          revision: h.revision,
          timestamp: h.timestamp,
          actor: h.actor,
          note: h.note,
          hostname: h.config?.['minedge-system:system']?.hostname ?? h.config?.routing?.hostname ?? 'minedge',
        })),
      auditLog: clone(status.auditLog).slice(-40).reverse(),
    };
  }

  async updateCandidate(nextConfig, { role = 'super-admin', merge = false } = {}) {
    await this.init();
    this._assertMutableRole(role);
    this.orchestrator.editCandidate(nextConfig, { merge });
    await this._persist();
    return this.getSnapshot();
  }

  async discardCandidate({ role = 'super-admin' } = {}) {
    await this.init();
    this._assertMutableRole(role);
    this.orchestrator.discardCandidate();
    await this._persist();
    return this.getSnapshot();
  }

  async validateCandidate() {
    await this.init();
    return this.previewArtifacts(this.orchestrator.candidate);
  }

  async commit({ actor = 'admin', role = 'super-admin', note = 'commit', confirmTimeoutSec = 0 } = {}) {
    await this.init();
    const res = await this.orchestrator.commit({
      actor,
      role,
      note,
      confirmTimeoutSec,
      waitForConfirm: false,
    });
    await this._persist();
    return {
      commit: res,
      snapshot: await this.getSnapshot(),
    };
  }

  async confirm({ role = 'super-admin' } = {}) {
    await this.init();
    this._assertMutableRole(role);
    const res = this.orchestrator.confirm();
    await this._persist();
    return {
      confirm: res,
      snapshot: await this.getSnapshot(),
    };
  }

  async cancelConfirm({ role = 'super-admin' } = {}) {
    await this.init();
    this._assertMutableRole(role);
    const res = await this.orchestrator.cancelConfirm();
    await this._persist();
    return {
      cancel: res,
      snapshot: await this.getSnapshot(),
    };
  }

  async rollback(revision, { actor = 'admin', role = 'super-admin' } = {}) {
    await this.init();
    const res = await this.orchestrator.rollback(revision, { actor, role });
    await this._persist();
    return {
      rollback: res,
      snapshot: await this.getSnapshot(),
    };
  }

  async exportConfig(filename, which = 'candidate') {
    await this.init();
    const exportDir = path.join(this.runtimeDir, 'exports');
    await fs.mkdir(exportDir, { recursive: true, mode: 0o700 });
    const target = resolveConfinedPath(filename, exportDir);
    const data = which === 'running' ? this.orchestrator.running : this.orchestrator.candidate;
    await fs.writeFile(target, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    return { path: target, bytes: Buffer.byteLength(JSON.stringify(data, null, 2)) };
  }

  async importConfig(filename, { role = 'super-admin' } = {}) {
    await this.init();
    this._assertMutableRole(role);
    const exportDir = path.join(this.runtimeDir, 'exports');
    const target = resolveConfinedPath(filename, exportDir);
    const parsed = JSON.parse(await fs.readFile(target, 'utf8'));
    this.orchestrator.editCandidate(parsed);
    await this._persist();
    return this.getSnapshot();
  }

  dispose() {
    if (this.orchestrator) {
      this.orchestrator.dispose();
    }
  }
}

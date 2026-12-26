// MinEdge OS — sysrepo Transaction Orchestrator
// Mengimplementasikan alur candidate -> validate -> commit (10..60) -> confirm -> startup
// dengan automatic reverse-order rollback, timeout ketat <= 10 detik, dan RBAC 5 peran.

import { createDefaultAdapters } from './adapters.mjs';

export const DEFAULT_ADAPTER_TIMEOUT_MS = 10_000;
export const MAX_CONFIRM_TIMEOUT_SEC = 3600;

export const VALID_ROLES = new Set([
  'super-admin',
  'net-ops',
  'isp-ops',
  'sec-auditor',
  'telemetry-ro',
]);

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, idx) => deepEqual(item, b[idx]));
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
}

export function deepMerge(base, patch) {
  const result = isPlainObject(base) ? clone(base) : {};
  if (!isPlainObject(patch)) return result;
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(result[key])) {
      result[key] = deepMerge(result[key], value);
    } else {
      result[key] = clone(value);
    }
  }
  return result;
}

function getChangedTopLevelKeys(prevConfig, nextConfig) {
  const keys = new Set([
    ...Object.keys(isPlainObject(prevConfig) ? prevConfig : {}),
    ...Object.keys(isPlainObject(nextConfig) ? nextConfig : {}),
  ]);
  const changed = [];
  for (const key of keys) {
    if (!deepEqual(prevConfig?.[key], nextConfig?.[key])) {
      changed.push(key);
    }
  }
  return changed.sort();
}

export function assertRbacForCommit(role, prevConfig, nextConfig) {
  if (!role) return;
  if (!VALID_ROLES.has(role)) {
    throw new Error(`Peran RBAC tidak dikenal: ${role}`);
  }
  if (role === 'super-admin') return;

  if (role === 'sec-auditor' || role === 'telemetry-ro') {
    throw new Error(`Akses ditolak: peran '${role}' hanya memiliki hak baca (read-only).`);
  }

  const changedKeys = getChangedTopLevelKeys(prevConfig, nextConfig);

  if (role === 'isp-ops') {
    const forbidden = changedKeys.filter((k) => k !== 'minedge-access:access' && k !== 'access');
    if (forbidden.length > 0) {
      throw new Error(
        `Akses ditolak: peran 'isp-ops' hanya boleh mengubah minedge-access (ditolak: ${forbidden.join(', ')}).`
      );
    }
    return;
  }

  if (role === 'net-ops') {
    const prevSys = prevConfig?.['minedge-system:system'] ?? prevConfig?.system ?? {};
    const nextSys = nextConfig?.['minedge-system:system'] ?? nextConfig?.system ?? {};
    if (!deepEqual(prevSys.rbac, nextSys.rbac)) {
      throw new Error("Akses ditolak: peran 'net-ops' tidak boleh mengubah konfigurasi RBAC.");
    }
    if (!deepEqual(prevSys['ota-update'], nextSys['ota-update'])) {
      throw new Error("Akses ditolak: peran 'net-ops' tidak boleh mengubah konfigurasi OTA update.");
    }
    if (!deepEqual(prevSys.management, nextSys.management)) {
      throw new Error("Akses ditolak: peran 'net-ops' tidak boleh mengubah pengaturan keamanan manajemen sistem.");
    }
    if (!deepEqual(prevSys.watchdog, nextSys.watchdog)) {
      throw new Error("Akses ditolak: peran 'net-ops' tidak boleh mengubah pengaturan hardware watchdog.");
    }
  }
}

async function runWithTimeout(fn, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Timeout adapter '${label}' melebihi ${timeoutMs} ms.`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function summarizeArtifacts(artifacts) {
  if (!artifacts || typeof artifacts !== 'object') return [];
  return Object.entries(artifacts).map(([file, content]) => ({
    file,
    bytes: Buffer.byteLength(String(content), 'utf8'),
  }));
}

export class SysrepoOrchestrator {
  constructor(options = {}) {
    const rawAdapters = options.adapters ?? createDefaultAdapters();
    this.adapters = [...rawAdapters].sort((a, b) => a.priority - b.priority);
    this.adapterTimeoutMs = options.adapterTimeoutMs ?? DEFAULT_ADAPTER_TIMEOUT_MS;
    this.now = options.now ?? (() => Date.now());
    this.onAutoRollback = options.onAutoRollback ?? null;

    this.candidate = clone(options.initialConfig ?? {});
    this.running = clone(options.initialConfig ?? {});
    this.startup = clone(options.initialConfig ?? {});

    this.activeArtifacts = new Map();
    this.revision = 0;
    this.history = [];
    this.auditLog = [];
    this.pendingConfirm = null;
    this._confirmTimer = null;
  }

  editCandidate(config, { merge = false } = {}) {
    if (!isPlainObject(config)) {
      throw new Error('Konfigurasi candidate harus berupa objek JSON.');
    }
    this.candidate = merge ? deepMerge(this.candidate, config) : clone(config);
    return clone(this.candidate);
  }

  discardCandidate() {
    this.candidate = clone(this.running);
    return clone(this.candidate);
  }

  validate(config = this.candidate) {
    if (!isPlainObject(config)) {
      throw new Error('Konfigurasi yang divalidasi harus berupa objek JSON.');
    }
    const prepared = [];
    for (const adapter of this.adapters) {
      const artifacts = adapter.prepare(clone(config));
      if (artifacts !== null && artifacts !== undefined) {
        prepared.push({
          adapter,
          artifacts,
          files: summarizeArtifacts(artifacts),
        });
      }
    }
    return prepared;
  }

  async _abortAdapters(appliedEntries, reason, context) {
    const aborted = [];
    const errors = [];
    // Rollback wajib dalam urutan prioritas terbalik (60 -> 10)
    for (let i = appliedEntries.length - 1; i >= 0; i -= 1) {
      const { adapter, previousArtifacts } = appliedEntries[i];
      try {
        await runWithTimeout(
          () => adapter.abort(clone(previousArtifacts), { ...context, reason }),
          this.adapterTimeoutMs,
          adapter.id
        );
        if (previousArtifacts === undefined || previousArtifacts === null) {
          this.activeArtifacts.delete(adapter.id);
        } else {
          this.activeArtifacts.set(adapter.id, clone(previousArtifacts));
        }
        aborted.push(adapter.id);
      } catch (err) {
        errors.push({
          adapter: adapter.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return { aborted, errors };
  }

  _clearConfirmTimer() {
    if (this._confirmTimer) {
      clearTimeout(this._confirmTimer);
      this._confirmTimer = null;
    }
  }

  _recordHistory(config, actor, note) {
    this.revision += 1;
    const entry = {
      revision: this.revision,
      timestamp: new Date(this.now()).toISOString(),
      actor: actor ?? 'system',
      note: note ?? 'commit',
      config: clone(config),
    };
    this.history.push(entry);
    return entry;
  }

  async commit(options = {}) {
    const {
      confirmTimeoutSec = 0,
      waitForConfirm = false,
      actor = 'system',
      role = null,
      note = 'commit',
      dryRun = false,
    } = options;

    if (!Number.isInteger(confirmTimeoutSec) || confirmTimeoutSec < 0 || confirmTimeoutSec > MAX_CONFIRM_TIMEOUT_SEC) {
      throw new Error(`confirmTimeoutSec harus bilangan bulat 0..${MAX_CONFIRM_TIMEOUT_SEC}.`);
    }

    if (this.pendingConfirm && !dryRun) {
      throw new Error(
        `Masih ada transaksi commit confirm yang belum dikonfirmasi (revisi target #${this.pendingConfirm.revisionPreview}). Konfirmasi atau batalkan terlebih dahulu.`
      );
    }

    const nextConfig = clone(this.candidate);
    assertRbacForCommit(role, this.running, nextConfig);

    // Fase 1: VALIDATE / PREPARE seluruh adapter sebelum menyentuh state aktif
    const prepared = this.validate(nextConfig);
    const plan = prepared.map(({ adapter, files }) => ({
      id: adapter.id,
      priority: adapter.priority,
      files,
    }));

    if (dryRun) {
      this.auditLog.push({
        event: 'dry-run',
        timestamp: new Date(this.now()).toISOString(),
        actor,
        role: role ?? 'unspecified',
        adapters: plan.map((p) => p.id),
      });
      return {
        ok: true,
        dryRun: true,
        revision: this.revision,
        adapters: plan,
      };
    }

    // Fase 2: APPLY berurutan sesuai prioritas (10 -> 60)
    const previousRunning = clone(this.running);
    const appliedEntries = [];
    const context = {
      actor,
      role,
      note,
      revisionPreview: this.revision + 1,
      timestamp: new Date(this.now()).toISOString(),
    };

    for (const item of prepared) {
      const { adapter, artifacts } = item;
      const previousArtifacts = this.activeArtifacts.has(adapter.id)
        ? clone(this.activeArtifacts.get(adapter.id))
        : undefined;
      try {
        await runWithTimeout(
          () => adapter.apply(clone(artifacts), context),
          this.adapterTimeoutMs,
          adapter.id
        );
        this.activeArtifacts.set(adapter.id, clone(artifacts));
        appliedEntries.push({ adapter, previousArtifacts, artifacts });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const rollbackResult = await this._abortAdapters(appliedEntries, message, context);
        this.running = previousRunning;
        this.auditLog.push({
          event: 'commit-aborted',
          timestamp: new Date(this.now()).toISOString(),
          actor,
          failedAdapter: adapter.id,
          error: message,
          abortedAdapters: rollbackResult.aborted,
        });
        const error = new Error(
          `Commit dibatalkan karena adapter '${adapter.id}' gagal: ${message}. Rollback dijalankan untuk: [${rollbackResult.aborted.join(', ')}].`
        );
        error.failedAdapter = adapter.id;
        error.abortedAdapters = rollbackResult.aborted;
        error.rollbackErrors = rollbackResult.errors;
        throw error;
      }
    }

    this.running = nextConfig;

    if (confirmTimeoutSec > 0) {
      const deadlineMs = this.now() + confirmTimeoutSec * 1000;
      const pending = {
        revisionPreview: this.revision + 1,
        previousRunning,
        appliedEntries,
        actor,
        role,
        note,
        deadline: new Date(deadlineMs).toISOString(),
        timeoutSec: confirmTimeoutSec,
      };
      this.pendingConfirm = pending;
      this._confirmTimer = setTimeout(() => {
        this._handleConfirmTimeout(pending).catch(() => {});
      }, confirmTimeoutSec * 1000);
      if (!waitForConfirm && typeof this._confirmTimer.unref === 'function') {
        this._confirmTimer.unref();
      }

      this.auditLog.push({
        event: 'commit-pending-confirm',
        timestamp: new Date(this.now()).toISOString(),
        actor,
        timeoutSec: confirmTimeoutSec,
        deadline: pending.deadline,
        adapters: plan.map((p) => p.id),
      });

      return {
        ok: true,
        pendingConfirm: true,
        deadline: pending.deadline,
        timeoutSec: confirmTimeoutSec,
        adapters: plan,
      };
    }

    this.startup = clone(this.running);
    const rev = this._recordHistory(this.running, actor, note);
    this.auditLog.push({
      event: 'commit-persisted',
      timestamp: rev.timestamp,
      actor,
      revision: rev.revision,
      adapters: plan.map((p) => p.id),
    });

    return {
      ok: true,
      pendingConfirm: false,
      revision: rev.revision,
      adapters: plan,
    };
  }

  async _handleConfirmTimeout(pending) {
    if (this.pendingConfirm !== pending) return;
    this._clearConfirmTimer();
    this.pendingConfirm = null;
    const rollbackResult = await this._abortAdapters(
      pending.appliedEntries,
      'commit-confirm-timeout',
      { actor: 'watchdog', note: 'commit confirm timeout' }
    );
    this.running = pending.previousRunning;
    this.auditLog.push({
      event: 'confirm-timeout-rollback',
      timestamp: new Date(this.now()).toISOString(),
      timeoutSec: pending.timeoutSec,
      abortedAdapters: rollbackResult.aborted,
      rollbackErrors: rollbackResult.errors,
    });
    if (typeof this.onAutoRollback === 'function') {
      this.onAutoRollback({
        reason: 'commit-confirm-timeout',
        abortedAdapters: rollbackResult.aborted,
        rollbackErrors: rollbackResult.errors,
      });
    }
  }

  confirm() {
    if (!this.pendingConfirm) {
      throw new Error('Tidak ada transaksi commit confirm yang menunggu konfirmasi.');
    }
    const pending = this.pendingConfirm;
    this._clearConfirmTimer();
    this.pendingConfirm = null;
    this.startup = clone(this.running);
    const rev = this._recordHistory(this.running, pending.actor, `${pending.note} (confirmed)`);
    this.auditLog.push({
      event: 'commit-confirmed',
      timestamp: rev.timestamp,
      actor: pending.actor,
      revision: rev.revision,
    });
    return {
      ok: true,
      revision: rev.revision,
      persisted: true,
    };
  }

  async cancelConfirm() {
    if (!this.pendingConfirm) {
      throw new Error('Tidak ada transaksi commit confirm yang aktif.');
    }
    const pending = this.pendingConfirm;
    this._clearConfirmTimer();
    this.pendingConfirm = null;
    const rollbackResult = await this._abortAdapters(
      pending.appliedEntries,
      'manual-cancel-confirm',
      { actor: pending.actor, note: 'cancel confirm' }
    );
    this.running = pending.previousRunning;
    this.auditLog.push({
      event: 'confirm-cancelled',
      timestamp: new Date(this.now()).toISOString(),
      abortedAdapters: rollbackResult.aborted,
    });
    return {
      ok: true,
      abortedAdapters: rollbackResult.aborted,
      rollbackErrors: rollbackResult.errors,
    };
  }

  async rollback(targetRevision, options = {}) {
    if (this.pendingConfirm) {
      return this.cancelConfirm();
    }
    const revEntry = this.history.find((h) => h.revision === targetRevision);
    if (!revEntry) {
      throw new Error(`Revisi #${targetRevision} tidak ditemukan.`);
    }
    const prevCandidate = clone(this.candidate);
    this.candidate = clone(revEntry.config);
    try {
      return await this.commit({
        actor: options.actor ?? 'rollback',
        role: options.role ?? null,
        note: `rollback to rev #${targetRevision}`,
      });
    } catch (err) {
      this.candidate = prevCandidate;
      throw err;
    }
  }

  getStatus() {
    return {
      revision: this.revision,
      hasPendingConfirm: Boolean(this.pendingConfirm),
      pendingDeadline: this.pendingConfirm?.deadline ?? null,
      adapterOrder: this.adapters.map((a) => ({ id: a.id, priority: a.priority })),
      activeAdapters: [...this.activeArtifacts.keys()],
      historyLength: this.history.length,
      auditLog: clone(this.auditLog),
    };
  }

  dispose() {
    this._clearConfirmTimer();
  }
}

// MinEdge OS — minedge-fwd: Atomic nftables Applier with Snapshot Rollback
// Mematuhi kontrak adapter docs/03-kontrak-yang-sysrepo-adapter.md:
// 1. Validasi sintaks pra-apply (nft -c -f)
// 2. Apply atomik (nft -f)
// 3. Rollback otomatis dari snapshot bila apply gagal
// 4. Batas waktu eksekusi ketat <= 10 detik

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 10_000;

async function defaultExec(cmd, args, options) {
  return execFileAsync(cmd, args, {
    timeout: options?.timeout ?? DEFAULT_TIMEOUT_MS,
    maxBuffer: 10 * 1024 * 1024,
  });
}

function buildReplaceScript(ruleset) {
  const trimmed = String(ruleset).trimStart();
  if (
    trimmed.startsWith('table inet minedge {}') ||
    trimmed.startsWith('delete table inet minedge') ||
    trimmed.startsWith('destroy table inet minedge') ||
    trimmed.startsWith('flush table inet minedge') ||
    trimmed.startsWith('flush ruleset')
  ) {
    return ruleset;
  }
  return `table inet minedge {}\ndelete table inet minedge\n${ruleset}`;
}

export async function applyRuleset(ruleset, options = {}) {
  const execFn = options.execFn ?? defaultExec;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'minedge-fwd-'));
  const candidatePath = path.join(tempDir, 'candidate.nft');
  const rollbackPath = path.join(tempDir, 'rollback.nft');
  const replacePayload = buildReplaceScript(ruleset);

  try {
    await fs.writeFile(candidatePath, replacePayload, { encoding: 'utf8', mode: 0o600 });

    // 1. Capture snapshot aktif jika tabel sudah ada (untuk rollback bila gagal)
    let snapshot = null;
    try {
      const snapRes = await execFn('nft', ['list', 'table', 'inet', 'minedge'], { timeout: timeoutMs });
      if (snapRes && typeof snapRes.stdout === 'string' && snapRes.stdout.trim().length > 0) {
        snapshot = snapRes.stdout;
      }
    } catch {
      snapshot = null;
    }

    // 2. Validasi sintaks sebelum menyentuh tabel aktif
    await execFn('nft', ['-c', '-f', candidatePath], { timeout: timeoutMs });

    // 3. Terapkan secara atomik; rollback bila gagal
    try {
      await execFn('nft', ['-f', candidatePath], { timeout: timeoutMs });
    } catch (applyErr) {
      let rolledBack = false;
      if (snapshot) {
        await fs.writeFile(rollbackPath, buildReplaceScript(snapshot), { encoding: 'utf8', mode: 0o600 });
        await execFn('nft', ['-f', rollbackPath], { timeout: timeoutMs });
        rolledBack = true;
      }
      const err = new Error(
        `Gagal menerapkan ruleset nftables (${applyErr instanceof Error ? applyErr.message : 'unknown'}).`
      );
      err.rolledBack = rolledBack;
      throw err;
    }

    return { applied: true, hadSnapshot: Boolean(snapshot) };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

#!/usr/bin/env node
// MinEdge OS — sysrepo Transaction Orchestrator CLI (dry-run default)
// Menjalankan validasi & rencana commit lintas 6 adapter dalam urutan prioritas 10 -> 60.

import fs from 'node:fs/promises';
import process from 'node:process';
import { createDefaultAdapters, createInMemoryApplyHooks } from './lib/adapters.mjs';
import { applyDeployment } from './lib/deploy.mjs';
import {
  createDeployApplyHooks,
  createSysrepoClient,
  syncFromSysrepo,
} from './lib/sysrepo-bridge.mjs';
import { deepMerge, SysrepoOrchestrator } from './lib/transaction.mjs';

function parseArgs(argv) {
  const opts = {
    inputs: [],
    stageDir: null,
    applyRoot: null,
    sysrepoSync: false,
    sysrepoDatastore: 'running',
    reload: false,
    confirmTimeoutSec: 0,
    waitConfirm: false,
    role: null,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input' && i + 1 < argv.length) {
      opts.inputs.push(argv[++i]);
    } else if (arg === '--stage-dir' && i + 1 < argv.length) {
      opts.stageDir = argv[++i];
    } else if (arg === '--apply-root' && i + 1 < argv.length) {
      opts.applyRoot = argv[++i];
    } else if (arg === '--sysrepo-sync') {
      opts.sysrepoSync = true;
    } else if (arg === '--sysrepo-datastore' && i + 1 < argv.length) {
      opts.sysrepoDatastore = argv[++i];
    } else if (arg === '--reload') {
      opts.reload = true;
    } else if (arg === '--confirm-timeout' && i + 1 < argv.length) {
      opts.confirmTimeoutSec = Number(argv[++i]);
    } else if (arg === '--wait-confirm') {
      opts.waitConfirm = true;
    } else if (arg === '--role' && i + 1 < argv.length) {
      opts.role = argv[++i];
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--dry-run') {
      // default behavior
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Argumen tidak dikenal: ${arg}`);
    }
  }
  return opts;
}

async function waitForConfirmOrTimeout(orchestrator, pendingTimeoutSec) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const prevHandler = orchestrator.onAutoRollback;

    const cleanup = () => {
      process.off('SIGUSR1', onConfirmSignal);
      process.off('SIGINT', onCancelSignal);
      process.off('SIGTERM', onCancelSignal);
      orchestrator.onAutoRollback = prevHandler;
    };

    const onConfirmSignal = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        resolve({ status: 'confirmed', detail: orchestrator.confirm() });
      } catch (err) {
        reject(err);
      }
    };

    const onCancelSignal = async (sig) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        const cancelled = await orchestrator.cancelConfirm();
        resolve({ status: 'cancelled', signal: sig, detail: cancelled });
      } catch (err) {
        reject(err);
      }
    };

    orchestrator.onAutoRollback = (info) => {
      if (typeof prevHandler === 'function') prevHandler(info);
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ status: 'auto-rolled-back', timeoutSec: pendingTimeoutSec, detail: info });
    };

    process.on('SIGUSR1', onConfirmSignal);
    process.on('SIGINT', onCancelSignal);
    process.on('SIGTERM', onCancelSignal);
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || (!opts.sysrepoSync && opts.inputs.length === 0)) {
    console.log(
      'Penggunaan: node orchestrator/orchestrator.mjs (--input <config.json> [--input <override.json>] | --sysrepo-sync [--sysrepo-datastore running|candidate|startup]) [--stage-dir <root> | --apply-root <root> [--reload]] [--role <rbac-role>] [--confirm-timeout <detik> [--wait-confirm]] [--json] [--dry-run]'
    );
    process.exit(opts.help ? 0 : 2);
  }
  if (opts.stageDir && opts.applyRoot) {
    throw new Error('Gunakan salah satu: --stage-dir atau --apply-root.');
  }
  if (opts.reload && !opts.applyRoot) {
    throw new Error('--reload hanya boleh digunakan bersama --apply-root.');
  }
  if (opts.waitConfirm && (!opts.applyRoot || !(opts.confirmTimeoutSec > 0))) {
    throw new Error('--wait-confirm hanya valid bersama --apply-root dan --confirm-timeout > 0.');
  }
  if (opts.applyRoot && opts.confirmTimeoutSec > 0 && !opts.waitConfirm) {
    throw new Error(
      '--confirm-timeout > 0 pada mode --apply-root memerlukan --wait-confirm agar watchdog rollback tidak berhenti saat proses CLI keluar.'
    );
  }

  const stateStore = new Map();
  let orchestrator;
  if (opts.applyRoot) {
    const deployHooks = createDeployApplyHooks({
      rootDir: opts.applyRoot,
      dryRun: false,
      reload: opts.reload,
      stateStore,
    });
    orchestrator = new SysrepoOrchestrator({ adapters: createDefaultAdapters(deployHooks) });
  } else if (opts.stageDir) {
    orchestrator = new SysrepoOrchestrator({
      adapters: createDefaultAdapters(createInMemoryApplyHooks(stateStore)),
    });
  } else {
    orchestrator = new SysrepoOrchestrator();
  }

  let result;
  if (opts.sysrepoSync) {
    const client = createSysrepoClient();
    const available = await client.isAvailable();
    if (!available) {
      throw new Error(
        'Daemon/CLI sysrepocfg tidak tersedia di host ini. Pasang sysrepo & netopeer2-server terlebih dahulu.'
      );
    }
    result = await syncFromSysrepo({
      client,
      orchestrator,
      datastore: opts.sysrepoDatastore,
      role: opts.role,
      confirmTimeoutSec: opts.confirmTimeoutSec,
      waitForConfirm: opts.waitConfirm,
      actor: opts.applyRoot ? 'sysrepo-apply' : opts.stageDir ? 'sysrepo-stage' : 'sysrepo-dry-run',
      dryRun: !opts.stageDir && !opts.applyRoot,
    });
  } else {
    let merged = {};
    for (const file of opts.inputs) {
      const payload = JSON.parse(await fs.readFile(file, 'utf8'));
      merged = deepMerge(merged, payload);
    }
    orchestrator.editCandidate(merged);
    result = await orchestrator.commit({
      dryRun: !opts.stageDir && !opts.applyRoot,
      role: opts.role,
      confirmTimeoutSec: opts.confirmTimeoutSec,
      waitForConfirm: opts.waitConfirm,
      actor: opts.applyRoot ? 'cli-apply' : opts.stageDir ? 'cli-stage' : 'cli-dry-run',
    });
  }

  let deployment = null;
  if (opts.stageDir) {
    deployment = await applyDeployment(Object.fromEntries(stateStore.entries()), {
      rootDir: opts.stageDir,
      dryRun: false,
    });
  }

  if (opts.json && !opts.waitConfirm) {
    process.stdout.write(`${JSON.stringify(deployment ? { ...result, deployment } : result, null, 2)}\n`);
    return;
  }

  if (!opts.json) {
    const modeLabel = opts.applyRoot
      ? `apply${opts.reload ? '+reload' : ''}`
      : deployment
        ? 'stage'
        : 'dry-run';
    console.log(
      `[minedge-orchestrator] Validasi & rencana commit (${modeLabel}) LULUS:`
    );
    for (const adapter of result.adapters) {
      const filesSummary = adapter.files.map((f) => `${f.file} (${f.bytes}B)`).join(', ');
      console.log(`  [${adapter.priority}] ${adapter.id} -> ${filesSummary}`);
    }
    if (deployment) {
      console.log(`  staged into ${opts.stageDir}: ${deployment.written} file(s)`);
      for (const entry of deployment.entries) {
        console.log(`    ${entry.target} (${entry.mode}, ${entry.bytes}B)`);
      }
    } else if (opts.applyRoot) {
      console.log(`  applied into ${opts.applyRoot}${opts.reload ? ' (services reloaded)' : ''}`);
    }
    if (opts.confirmTimeoutSec > 0) {
      console.log(`  commit confirm timer: ${opts.confirmTimeoutSec}s`);
    }
    if (opts.role) {
      console.log(`  RBAC role checked: ${opts.role}`);
    }
  }

  if (opts.waitConfirm && result.pendingConfirm) {
    if (!opts.json) {
      console.log(
        `[minedge-orchestrator] Menunggu konfirmasi (kill -USR1 ${process.pid}) selama ${opts.confirmTimeoutSec}s sebelum auto-rollback...`
      );
    }
    const outcome = await waitForConfirmOrTimeout(orchestrator, opts.confirmTimeoutSec);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ ...result, confirmOutcome: outcome }, null, 2)}\n`);
    } else {
      console.log(`[minedge-orchestrator] Confirm watchdog selesai: ${outcome.status}`);
    }
    if (outcome.status !== 'confirmed') {
      process.exitCode = 1;
    }
  }
}

main().catch((err) => {
  console.error(`[minedge-orchestrator] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

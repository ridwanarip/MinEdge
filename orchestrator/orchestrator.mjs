#!/usr/bin/env node
// MinEdge OS — sysrepo Transaction Orchestrator CLI (dry-run default)
// Menjalankan validasi & rencana commit lintas 6 adapter dalam urutan prioritas 10 -> 60.

import fs from 'node:fs/promises';
import process from 'node:process';
import { createDefaultAdapters, createInMemoryApplyHooks } from './lib/adapters.mjs';
import { applyDeployment } from './lib/deploy.mjs';
import { deepMerge, SysrepoOrchestrator } from './lib/transaction.mjs';

function parseArgs(argv) {
  const opts = {
    inputs: [],
    stageDir: null,
    confirmTimeoutSec: 0,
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
    } else if (arg === '--confirm-timeout' && i + 1 < argv.length) {
      opts.confirmTimeoutSec = Number(argv[++i]);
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

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.inputs.length === 0) {
    console.log(
      'Penggunaan: node orchestrator/orchestrator.mjs --input <config.json> [--input <override.json>] [--stage-dir <root>] [--role <rbac-role>] [--confirm-timeout <detik>] [--json] [--dry-run]'
    );
    process.exit(opts.help ? 0 : 2);
  }

  let merged = {};
  for (const file of opts.inputs) {
    const payload = JSON.parse(await fs.readFile(file, 'utf8'));
    merged = deepMerge(merged, payload);
  }

  const stateStore = new Map();
  const orchestrator = opts.stageDir
    ? new SysrepoOrchestrator({ adapters: createDefaultAdapters(createInMemoryApplyHooks(stateStore)) })
    : new SysrepoOrchestrator();
  orchestrator.editCandidate(merged);
  const result = await orchestrator.commit({
    dryRun: !opts.stageDir,
    role: opts.role,
    confirmTimeoutSec: opts.confirmTimeoutSec,
    actor: opts.stageDir ? 'cli-stage' : 'cli-dry-run',
  });

  let deployment = null;
  if (opts.stageDir) {
    deployment = await applyDeployment(Object.fromEntries(stateStore.entries()), {
      rootDir: opts.stageDir,
      dryRun: false,
    });
  }

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(deployment ? { ...result, deployment } : result, null, 2)}\n`);
    return;
  }

  console.log(
    `[minedge-orchestrator] Validasi & rencana commit (${deployment ? 'stage' : 'dry-run'}) LULUS:`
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
  }
  if (opts.confirmTimeoutSec > 0) {
    console.log(`  commit confirm timer: ${opts.confirmTimeoutSec}s`);
  }
  if (opts.role) {
    console.log(`  RBAC role checked: ${opts.role}`);
  }
}

main().catch((err) => {
  console.error(`[minedge-orchestrator] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

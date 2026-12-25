#!/usr/bin/env node
// MinEdge OS — minedge-fwd CLI Prototype
// Membaca payload datastore YANG JSON (kompatibel ekspor sysrepo),
// memvalidasi, mengompilasi ruleset nftables, dan mendukung mode --dry-run / --apply.

import fs from 'node:fs/promises';
import process from 'node:process';
import { applyRuleset } from './lib/applier.mjs';
import { compileFirewallRuleset } from './lib/compiler.mjs';

function parseArgs(argv) {
  const opts = { input: null, output: null, apply: false, dryRun: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input' && i + 1 < argv.length) {
      opts.input = argv[++i];
    } else if (arg === '--output' && i + 1 < argv.length) {
      opts.output = argv[++i];
    } else if (arg === '--apply') {
      opts.apply = true;
      opts.dryRun = false;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
      opts.apply = false;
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
  if (opts.help || !opts.input) {
    console.log(
      'Penggunaan: node adapters/minedge-fwd/minedge-fwd.mjs --input <file.json> [--dry-run | --apply] [--output <file.nft>]'
    );
    process.exit(opts.help ? 0 : 2);
  }

  const rawText = await fs.readFile(opts.input, 'utf8');
  const payload = JSON.parse(rawText);
  const ruleset = compileFirewallRuleset(payload);

  if (opts.output) {
    await fs.writeFile(opts.output, ruleset, 'utf8');
  }

  if (opts.apply) {
    const result = await applyRuleset(ruleset);
    console.log(`[minedge-fwd] Ruleset diterapkan atomik (snapshot sebelumnya: ${result.hadSnapshot}).`);
    return;
  }

  process.stdout.write(ruleset);
}

main().catch((err) => {
  console.error(`[minedge-fwd] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

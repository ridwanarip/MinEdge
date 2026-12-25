#!/usr/bin/env node
// MinEdge OS — minedge-ha CLI Prototype (dry-run default)
import fs from 'node:fs/promises';
import process from 'node:process';
import { compileConntrackdConfig, compileKeepalivedConfig } from './lib/compiler.mjs';

function parseArgs(argv) {
  const opts = { input: null, component: 'all' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input' && i + 1 < argv.length) {
      opts.input = argv[++i];
    } else if (arg === '--component' && i + 1 < argv.length) {
      opts.component = argv[++i];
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
  if (opts.help || !opts.input) {
    console.log('Penggunaan: node adapters/minedge-ha/minedge-ha.mjs --input <file.json> [--component keepalived|conntrackd|all] [--dry-run]');
    process.exit(opts.help ? 0 : 2);
  }
  const payload = JSON.parse(await fs.readFile(opts.input, 'utf8'));

  if (opts.component === 'keepalived') {
    process.stdout.write(compileKeepalivedConfig(payload));
  } else if (opts.component === 'conntrackd') {
    process.stdout.write(compileConntrackdConfig(payload));
  } else if (opts.component === 'all') {
    process.stdout.write(`=== keepalived.conf ===\n${compileKeepalivedConfig(payload)}\n=== conntrackd.conf ===\n${compileConntrackdConfig(payload)}`);
  } else {
    throw new Error(`Komponen tidak valid: ${opts.component}`);
  }
}

main().catch((err) => {
  console.error(`[minedge-ha] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

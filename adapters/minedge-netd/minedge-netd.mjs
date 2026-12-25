#!/usr/bin/env node
// MinEdge OS — minedge-netd CLI Prototype (dry-run default)
import fs from 'node:fs/promises';
import process from 'node:process';
import { compileNetworkdUnits } from './lib/compiler.mjs';

function parseArgs(argv) {
  const opts = { input: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input' && i + 1 < argv.length) {
      opts.input = argv[++i];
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
    console.log('Penggunaan: node adapters/minedge-netd/minedge-netd.mjs --input <interfaces.json> [--dry-run]');
    process.exit(opts.help ? 0 : 2);
  }
  const payload = JSON.parse(await fs.readFile(opts.input, 'utf8'));
  const units = compileNetworkdUnits(payload);
  for (const [filename, content] of Object.entries(units)) {
    process.stdout.write(`=== ${filename} ===\n${content}\n`);
  }
}

main().catch((err) => {
  console.error(`[minedge-netd] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

#!/usr/bin/env node
// MinEdge OS — minedge-obs CLI Prototype (dry-run default)
import fs from 'node:fs/promises';
import process from 'node:process';
import {
  compileChronyConfig,
  compilePmacctConfig,
  compileRsyslogForwardConfig,
} from './lib/compiler.mjs';

function parseArgs(argv) {
  const opts = { input: null, component: 'all' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input' && i + 1 < argv.length) opts.input = argv[++i];
    else if (arg === '--component' && i + 1 < argv.length) opts.component = argv[++i];
    else if (arg === '--dry-run') { /* default */ }
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else throw new Error(`Argumen tidak dikenal: ${arg}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.input) {
    console.log('Penggunaan: node adapters/minedge-obs/minedge-obs.mjs --input <telemetry.json> [--component chrony|rsyslog|ipfix|all] [--dry-run]');
    process.exit(opts.help ? 0 : 2);
  }
  const payload = JSON.parse(await fs.readFile(opts.input, 'utf8'));
  if (opts.component === 'chrony') process.stdout.write(compileChronyConfig(payload));
  else if (opts.component === 'rsyslog') process.stdout.write(compileRsyslogForwardConfig(payload));
  else if (opts.component === 'ipfix') process.stdout.write(compilePmacctConfig(payload));
  else if (opts.component === 'all') {
    process.stdout.write(
      `=== chrony.conf ===\n${compileChronyConfig(payload)}\n=== rsyslog.conf ===\n${compileRsyslogForwardConfig(payload)}\n=== pmacctd.conf ===\n${compilePmacctConfig(payload)}`
    );
  } else throw new Error(`Komponen tidak valid: ${opts.component}`);
}

main().catch((err) => {
  console.error(`[minedge-obs] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

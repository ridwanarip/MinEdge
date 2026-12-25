#!/usr/bin/env node
// MinEdge OS — minedge-svcd CLI Prototype (dry-run default)
import fs from 'node:fs/promises';
import process from 'node:process';
import {
  compileAccelPppConfig,
  compileFreeradiusClientsConfig,
  compileJoolNat64Config,
  compileKeaDhcp4Config,
  compileStrongswanConfig,
  compileUnboundConfig,
  compileWireguardConfigs,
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
    console.log('Penggunaan: node adapters/minedge-svcd/minedge-svcd.mjs --input <file.json> [--component dns|dhcp4|wireguard|ipsec|nat64|pppoe|radius|all] [--dry-run]');
    process.exit(opts.help ? 0 : 2);
  }
  const payload = JSON.parse(await fs.readFile(opts.input, 'utf8'));

  if (opts.component === 'dns') {
    process.stdout.write(compileUnboundConfig(payload));
  } else if (opts.component === 'dhcp4') {
    process.stdout.write(compileKeaDhcp4Config(payload));
  } else if (opts.component === 'wireguard') {
    const wg = compileWireguardConfigs(payload);
    for (const [f, body] of Object.entries(wg)) {
      process.stdout.write(`=== ${f} ===\n${body}\n`);
    }
  } else if (opts.component === 'ipsec') {
    process.stdout.write(compileStrongswanConfig(payload));
  } else if (opts.component === 'nat64') {
    process.stdout.write(compileJoolNat64Config(payload));
  } else if (opts.component === 'pppoe') {
    process.stdout.write(compileAccelPppConfig(payload));
  } else if (opts.component === 'radius') {
    process.stdout.write(compileFreeradiusClientsConfig(payload));
  } else if (opts.component === 'all') {
    process.stdout.write(
      `=== unbound.conf ===\n${compileUnboundConfig(payload)}\n` +
      `=== kea-dhcp4.conf ===\n${compileKeaDhcp4Config(payload)}\n` +
      `=== jool-nat64.json ===\n${compileJoolNat64Config(payload)}\n` +
      `=== swanctl.conf ===\n${compileStrongswanConfig(payload)}\n` +
      `=== accel-ppp.conf ===\n${compileAccelPppConfig(payload)}\n` +
      `=== freeradius-clients.conf ===\n${compileFreeradiusClientsConfig(payload)}\n`
    );
    const wg = compileWireguardConfigs(payload);
    for (const [f, body] of Object.entries(wg)) {
      process.stdout.write(`=== ${f} ===\n${body}\n`);
    }
  } else {
    throw new Error(`Komponen tidak valid: ${opts.component}`);
  }
}

main().catch((err) => {
  console.error(`[minedge-svcd] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

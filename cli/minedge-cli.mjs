#!/usr/bin/env node
// MinEdge OS — Interactive Router CLI Shell
// Jalankan langsung untuk mode interaktif (`node cli/minedge-cli.mjs`) atau `--exec "<perintah>"`.

import process from 'node:process';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { VALID_ROLES } from '../orchestrator/lib/transaction.mjs';
import { RouterStore } from '../webui/lib/router-store.mjs';
import { executeCliCommand } from './lib/engine.mjs';

const COMMAND_SUGGESTIONS = [
  'help',
  'show status',
  'show interfaces',
  'show firewall',
  'show services',
  'show routing',
  'show ha',
  'show telemetry',
  'show diff',
  'show artifacts',
  'show history',
  'show audit',
  'role ',
  'set ',
  'unset ',
  'interface add ',
  'interface remove ',
  'firewall rule add ',
  'firewall rule remove ',
  'xdp block ',
  'xdp unblock ',
  'dhcp add ',
  'dhcp remove ',
  'validate',
  'commit',
  'commit --confirm 60',
  'confirm',
  'cancel',
  'discard',
  'rollback ',
  'save ',
  'load ',
  'exit',
];

function parseCliFlags(argv) {
  const opts = {
    role: 'super-admin',
    stateFile: null,
    execCommands: [],
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--role' && i + 1 < argv.length) {
      opts.role = argv[++i];
    } else if (arg === '--state' && i + 1 < argv.length) {
      opts.stateFile = argv[++i];
    } else if (arg === '--exec' && i + 1 < argv.length) {
      opts.execCommands.push(argv[++i]);
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Argumen tidak dikenal: ${arg}`);
    }
  }
  return opts;
}

async function main() {
  const opts = parseCliFlags(process.argv.slice(2));
  if (opts.help) {
    console.log(
      'Penggunaan: node cli/minedge-cli.mjs [--role super-admin|net-ops|isp-ops|sec-auditor|telemetry-ro] [--state <path>] [--exec "<perintah>"]'
    );
    process.exit(0);
  }
  if (!VALID_ROLES.has(opts.role)) {
    throw new Error(`Peran RBAC tidak valid: ${opts.role}`);
  }

  const store = new RouterStore({ stateFile: opts.stateFile ?? undefined });
  await store.init();
  let activeRole = opts.role;

  if (opts.execCommands.length > 0) {
    try {
      for (const cmdLine of opts.execCommands) {
        const res = await executeCliCommand(store, cmdLine, {
          role: activeRole,
          actor: 'cli-exec',
        });
        activeRole = res.role;
        if (res.output) console.log(res.output);
        if (res.exit) break;
      }
    } finally {
      store.dispose();
    }
    return;
  }

  console.log('MinEdge OS Interactive CLI — ketik "help" untuk daftar perintah, "exit" untuk keluar.');
  const rl = readline.createInterface({
    input,
    output,
    completer: (line) => {
      const hits = COMMAND_SUGGESTIONS.filter((c) => c.startsWith(line));
      return [hits.length ? hits : COMMAND_SUGGESTIONS, line];
    },
  });

  try {
    while (true) {
      const snap = await store.getSnapshot();
      const dirtyMark = snap.hasChanges ? '*' : '';
      const confirmMark = snap.hasPendingConfirm ? ' [pending-confirm]' : '';
      const promptStr = `minedge(${activeRole})${dirtyMark}${confirmMark}# `;
      let line;
      try {
        line = await rl.question(promptStr);
      } catch {
        break;
      }
      try {
        const res = await executeCliCommand(store, line, {
          role: activeRole,
          actor: `cli:${activeRole}`,
        });
        activeRole = res.role;
        if (res.output) console.log(res.output);
        if (res.exit) break;
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    rl.close();
    store.dispose();
  }
}

main().catch((err) => {
  console.error(`[minedge-cli] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

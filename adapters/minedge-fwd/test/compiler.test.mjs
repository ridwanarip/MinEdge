import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyRuleset } from '../lib/applier.mjs';
import { compileFirewallRuleset } from '../lib/compiler.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BASELINE_PATH = path.resolve(__dirname, '../../../yang/examples/baseline-config.json');

function loadBaseline() {
  return JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
}

describe('minedge-fwd compiler', () => {
  it('compiles baseline YANG datastore into compliant nftables ruleset', () => {
    const ruleset = compileFirewallRuleset(loadBaseline());

    assert.match(ruleset, /table inet minedge/);
    assert.match(ruleset, /set zone_wan/);
    assert.match(ruleset, /set zone_lan/);
    assert.match(ruleset, /policy drop;/);
    assert.match(ruleset, /iifname @zone_wan udp sport 547 udp dport 546 accept/);
    assert.match(ruleset, /iifname @zone_lan tcp dport \{ 22, 443, 830, 9339 \} accept/);
    assert.doesNotMatch(ruleset, /iifname @zone_wan tcp dport \{ 22/);
    assert.doesNotMatch(ruleset, /^\s*flags offload$/m);
    assert.match(ruleset, /iifname @zone_guest oifname @zone_lan counter drop/);
    assert.match(ruleset, /meta nfproto ipv4 oifname @zone_wan masquerade/);
  });

  it('enables hardware offload and MSS clamping when requested', () => {
    const cfg = loadBaseline();
    cfg['minedge-firewall:firewall'].flowtable['hardware-offload'] = true;
    cfg['minedge-firewall:firewall'].nat['mss-clamping'] = true;

    const ruleset = compileFirewallRuleset(cfg);
    assert.match(ruleset, /^\s*flags offload$/m);
    assert.match(ruleset, /chain mangle_forward/);
    assert.match(ruleset, /maxseg size set rt mtu/);
  });

  it('rejects injected interface names', () => {
    const cfg = loadBaseline();
    cfg['minedge-firewall:firewall'].zone[0].interfaces = ['wan0; flush ruleset'];

    assert.throws(() => compileFirewallRuleset(cfg), /Nama antarmuka tidak valid/);
  });

  it('rejects duplicate interfaces across zones', () => {
    const cfg = loadBaseline();
    cfg['minedge-firewall:firewall'].zone[1].interfaces = ['wan0'];

    assert.throws(() => compileFirewallRuleset(cfg), /lebih dari satu zona/);
  });

  it('rejects invalid policy actions and ports', () => {
    const cfgBadAction = loadBaseline();
    cfgBadAction['minedge-firewall:firewall']['zone-policy'][0].action = 'allow';
    assert.throws(() => compileFirewallRuleset(cfgBadAction), /Action tidak valid/);

    const cfgBadPort = loadBaseline();
    cfgBadPort['minedge-firewall:firewall']['management-access']['tcp-ports'] = [70000];
    assert.throws(() => compileFirewallRuleset(cfgBadPort), /management-access\.tcp-ports/);
  });

  it('enforces SSH ban lookup, SQM bypass mark, system.management guard, and clean disable', () => {
    const cfg = loadBaseline();
    cfg['minedge-firewall:firewall']['management-access']['allowed-zones'] = ['lan', 'wan'];
    cfg['minedge-system:system'].management['wan-management-enabled'] = false;

    const ruleset = compileFirewallRuleset(cfg);
    assert.match(ruleset, /ip saddr @ssh_bruteforce_v4 counter drop/);
    assert.match(ruleset, /ip6 saddr @ssh_bruteforce_v6 counter drop/);
    assert.match(ruleset, /meta mark != 0x100 flow add @ft/);
    assert.doesNotMatch(ruleset, /iifname @zone_wan tcp dport \{ 22/);

    const disabled = loadBaseline();
    disabled['minedge-firewall:firewall'].enabled = false;
    const disabledRules = compileFirewallRuleset(disabled);
    assert.match(disabledRules, /delete table inet minedge/);
  });

  it('keeps valid nftables base chain policy drop when default policy is reject, emits idempotent table reset, and rejects duplicate zone-policy pairs', () => {
    const cfg = loadBaseline();
    cfg['minedge-firewall:firewall']['default-ipv6-inbound-policy'] = 'reject';
    const ruleset = compileFirewallRuleset(cfg);

    assert.match(ruleset, /^table inet minedge \{\}\ndelete table inet minedge/m);
    assert.doesNotMatch(ruleset, /policy reject;/);
    assert.match(ruleset, /type filter hook input priority filter; policy drop;/);
    assert.match(ruleset, /counter reject\n\s*\}/);

    const dupCfg = loadBaseline();
    dupCfg['minedge-firewall:firewall']['zone-policy'].push({
      name: 'lan-to-wan-dup',
      from: 'lan',
      'from-zone': 'lan',
      'to-zone': 'wan',
      action: 'drop',
    });
    assert.throws(() => compileFirewallRuleset(dupCfg), /Duplikasi pasangan zona/);
  });
});

describe('minedge-fwd atomic applier', () => {
  it('validates before applying and succeeds with snapshot capture', async () => {
    const calls = [];
    const execFn = async (cmd, args) => {
      calls.push([cmd, args[0]]);
      if (args[0] === 'list') {
        return { stdout: 'table inet minedge {}\n' };
      }
      return { stdout: '' };
    };

    const result = await applyRuleset('table inet minedge {}\n', { execFn });
    assert.equal(result.applied, true);
    assert.equal(result.hadSnapshot, true);
    assert.deepEqual(calls, [
      ['nft', 'list'],
      ['nft', '-c'],
      ['nft', '-f'],
    ]);
  });

  it('aborts without applying if syntax validation fails', async () => {
    const calls = [];
    const execFn = async (cmd, args) => {
      calls.push([cmd, args[0]]);
      if (args[0] === '-c') {
        throw new Error('syntax error');
      }
      return { stdout: '' };
    };

    await assert.rejects(() => applyRuleset('broken rules', { execFn }), /syntax error/);
    assert.deepEqual(calls, [
      ['nft', 'list'],
      ['nft', '-c'],
    ]);
  });

  it('rolls back automatically from snapshot if atomic apply fails', async () => {
    const calls = [];
    let applyCount = 0;
    const execFn = async (cmd, args) => {
      calls.push([cmd, args[0]]);
      if (args[0] === 'list') {
        return { stdout: 'table inet minedge { /* prev */ }\n' };
      }
      if (args[0] === '-f') {
        applyCount += 1;
        if (applyCount === 1) {
          throw new Error('netlink busy');
        }
      }
      return { stdout: '' };
    };

    await assert.rejects(
      () => applyRuleset('table inet minedge {}\n', { execFn }),
      (err) => {
        assert.match(err.message, /netlink busy/);
        assert.equal(err.rolledBack, true);
        return true;
      }
    );

    assert.deepEqual(calls, [
      ['nft', 'list'],
      ['nft', '-c'],
      ['nft', '-f'],
      ['nft', '-f'],
    ]);
  });
});

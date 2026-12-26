import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { compileXdpMapPlan } from '../lib/compiler.mjs';

const FULLSTACK_PATH = new URL('../../yang/examples/full-stack-config.json', import.meta.url);

describe('minedge XDP/eBPF map compiler', () => {
  it('compiles full-stack-config.json XDP section into signed BPF map plan', () => {
    const payload = JSON.parse(fs.readFileSync(FULLSTACK_PATH, 'utf8'));
    const plan = compileXdpMapPlan(payload);

    assert.equal(plan.enabled, true);
    assert.equal(plan.requireSignedBpf, true);
    assert.deepEqual(plan.interfaces, ['wan0']);
    assert.equal(plan.cfg.syn_pps_limit, 50000);
    assert.equal(plan.cfg.udp_pps_limit, 100000);
    assert.equal(plan.blocklistV4.length, 1);
    assert.equal(plan.blocklistV4[0].cidr, '198.51.100.0/24');
    assert.equal(plan.blocklistV6.length, 1);
    assert.equal(plan.blocklistV6[0].cidr, '2001:db8:dead::/48');
  });

  it('rejects unsigned BPF, empty/invalid interfaces, bad/duplicate/host-bit CIDRs, and invalid PPS limits', () => {
    assert.throws(
      () => compileXdpMapPlan({ xdp: { enabled: true, 'require-signed-bpf': false, interface: ['wan0'] } }),
      /require-signed-bpf=true/
    );
    assert.throws(
      () => compileXdpMapPlan({ xdp: { enabled: true, interface: [] } }),
      /Minimal satu antarmuka/
    );
    assert.throws(
      () => compileXdpMapPlan({ xdp: { enabled: true, interface: ['wan0;drop'] } }),
      /Nama antarmuka XDP tidak valid/
    );
    assert.throws(
      () => compileXdpMapPlan({ xdp: { enabled: true, interface: ['wan0'], 'blocklist-prefix': ['198.51.100.0/40'] } }),
      /Panjang prefix blocklist tidak valid/
    );
    assert.throws(
      () => compileXdpMapPlan({ xdp: { enabled: true, interface: ['wan0'], 'blocklist-prefix': ['198.51.100.5/24'] } }),
      /host bits non-nol/
    );
    assert.throws(
      () => compileXdpMapPlan({ xdp: { enabled: true, interface: ['wan0'], 'blocklist-prefix': ['2001:db8::1/48'] } }),
      /host bits non-nol/
    );
    assert.throws(
      () => compileXdpMapPlan({ xdp: { enabled: true, interface: ['wan0'], 'blocklist-prefix': ['198.51.100.0/24', '198.51.100.0/24'] } }),
      /duplikat/
    );
    assert.throws(
      () => compileXdpMapPlan({ xdp: { enabled: true, interface: ['wan0'], 'ddos-ratelimit': { 'syn-pps-limit': -1 } } }),
      /uint32 tidak valid/
    );
  });

  it('supports IPv4-mapped IPv6 prefixes and validates host bits properly', () => {
    const plan = compileXdpMapPlan({
      xdp: {
        enabled: true,
        interface: ['wan0'],
        'blocklist-prefix': ['::ffff:198.51.100.0/120'],
      },
    });
    assert.equal(plan.blocklistV6.length, 1);
    assert.equal(plan.blocklistV6[0].cidr, '::ffff:198.51.100.0/120');

    assert.throws(
      () => compileXdpMapPlan({ xdp: { enabled: true, interface: ['wan0'], 'blocklist-prefix': ['::ffff:198.51.100.5/120'] } }),
      /host bits non-nol/
    );
  });
});

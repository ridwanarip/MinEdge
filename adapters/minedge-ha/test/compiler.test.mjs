import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileConntrackdConfig, compileKeepalivedConfig } from '../lib/compiler.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BASELINE_PATH = path.resolve(__dirname, '../../../yang/examples/baseline-config.json');

function loadBaseline() {
  return JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
}

describe('minedge-ha compiler', () => {
  it('renders disabled comments for baseline config where VRRP/conntrack are off', () => {
    const cfg = loadBaseline();
    assert.match(compileKeepalivedConfig(cfg), /VRRP disabled/);
    assert.match(compileConntrackdConfig(cfg), /conntrack-sync disabled/);
  });

  it('compiles enabled VRRP v3 keepalived.conf cleanly', () => {
    const cfg = loadBaseline();
    cfg['minedge-ha:ha'].vrrp.enabled = true;
    cfg['minedge-ha:ha'].vrrp.instance[0]['virtual-ipv6'] = ['2001:db8:10::1/64'];

    const out = compileKeepalivedConfig(cfg);
    assert.match(out, /vrrp_version 3/);
    assert.match(out, /vrrp_instance lan-gw/);
    assert.match(out, /interface lan0/);
    assert.match(out, /virtual_router_id 51/);
    assert.match(out, /priority 120/);
    assert.match(out, /advert_int 1\.000/);
    assert.match(out, /nopreempt/);
    assert.match(out, /192\.168\.10\.1\/24/);
    assert.match(out, /2001:db8:10::1\/64/);
  });

  it('compiles enabled conntrackd.conf with IPv4 peer', () => {
    const cfg = loadBaseline();
    cfg['minedge-ha:ha']['conntrack-sync'].enabled = true;

    const out = compileConntrackdConfig(cfg);
    assert.match(out, /Mode FTFW/);
    assert.match(out, /IPv4_Destination_Address 10\.255\.0\.2/);
    assert.match(out, /Interface ha0/);
  });

  it('requires explicit matching-family local-address for conntrack-sync and emits IPv6 bind properly', () => {
    const cfg = loadBaseline();
    cfg['minedge-ha:ha']['conntrack-sync'].enabled = true;
    cfg['minedge-ha:ha']['conntrack-sync']['local-address'] = 'fd00::1';
    cfg['minedge-ha:ha']['conntrack-sync']['peer-address'] = 'fd00::2';

    const out = compileConntrackdConfig(cfg);
    assert.match(out, /IPv6_address fd00::1/);
    assert.doesNotMatch(out, /IPv6_address ::$/m);
    assert.match(out, /IPv6_Destination_Address fd00::2/);

    const missingLocal = loadBaseline();
    missingLocal['minedge-ha:ha']['conntrack-sync'].enabled = true;
    delete missingLocal['minedge-ha:ha']['conntrack-sync']['local-address'];
    assert.throws(() => compileConntrackdConfig(missingLocal), /membutuhkan interface, local-address/);

    const wildcardLocal = loadBaseline();
    wildcardLocal['minedge-ha:ha']['conntrack-sync'].enabled = true;
    wildcardLocal['minedge-ha:ha']['conntrack-sync']['local-address'] = '0.0.0.0';
    assert.throws(() => compileConntrackdConfig(wildcardLocal), /wajib IP lokal unik/);

    const mismatchFamily = loadBaseline();
    mismatchFamily['minedge-ha:ha']['conntrack-sync'].enabled = true;
    mismatchFamily['minedge-ha:ha']['conntrack-sync']['local-address'] = '10.255.0.1';
    mismatchFamily['minedge-ha:ha']['conntrack-sync']['peer-address'] = 'fd00::2';
    assert.throws(() => compileConntrackdConfig(mismatchFamily), /Keluarga alamat/);
  });

  it('places virtual-ipv6 in virtual_ipaddress directly when instance is IPv6-only (VRRPv3)', () => {
    const cfg = loadBaseline();
    cfg['minedge-ha:ha'].vrrp.enabled = true;
    cfg['minedge-ha:ha'].vrrp.instance = [
      {
        name: 'lan-v6',
        vrid: 61,
        interface: 'lan0',
        priority: 120,
        'advert-interval-ms': 1000,
        preempt: false,
        'virtual-ipv4': [],
        'virtual-ipv6': ['2001:db8:10::1/64'],
      },
    ];
    const out = compileKeepalivedConfig(cfg);
    assert.match(out, /virtual_ipaddress \{\n\s*2001:db8:10::1\/64/);
    assert.doesNotMatch(out, /virtual_ipaddress_excluded/);
  });

  it('rejects injected interface names, duplicate VRIDs, and invalid peer IP', () => {
    const badIf = loadBaseline();
    badIf['minedge-ha:ha'].vrrp.instance[0].interface = 'lan0\nreboot';
    assert.throws(() => compileKeepalivedConfig(badIf), /Nama antarmuka tidak valid/);

    const dupVrid = loadBaseline();
    dupVrid['minedge-ha:ha'].vrrp.instance.push({
      ...dupVrid['minedge-ha:ha'].vrrp.instance[0],
      name: 'lan-gw-2',
    });
    assert.throws(() => compileKeepalivedConfig(dupVrid), /Duplikasi VRID/);

    const badPeer = loadBaseline();
    badPeer['minedge-ha:ha']['conntrack-sync'].enabled = true;
    badPeer['minedge-ha:ha']['conntrack-sync']['peer-address'] = 'not-an-ip';
    assert.throws(() => compileConntrackdConfig(badPeer), /peer-address/);
  });
});

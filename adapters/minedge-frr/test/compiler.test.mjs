import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileFrrConfig } from '../lib/compiler.mjs';

describe('minedge-frr compiler', () => {
  it('compiles BGP with RPKI origin validation, RFC 9234 role, BFD, and OSPF', () => {
    const out = compileFrrConfig({
      hostname: 'minedge-edge01',
      rpki: { enabled: true, caches: [{ host: '192.0.2.10', port: 3323, preference: 1 }] },
      bfd: { enabled: true, minTxMs: 300, minRxMs: 300, multiplier: 3 },
      bgp: {
        enabled: true,
        localAsn: 65010,
        routerId: '198.51.100.1',
        neighbors: [
          { address: '203.0.113.1', remoteAsn: 65001, role: 'provider', bfd: true, gtsmHops: 1, maxPrefix: 1000000 },
        ],
        networksIpv4: ['198.51.100.0/24'],
      },
      ospf: {
        enabled: true,
        routerId: '198.51.100.1',
        networks: [{ prefix: '10.0.0.0/24', area: '0.0.0.0' }],
        passiveInterfaces: ['lan0'],
      },
    });

    assert.match(out, /hostname minedge-edge01/);
    assert.match(out, /rpki cache 192\.0\.2\.10 3323 preference 1/);
    assert.match(out, /router bgp 65010/);
    assert.match(out, /neighbor 203\.0\.113\.1 local-role provider/);
    assert.match(out, /neighbor 203\.0\.113\.1 bfd profile minedge-default/);
    assert.match(out, /neighbor 203\.0\.113\.1 ttl-security hops 1/);
    assert.match(out, /neighbor 203\.0\.113\.1 route-map RPKI-FILTER in/);
    assert.match(out, /match rpki invalid/);
    assert.match(out, /bgp ebgp-requires-policy/);
    assert.doesNotMatch(out, /no bgp ebgp-requires-policy/);
    assert.match(out, /neighbor 203\.0\.113\.1 maximum-prefix 1000000/);
    assert.match(out, /router ospf/);
    assert.match(out, /passive-interface lan0/);
  });

  it('rejects invalid ASN, BGP role, invalid maxPrefix, bad OSPF area, and missing RPKI cache', () => {
    assert.throws(
      () => compileFrrConfig({ rpki: { enabled: true, caches: [] } }),
      /rpki\.caches wajib diisi/
    );
    assert.throws(
      () => compileFrrConfig({ bgp: { enabled: true, localAsn: 0, routerId: '1.1.1.1' } }),
      /ASN tidak valid/
    );
    assert.throws(
      () => compileFrrConfig({
        bgp: {
          enabled: true,
          localAsn: 65010,
          routerId: '1.1.1.1',
          neighbors: [{ address: '2.2.2.2', remoteAsn: 65001, role: 'evil' }],
        },
      }),
      /Peran BGP RFC 9234 tidak valid/
    );
    assert.throws(
      () => compileFrrConfig({
        bgp: {
          enabled: true,
          localAsn: 65010,
          routerId: '1.1.1.1',
          neighbors: [{ address: '2.2.2.2', remoteAsn: 65001, maxPrefix: 0 }],
        },
      }),
      /maxPrefix tidak valid/
    );
    assert.throws(
      () => compileFrrConfig({
        ospf: {
          enabled: true,
          routerId: '1.1.1.1',
          networks: [{ prefix: '10.0.0.0/24', area: 'bad-area' }],
        },
      }),
      /Area OSPF tidak valid/
    );

    const optOut = compileFrrConfig({
      bgp: { enabled: true, localAsn: 65010, routerId: '1.1.1.1', ebgpRequiresPolicy: false },
    });
    assert.match(optOut, /no bgp ebgp-requires-policy/);
  });
});

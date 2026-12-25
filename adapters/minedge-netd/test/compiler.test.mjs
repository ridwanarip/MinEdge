import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileNetworkdUnits } from '../lib/compiler.mjs';

describe('minedge-netd compiler', () => {
  it('generates physical WAN/LAN, VLAN, and LACP bond unit files', () => {
    const units = compileNetworkdUnits({
      interfaces: [
        { name: 'wan0', kind: 'physical', dhcp: true, acceptRa: true, mtu: 1500 },
        { name: 'lan0', kind: 'physical', addresses: ['192.168.10.1/24'], vlans: ['iot0'] },
        { name: 'iot0', kind: 'vlan', parent: 'lan0', vlanId: 30, addresses: ['192.168.30.1/24'] },
        { name: 'bond0', kind: 'bond', members: ['eth0', 'eth1'], mtu: 9000 },
      ],
    });

    assert.match(units['30-wan0.network'], /DHCP=yes/);
    assert.match(units['30-wan0.network'], /IPv6AcceptRA=yes/);
    assert.match(units['30-lan0.network'], /Address=192\.168\.10\.1\/24/);
    assert.match(units['30-lan0.network'], /VLAN=iot0/);
    assert.match(units['20-iot0.netdev'], /Kind=vlan/);
    assert.match(units['20-iot0.netdev'], /Id=30/);
    assert.match(units['10-bond0.netdev'], /Mode=802\.3ad/);
    assert.match(units['10-bond0.netdev'], /MTUBytes=9000/);
  });

  it('rejects invalid VLAN ID, MTU, CIDR, and injected names', () => {
    assert.throws(
      () => compileNetworkdUnits({ interfaces: [{ name: 'bad;rm', kind: 'physical' }] }),
      /Nama antarmuka tidak valid/
    );
    assert.throws(
      () => compileNetworkdUnits({ interfaces: [{ name: 'iot0', kind: 'vlan', parent: 'lan0', vlanId: 5000 }] }),
      /VLAN ID tidak valid/
    );
    assert.throws(
      () => compileNetworkdUnits({ interfaces: [{ name: 'wan0', kind: 'physical', mtu: 100 }] }),
      /MTU tidak valid/
    );
    assert.throws(
      () => compileNetworkdUnits({ interfaces: [{ name: 'lan0', kind: 'physical', addresses: ['999.1.1.1/24'] }] }),
      /CIDR tidak valid/
    );
  });

  it('auto-binds VLAN child to parent .network without mutating input object', () => {
    const vlanInput = { name: 'guest0', kind: 'vlan', parent: 'lan0', vlanId: 40 };
    const units = compileNetworkdUnits({
      interfaces: [
        { name: 'lan0', kind: 'physical', addresses: ['192.168.10.1/24'] },
        vlanInput,
      ],
    });
    assert.match(units['30-lan0.network'], /^VLAN=guest0$/m);
    assert.equal(Object.prototype.hasOwnProperty.call(vlanInput, '_vlanParent'), false);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compileKeaDhcp4Config,
  compileUnboundConfig,
  compileWireguardConfigs,
} from '../lib/compiler.mjs';

const SAMPLE_WG_PUBKEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

describe('minedge-svcd compiler', () => {
  it('compiles Unbound DNS with DoT, DNSSEC, and RPZ', () => {
    const out = compileUnboundConfig({
      'minedge-services:services': {
        dns: {
          enabled: true,
          dnssec: true,
          'dot-enabled': true,
          'rpz-enabled': true,
          'listen-interface': ['lan0'],
          'forward-upstream': ['1.1.1.1', '9.9.9.9'],
        },
      },
    });
    assert.match(out, /interface: lan0/);
    assert.match(out, /auto-trust-anchor-file:/);
    assert.match(out, /forward-tls-upstream: yes/);
    assert.match(out, /forward-addr: 1\.1\.1\.1@853/);
    assert.match(out, /zonefile: "\/var\/lib\/minedge\/rpz\/blocklist\.zone"/);
  });

  it('compiles Kea DHCPv4 JSON and rejects invalid pool IP', () => {
    const out = compileKeaDhcp4Config({
      'minedge-services:services': {
        dhcpv4: {
          enabled: true,
          subnet: [{
            name: 'lan-main',
            interface: 'lan0',
            prefix: '192.168.10.0/24',
            'pool-start': '192.168.10.100',
            'pool-end': '192.168.10.200',
            gateway: '192.168.10.1',
            'dns-server': ['192.168.10.1'],
          }],
        },
      },
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.Dhcp4.subnet4[0].pools[0].pool, '192.168.10.100 - 192.168.10.200');
    assert.equal(parsed.Dhcp4.subnet4[0].interface, 'lan0');

    assert.throws(() => compileKeaDhcp4Config({
      services: {
        dhcpv4: {
          enabled: true,
          subnet: [{ name: 'bad', interface: 'lan0', prefix: '10.0.0.0/24', 'pool-start': 'bad-ip', 'pool-end': '10.0.0.10' }],
        },
      },
    }), /Alamat IP tidak valid/);
  });

  it('compiles WireGuard interface with VRF note and validates public key format', () => {
    const wg = compileWireguardConfigs({
      'minedge-vpn:vpn': {
        wireguard: {
          interface: [{
            name: 'wg0',
            enabled: true,
            'listen-port': 51820,
            mtu: 1420,
            vrf: 'vrf-wan',
            address: ['10.200.0.1/24'],
            peer: [{
              name: 'hq',
              'public-key': SAMPLE_WG_PUBKEY,
              endpoint: 'vpn.example.net',
              'endpoint-port': 51820,
              'allowed-ips': ['10.100.0.0/16'],
              'persistent-keepalive': 25,
            }],
          }],
        },
      },
    });
    assert.match(wg['wg0.conf'], /ListenPort = 51820/);
    assert.match(wg['wg0.conf'], /VRF binding target: vrf-wan/);
    assert.match(wg['wg0.conf'], /Endpoint = vpn\.example\.net:51820/);

    assert.throws(() => compileWireguardConfigs({
      vpn: {
        wireguard: {
          interface: [{ name: 'wg0', enabled: true, peer: [{ name: 'bad', 'public-key': 'short', 'allowed-ips': ['0.0.0.0/0'] }] }],
        },
      },
    }), /public-key tidak valid/);
  });

  it('rejects invalid Kea subnet CIDR and injected WireGuard endpoint/allowed-ips', () => {
    assert.throws(() => compileKeaDhcp4Config({
      services: {
        dhcpv4: {
          enabled: true,
          subnet: [{ name: 'bad', interface: 'lan0', prefix: 'not-a-cidr', 'pool-start': '10.0.0.10', 'pool-end': '10.0.0.20' }],
        },
      },
    }), /CIDR tidak valid/);

    assert.throws(() => compileWireguardConfigs({
      vpn: {
        wireguard: {
          interface: [{
            name: 'wg0',
            enabled: true,
            peer: [{
              name: 'bad-ep',
              'public-key': SAMPLE_WG_PUBKEY,
              endpoint: 'vpn.example\nPostUp=id',
              'allowed-ips': ['10.0.0.0/24'],
            }],
          }],
        },
      },
    }), /Host tidak valid/);

    assert.throws(() => compileWireguardConfigs({
      vpn: {
        wireguard: {
          interface: [{
            name: 'wg0',
            enabled: true,
            peer: [{
              name: 'bad-cidr',
              'public-key': SAMPLE_WG_PUBKEY,
              'allowed-ips': ['10.0.0.0/99'],
            }],
          }],
        },
      },
    }), /CIDR tidak valid/);
  });
});

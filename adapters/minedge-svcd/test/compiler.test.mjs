import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compileAccelPppConfig,
  compileFreeradiusClientsConfig,
  compileJoolNat64Config,
  compileKeaDhcp4Config,
  compileStrongswanConfig,
  compileUnboundConfig,
  compileWireguardConfigs,
  renderAccelPppSecrets,
} from '../lib/compiler.mjs';

const SAMPLE_WG_PUBKEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

describe('minedge-svcd compiler', () => {
  it('compiles Unbound DNS with access-control ACLs, DoT, optional trust anchor, and RPZ', () => {
    const out = compileUnboundConfig({
      'minedge-services:services': {
        dhcpv4: {
          enabled: true,
          subnet: [{
            name: 'lan-main',
            interface: 'lan0',
            prefix: '192.168.10.0/24',
            'pool-start': '192.168.10.100',
            'pool-end': '192.168.10.200',
          }],
        },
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
    assert.match(out, /access-control: 127\.0\.0\.0\/8 allow/);
    assert.match(out, /access-control: ::1 allow/);
    assert.match(out, /access-control: 192\.168\.10\.0\/24 allow/);
    assert.doesNotMatch(out, /auto-trust-anchor-file:/);
    assert.match(out, /forward-tls-upstream: yes/);
    assert.match(out, /forward-addr: 1\.1\.1\.1@853/);
    assert.match(out, /zonefile: "\/var\/lib\/minedge\/rpz\/blocklist\.zone"/);

    const withManagedAnchor = compileUnboundConfig({
      services: {
        dns: {
          enabled: true,
          'manage-trust-anchor': true,
          'allow-subnet': ['10.20.0.0/16'],
        },
      },
    });
    assert.match(withManagedAnchor, /auto-trust-anchor-file: "\/var\/lib\/unbound\/root\.key"/);
    assert.match(withManagedAnchor, /access-control: 10\.20\.0\.0\/16 allow/);
  });

  it('compiles Kea DHCPv4 JSON and rejects invalid, reversed, or out-of-subnet pool/gateway', () => {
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

    assert.throws(() => compileKeaDhcp4Config({
      services: {
        dhcpv4: {
          enabled: true,
          subnet: [{ name: 'rev', interface: 'lan0', prefix: '10.0.0.0/24', 'pool-start': '10.0.0.50', 'pool-end': '10.0.0.10' }],
        },
      },
    }), /terbalik/);

    assert.throws(() => compileKeaDhcp4Config({
      services: {
        dhcpv4: {
          enabled: true,
          subnet: [{ name: 'out', interface: 'lan0', prefix: '10.0.0.0/24', 'pool-start': '10.0.1.10', 'pool-end': '10.0.1.20' }],
        },
      },
    }), /di luar subnet/);

    assert.throws(() => compileKeaDhcp4Config({
      services: {
        dhcpv4: {
          enabled: true,
          subnet: [{ name: 'badgw', interface: 'lan0', prefix: '10.0.0.0/24', 'pool-start': '10.0.0.10', 'pool-end': '10.0.0.20', gateway: '10.0.2.1' }],
        },
      },
    }), /Gateway DHCPv4.*di luar subnet/);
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

  it('compiles StrongSwan IKEv2 swanctl.conf and rejects invalid IKE version, empty/duplicate tunnels, or family mismatch', () => {
    const out = compileStrongswanConfig({
      'minedge-vpn:vpn': {
        ipsec: {
          enabled: true,
          tunnel: [{
            name: 'branch-a',
            'local-address': '198.51.100.1',
            'remote-address': 'peer.example.net',
            'ike-version': 'ikev2',
            'local-ts': ['10.10.0.0/16'],
            'remote-ts': ['10.20.0.0/16'],
          }],
        },
      },
    });
    assert.match(out, /branch-a \{/);
    assert.match(out, /version = 2/);
    assert.match(out, /local_ts = 10\.10\.0\.0\/16/);
    assert.match(out, /remote_ts = 10\.20\.0\.0\/16/);

    assert.throws(() => compileStrongswanConfig({
      vpn: { ipsec: { enabled: true, tunnel: [] } },
    }), /Minimal satu tunnel/);

    assert.throws(() => compileStrongswanConfig({
      vpn: {
        ipsec: {
          enabled: true,
          tunnel: [
            { name: 'dup', 'local-address': '198.51.100.1', 'remote-address': 'a.example', 'local-ts': ['10.0.0.0/24'], 'remote-ts': ['10.1.0.0/24'] },
            { name: 'dup', 'local-address': '198.51.100.1', 'remote-address': 'b.example', 'local-ts': ['10.2.0.0/24'], 'remote-ts': ['10.3.0.0/24'] },
          ],
        },
      },
    }), /duplikat/);

    assert.throws(() => compileStrongswanConfig({
      vpn: {
        ipsec: {
          enabled: true,
          tunnel: [{ name: 'bad-fam', 'local-address': '198.51.100.1', 'remote-address': '2001:db8::1', 'local-ts': ['10.0.0.0/24'], 'remote-ts': ['10.1.0.0/24'] }],
        },
      },
    }), /Keluarga alamat tidak cocok/);

    assert.throws(() => compileStrongswanConfig({
      vpn: {
        ipsec: {
          enabled: true,
          tunnel: [{ name: 'bad', 'local-address': '198.51.100.1', 'remote-address': 'peer.example', 'ike-version': 'ikev1', 'local-ts': ['10.0.0.0/24'], 'remote-ts': ['10.1.0.0/24'] }],
        },
      },
    }), /wajib ikev2/);
  });

  it('compiles Jool NAT64 config and rejects IPv4 prefix in pool6', () => {
    const out = compileJoolNat64Config({
      'minedge-services:services': {
        nat64: {
          enabled: true,
          pool6: '64:ff9b::/96',
          'pool4-address': '203.0.113.10',
        },
      },
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.enabled, true);
    assert.equal(parsed.global.pool6, '64:ff9b::/96');
    assert.equal(parsed.pool4.length, 3);
    assert.equal(parsed.pool4[0].prefix, '203.0.113.10/32');

    assert.throws(() => compileJoolNat64Config({
      services: { nat64: { enabled: true, pool6: '192.0.2.0/24' } },
    }), /CIDR tidak valid/);
  });

  it('compiles accel-ppp PPPoE with pre-start secret placeholders and FreeRADIUS NAS clients', () => {
    const accessPayload = {
      'minedge-access:access': {
        'pppoe-server': {
          enabled: true,
          interface: ['lan0'],
          'service-name': 'isp-fiber',
          mtu: 1492,
          'ip-pool': '10.10.0.128/25',
          'max-sessions': 2000,
        },
        radius: {
          enabled: true,
          server: [
            {
              name: 'rad-main',
              address: '192.0.2.20',
              'auth-port': 1812,
              'acct-port': 1813,
              'coa-port': 3799,
              'timeout-sec': 5,
            },
            {
              name: 'rad-bk',
              address: '192.0.2.21',
              'timeout-sec': 8,
            },
          ],
        },
        'freeradius-server': {
          enabled: true,
          'nas-client': [
            {
              name: 'bng-edge01',
              ipaddr: '10.255.1.0/24',
              'require-message-authenticator': true,
            },
            {
              name: 'bng-legacy',
              ipaddr: '198.51.100.25',
              'require-message-authenticator': false,
            },
          ],
        },
      },
    };
    const pppoeOut = compileAccelPppConfig(accessPayload);
    assert.match(pppoeOut, /\[common\]\nmax-sessions=2000/);
    assert.match(pppoeOut, /service-name=isp-fiber/);
    assert.match(pppoeOut, /gw-ip-address=10\.10\.0\.129/);
    assert.match(pppoeOut, /pool=10\.10\.0\.128\/25/);
    assert.match(pppoeOut, /\[radius\]\ndictionary=.*\ntimeout=8/);
    assert.doesNotMatch(pppoeOut, /\$ENV\{/);
    assert.match(pppoeOut, /dae-server=0\.0\.0\.0:3799,@MINEDGE_RADIUS_DAE_SECRET@/);
    assert.match(pppoeOut, /server=192\.0\.2\.20,@MINEDGE_RADIUS_SECRET_RAD_MAIN@,auth-port=1812,acct-port=1813/);
    assert.equal((pppoeOut.match(/^dae-server=/gm) || []).length, 1);

    const rendered = renderAccelPppSecrets(pppoeOut, {
      MINEDGE_RADIUS_DAE_SECRET: 'dae-secret-val',
      MINEDGE_RADIUS_SECRET_RAD_MAIN: 'rad-main-secret',
      MINEDGE_RADIUS_SECRET_RAD_BK: 'rad-bk-secret',
    }, { strict: true });
    assert.match(rendered, /dae-server=0\.0\.0\.0:3799,dae-secret-val/);
    assert.match(rendered, /server=192\.0\.2\.20,rad-main-secret,auth-port=1812,acct-port=1813/);
    assert.throws(() => renderAccelPppSecrets(pppoeOut, {}, { strict: true }), /belum tersedia/);
    assert.throws(() => renderAccelPppSecrets(pppoeOut, { MINEDGE_RADIUS_DAE_SECRET: 'bad,comma' }), /karakter terlarang/);

    const radOut = compileFreeradiusClientsConfig(accessPayload);
    assert.match(radOut, /client bng-edge01 \{/);
    assert.match(radOut, /ipaddr = 10\.255\.1\.0\/24/);
    assert.match(radOut, /require_message_authenticator = yes/);
    assert.match(radOut, /secret = "\$ENV\{MINEDGE_FREERADIUS_CLIENT_SECRET_BNG_EDGE01\}"/);
    assert.match(radOut, /client bng-legacy \{[\s\S]*require_message_authenticator = no/);

    assert.throws(() => compileAccelPppConfig({
      access: { 'pppoe-server': { enabled: true, interface: [] } },
    }), /Minimal satu antarmuka/);
    assert.throws(() => compileFreeradiusClientsConfig({
      access: { 'freeradius-server': { enabled: true, 'nas-client': [] } },
    }), /Minimal satu nas-client/);
    assert.throws(() => compileFreeradiusClientsConfig({
      access: {
        'freeradius-server': {
          enabled: true,
          'nas-client': [
            { name: 'nas1', ipaddr: '192.0.2.20' },
            { name: 'nas2', ipaddr: '192.0.2.20' },
          ],
        },
      },
    }), /duplikat/);
  });
});

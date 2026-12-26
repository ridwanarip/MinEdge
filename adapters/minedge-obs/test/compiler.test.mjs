import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compileChronyConfig,
  compilePmacctConfig,
  compileRsyslogForwardConfig,
} from '../lib/compiler.mjs';

describe('minedge-obs compiler', () => {
  it('compiles chrony, TLS rsyslog (RFC 5424), and IPFIX pmacct configs', () => {
    const chrony = compileChronyConfig({
      ntpServers: ['id.pool.ntp.org'],
      allowSubnets: ['192.168.10.0/24'],
      ptpInterface: 'eth2',
    });
    assert.match(chrony, /driftfile \/var\/lib\/chrony\/chrony\.drift/);
    assert.match(chrony, /pool id\.pool\.ntp\.org iburst/);
    assert.match(chrony, /allow 192\.168\.10\.0\/24/);
    assert.match(chrony, /# PTP interface: eth2/);
    assert.match(chrony, /refclock PHC \/dev\/ptp2/);

    const rsyslog = compileRsyslogForwardConfig({
      'minedge-telemetry:telemetry': {
        syslog: { enabled: true, server: 'logs.example.net', port: 6514, tls: true },
      },
    });
    assert.match(rsyslog, /target="logs\.example\.net"/);
    assert.match(rsyslog, /StreamDriver="gtls"/);

    const ipfix = compilePmacctConfig({
      'minedge-telemetry:telemetry': {
        ipfix: { enabled: true, collector: '192.0.2.50', port: 4739, interface: 'wan0', 'sampling-rate': 500 },
      },
    });
    assert.match(ipfix, /nfprobe_receiver: 192\.0\.2\.50:4739/);
    assert.match(ipfix, /nfprobe_version: 10/);
    assert.match(ipfix, /sampling_rate: 500/);
  });

  it('rejects invalid syslog host, IPFIX collector IP, sampling rate, allowSubnets CIDR, and ptpDevice', () => {
    assert.throws(
      () => compileRsyslogForwardConfig({ telemetry: { syslog: { enabled: true, server: 'bad host;' } } }),
      /Host tidak valid/
    );
    assert.throws(
      () => compilePmacctConfig({ telemetry: { ipfix: { enabled: true, collector: 'not-an-ip' } } }),
      /alamat IP valid/
    );
    assert.throws(
      () => compilePmacctConfig({ telemetry: { ipfix: { enabled: true, collector: '192.0.2.5', 'sampling-rate': 0 } } }),
      /sampling-rate tidak valid/
    );
    assert.throws(
      () => compileChronyConfig({ allowSubnets: ['not-a-cidr'] }),
      /CIDR tidak valid/
    );
    assert.throws(
      () => compileChronyConfig({ ptpDevice: '/dev/ptp0;reboot' }),
      /ptpDevice tidak valid/
    );
  });
});

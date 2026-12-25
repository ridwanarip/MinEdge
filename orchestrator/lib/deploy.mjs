// MinEdge OS — Atomic Target Config Deployment Mapper (Debian Trixie Layout)
// Memetakan artefak hasil kompilasi 6 adapter ke path sistem target nyata
// dengan penulisan atomik (temp file + rename) dan validasi anti path-traversal.

import fs from 'node:fs/promises';
import path from 'node:path';

const SAFE_NAME_RE = /^[a-zA-Z0-9._-]+$/;

const STATIC_TARGETS = new Map([
  ['minedge.nft', { target: 'etc/nftables.conf', mode: 0o640 }],
  ['frr.conf', { target: 'etc/frr/frr.conf', mode: 0o640 }],
  ['keepalived.conf', { target: 'etc/keepalived/keepalived.conf', mode: 0o640 }],
  ['conntrackd.conf', { target: 'etc/conntrackd/conntrackd.conf', mode: 0o640 }],
  ['unbound.conf', { target: 'etc/unbound/unbound.conf.d/20-minedge-generated.conf', mode: 0o644 }],
  ['kea-dhcp4.conf', { target: 'etc/kea/kea-dhcp4.conf', mode: 0o640 }],
  ['jool-nat64.json', { target: 'etc/jool/jool-nat64.json', mode: 0o644 }],
  ['swanctl.conf', { target: 'etc/swanctl/conf.d/minedge.conf', mode: 0o600 }],
  ['accel-ppp.conf', { target: 'etc/accel-ppp.conf', mode: 0o640 }],
  ['freeradius-clients.conf', { target: 'etc/freeradius/3.0/clients.d/minedge.conf', mode: 0o640 }],
  // Path Debian Trixie terverifikasi CI Run #29/#31 (bukan /etc/chrony.conf).
  ['chrony.conf', { target: 'etc/chrony/chrony.conf', mode: 0o644 }],
  ['rsyslog-minedge.conf', { target: 'etc/rsyslog.d/60-minedge.conf', mode: 0o644 }],
  ['pmacctd.conf', { target: 'etc/pmacct/pmacctd.conf', mode: 0o640 }],
]);

export function resolveArtifactTarget(adapterId, fileName) {
  if (typeof fileName !== 'string' || !SAFE_NAME_RE.test(fileName) || fileName.includes('..')) {
    throw new Error(`Nama artefak tidak valid untuk deployment (${adapterId}): ${fileName}`);
  }
  const direct = STATIC_TARGETS.get(fileName);
  if (direct) return direct;

  if (adapterId === 'minedge-netd' && (fileName.endsWith('.network') || fileName.endsWith('.netdev'))) {
    return { target: `etc/systemd/network/${fileName}`, mode: 0o644 };
  }
  if (adapterId === 'minedge-svcd' && fileName.endsWith('.conf')) {
    return { target: `etc/wireguard/${fileName}`, mode: 0o600 };
  }
  throw new Error(`Tidak ada pemetaan path target untuk artefak ${adapterId}/${fileName}`);
}

export function planDeployment(adapterArtifactsById, rootDir = '/') {
  const resolvedRoot = path.resolve(rootDir);
  const plan = [];
  for (const [adapterId, artifacts] of Object.entries(adapterArtifactsById || {})) {
    if (!artifacts || typeof artifacts !== 'object') continue;
    for (const [fileName, content] of Object.entries(artifacts)) {
      const { target, mode } = resolveArtifactTarget(adapterId, fileName);
      const absPath = path.resolve(resolvedRoot, target);
      if (absPath !== resolvedRoot && !absPath.startsWith(`${resolvedRoot}${path.sep}`)) {
        throw new Error(`Path deployment keluar dari rootDir: ${absPath}`);
      }
      plan.push({
        adapterId,
        fileName,
        target: `/${target}`,
        absPath,
        mode,
        content: String(content),
      });
    }
  }
  return plan;
}

export async function applyDeployment(adapterArtifactsById, { rootDir = '/', dryRun = true } = {}) {
  const plan = planDeployment(adapterArtifactsById, rootDir);
  if (dryRun) {
    return {
      dryRun: true,
      written: 0,
      entries: plan.map(({ adapterId, fileName, target, mode, content }) => ({
        adapterId,
        fileName,
        target,
        mode: `0${mode.toString(8)}`,
        bytes: Buffer.byteLength(content, 'utf8'),
      })),
    };
  }

  const backups = [];
  try {
    for (const item of plan) {
      await fs.mkdir(path.dirname(item.absPath), { recursive: true });
      let prev = null;
      try {
        prev = await fs.readFile(item.absPath);
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
      const tmpPath = `${item.absPath}.minedge-tmp-${process.pid}`;
      await fs.writeFile(tmpPath, item.content, { encoding: 'utf8', mode: item.mode });
      await fs.rename(tmpPath, item.absPath);
      await fs.chmod(item.absPath, item.mode);
      backups.push({ absPath: item.absPath, prev });
    }
  } catch (err) {
    for (let i = backups.length - 1; i >= 0; i -= 1) {
      const b = backups[i];
      if (b.prev === null) {
        await fs.rm(b.absPath, { force: true });
      } else {
        await fs.writeFile(b.absPath, b.prev);
      }
    }
    throw err;
  }

  return {
    dryRun: false,
    written: plan.length,
    entries: plan.map(({ adapterId, fileName, target, mode, content }) => ({
      adapterId,
      fileName,
      target,
      mode: `0${mode.toString(8)}`,
      bytes: Buffer.byteLength(content, 'utf8'),
    })),
  };
}

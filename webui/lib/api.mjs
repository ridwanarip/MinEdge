// MinEdge OS — Authenticated HTTP JSON API Handler untuk Web Admin UI

import { executeCliCommand } from '../../cli/lib/engine.mjs';

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      const err = new Error('Ukuran payload melebihi batas 1 MB.');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Body JSON harus berupa objek.');
    }
    return parsed;
  } catch {
    const err = new Error('Format JSON tidak valid.');
    err.statusCode = 400;
    throw err;
  }
}

export function createApiHandler({ authService, routerStore }) {
  return async function handleApiRequest(req, res, url) {
    const method = (req.method || 'GET').toUpperCase();
    const pathname = url.pathname;

    try {
      if (pathname === '/api/auth/status' && method === 'GET') {
        sendJson(res, 200, await authService.getStatus());
        return true;
      }

      if (pathname === '/api/auth/bootstrap' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await authService.bootstrapAdminPasscode(body.passcode);
        sendJson(res, 201, result);
        return true;
      }

      if (pathname === '/api/auth/login' && method === 'POST') {
        const body = await readJsonBody(req);
        const session = await authService.login({
          username: body.username ?? 'admin',
          role: body.role ?? 'super-admin',
          passcode: body.passcode,
        });
        sendJson(res, 200, session);
        return true;
      }

      if (!pathname.startsWith('/api/')) {
        return false;
      }

      // All remaining /api/* endpoints require valid Bearer token
      const user = authService.verifyBearerToken(req.headers.authorization);
      if (!user) {
        sendJson(res, 401, { error: 'Autentikasi diperlukan atau sesi telah kedaluwarsa.' });
        return true;
      }

      if (pathname === '/api/auth/switch-role' && method === 'POST') {
        const body = await readJsonBody(req);
        const nextSession = await authService.switchRole({
          currentUser: user,
          requestedRole: body.role,
          passcode: body.passcode,
        });
        sendJson(res, 200, nextSession);
        return true;
      }

      if (pathname === '/api/router/state' && method === 'GET') {
        sendJson(res, 200, await routerStore.getSnapshot());
        return true;
      }

      if (pathname === '/api/router/candidate' && method === 'PUT') {
        const body = await readJsonBody(req);
        if (!body.config || typeof body.config !== 'object' || Array.isArray(body.config)) {
          sendJson(res, 400, { error: 'Field config wajib berupa objek JSON.' });
          return true;
        }
        const snap = await routerStore.updateCandidate(body.config, {
          role: user.role,
          merge: Boolean(body.merge),
        });
        sendJson(res, 200, snap);
        return true;
      }

      if (pathname === '/api/router/discard' && method === 'POST') {
        const snap = await routerStore.discardCandidate({ role: user.role });
        sendJson(res, 200, snap);
        return true;
      }

      if (pathname === '/api/router/validate' && method === 'POST') {
        const preview = await routerStore.validateCandidate();
        sendJson(res, 200, preview);
        return true;
      }

      if (pathname === '/api/router/commit' && method === 'POST') {
        const body = await readJsonBody(req);
        const confirmTimeoutSec = Number.isInteger(body.confirmTimeoutSec)
          ? body.confirmTimeoutSec
          : Number(body.confirmTimeoutSec ?? 0);
        const result = await routerStore.commit({
          actor: user.username,
          role: user.role,
          note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : 'web-ui commit',
          confirmTimeoutSec,
        });
        sendJson(res, 200, result);
        return true;
      }

      if (pathname === '/api/router/confirm' && method === 'POST') {
        const result = await routerStore.confirm({ role: user.role });
        sendJson(res, 200, result);
        return true;
      }

      if (pathname === '/api/router/cancel' && method === 'POST') {
        const result = await routerStore.cancelConfirm({ role: user.role });
        sendJson(res, 200, result);
        return true;
      }

      if (pathname === '/api/router/rollback' && method === 'POST') {
        const body = await readJsonBody(req);
        const rev = Number(body.revision);
        if (!Number.isInteger(rev) || rev < 1) {
          sendJson(res, 400, { error: 'Nomor revisi rollback wajib berupa bilangan bulat >= 1.' });
          return true;
        }
        const result = await routerStore.rollback(rev, { actor: user.username, role: user.role });
        sendJson(res, 200, result);
        return true;
      }

      if (pathname === '/api/router/cli' && method === 'POST') {
        const body = await readJsonBody(req);
        if (typeof body.command !== 'string') {
          sendJson(res, 400, { error: 'Perintah CLI wajib berupa string.' });
          return true;
        }
        const cliRes = await executeCliCommand(routerStore, body.command, {
          role: user.role,
          actor: `webui-cli:${user.username}`,
          allowRoleSwitch: false,
        });
        const snapshot = await routerStore.getSnapshot();
        sendJson(res, 200, {
          ok: true,
          output: cliRes.output,
          snapshot,
        });
        return true;
      }

      sendJson(res, 404, { error: 'Endpoint API tidak ditemukan.' });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isRbac = /Akses ditolak|Peran tidak valid|Verifikasi kata sandi|Pergantian peran dari terminal web|sudah pernah diaktifkan|sudah dikunci/i.test(msg);
      const status = err?.statusCode ?? (isRbac ? 403 : 400);
      sendJson(res, status, { error: msg });
      return true;
    }
  };
}

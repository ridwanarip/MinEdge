// MinEdge OS — Web & Control Plane Authentication & RBAC Session Service
// Menggunakan scrypt per-user/admin + HMAC-SHA256 bearer token (in-memory di client, tidak pernah di localStorage).

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { VALID_ROLES } from '../../orchestrator/lib/transaction.mjs';

const MIN_PASSCODE_LENGTH = 8;
const DEFAULT_TOKEN_TTL_SEC = 8 * 3600;
const EPHEMERAL_SECRET = crypto.randomBytes(32);

function sha256Buffer(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function base64UrlEncode(buf) {
  return Buffer.from(buf).toString('base64url');
}

function base64UrlDecode(str) {
  return Buffer.from(String(str), 'base64url');
}

export class AuthService {
  constructor(options = {}) {
    this.runtimeDir = path.resolve(
      options.runtimeDir ?? process.env.MINEDGE_RUNTIME_DIR ?? path.join(process.cwd(), '.minedge-runtime')
    );
    this.authFile = path.join(this.runtimeDir, 'admin-auth.json');
    this.envPasscodeGetter = options.envPasscodeGetter ?? (() => process.env.MINEDGE_ADMIN_PASSCODE ?? '');
    this.sessionSecret = options.sessionSecret
      ? sha256Buffer(options.sessionSecret)
      : process.env.MINEDGE_SESSION_SECRET
        ? sha256Buffer(process.env.MINEDGE_SESSION_SECRET)
        : EPHEMERAL_SECRET;
    this.tokenTtlSec = options.tokenTtlSec ?? DEFAULT_TOKEN_TTL_SEC;
    this.now = options.now ?? (() => Date.now());
  }

  _getEnvPasscode() {
    const raw = this.envPasscodeGetter();
    return typeof raw === 'string' && raw.length > 0 ? raw : '';
  }

  async _readStoredCredential() {
    try {
      const raw = await fs.readFile(this.authFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.salt === 'string' && typeof parsed.hash === 'string') {
        return parsed;
      }
      return null;
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async getStatus() {
    const envPasscode = this._getEnvPasscode();
    if (envPasscode) {
      return {
        setupRequired: false,
        envConfigured: true,
        minPasscodeLength: MIN_PASSCODE_LENGTH,
      };
    }
    const stored = await this._readStoredCredential();
    return {
      setupRequired: !stored,
      envConfigured: false,
      minPasscodeLength: MIN_PASSCODE_LENGTH,
    };
  }

  async bootstrapAdminPasscode(passcode) {
    if (typeof passcode !== 'string' || passcode.length < MIN_PASSCODE_LENGTH) {
      throw new Error(`Kata sandi admin minimal ${MIN_PASSCODE_LENGTH} karakter.`);
    }
    if (this._getEnvPasscode()) {
      throw new Error('Kata sandi admin sudah dikunci melalui variabel lingkungan.');
    }
    await fs.mkdir(this.runtimeDir, { recursive: true, mode: 0o700 });
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
    const payload = {
      algorithm: 'scrypt',
      salt,
      hash: derived,
      createdAt: new Date(this.now()).toISOString(),
    };
    try {
      await fs.writeFile(this.authFile, `${JSON.stringify(payload, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      });
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        throw new Error('Kata sandi admin pertama sudah pernah diaktifkan. Gunakan halaman masuk.');
      }
      throw err;
    }
    return { configured: true };
  }

  async verifyPasscode(passcode) {
    if (typeof passcode !== 'string' || passcode.length === 0) {
      return false;
    }
    const envPasscode = this._getEnvPasscode();
    if (envPasscode) {
      // Env passcode always overrides any fallback claimed hash
      return crypto.timingSafeEqual(sha256Buffer(passcode), sha256Buffer(envPasscode));
    }
    const stored = await this._readStoredCredential();
    if (!stored) {
      return false;
    }
    const candidateHash = crypto.scryptSync(passcode, stored.salt, 64);
    const storedHash = Buffer.from(stored.hash, 'hex');
    if (candidateHash.length !== storedHash.length) {
      return false;
    }
    return crypto.timingSafeEqual(candidateHash, storedHash);
  }

  issueToken({ username = 'admin', role = 'super-admin' } = {}) {
    if (!VALID_ROLES.has(role)) {
      throw new Error(`Peran RBAC tidak valid: ${role}`);
    }
    const cleanUser =
      typeof username === 'string' && /^[a-zA-Z0-9._-]{1,32}$/.test(username)
        ? username
        : 'admin';
    const issuedAtSec = Math.floor(this.now() / 1000);
    const exp = issuedAtSec + this.tokenTtlSec;
    const body = base64UrlEncode(
      JSON.stringify({
        sub: cleanUser,
        role,
        iat: issuedAtSec,
        exp,
        jti: crypto.randomBytes(12).toString('hex'),
      })
    );
    const sig = base64UrlEncode(crypto.createHmac('sha256', this.sessionSecret).update(body).digest());
    return {
      token: `${body}.${sig}`,
      user: {
        username: cleanUser,
        role,
        exp,
      },
    };
  }

  verifyBearerToken(authHeader) {
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      return null;
    }
    const token = authHeader.slice('Bearer '.length).trim();
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return null;
    }
    const [body, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', this.sessionSecret).update(body).digest();
    let providedSig;
    try {
      providedSig = base64UrlDecode(sig);
    } catch {
      return null;
    }
    if (providedSig.length !== expectedSig.length || !crypto.timingSafeEqual(providedSig, expectedSig)) {
      return null;
    }
    try {
      const payload = JSON.parse(base64UrlDecode(body).toString('utf8'));
      const nowSec = Math.floor(this.now() / 1000);
      if (
        !payload ||
        typeof payload.sub !== 'string' ||
        !VALID_ROLES.has(payload.role) ||
        typeof payload.exp !== 'number' ||
        payload.exp <= nowSec
      ) {
        return null;
      }
      return {
        username: payload.sub,
        role: payload.role,
        exp: payload.exp,
      };
    } catch {
      return null;
    }
  }

  async login({ username = 'admin', role = 'super-admin', passcode }) {
    const status = await this.getStatus();
    if (status.setupRequired) {
      throw new Error('Aktifkan kata sandi admin pertama terlebih dahulu sebelum masuk.');
    }
    if (!VALID_ROLES.has(role)) {
      throw new Error(`Peran RBAC tidak valid: ${role}`);
    }
    const ok = await this.verifyPasscode(passcode);
    if (!ok) {
      throw new Error('Kata sandi operator salah.');
    }
    return this.issueToken({ username, role });
  }

  async switchRole({ currentUser, requestedRole, passcode }) {
    if (!currentUser || !VALID_ROLES.has(currentUser.role)) {
      throw new Error('Sesi operator tidak valid.');
    }
    if (!VALID_ROLES.has(requestedRole)) {
      throw new Error(`Peran RBAC tidak valid: ${requestedRole}`);
    }
    // Only super-admin may drop down to another role without re-entering passcode;
    // returning to super-admin or switching while not super-admin requires passcode verification.
    const needsPasscode = currentUser.role !== 'super-admin' || requestedRole === 'super-admin';
    if (needsPasscode) {
      const ok = await this.verifyPasscode(passcode);
      if (!ok) {
        throw new Error('Verifikasi kata sandi diperlukan untuk beralih ke peran ini.');
      }
    }
    return this.issueToken({
      username: currentUser.username,
      role: requestedRole,
    });
  }
}

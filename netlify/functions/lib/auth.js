'use strict';
// ============================================================
// Gadox — admin auth helper (server-side only)
// - Passwords: scrypt hash, format  scrypt$N$r$p$salt$hash
// - Sessions: HMAC-signed token, 4h expiry
// - Login brute-force guard: exponential backoff per email
// ============================================================
const crypto = require('crypto');

const SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const FAIL = { // constant-shape failure (prevents user-enumeration)
  ok: false,
  code: 'ADMIN_LOGIN_FAILED',
  message: 'Invalid credentials',
};

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, SCRYPT).toString('hex');
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  try {
    const parts = String(stored || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [, N, r, p, salt, hash] = parts;
    const derived = crypto.scryptSync(String(password), salt, SCRYPT.keylen, { N: +N, r: +r, p: +p });
    const a = Buffer.from(derived);
    const b = Buffer.from(hash, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch (e) {
    return false;
  }
}

function signSession(adminId, email) {
  const secret = process.env.GADOX_ADMIN_SECRET;
  if (!secret) throw new Error('GADOX_ADMIN_SECRET is not set');
  const payload = { sub: adminId, email, iat: Date.now(), exp: Date.now() + SESSION_TTL_MS };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifySession(token) {
  try {
    const secret = process.env.GADOX_ADMIN_SECRET;
    if (!secret || !token) return null;
    const [body, sig] = String(token).split('.');
    if (!body || !sig) return null;
    const expect = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expect);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.sub || payload.exp < Date.now()) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

// ---- login rate limiting (in-memory; fine for a single function instance) ----
const attempts = new Map(); // email -> { count, blockedUntil }
function checkRateLimit(email) {
  const rec = attempts.get(email);
  if (!rec) return { blocked: false };
  if (rec.blockedUntil && rec.blockedUntil > Date.now()) {
    return { blocked: true, retryAfterMs: rec.blockedUntil - Date.now() };
  }
  return { blocked: false };
}
function recordFailure(email) {
  const rec = attempts.get(email) || { count: 0, blockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= 5) {
    rec.blockedUntil = Date.now() + Math.min(60 * 60 * 1000, Math.pow(2, rec.count - 5) * 30 * 1000);
    rec.count = 0;
  }
  attempts.set(email, rec);
  return rec;
}
function recordSuccess(email) {
  attempts.delete(email);
}

module.exports = {
  hashPassword,
  verifyPassword,
  signSession,
  verifySession,
  checkRateLimit,
  recordFailure,
  recordSuccess,
  FAIL,
};

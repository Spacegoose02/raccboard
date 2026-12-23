import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import * as oidc from 'openid-client';
import { db, uuid, now, UPLOAD_DIR } from './db.js';
import { rateLimiter } from './security.js';
import { boardUsers } from './access.js';
import { sendResetEmail, emailConfigured } from './email.js';
import { PUBLIC_URL } from './dates.js';

const scrypt = promisify(scryptCb);
const COOKIE = 'rb_session';
const SESSION_DAYS = 30;
const AVATAR_DIR = path.join(UPLOAD_DIR, 'avatars');
fs.mkdirSync(AVATAR_DIR, { recursive: true });

const env = (k, d = '') => (process.env[k] ?? d).trim();
const flag = (k, d) => { const v = env(k, d ? 'true' : 'false').toLowerCase(); return v === 'true' || v === '1' || v === 'yes'; };
const ALLOW_SIGNUP = flag('ALLOW_SIGNUP', false);

const fail = (status, message) => { const e = new Error(message); e.status = status; throw e; };

/* ---------- Passwords & sessions ---------- */

export async function hashPassword(pw) {
  const salt = randomBytes(16);
  const hash = await scrypt(pw, salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

// Used when the account doesn't exist, so a wrong username takes as long as a wrong password.
const DUMMY_HASH = `scrypt$${randomBytes(16).toString('base64')}$${randomBytes(64).toString('base64')}`;

async function verifyPassword(pw, stored) {
  const [kind, salt, hash] = String(stored || DUMMY_HASH).split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(pw, Buffer.from(salt, 'base64'), expected.length);
  return timingSafeEqual(actual, expected);
}

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function createSession(userId, req) {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(token), userId, now(), expires, String(req.get('User-Agent') || '').slice(0, 200));
  return token;
}

function setCookie(req, res, token) {
  const secure = req.secure ? '; Secure' : '';
  const value = token ? `${COOKIE}=${token}; Max-Age=${SESSION_DAYS * 86400}` : `${COOKIE}=; Max-Age=0`;
  res.append('Set-Cookie', `${value}; Path=/; HttpOnly; SameSite=Lax${secure}`);
}

function readToken(req) {
  const auth = req.get('Authorization') || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const m = (req.get('Cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (m) return m[1];
  // <img>/download links in the Android app can't send headers, so GETs may pass the token in the URL.
  if (req.method === 'GET' && typeof req.query.access_token === 'string') return req.query.access_token;
  return null;
}

// Pass `viewer` to hide other people's email addresses from non-admins.
export function publicUser(u, viewer) {
  if (!u) return null;
  const showEmail = !viewer || viewer.id === u.id || viewer.role === 'admin';
  return {
    id: u.id, username: u.username, display_name: u.display_name, email: showEmail ? u.email || '' : '',
    avatar: u.avatar || '', role: u.role, has_password: !!u.password_hash, oidc: !!u.oidc_sub,
    ...(showEmail ? { oidc_pending: u.oidc_sub ? '' : u.oidc_link_hint || '' } : {}),
  };
}

function loadUser(req, res, next) {
  const token = readToken(req);
  if (token?.startsWith('rb_')) {
    // Personal API token (see server/integrations.js): optional expiry and read-only scope, revocable in Settings.
    const row = db.prepare('SELECT t.id AS tid, t.scope AS token_scope, t.expires_at AS token_expires, t.name AS token_name, u.* FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.id = ?').get(sha256(token));
    if (row && (!row.token_expires || row.token_expires > now())) {
      const { token_scope, token_expires: _e, token_name, ...user } = row;
      req.user = user;
      req.apiToken = row.tid;
      req.apiTokenScope = token_scope || 'full';
      req.apiTokenName = token_name;
      // A read-only token can't change anything, the account itself included. MCP is POST-only, but its
      // tools go back through this check over loopback, so a read-only token still can't write through it.
      if (req.apiTokenScope === 'read' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.path !== '/mcp') fail(403, 'This API token is read-only');
      // Activity and comments show which token (an AI agent, a script…) made the change.
      req.who = { name: `${row.display_name} (via ${token_name})`, id: row.id };
      db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(now(), row.tid);
    }
  } else if (token) {
    const row = db.prepare(`SELECT s.id AS sid, s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`).get(sha256(token));
    if (row && row.expires_at > now()) {
      req.user = row;
      req.sessionId = row.sid;
      req.who = { name: row.display_name, id: row.id };
      // Sliding expiry: extend once a day of use.
      if (new Date(row.expires_at).getTime() - Date.now() < (SESSION_DAYS - 1) * 864e5) {
        db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(), row.sid);
        // Refresh the browser cookie too, or it still expires 30 days after sign-in however active you are.
        if (!(req.get('Authorization') || '').startsWith('Bearer ')) setCookie(req, res, token);
      }
    }
  }
  next();
}

export function requireUser(req, _res, next) {
  if (!req.user) fail(401, 'Not signed in');
  next();
}

export function requireAdmin(req, _res, next) {
  if (!req.user) fail(401, 'Not signed in');
  if (req.user.role !== 'admin') fail(403, 'Admins only');
  next();
}

/* ---------- Validation ---------- */

const cleanUsername = (v) => String(v || '').trim().toLowerCase();
function checkUsername(u) {
  if (!/^[a-z0-9._-]{2,32}$/.test(u)) fail(400, 'Username must be 2-32 characters: letters, numbers, dot, dash or underscore');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(u)) fail(409, 'That username is taken');
}
function checkPassword(p) {
  if (typeof p !== 'string' || p.length < 8) fail(400, 'Password must be at least 8 characters');
  if (p.length > 200) fail(400, 'Password is too long');
  // Phone keyboards add a trailing space after a word; a password that can't be retyped locks people out.
  if (p !== p.trim()) fail(400, 'Password cannot start or end with a space');
}
// Validates a new sign-in name for a user; returns it, or null when it is unchanged.
function newUsername(v, user) {
  const name = cleanUsername(v);
  if (name === user.username.toLowerCase()) return null;
  checkUsername(name);
  return name;
}
const cleanName = (v, fallback) => String(v || '').trim().slice(0, 60) || fallback;
const cleanEmail = (v) => {
  const e = String(v || '').trim().slice(0, 200);
  if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) fail(400, 'That email address looks wrong');
  return e || null;
};
// Raccoon avatars are 'raccoon:<n>'; uploaded photos are 'photo:<file>' and set via the upload route only.
const cleanAvatar = (v) => {
  const a = String(v || '');
  if (a === '' || /^raccoon:\d{1,2}$/.test(a)) return a || null;
  fail(400, 'Unknown avatar');
};

async function createUser({ username, display_name, password, role = 'user', email = null, oidc_issuer = null, oidc_sub = null, avatar = null, onlyIfFirst = false }) {
  const id = uuid();
  const hash = password ? await hashPassword(password) : null;
  // Re-check after the (slow, async) hash so two simultaneous first-run setups can't both become admin.
  if (onlyIfFirst && userCount() > 0) fail(409, 'Setup is already done');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) fail(409, 'That username is taken');
  db.prepare(`INSERT INTO users (id, username, display_name, email, password_hash, avatar, role, oidc_issuer, oidc_sub, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, username, display_name, email, hash, avatar, role, oidc_issuer, oidc_sub, now());
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

const userCount = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
const adminCount = () => db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get().n;

function signIn(req, res, user) {
  const token = createSession(user.id, req);
  setCookie(req, res, token);
  return { user: publicUser(user), token };
}

// In-memory brakes on password guessing: 10 failures per 15 minutes per IP+username,
// and 50 per IP across all usernames (stops spraying one password at many accounts).
const failures = rateLimiter({ windowMs: 15 * 60e3, max: 10 });
const ipFailures = rateLimiter({ windowMs: 15 * 60e3, max: 50 });
const tooMany = () => fail(429, 'Too many attempts. Try again in a few minutes.');
function throttle(req, key) {
  if (failures.blocked(key) || ipFailures.blocked(req.ip)) tooMany();
}
function recordFailure(req, key) {
  failures.hit(key);
  ipFailures.hit(req.ip);
}

// Expired sessions and reset links are cleared hourly.
function purgeExpired() {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
  db.prepare('DELETE FROM password_resets WHERE expires_at < ?').run(now());
}
purgeExpired();
setInterval(purgeExpired, 60 * 60e3).unref();

/* ---------- OIDC ---------- */

// The sign-in provider comes from Settings → Sign-in (stored in app_settings as oidc_*);
// the OIDC_* environment variables fill in anything not set there.
const BASE_SCOPES = ['openid', 'profile', 'email'];
const OIDC_KEYS = ['name', 'issuer', 'client_id', 'client_secret', 'scopes', 'auto_create', 'show'];
let oidcConfig = null;
let oidcConfigKey = '';
const pending = new Map(); // state -> { verifier, returnTo, expires }

const truthy = (v) => ['true', '1', 'yes'].includes(String(v).trim().toLowerCase());

export function oidcSettings() {
  const stored = Object.fromEntries(db.prepare("SELECT key, value FROM app_settings WHERE key LIKE 'oidc\\_%' ESCAPE '\\'").all()
    .map((r) => [r.key.slice(5), r.value]));
  const pick = (k, envKey, d = '') => (stored[k] ?? env(envKey, d)).trim();
  const issuer = pick('issuer', 'OIDC_ISSUER');
  const clientId = pick('client_id', 'OIDC_CLIENT_ID');
  // Extra scopes are added to openid/profile/email, which are always requested.
  const extra = pick('scopes', 'OIDC_SCOPES').split(/[\s,]+/).filter((x) => x && !BASE_SCOPES.includes(x));
  return {
    name: pick('name', 'OIDC_NAME') || 'Single sign-on',
    issuer,
    clientId,
    clientSecret: pick('client_secret', 'OIDC_CLIENT_SECRET'),
    extraScopes: [...new Set(extra)],
    autoCreate: stored.auto_create != null ? truthy(stored.auto_create) : flag('OIDC_AUTO_CREATE', true),
    show: stored.show != null ? truthy(stored.show) : true,
    enabled: !!(issuer && clientId),
  };
}

async function getOidc(s = oidcSettings()) {
  const key = JSON.stringify([s.issuer, s.clientId, s.clientSecret]);
  if (!oidcConfig || key !== oidcConfigKey) {
    const opts = s.issuer.startsWith('http:') ? { execute: [oidc.allowInsecureRequests] } : undefined;
    const issuerUrl = new URL(s.issuer);
    let config = await oidc.discovery(issuerUrl, s.clientId, s.clientSecret || undefined, s.clientSecret ? oidc.ClientSecretPost(s.clientSecret) : oidc.None(), opts);
    // Use client_secret_basic when the provider only lists that (TinyAuth, Authelia and most others accept both).
    const methods = config.serverMetadata().token_endpoint_auth_methods_supported;
    if (s.clientSecret && Array.isArray(methods) && !methods.includes('client_secret_post') && methods.includes('client_secret_basic')) {
      config = new oidc.Configuration(config.serverMetadata(), s.clientId, s.clientSecret, oidc.ClientSecretBasic(s.clientSecret));
      if (opts) oidc.allowInsecureRequests(config);
    }
    oidcConfig = config;
    oidcConfigKey = key;
  }
  return oidcConfig;
}

function redirectUri(req) {
  if (env('OIDC_REDIRECT_URI')) return env('OIDC_REDIRECT_URI');
  const base = env('PUBLIC_URL') || `${req.protocol}://${req.get('host')}`;
  return `${base.replace(/\/+$/, '')}/api/auth/oidc/callback`;
}

async function uniqueUsername(wanted) {
  const base = cleanUsername(wanted).replace(/[^a-z0-9._-]/g, '').slice(0, 28) || 'user';
  let name = base.length >= 2 ? base : `${base}user`;
  for (let i = 2; db.prepare('SELECT 1 FROM users WHERE username = ?').get(name); i++) name = `${base}${i}`;
  return name;
}

/* ---------- Routes ---------- */

export const authRouter = express.Router();
const USER_ROLES = ['user', 'admin', 'guest'];
authRouter.use(loadUser);

authRouter.get('/auth/status', (req, res) => {
  res.json({
    setupRequired: userCount() === 0,
    user: publicUser(req.user),
    signup: ALLOW_SIGNUP,
    // Reset links need a fixed PUBLIC_URL: building them from the Host header lets anyone send a victim a link to their own site.
    forgot: emailConfigured() && !!PUBLIC_URL(),
    oidc: (({ enabled, show, name }) => ({ enabled: enabled && show, configured: enabled, name }))(oidcSettings()),
  });
});

// First run: the first account becomes the admin.
authRouter.post('/auth/setup', async (req, res) => {
  if (userCount() > 0) fail(409, 'Setup is already done');
  const username = cleanUsername(req.body.username);
  checkUsername(username);
  checkPassword(req.body.password);
  const user = await createUser({
    onlyIfFirst: true,
    username, password: req.body.password, role: 'admin',
    display_name: cleanName(req.body.display_name, username), email: cleanEmail(req.body.email),
  });
  db.prepare('UPDATE boards SET owner_id = ? WHERE owner_id IS NULL').run(user.id);
  res.status(201).json(signIn(req, res, user));
});

authRouter.post('/auth/signup', async (req, res) => {
  if (!ALLOW_SIGNUP) fail(403, 'Sign-up is turned off. Ask an admin for an account.');
  const username = cleanUsername(req.body.username);
  checkUsername(username);
  checkPassword(req.body.password);
  const user = await createUser({ username, password: req.body.password, display_name: cleanName(req.body.display_name, username), email: cleanEmail(req.body.email) });
  res.status(201).json(signIn(req, res, user));
});

authRouter.post('/auth/login', async (req, res) => {
  const username = cleanUsername(req.body.username);
  const key = `${req.ip}|${username}`;
  throttle(req, key);
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  const password = typeof req.body.password === 'string' ? req.body.password.slice(0, 200) : '';
  const ok = await verifyPassword(password, user?.password_hash) && !!user?.password_hash;
  if (!ok) { recordFailure(req, key); fail(401, 'Wrong username or password'); }
  failures.clear(key);
  res.json(signIn(req, res, user));
});

authRouter.post('/auth/logout', (req, res) => {
  if (req.sessionId) db.prepare('DELETE FROM sessions WHERE id = ?').run(req.sessionId);
  setCookie(req, res, null);
  res.status(204).end();
});

authRouter.get('/auth/me', requireUser, (req, res) => res.json(publicUser(req.user)));

authRouter.patch('/auth/me', requireUser, async (req, res) => {
  const b = req.body;
  const u = req.user;
  const sets = {};
  if ('display_name' in b) sets.display_name = cleanName(b.display_name, u.display_name);
  if ('username' in b) { const name = newUsername(b.username, u); if (name) sets.username = name; }
  if ('email' in b) sets.email = cleanEmail(b.email);
  if ('avatar' in b) {
    sets.avatar = cleanAvatar(b.avatar);
    removePhoto(u.avatar);
  }
  if (b.new_password) {
    checkPassword(b.new_password);
    // OIDC-only accounts may set a first password (for the Android app) without a current one.
    if (u.password_hash && !(await verifyPassword(String(b.current_password || ''), u.password_hash))) fail(400, 'Current password is wrong');
    sets.password_hash = await hashPassword(b.new_password);
    // Sign out other devices when the password changes.
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(u.id, req.sessionId);
  }
  const keys = Object.keys(sets);
  if (keys.length) db.prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => sets[k]), u.id);
  res.json(publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id)));
});

function removePhoto(avatar) {
  if (avatar?.startsWith('photo:')) fs.rm(path.join(AVATAR_DIR, path.basename(avatar.split(':')[1])), { force: true }, () => {});
}

const photoUpload = multer({
  storage: multer.diskStorage({ destination: AVATAR_DIR, filename: (_req, _f, cb) => cb(null, uuid()) }),
  limits: { fileSize: 3 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^image\/(png|jpeg|webp|gif)$/.test(file.mimetype)),
});

// Unlink your own single sign-on login. Needs a password so the account can still be signed in to.
authRouter.delete('/auth/me/oidc', requireUser, (req, res) => {
  if (!req.user.password_hash) fail(400, 'Set a password first, so you can still sign in after unlinking.');
  db.prepare('UPDATE users SET oidc_issuer = NULL, oidc_sub = NULL, oidc_link_hint = NULL WHERE id = ?').run(req.user.id);
  res.json(publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)));
});

authRouter.post('/auth/me/photo', requireUser, photoUpload.single('photo'), (req, res) => {
  if (!req.file) fail(400, 'Choose a PNG, JPEG, WebP or GIF image');
  removePhoto(req.user.avatar);
  db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(`photo:${req.file.filename}:${req.file.mimetype}`, req.user.id);
  res.json(publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)));
});

authRouter.get('/users/:id/photo', requireUser, (req, res) => {
  const u = db.prepare('SELECT avatar FROM users WHERE id = ?').get(req.params.id);
  if (!u?.avatar?.startsWith('photo:')) fail(404, 'No photo');
  const [, file, mime] = u.avatar.split(':');
  res.type(mime || 'image/png');
  res.set('Cache-Control', 'private, max-age=300');
  res.sendFile(path.join(AVATAR_DIR, path.basename(file)));
});

// Everyone signed in can see who else is here (for comments, members and sharing).
// Guests only see the people on boards shared with them.
authRouter.get('/users', requireUser, (req, res) => {
  let users = db.prepare('SELECT * FROM users ORDER BY display_name COLLATE NOCASE').all();
  if (req.user.role === 'guest') {
    const boardIds = db.prepare(`SELECT board_id FROM board_shares WHERE user_id = ?
      OR team_id IN (SELECT team_id FROM team_members WHERE user_id = ?)`).pluck().all(req.user.id, req.user.id);
    const seen = new Set([req.user.id]);
    for (const id of boardIds) boardUsers(id).forEach((u) => seen.add(u.id));
    users = users.filter((u) => seen.has(u.id));
  }
  res.json(users.map((u) => publicUser(u, req.user)));
});

authRouter.post('/users', requireAdmin, async (req, res) => {
  const username = cleanUsername(req.body.username);
  checkUsername(username);
  checkPassword(req.body.password);
  const user = await createUser({
    username, password: req.body.password, role: USER_ROLES.includes(req.body.role) ? req.body.role : 'user',
    display_name: cleanName(req.body.display_name, username), email: cleanEmail(req.body.email),
  });
  res.status(201).json(publicUser(user));
});

authRouter.patch('/users/:id', requireAdmin, async (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) || fail(404, 'User not found');
  if ('role' in req.body) {
    const role = USER_ROLES.includes(req.body.role) ? req.body.role : 'user';
    if (u.role === 'admin' && role !== 'admin' && adminCount() <= 1) fail(400, 'There must be at least one admin');
    if (role === 'guest' && db.prepare('SELECT 1 FROM boards WHERE owner_id = ?').get(u.id)) fail(400, 'Transfer their boards to someone else before making them a guest');
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, u.id);
  }
  if ('display_name' in req.body) db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(cleanName(req.body.display_name, u.display_name), u.id);
  if ('username' in req.body) {
    const name = newUsername(req.body.username, u);
    if (name) db.prepare('UPDATE users SET username = ? WHERE id = ?').run(name, u.id);
  }
  if (req.body.oidc_unlink) {
    db.prepare('UPDATE users SET oidc_issuer = NULL, oidc_sub = NULL, oidc_link_hint = NULL WHERE id = ?').run(u.id);
  }
  if ('oidc_link' in req.body) {
    // The TinyAuth username, email or subject ID; linked the first time that person signs in with single sign-on.
    const hint = String(req.body.oidc_link || '').trim().slice(0, 200) || null;
    if (hint && u.oidc_sub && !req.body.oidc_unlink) fail(400, 'This user is already linked. Unlink them first.');
    if (hint && db.prepare('SELECT 1 FROM users WHERE id != ? AND lower(oidc_link_hint) = lower(?)').get(u.id, hint)) fail(400, 'Another user is already waiting to be linked to that account');
    db.prepare('UPDATE users SET oidc_link_hint = ? WHERE id = ?').run(hint, u.id);
  }
  if (req.body.password) {
    checkPassword(req.body.password);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(req.body.password), u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    failures.clearMatching((key) => key.endsWith(`|${u.username.toLowerCase()}`));
  }
  res.json(publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id)));
});

authRouter.delete('/users/:id', requireAdmin, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) || fail(404, 'User not found');
  if (u.id === req.user.id) fail(400, "You can't delete your own account");
  if (u.role === 'admin' && adminCount() <= 1) fail(400, 'There must be at least one admin');
  db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  removePhoto(u.avatar);
  res.status(204).end();
});

/* ----- Forgot password (needs email set up) ----- */

const RESET_MINUTES = 30;
const resetRequests = rateLimiter({ windowMs: 60 * 60e3, max: 5 });

// Always answers the same way, so it can't be used to find out which accounts or emails exist.
authRouter.post('/auth/forgot', async (req, res) => {
  if (!emailConfigured()) fail(400, 'Email is not set up on this server. Ask an admin to reset your password.');
  if (!PUBLIC_URL()) fail(400, 'Password reset emails need PUBLIC_URL to be set on the server. Ask an admin to reset your password.');
  const who = String(req.body.username || '').trim().toLowerCase().slice(0, 200);
  if (!who) fail(400, 'Enter your username or email');
  if (resetRequests.blocked(req.ip) || resetRequests.blocked(who)) tooMany();
  resetRequests.hit(req.ip);
  resetRequests.hit(who);
  const user = db.prepare('SELECT * FROM users WHERE username = ? OR email = ? COLLATE NOCASE').get(who, who);
  if (user?.email) {
    const token = randomBytes(32).toString('base64url');
    db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(user.id);
    db.prepare('INSERT INTO password_resets (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha256(token), user.id, now(), new Date(Date.now() + RESET_MINUTES * 60e3).toISOString());
    const base = PUBLIC_URL();
    // Don't wait on the mail server, and don't reveal failures to the requester.
    sendResetEmail(user, `${base}/#/reset/${token}`, RESET_MINUTES).catch((e) => console.error('Password reset email failed:', e.message));
  }
  res.json({ ok: true });
});

authRouter.post('/auth/reset', async (req, res) => {
  const token = String(req.body.token || '');
  if (resetRequests.blocked(req.ip)) tooMany();
  const row = token && db.prepare('SELECT * FROM password_resets WHERE id = ?').get(sha256(token));
  if (!row || row.expires_at < now()) { resetRequests.hit(req.ip); fail(400, 'This reset link has expired or was already used. Ask for a new one.'); }
  checkPassword(req.body.password);
  const hash = await hashPassword(req.body.password);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id) || fail(400, 'This reset link is no longer valid');
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
    db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  })();
  failures.clearMatching((key) => key.endsWith(`|${user.username.toLowerCase()}`));
  res.json(signIn(req, res, user));
});

/* ----- OIDC (authorization code + PKCE) ----- */

// Admin: Settings → Sign-in. The secret is never sent back; an empty one keeps the saved value.
function publicOidc(req) {
  const s = oidcSettings();
  return {
    name: s.name, issuer: s.issuer, client_id: s.clientId, has_secret: !!s.clientSecret,
    scopes: s.extraScopes.join(' '), auto_create: s.autoCreate, show: s.show, enabled: s.enabled,
    redirect_uri: redirectUri(req),
  };
}
authRouter.get('/auth/oidc/settings', requireAdmin, (req, res) => res.json(publicOidc(req)));

authRouter.put('/auth/oidc/settings', requireAdmin, async (req, res) => {
  const b = req.body || {};
  const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);
  const issuer = str(b.issuer).replace(/\/\.well-known\/openid-configuration\/?$/, '');
  if (issuer && !/^https?:\/\/[^\s]+$/i.test(issuer)) fail(400, 'Issuer URL must start with https:// (or http:// for testing)');
  if (issuer && !str(b.client_id)) fail(400, 'Client ID is required');
  const values = {
    name: str(b.name, 60) || 'Single sign-on',
    issuer,
    client_id: str(b.client_id),
    scopes: str(b.scopes).split(/[\s,]+/).filter((x) => x && !BASE_SCOPES.includes(x)).join(' '),
    auto_create: b.auto_create ? 'true' : 'false',
    show: b.show === false ? 'false' : 'true',
  };
  if (str(b.client_secret)) values.client_secret = str(b.client_secret, 1000);
  if (b.clear_secret) values.client_secret = '';
  if (issuer) {
    // Check discovery before saving so a typo shows up here, not on the sign-in page.
    try {
      await oidc.discovery(new URL(issuer), values.client_id, undefined, oidc.None(), issuer.startsWith('http:') ? { execute: [oidc.allowInsecureRequests] } : undefined);
    } catch (e) {
      fail(400, `Couldn't read ${issuer}/.well-known/openid-configuration: ${e.message}`);
    }
  }
  const upsert = db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  db.transaction(() => { for (const [k, v] of Object.entries(values)) upsert.run(`oidc_${k}`, v); })();
  oidcConfig = null;
  res.json(publicOidc(req));
});

// Remove the provider (environment variables, if any, apply again).
authRouter.delete('/auth/oidc/settings', requireAdmin, (req, res) => {
  db.prepare("DELETE FROM app_settings WHERE key LIKE 'oidc\\_%' ESCAPE '\\'").run();
  oidcConfig = null;
  res.json(publicOidc(req));
});

authRouter.get('/auth/oidc/start', async (req, res) => {
  const s = oidcSettings();
  if (!s.enabled) fail(404, 'Single sign-on is not configured');
  const config = await getOidc(s);
  const verifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const ret = String(req.query.return || '/');
  for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k);
  if (pending.size > 1000) fail(429, 'Too many sign-ins in progress. Try again in a few minutes.');
  // ?link=1 from Settings → Profile: attach this sign-in to the account that is signed in now.
  const linkUserId = req.query.link === '1' ? (req.user || fail(401, 'Sign in first')).id : null;
  pending.set(state, { verifier, linkUserId, returnTo: ret.startsWith('/') && !ret.startsWith('//') && !ret.includes('\\') ? ret : '/', expires: Date.now() + 10 * 60e3 });
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: redirectUri(req),
    scope: [...BASE_SCOPES, ...s.extraScopes].join(' '),
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: 'S256',
    state,
  });
  res.redirect(url.href);
});

authRouter.get('/auth/oidc/callback', async (req, res) => {
  const s = oidcSettings();
  if (!s.enabled) fail(404, 'Single sign-on is not configured');
  const p = pending.get(String(req.query.state || ''));
  if (!p || p.expires < Date.now()) return res.redirect('/#/login?error=' + encodeURIComponent('Sign-in expired, please try again'));
  pending.delete(String(req.query.state));
  try {
    const config = await getOidc(s);
    const current = new URL(redirectUri(req));
    current.search = new URLSearchParams(req.query).toString();
    const tokens = await oidc.authorizationCodeGrant(config, current, { pkceCodeVerifier: p.verifier, expectedState: req.query.state });
    const claims = tokens.claims();
    const issuer = config.serverMetadata().issuer;
    let user = db.prepare('SELECT * FROM users WHERE oidc_issuer = ? AND oidc_sub = ?').get(issuer, claims.sub);
    const email = typeof claims.email === 'string' ? claims.email : null;
    const link = (u) => db.prepare('UPDATE users SET oidc_issuer = ?, oidc_sub = ?, oidc_link_hint = NULL WHERE id = ?').run(issuer, claims.sub, u.id);
    if (p.linkUserId) {
      // Linking from Settings → Profile.
      if (user && user.id !== p.linkUserId) throw new Error(`That ${s.name} account is already linked to @${user.username}. Ask an admin to unlink it first.`);
      const me = db.prepare('SELECT * FROM users WHERE id = ?').get(p.linkUserId) || fail(404, 'User not found');
      link(me);
      return res.redirect('/#/settings?sso=linked');
    }
    if (!user) {
      // An admin linked this person ahead of time (Settings → Users → Link single sign-on).
      // Only trust the email claim when the provider says it is verified; anyone may be able to set an unverified one.
      const keys = [claims.sub, claims.preferred_username, claims.email_verified === true ? email : null].filter((x) => typeof x === 'string' && x).map((x) => x.toLowerCase());
      user = db.prepare(`SELECT * FROM users WHERE oidc_sub IS NULL AND lower(oidc_link_hint) IN (${keys.map(() => '?').join(',')})`).get(...keys);
      if (user) link(user);
    }
    if (!user && email && claims.email_verified === true && flag('OIDC_LINK_BY_EMAIL', true)) {
      // Link an existing local account that has the same verified email.
      user = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE AND oidc_sub IS NULL').get(email);
      if (user) db.prepare('UPDATE users SET oidc_issuer = ?, oidc_sub = ? WHERE id = ?').run(issuer, claims.sub, user.id);
    }
    if (!user) {
      if (!s.autoCreate) throw new Error('No account is linked to this sign-in. Ask an admin to create one.');
      user = await createUser({
        username: await uniqueUsername(claims.preferred_username || email?.split('@')[0] || claims.sub),
        display_name: cleanName(claims.name || claims.preferred_username, 'New user'),
        email, role: userCount() === 0 ? 'admin' : 'user', oidc_issuer: issuer, oidc_sub: claims.sub,
      });
    }
    signIn(req, res, user);
    res.redirect(`/#${p.returnTo}`);
  } catch (e) {
    console.error('OIDC sign-in failed:', e.message);
    if (p.linkUserId) return res.redirect('/#/settings?sso_error=' + encodeURIComponent(e.message || 'Linking failed'));
    res.redirect('/#/login?error=' + encodeURIComponent(e.message || 'Sign-in failed'));
  }
});

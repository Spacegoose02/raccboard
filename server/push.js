// @ts-check
// Android push notifications through Firebase Cloud Messaging (HTTP v1 API).
// Off unless FCM_SERVICE_ACCOUNT is set: the Firebase service-account JSON itself, or a path to it
// (Firebase console → Project settings → Service accounts → Generate new private key).
// The app registers its device token with POST /api/push/devices; every inbox notification is then
// also pushed to that person's devices.
import express from 'express';
import fs from 'node:fs';
import { createSign } from 'node:crypto';
import { db, now } from './db.js';

export const pushRouter = express.Router();

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

/** @returns {{ project_id: string, client_email: string, private_key: string } | null} */
export function loadServiceAccount(raw = process.env.FCM_SERVICE_ACCOUNT) {
  if (!raw) return null;
  try {
    const text = raw.trim().startsWith('{') ? raw : fs.readFileSync(raw, 'utf8');
    const sa = JSON.parse(text);
    if (!sa.project_id || !sa.client_email || !sa.private_key) throw new Error('missing project_id, client_email or private_key');
    return sa;
  } catch (e) {
    console.warn('FCM_SERVICE_ACCOUNT ignored:', /** @type {Error} */ (e).message);
    return null;
  }
}

let account = loadServiceAccount();
let sender = defaultSender;
// Tests swap in a fake account and sender.
export const setPushConfig = (/** @type {any} */ acc, /** @type {any} */ send) => { account = acc; if (send) sender = send; cachedToken = null; };
export const pushEnabled = () => !!account;

const b64url = (/** @type {string | Buffer} */ v) => Buffer.from(v).toString('base64url');

// A signed JWT that Google trades for an OAuth access token (service-account flow).
export function signedJwt(sa, nowSec = Math.floor(Date.now() / 1000)) {
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', iat: nowSec, exp: nowSec + 3600,
  }));
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(sa.private_key);
  return `${head}.${body}.${b64url(sig)}`;
}

/** @type {{ token: string, expires: number } | null} */
let cachedToken = null;
async function accessToken() {
  if (cachedToken && cachedToken.expires > Date.now() + 60_000) return cachedToken.token;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signedJwt(account) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error(`Google token request failed (${r.status})`);
  const j = await r.json();
  cachedToken = { token: j.access_token, expires: Date.now() + (j.expires_in || 3600) * 1000 };
  return cachedToken.token;
}

// Returns 'ok', 'gone' (token no longer valid: forget it) or 'error'.
async function defaultSender(message) {
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await accessToken()}` },
    body: JSON.stringify({ message }), signal: AbortSignal.timeout(10_000),
  });
  if (r.ok) return 'ok';
  if (r.status === 404 || r.status === 400) {
    const text = await r.text();
    if (/UNREGISTERED|registration-token-not-registered|INVALID_ARGUMENT.*token/i.test(text) || r.status === 404) return 'gone';
  }
  return 'error';
}

// The FCM message for one device. data values must be strings.
/**
 * @param {string} token
 * @param {{ title: string, body?: string, boardId?: string | null, cardId?: string | null, id?: string }} n
 */
export function fcmMessage(token, { title, body, boardId, cardId, id }) {
  const data = { notification_id: String(id || ''), board_id: String(boardId || ''), card_id: String(cardId || '') };
  return {
    token,
    notification: { title: String(title).slice(0, 200), body: String(body || '').slice(0, 1000) },
    data,
    android: { priority: 'high', notification: { tag: data.card_id || data.notification_id || undefined, channel_id: 'inbox' } },
  };
}

/**
 * Push to every device of a user. Never throws; failures are logged.
 * @param {string} userId
 * @param {{ title: string, body?: string, boardId?: string | null, cardId?: string | null, id?: string }} n
 */
export async function pushToUser(userId, n) {
  if (!account) return 0;
  const devices = db.prepare('SELECT token FROM push_devices WHERE user_id = ?').pluck().all(userId);
  let sent = 0;
  for (const token of devices) {
    try {
      const result = await sender(fcmMessage(token, n));
      if (result === 'ok') sent++;
      else if (result === 'gone') db.prepare('DELETE FROM push_devices WHERE token = ?').run(token);
    } catch (e) {
      console.warn('Push failed:', /** @type {Error} */ (e).message);
    }
  }
  return sent;
}

pushRouter.get('/push/status', (req, res) => {
  const devices = db.prepare('SELECT COUNT(*) FROM push_devices WHERE user_id = ?').pluck().get(req.user.id);
  res.json({ enabled: pushEnabled(), devices });
});

// { token, platform } from the app after it registers with FCM. A token belongs to one person:
// signing in as someone else on the same phone moves it.
pushRouter.post('/push/devices', (req, res) => {
  const token = String(req.body?.token || '').trim();
  if (!token || token.length > 4096) fail(400, 'Missing device token');
  const platform = req.body?.platform === 'ios' ? 'ios' : 'android';
  db.prepare(`INSERT INTO push_devices (token, user_id, platform, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (token) DO UPDATE SET user_id = excluded.user_id, platform = excluded.platform, last_seen_at = excluded.last_seen_at`)
    .run(token, req.user.id, platform, now(), now());
  res.status(204).end();
});

// Called on sign-out so a shared phone stops getting the previous person's notifications.
pushRouter.post('/push/devices/remove', (req, res) => {
  db.prepare('DELETE FROM push_devices WHERE token = ? AND user_id = ?').run(String(req.body?.token || ''), req.user.id);
  res.status(204).end();
});

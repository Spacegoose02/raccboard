import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { pushTarget } from '../../client/src/pushTarget.js';

let push; let db; let notify;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const sa = { project_id: 'p', client_email: 'svc@p.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };

beforeAll(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-push-'));
  delete process.env.FCM_SERVICE_ACCOUNT;
  ({ db } = await import('../../server/db.js'));
  push = await import('../../server/push.js');
  ({ notify } = await import('../../server/notifications.js'));
  db.prepare("INSERT INTO users (id, username, display_name, role, created_at) VALUES ('u1', 'sam', 'Sam', 'user', 'x')").run();
  db.prepare("INSERT INTO boards (id, name, created_at, owner_id) VALUES ('b1', 'House', 'x', 'u1')").run();
});

describe('FCM push', () => {
  it('is off without a service account', () => {
    expect(push.pushEnabled()).toBe(false);
    expect(push.loadServiceAccount('{"project_id":"x"}')).toBeNull();
    expect(push.loadServiceAccount(JSON.stringify(sa))?.project_id).toBe('p');
  });

  it('signs a verifiable service-account JWT', () => {
    const jwt = push.signedJwt(sa, 1000);
    const [h, b, sig] = jwt.split('.');
    expect(JSON.parse(Buffer.from(b, 'base64url').toString())).toMatchObject({ iss: sa.client_email, aud: 'https://oauth2.googleapis.com/token', exp: 4600 });
    expect(createVerify('RSA-SHA256').update(`${h}.${b}`).verify(publicKey, Buffer.from(sig, 'base64url'))).toBe(true);
  });

  it('builds a message whose data values are strings', () => {
    const m = push.fcmMessage('tok', { title: 'T', body: 'B', boardId: 'b1', cardId: null, id: 'n1' });
    expect(m.data).toEqual({ notification_id: 'n1', board_id: 'b1', card_id: '' });
    expect(Object.values(m.data).every((v) => typeof v === 'string')).toBe(true);
  });

  it('pushes inbox notifications to the user\'s devices and forgets dead tokens', async () => {
    const sent = [];
    push.setPushConfig(sa, async (msg) => { sent.push(msg); return msg.token === 'dead' ? 'gone' : 'ok'; });
    const add = db.prepare("INSERT INTO push_devices (token, user_id, platform, created_at, last_seen_at) VALUES (?, 'u1', 'android', 'x', 'x')");
    add.run('live'); add.run('dead');
    notify({ userId: 'u1', kind: 'mention', boardId: 'b1', text: 'Ana mentioned you' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.map((m) => m.token).sort()).toEqual(['dead', 'live']);
    expect(sent[0].notification).toEqual({ title: 'Raccboard · House', body: 'Ana mentioned you' });
    expect(db.prepare('SELECT token FROM push_devices').pluck().all()).toEqual(['live']);
  });
});

describe('tapping a notification', () => {
  it('opens the card, else the board, else home', () => {
    expect(pushTarget({ board_id: 'b', card_id: 'c' })).toBe('/b/b/c/c');
    expect(pushTarget({ board_id: 'b', card_id: '' })).toBe('/b/b');
    expect(pushTarget()).toBe('/');
  });
});

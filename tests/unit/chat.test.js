import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';

let db; let chat; let logActivity;
beforeAll(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-chat-'));
  process.env.CHAT_BATCH_MS = '60000';
  ({ db, logActivity } = await import('../../server/db.js'));
  chat = await import('../../server/chat.js');
  const run = (sql) => db.prepare(sql).run();
  run("INSERT INTO boards (id, name, created_at) VALUES ('b', 'House', 'x')");
  run("INSERT INTO lists (id, board_id, name, position) VALUES ('l', 'b', 'Inbox', 0)");
});

describe('chat webhook URLs', () => {
  it('accepts only Slack and Discord webhook hosts over https', () => {
    expect(chat.chatKind('https://hooks.slack.com/services/T0/B0/xyz')).toBe('slack');
    expect(chat.chatKind('https://discord.com/api/webhooks/1/abc')).toBe('discord');
    expect(chat.chatKind('http://hooks.slack.com/services/T0/B0/xyz')).toBeNull();
    expect(chat.chatKind('https://evil.example/services/x')).toBeNull();
    expect(chat.chatKind('https://hooks.slack.com.evil.example/services/x')).toBeNull();
  });
});

describe('chat messages', () => {
  const entries = [{ actor: 'Sam', text: 'moved this card from Todo to Done', card_title: 'Paint <fence>', board_id: 'b', card_id: 'c' }];
  it('formats Slack with escaping', () => {
    const m = chat.chatMessage('slack', 'House', entries);
    expect(m.text).toContain('*House*');
    expect(m.text).toContain('Paint &lt;fence&gt;');
  });
  it('formats Discord without pinging anyone', () => {
    const m = chat.chatMessage('discord', 'House', [{ ...entries[0], actor: '@everyone' }]);
    expect(m.allowed_mentions).toEqual({ parse: [] });
    expect(m.content).toContain('**@everyone**');
  });
  it('filters by event setting', () => {
    expect(chat.wants('cards', { card_id: 'c', text: 'x' })).toBe(true);
    expect(chat.wants('cards', { card_id: null, text: 'added list "X"' })).toBe(false);
    expect(chat.wants('completed', { card_id: 'c', text: 'marked this card complete' })).toBe(true);
  });
  it('batches board activity into one post per channel', async () => {
    const sent = [];
    chat.setChatSender(async (url, payload) => { sent.push({ url, payload }); return '200'; });
    db.prepare("INSERT INTO chat_hooks (id, board_id, kind, url, events, created_at) VALUES ('h', 'b', 'slack', 'https://hooks.slack.com/services/a/b/c', 'all', 'x')").run();
    logActivity('b', null, { name: 'Sam' }, 'added list "A"');
    logActivity('b', null, { name: 'Sam' }, 'added list "B"');
    await chat.flushAllChat();
    expect(sent.length).toBe(1);
    expect(sent[0].payload.text.match(/•/g).length).toBe(2);
  });
});

describe('GitHub', () => {
  const hook = { board_id: 'b', list_id: 'l' };
  const repo = { full_name: 'acme/app' };
  it('checks signatures', () => {
    const body = Buffer.from('{"a":1}');
    const sig = `sha256=${createHmac('sha256', 's3cret').update(body).digest('hex')}`;
    expect(chat.verifyGithubSignature('s3cret', body, sig)).toBe(true);
    expect(chat.verifyGithubSignature('other', body, sig)).toBe(false);
    expect(chat.verifyGithubSignature('s3cret', body, '')).toBe(false);
  });
  it('turns a new issue into a card, completes it when closed and reopens it', () => {
    const issue = { number: 7, title: 'Login fails', html_url: 'https://github.com/acme/app/issues/7', user: { login: 'kim' }, body: 'Steps…' };
    const { created } = chat.handleGithubEvent(hook, 'issues', { action: 'opened', issue, repository: repo });
    const card = () => db.prepare('SELECT * FROM cards WHERE id = ?').get(created);
    expect(card()).toMatchObject({ list_id: 'l', title: '#7 Login fails', completed: 0 });
    expect(card().description).toContain('[acme/app#7](https://github.com/acme/app/issues/7)');
    expect(chat.handleGithubEvent(hook, 'issues', { action: 'closed', issue, repository: repo })).toEqual({ completed: created });
    expect(card().completed).toBe(1);
    chat.handleGithubEvent(hook, 'issues', { action: 'reopened', issue, repository: repo });
    expect(card().completed).toBe(0);
  });
  it('completes a pull request card only when merged', () => {
    const pr = { number: 9, title: 'Fix login', html_url: 'https://github.com/acme/app/pull/9', user: { login: 'kim' } };
    const { created } = chat.handleGithubEvent(hook, 'pull_request', { action: 'opened', pull_request: pr, repository: repo });
    expect(chat.handleGithubEvent(hook, 'pull_request', { action: 'closed', pull_request: { ...pr, merged: false }, repository: repo })).toEqual({ ignored: 'closed' });
    expect(chat.handleGithubEvent(hook, 'pull_request', { action: 'closed', pull_request: { ...pr, merged: true }, repository: repo })).toEqual({ completed: created });
  });
});

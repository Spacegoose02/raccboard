// Slack and Discord notifications, and the GitHub integration.
//  - Chat: board admins add a Slack or Discord incoming-webhook URL; board activity is posted there,
//    batched a few seconds so a burst of changes becomes one message.
//  - GitHub: a per-board webhook endpoint. New issues and pull requests become cards; closing an
//    issue or merging a pull request completes its card, reopening brings it back.
import express from 'express';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { db, uuid, now, logActivity, onActivity } from './db.js';
import { assertBoard } from './access.js';
import { PUBLIC_URL } from './dates.js';

export const chatRouter = express.Router();
export const githubPublicRouter = express.Router();

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const MAX_CHAT_HOOKS = 5;

/* ---------- Slack and Discord ---------- */

// Only real Slack/Discord webhook hosts, so this can't be pointed at internal services.
export function chatKind(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  if (u.hostname === 'hooks.slack.com' && u.pathname.startsWith('/services/')) return 'slack';
  if (['discord.com', 'discordapp.com', 'ptb.discord.com', 'canary.discord.com'].includes(u.hostname) && u.pathname.startsWith('/api/webhooks/')) return 'discord';
  return null;
}

// Which activity a hook posts: everything, or only card changes (not lists, fields, sharing…).
export const CHAT_EVENTS = ['all', 'cards', 'completed'];
export function wants(events, entry) {
  if (events === 'all') return true;
  if (events === 'cards') return !!entry.card_id || /deleted the card/.test(entry.text);
  if (events === 'completed') return /marked this card complete|completed the board/.test(entry.text);
  return false;
}

const esc = (s) => String(s).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]);
const link = (boardId, cardId) => (PUBLIC_URL() ? `${PUBLIC_URL()}/#/b/${boardId}${cardId ? `/c/${cardId}` : ''}` : '');

// One message for a batch of activity on a board.
export function chatMessage(kind, boardName, entries) {
  const line = (e) => {
    const title = e.card_title ? ` "${e.card_title.slice(0, 120)}"` : '';
    const text = e.text.replace('this card', 'card') + (title && !e.text.includes(e.card_title) ? title : '');
    const url = link(e.board_id, e.card_id);
    if (kind === 'slack') return `• *${esc(e.actor)}* ${esc(text)}${url ? ` <${url}|open>` : ''}`;
    return `• **${e.actor.replace(/[*_`~|]/g, '')}** ${text.replace(/[*_`~|]/g, '')}${url ? ` ([open](${url}))` : ''}`;
  };
  const shown = entries.slice(0, 15).map(line);
  if (entries.length > 15) shown.push(`…and ${entries.length - 15} more`);
  const head = kind === 'slack' ? `*${esc(boardName)}*` : `**${boardName.replace(/[*_`~|]/g, '')}**`;
  const body = `${head}\n${shown.join('\n')}`;
  // Discord: never ping anyone from board text.
  return kind === 'slack' ? { text: body, unfurl_links: false } : { content: body.slice(0, 1990), allowed_mentions: { parse: [] } };
}

let sender = async (url, payload) => {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Raccboard' }, body: JSON.stringify(payload), redirect: 'manual', signal: AbortSignal.timeout(8000) });
  return String(r.status);
};
export const setChatSender = (fn) => { sender = fn; };

const pending = new Map(); // hook id -> { hook, entries, timer }
export const BATCH_MS = Number(process.env.CHAT_BATCH_MS || 5000);

async function flushHook(id) {
  const p = pending.get(id);
  pending.delete(id);
  if (!p?.entries.length) return;
  // The channel (or its board) may have been removed while the batch was waiting.
  if (!db.prepare('SELECT 1 FROM chat_hooks WHERE id = ?').get(id)) return;
  const boardName = db.prepare('SELECT name FROM boards WHERE id = ?').pluck().get(p.hook.board_id) || 'Board';
  let status;
  try { status = await sender(p.hook.url, chatMessage(p.hook.kind, boardName, p.entries)); } catch (e) { status = e.name === 'TimeoutError' ? 'timeout' : 'error'; }
  db.prepare('UPDATE chat_hooks SET last_status = ?, last_sent_at = ? WHERE id = ?').run(status, now(), p.hook.id);
}
export const flushAllChat = () => Promise.all([...pending.keys()].map((id) => { clearTimeout(pending.get(id).timer); return flushHook(id); }));

onActivity((entry) => {
  const hooks = db.prepare('SELECT * FROM chat_hooks WHERE board_id = ?').all(entry.board_id);
  for (const h of hooks) {
    if (!wants(h.events, entry)) continue;
    let p = pending.get(h.id);
    if (!p) {
      p = { hook: h, entries: [], timer: setTimeout(() => flushHook(h.id), BATCH_MS) };
      p.timer.unref?.();
      pending.set(h.id, p);
    }
    p.entries.push(entry);
  }
});

const publicChatHook = ({ url, ...h }) => ({ ...h, url_hint: url.replace(/^(https:\/\/[^/]+\/[^/]+\/).*(.{4})$/, '$1…$2') });

chatRouter.get('/boards/:id/chat-hooks', (req, res) => {
  assertBoard(req.params.id, 'admin');
  res.json(db.prepare('SELECT * FROM chat_hooks WHERE board_id = ? ORDER BY created_at').all(req.params.id).map(publicChatHook));
});

chatRouter.post('/boards/:id/chat-hooks', (req, res) => {
  assertBoard(req.params.id, 'admin');
  const kind = chatKind(req.body?.url) || fail(400, 'Paste a Slack (hooks.slack.com/services/…) or Discord (discord.com/api/webhooks/…) webhook URL');
  const events = CHAT_EVENTS.includes(req.body?.events) ? req.body.events : 'cards';
  if (db.prepare('SELECT COUNT(*) FROM chat_hooks WHERE board_id = ?').pluck().get(req.params.id) >= MAX_CHAT_HOOKS) fail(400, `A board can post to at most ${MAX_CHAT_HOOKS} channels`);
  const id = uuid();
  db.prepare('INSERT INTO chat_hooks (id, board_id, kind, url, events, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, req.params.id, kind, String(req.body.url).trim(), events, req.user.id, now());
  res.status(201).json(publicChatHook(db.prepare('SELECT * FROM chat_hooks WHERE id = ?').get(id)));
});

chatRouter.delete('/boards/:id/chat-hooks/:hook', (req, res) => {
  assertBoard(req.params.id, 'admin');
  db.prepare('DELETE FROM chat_hooks WHERE id = ? AND board_id = ?').run(req.params.hook, req.params.id);
  res.status(204).end();
});

chatRouter.post('/boards/:id/chat-hooks/:hook/test', async (req, res) => {
  assertBoard(req.params.id, 'admin');
  const h = db.prepare('SELECT * FROM chat_hooks WHERE id = ? AND board_id = ?').get(req.params.hook, req.params.id) || fail(404, 'Not found');
  const board = db.prepare('SELECT name FROM boards WHERE id = ?').pluck().get(h.board_id);
  let status;
  try { status = await sender(h.url, chatMessage(h.kind, board, [{ actor: req.user.display_name, text: 'connected this channel to the board 🦝', board_id: h.board_id, card_id: null }])); } catch { status = 'error'; }
  db.prepare('UPDATE chat_hooks SET last_status = ?, last_sent_at = ? WHERE id = ?').run(status, now(), h.id);
  res.json({ status });
});

/* ---------- GitHub ---------- */

const ghRow = (boardId) => db.prepare('SELECT * FROM github_hooks WHERE board_id = ?').get(boardId);

chatRouter.get('/boards/:id/github', (req, res) => {
  assertBoard(req.params.id, 'admin');
  const g = ghRow(req.params.id);
  res.json(g ? { enabled: true, token: g.token, list_id: g.list_id, has_secret: true, last_event_at: g.last_event_at, last_event: g.last_event } : { enabled: false });
});

// Turn on (or change the list). Returns the secret only when it's created, like an API token.
chatRouter.post('/boards/:id/github', (req, res) => {
  assertBoard(req.params.id, 'admin');
  const listId = req.body?.list_id && db.prepare('SELECT id FROM lists WHERE id = ? AND board_id = ? AND archived = 0').pluck().get(String(req.body.list_id), req.params.id);
  const existing = ghRow(req.params.id);
  if (existing && !req.body?.rotate) {
    db.prepare('UPDATE github_hooks SET list_id = ? WHERE board_id = ?').run(listId || null, req.params.id);
    return res.json({ token: existing.token, list_id: listId || null });
  }
  const token = randomBytes(18).toString('base64url');
  const secret = randomBytes(20).toString('hex');
  db.prepare(`INSERT INTO github_hooks (board_id, token, secret, list_id, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (board_id) DO UPDATE SET token = excluded.token, secret = excluded.secret, list_id = excluded.list_id`).run(req.params.id, token, secret, listId || null, now());
  res.status(201).json({ token, secret, list_id: listId || null });
});

chatRouter.delete('/boards/:id/github', (req, res) => {
  assertBoard(req.params.id, 'admin');
  db.prepare('DELETE FROM github_hooks WHERE board_id = ?').run(req.params.id);
  res.status(204).end();
});

export function verifyGithubSignature(secret, raw, header) {
  const expected = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  const got = String(header || '');
  return got.length === expected.length && timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

// Handles one GitHub event for a board. Returns what happened, for the response and tests.
export function handleGithubEvent(hook, event, body) {
  const who = { name: 'GitHub', id: null };
  const item = event === 'issues' ? body.issue : event === 'pull_request' ? body.pull_request : null;
  if (!item || !body.repository?.full_name) return { ignored: event };
  const repo = body.repository.full_name;
  const kind = event === 'issues' ? 'issue' : 'pr';
  const linked = db.prepare('SELECT * FROM github_links WHERE board_id = ? AND repo = ? AND number = ?').get(hook.board_id, repo, item.number);
  const card = linked && db.prepare('SELECT c.*, l.board_id FROM cards c JOIN lists l ON l.id = c.list_id WHERE c.id = ?').get(linked.card_id);
  const action = body.action;
  if (['opened', 'reopened'].includes(action) && !card) {
    const list = (hook.list_id && db.prepare('SELECT * FROM lists WHERE id = ? AND archived = 0').get(hook.list_id))
      || db.prepare('SELECT * FROM lists WHERE board_id = ? AND archived = 0 ORDER BY position LIMIT 1').get(hook.board_id);
    if (!list) return { ignored: 'no list' };
    const id = uuid();
    const ts = now();
    const label = kind === 'pr' ? 'Pull request' : 'Issue';
    const description = `${label} [${repo}#${item.number}](${item.html_url}) by ${String(item.user?.login || 'someone').replace(/[^\w-]/g, '')}\n\n${String(item.body || '').slice(0, 20000)}`;
    db.transaction(() => {
      const pos = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 FROM cards WHERE list_id = ?').pluck().get(list.id);
      db.prepare('INSERT INTO cards (id, list_id, title, description, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, list.id, `#${item.number} ${String(item.title || '').slice(0, 300)}`, description, pos, ts, ts);
      db.prepare('INSERT OR REPLACE INTO github_links (board_id, repo, number, kind, card_id, url) VALUES (?, ?, ?, ?, ?, ?)').run(hook.board_id, repo, item.number, kind, id, String(item.html_url || ''));
      logActivity(hook.board_id, id, who, `added this card from ${kind === 'pr' ? 'pull request' : 'issue'} ${repo}#${item.number}`);
    })();
    return { created: id };
  }
  if (!card) return { ignored: action };
  const done = action === 'closed' && (kind === 'issue' || item.merged);
  if (done && !card.completed) {
    db.prepare('UPDATE cards SET completed = 1, completed_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), card.id);
    logActivity(hook.board_id, card.id, who, `marked this card complete (${kind === 'pr' ? 'pull request merged' : 'issue closed'} on GitHub)`);
    return { completed: card.id };
  }
  if (action === 'reopened' && card.completed) {
    db.prepare('UPDATE cards SET completed = 0, completed_at = NULL, updated_at = ? WHERE id = ?').run(now(), card.id);
    logActivity(hook.board_id, card.id, who, 'marked this card incomplete (reopened on GitHub)');
    return { reopened: card.id };
  }
  if (action === 'edited' && item.title) {
    db.prepare('UPDATE cards SET title = ?, updated_at = ? WHERE id = ?').run(`#${item.number} ${String(item.title).slice(0, 300)}`, now(), card.id);
    return { renamed: card.id };
  }
  return { ignored: action };
}

// GitHub → Settings → Webhooks: payload URL /api/github/<token>, content type application/json,
// the secret shown when the integration was turned on, events "Issues" and "Pull requests".
githubPublicRouter.post('/github/:token', express.raw({ type: '*/*', limit: '5mb' }), (req, res) => {
  const t = String(req.params.token);
  const hook = t.length >= 20 && db.prepare('SELECT * FROM github_hooks WHERE token = ?').get(t);
  if (!hook) fail(404, 'Not found');
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));
  if (!verifyGithubSignature(hook.secret, raw, req.get('X-Hub-Signature-256'))) fail(401, 'Bad signature');
  const event = String(req.get('X-GitHub-Event') || '');
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch { fail(400, 'Expected JSON (set the content type to application/json)'); }
  const result = event === 'ping' ? { pong: true } : handleGithubEvent(hook, event, body);
  db.prepare('UPDATE github_hooks SET last_event = ?, last_event_at = ? WHERE board_id = ?').run(`${event}${body.action ? `.${body.action}` : ''}`, now(), hook.board_id);
  res.json(result);
});

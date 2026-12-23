import express from 'express';
import multer from 'multer';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { db, uuid, now, logActivity, boardActivity, DEFAULT_LABELS, UPLOAD_DIR, BACKGROUND_DIR } from './db.js';
import { authRouter, publicUser, requireUser } from './auth.js';
import { assertBoard, assertNotGuest, boardRole, boardUsers, RANK, VISIBLE_BOARDS_SQL, visibleParams, withRequest } from './access.js';
import { sharingRouter } from './sharing.js';
import { workspacesRouter } from './workspaces.js';
import { csvRouter } from './csv.js';
import { cardMirrors, mirroredCards, mirrorsRouter } from './mirrors.js';
import { formsRouter, publicFormsRouter } from './forms.js';
import { automationsRouter } from './automations.js';
import { collabRouter, forgetDoc } from './collab.js';
import { chatRouter, githubPublicRouter } from './chat.js';
import { datedEvents, toEvent, buildIcs } from './dates.js';
import { calendarRouter, feedRouter, scheduleGoogleSync } from './calendar.js';
import { emailRouter } from './email.js';
import { mcpRouter } from './mcp.js';
import { readFileSync } from 'node:fs';
import { sameOriginWrites } from './security.js';
import { notificationsRouter, notify, notifyMentions } from './notifications.js';
import { pushRouter } from './push.js';
import { backupsRouter } from './backups.js';
import { integrationsRouter } from './integrations.js';
import { aiRouter } from './ai.js';
import { realtimeRouter, broadcastWrites } from './realtime.js';
import { featuresRouter, runAutomations, createBoardFrom, copyCard } from './features.js';
import { proRouter, publicRouter } from './pro.js';

const OPENAPI = readFileSync(new URL('./openapi.json', import.meta.url), 'utf8');

export const api = express.Router();
// The Android app is served from its own origin (http://localhost), so allow cross-origin calls.
// It authenticates with a Bearer token, never cookies, so a wildcard origin is safe.
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
api.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', CORS_ORIGIN);
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Client-Id');
  res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});
// Trello exports and CSV imports can be large; everything else stays small.
const bigJson = express.json({ limit: '50mb' });
const smallJson = express.json({ limit: '2mb' });
// GitHub webhooks need the raw body to check their signature, so they skip JSON parsing here.
api.use((req, res, next) => (req.path.startsWith('/github/') ? next() : (req.path === '/import/trello' || req.path.endsWith('/import/csv') ? bigJson : smallJson)(req, res, next)));
api.use(sameOriginWrites);

api.get('/health', (_req, res) => res.json({ ok: true }));
// Machine-readable API description for scripts and AI agents (no secrets in it, so it's public).
api.get('/openapi.json', (_req, res) => res.type('application/json').send(OPENAPI));

// Sign-in, profiles and user admin. Everything after requireUser needs a session.
// The calendar feed is authenticated by its secret URL, not a session.
api.use(feedRouter);
// Public read-only board links and email-to-board are authenticated by their secret tokens.
api.use(publicRouter);
api.use(publicFormsRouter);
api.use(githubPublicRouter);
api.use(authRouter);
api.use(requireUser);
api.use(withRequest);
api.use(broadcastWrites);
api.use(realtimeRouter);
api.use(notificationsRouter);
api.use(pushRouter);
api.use(backupsRouter);
api.use(integrationsRouter);
api.use(mcpRouter);
api.use(aiRouter);
// After any successful change, push dates to connected Google calendars (debounced).
api.use((req, res, next) => {
  if (req.method !== 'GET') res.on('finish', () => { if (res.statusCode < 400) scheduleGoogleSync(); });
  next();
});
api.use(sharingRouter);
api.use(workspacesRouter);
api.use(csvRouter);
api.use(mirrorsRouter);
api.use(formsRouter);
api.use(automationsRouter);
api.use(collabRouter);
api.use(chatRouter);
api.use(calendarRouter);
api.use(emailRouter);
api.use(featuresRouter);
api.use(proRouter);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const notFound = (what) => { throw new HttpError(404, `${what} not found`); };
const bool = (v) => (v ? 1 : 0);
const str = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
// Dates are YYYY-MM-DD, optionally with a time (YYYY-MM-DDTHH:MM[:SS]).
const dateOrNull = (v) => {
  if (!v) return null;
  const d = String(v).trim();
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/.test(d)) throw new HttpError(400, `"${d.slice(0, 40)}" is not a valid date`);
  return d;
};
// Colors end up in style attributes (and emails), so only allow plain CSS colors.
const colorOr = (v, fallback) => {
  const c = str(v, 32);
  return /^(#[0-9a-f]{3,8}|[a-z]{3,20}|(rgb|hsl)a?\([\d\s.,%]+\))$/i.test(c) ? c : fallback;
};

// Build an UPDATE from whitelisted fields present in the body.
// Simple-layout boxes keep their whole text in the title, so it allows more than a heading would.
const CARD_TITLE_MAX = 2000;

function patch(table, id, body, fields) {
  const sets = [];
  const vals = [];
  for (const [key, conv] of Object.entries(fields)) {
    if (key in body) { sets.push(`${key} = ?`); vals.push(conv(body[key])); }
  }
  if (!sets.length) return;
  db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
}

// Every getter checks the current user's access to the row's board (see access.js):
// reads need viewer, writes need editor, unless a level is given.
const guard = (row, what, level) => { if (!row) notFound(what); assertBoard(row.board_id, level); return row; };
const getBoard = (id, level) => { const b = db.prepare('SELECT * FROM boards WHERE id = ?').get(id); if (!b) notFound('Board'); assertBoard(b.id, level); return b; };
const getList = (id, level) => guard(db.prepare('SELECT * FROM lists WHERE id = ?').get(id), 'List', level);
const getCard = (id, level) =>
  guard(db.prepare('SELECT c.*, l.board_id FROM cards c JOIN lists l ON l.id = c.list_id WHERE c.id = ?').get(id), 'Card', level);
const getChecklist = (id, level) =>
  guard(db.prepare(`SELECT cl.*, l.board_id FROM checklists cl JOIN cards c ON c.id = cl.card_id
              JOIN lists l ON l.id = c.list_id WHERE cl.id = ?`).get(id), 'Checklist', level);
const getItem = (id, level) =>
  guard(db.prepare(`SELECT i.*, cl.card_id, l.board_id FROM checklist_items i JOIN checklists cl ON cl.id = i.checklist_id
              JOIN cards c ON c.id = cl.card_id JOIN lists l ON l.id = c.list_id WHERE i.id = ?`).get(id), 'Item', level);
const getLabel = (id, level) => guard(db.prepare('SELECT * FROM labels WHERE id = ?').get(id), 'Label', level);
const getAttachment = (id, level) =>
  guard(db.prepare(`SELECT a.*, l.board_id FROM attachments a JOIN cards c ON c.id = a.card_id
              JOIN lists l ON l.id = c.list_id WHERE a.id = ?`).get(id), 'Attachment', level);
const touchCard = (id) => db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(now(), id);
const nextPos = (table, col, parent) =>
  (db.prepare(`SELECT MAX(position) AS m FROM ${table} WHERE ${col} = ?`).get(parent).m ?? -1) + 1;

/* ---------- Boards ---------- */

api.get('/boards', (req, res) => {
  const boards = db.prepare(`
    SELECT b.*, (SELECT display_name FROM users WHERE id = b.owner_id) AS owner_name,
      (SELECT workspace_id FROM workspace_boards WHERE user_id = ? AND board_id = b.id) AS workspace_id,
      (SELECT COUNT(*) FROM cards c JOIN lists l ON l.id = c.list_id
        WHERE l.board_id = b.id AND c.archived = 0 AND l.archived = 0) AS card_count,
      (SELECT COUNT(*) FROM cards c JOIN lists l ON l.id = c.list_id
        WHERE l.board_id = b.id AND c.archived = 0 AND l.archived = 0 AND c.completed = 1) AS done_count
    FROM boards b WHERE ${VISIBLE_BOARDS_SQL} ORDER BY b.position, b.created_at`).all(req.user.id, ...visibleParams(req.user))
    .map((b) => { const my_role = boardRole(b.id, req.user); return { ...b, my_role, ...(RANK[my_role] >= RANK.admin ? {} : { public_token: null, inbound_token: null }) }; });
  res.json(boards);
});

// Command palette search: boards by name, and cards by full-text match on title, description and
// comments (prefix matching, so "rac" finds "raccoon"). Only boards you can see.
const ftsQuery = (q) => (q.match(/[\p{L}\p{N}_]+/gu) || []).slice(0, 8).map((t) => `"${t}"*`).join(' ');
api.get('/search', (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const boards = db.prepare(`SELECT b.id, b.name FROM boards b WHERE b.archived = 0 AND ${VISIBLE_BOARDS_SQL}
    AND b.name LIKE ? ESCAPE '\\' ORDER BY b.name COLLATE NOCASE LIMIT 8`).all(...visibleParams(req.user), like);
  const match = ftsQuery(q);
  const cards = match ? db.prepare(`SELECT c.id, c.title, l.name AS list_name, b.id AS board_id, b.name AS board_name,
      snippet(cards_fts, -1, '[', ']', '…', 8) AS snippet
    FROM cards_fts f JOIN cards c ON c.id = f.card_id JOIN lists l ON l.id = c.list_id JOIN boards b ON b.id = l.board_id
    WHERE cards_fts MATCH ? AND c.archived = 0 AND l.archived = 0 AND b.archived = 0 AND c.is_template = 0 AND ${VISIBLE_BOARDS_SQL}
    ORDER BY bm25(cards_fts, 0, 10, 2, 1) LIMIT 15`).all(match, ...visibleParams(req.user)) : [];
  res.json({ boards, cards });
});

api.post('/boards', (req, res) => {
  assertNotGuest(req.user);
  // From a built-in template, or a copy of a board you can open.
  if (req.body.template || req.body.from_board) {
    if (req.body.from_board) assertBoard(String(req.body.from_board), 'viewer');
    const id = createBoardFrom({
      user: req.user, who: req.who, name: str(req.body.name, 120), color: colorOr(req.body.color, null),
      templateId: req.body.template ? String(req.body.template) : null, fromBoardId: req.body.from_board ? String(req.body.from_board) : null,
    });
    return res.status(201).json({ ...getBoard(id), my_role: 'owner' });
  }
  const name = str(req.body.name, 120) || 'Untitled board';
  const id = uuid();
  db.transaction(() => {
    db.prepare('INSERT INTO boards (id, name, color, position, created_at, owner_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, name, colorOr(req.body.color, null), nextPosAll('boards'), now(), req.user.id);
    const ins = db.prepare('INSERT INTO labels (id, board_id, name, color) VALUES (?, ?, ?, ?)');
    for (const l of DEFAULT_LABELS) ins.run(uuid(), id, l.name, l.color);
    logActivity(id, null, req.who, `created board "${name}"`);
  })();
  res.status(201).json({ ...getBoard(id), my_role: 'owner' });
});
function nextPosAll(table) {
  return (db.prepare(`SELECT MAX(position) AS m FROM ${table}`).get().m ?? -1) + 1;
}

api.get('/boards/:id', (req, res) => {
  const board = getBoard(req.params.id);
  const lists = db.prepare('SELECT * FROM lists WHERE board_id = ? AND archived = 0 ORDER BY position').all(board.id);
  const cards = db.prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM comments WHERE card_id = c.id) AS comment_count,
      (SELECT COUNT(*) FROM attachments WHERE card_id = c.id) AS attachment_count,
      (SELECT COUNT(*) FROM checklist_items i JOIN checklists cl ON cl.id = i.checklist_id WHERE cl.card_id = c.id) AS check_total,
      (SELECT COUNT(*) FROM checklist_items i JOIN checklists cl ON cl.id = i.checklist_id WHERE cl.card_id = c.id AND i.done = 1) AS check_done,
      (SELECT json_group_array(label_id) FROM card_labels WHERE card_id = c.id) AS label_ids,
      (SELECT json_group_array(user_id) FROM card_members WHERE card_id = c.id) AS member_ids,
      (SELECT json_group_array(blocked_by_id) FROM card_dependencies WHERE card_id = c.id) AS blocked_by,
      (SELECT COUNT(*) FROM cards s WHERE s.parent_id = c.id AND s.archived = 0) AS sub_total,
      (SELECT COUNT(*) FROM cards s WHERE s.parent_id = c.id AND s.archived = 0 AND s.completed = 1) AS sub_done,
      (SELECT COALESCE(SUM(minutes), 0) FROM time_entries WHERE card_id = c.id AND ended_at IS NOT NULL) AS time_minutes,
      (SELECT user_id FROM time_entries WHERE card_id = c.id AND ended_at IS NULL LIMIT 1) AS timer_user_id,
      (SELECT MIN(d) FROM (
        SELECT i.due_date AS d FROM checklist_items i JOIN checklists cl ON cl.id = i.checklist_id
          WHERE cl.card_id = c.id AND i.done = 0 AND i.due_date IS NOT NULL
        UNION ALL
        SELECT cl.due_date FROM checklists cl WHERE cl.card_id = c.id AND cl.due_date IS NOT NULL
          AND EXISTS (SELECT 1 FROM checklist_items i WHERE i.checklist_id = cl.id AND i.done = 0))) AS next_sub_due,
      (SELECT json_group_array(id) FROM (SELECT id FROM attachments WHERE card_id = c.id
        AND mime IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp') ORDER BY created_at)) AS image_ids
    FROM cards c JOIN lists l ON l.id = c.list_id
    WHERE l.board_id = ? AND l.archived = 0 AND c.archived = 0
    ORDER BY c.position`).all(board.id)
    .map((c) => ({ ...c, label_ids: JSON.parse(c.label_ids), member_ids: JSON.parse(c.member_ids), blocked_by: JSON.parse(c.blocked_by), image_ids: JSON.parse(c.image_ids) }));
  const labels = db.prepare('SELECT * FROM labels WHERE board_id = ? ORDER BY rowid').all(board.id);
  const people = boardUsers(board.id).map((u) => publicUser(u, req.user));
  const fields = boardFields(board.id);
  const values = {};
  for (const v of db.prepare(`SELECT v.card_id, v.field_id, v.value FROM card_field_values v
      JOIN board_fields f ON f.id = v.field_id WHERE f.board_id = ?`).all(board.id)) {
    (values[v.card_id] ||= {})[v.field_id] = v.value;
  }
  for (const c of cards) c.field_values = values[c.id] || {};
  cards.push(...mirroredCards(board.id, req.user));
  cards.sort((a, b) => a.position - b.position);
  const sprints = db.prepare('SELECT * FROM sprints WHERE board_id = ? ORDER BY COALESCE(start_date, created_at)').all(board.id);
  const my_role = boardRole(board.id, req.user);
  const safeBoard = RANK[my_role] >= RANK.admin ? board : { ...board, public_token: null, inbound_token: null };
  res.json({ board: { ...safeBoard, my_role }, lists, cards, labels, people, fields, sprints });
});

/* ---------- Dates (calendar) ---------- */

// Everything with a date on the boards you can see (or one board). Query: board, from, to (YYYY-MM-DD).
api.get('/dates', (req, res) => {
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : undefined);
  const board = req.query.board ? String(req.query.board) : null;
  if (board) assertBoard(board, 'viewer');
  res.json(datedEvents({ user: req.user, boardIds: board ? [board] : undefined, from: day(req.query.from), to: day(req.query.to) }));
});

// One card's dates (card, sublists, items) as an .ics file for Apple/Outlook/Google.
api.get('/cards/:id/ics', (req, res) => {
  const card = getCard(req.params.id);
  const events = datedEvents({ cardId: card.id }).map(toEvent);
  res.type('text/calendar; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(card.title.slice(0, 60) || 'card')}.ics`);
  res.send(buildIcs(events, card.title));
});

api.get('/boards/:id/archived', (req, res) => {
  const board = getBoard(req.params.id);
  const lists = db.prepare('SELECT * FROM lists WHERE board_id = ? AND archived = 1 ORDER BY name').all(board.id);
  const cards = db.prepare(`SELECT c.*, l.name AS list_name FROM cards c JOIN lists l ON l.id = c.list_id
    WHERE l.board_id = ? AND c.archived = 1 ORDER BY c.updated_at DESC`).all(board.id);
  res.json({ lists, cards });
});

// Board activity feed / audit log: who changed what, when. Paged with ?before=<next>.
api.get('/boards/:id/activity', (req, res) => {
  const board = getBoard(req.params.id, 'viewer');
  res.json(boardActivity(board.id, { before: req.query.before, userId: req.query.user, cardsOnly: req.query.cards === '1', limit: req.query.limit }));
});

api.patch('/boards/:id', (req, res) => {
  const board = getBoard(req.params.id, 'owner');
  const b = req.body;
  db.transaction(() => {
    patch('boards', board.id, b, { name: (v) => str(v, 120) || board.name, color: (v) => colorOr(v, null), archived: bool,
      layout: (v) => (v === 'simple' ? 'simple' : null),
      aging_days: (v) => Math.max(0, Math.min(365, Math.round(Number(v) || 0))) });
    if ('background' in b) setBackground(board, cleanBackground(b.background));
    if ('completed' in b) {
      db.prepare('UPDATE boards SET completed_at = ? WHERE id = ?').run(b.completed ? now() : null, board.id);
      logActivity(board.id, null, req.who, b.completed ? 'completed the board' : 'reopened the board');
    }
    if ('name' in b && str(b.name) && str(b.name) !== board.name) {
      logActivity(board.id, null, req.who, `renamed board to "${str(b.name, 120)}"`);
    }
  })();
  res.json({ ...getBoard(board.id), my_role: boardRole(board.id, req.user) });
});

api.delete('/boards/:id', (req, res) => {
  const board = getBoard(req.params.id, 'owner');
  const files = db.prepare(`SELECT a.stored_name FROM attachments a JOIN cards c ON c.id = a.card_id
    JOIN lists l ON l.id = c.list_id WHERE l.board_id = ?`).all(board.id);
  db.prepare('DELETE FROM boards WHERE id = ?').run(board.id);
  files.forEach((f) => removeUpload(f.stored_name));
  removeBackground(board.background);
  res.status(204).end();
});

/* ---------- Board backgrounds ---------- */

// Backgrounds are 'preset:<name>', 'color:<css color>', 'url:<https image URL>' or
// 'image:<file>:<mime>' (uploaded, set via the upload route only).
export const BACKGROUND_PRESETS = ['ocean', 'sunset', 'forest', 'grape', 'peach', 'midnight', 'aurora', 'slate'];

function cleanBackground(v) {
  const s = str(v, 2100);
  if (!s) return null;
  if (s.startsWith('preset:') && BACKGROUND_PRESETS.includes(s.slice(7))) return s;
  if (s.startsWith('color:') && colorOr(s.slice(6), null)) return s;
  if (s.startsWith('url:')) {
    // The URL ends up inside CSS url("..."), so refuse anything that could break out of it.
    const raw = s.slice(4);
    let u;
    try { u = new URL(raw); } catch { u = null; }
    if (u && u.protocol === 'https:' && !u.username && !u.password && u.href.length <= 2048 && !/["'()\\\s<>]/.test(u.href)) return `url:${u.href}`;
    throw new HttpError(400, 'Background images must be an https:// link');
  }
  throw new HttpError(400, 'Backgrounds are a preset, a color, an https image link or an uploaded image');
}

function removeBackground(bg) {
  if (bg?.startsWith('image:')) fs.rm(path.join(BACKGROUND_DIR, path.basename(bg.split(':')[1])), { force: true }, () => {});
}

function setBackground(board, bg) {
  db.prepare('UPDATE boards SET background = ? WHERE id = ?').run(bg, board.id);
  if (board.background !== bg) removeBackground(board.background);
}

// Trust the file's bytes, not the browser's claimed type. Only raster formats browsers show
// safely in an <img>/CSS background; SVG (which can carry script) is never accepted.
export function sniffImage(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

const backgroundUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Number(process.env.MAX_BACKGROUND_MB || 5) * 1024 * 1024, files: 1 },
});

// Re-encode to WebP: drops EXIF/GPS and anything else hidden in the file, applies the photo's
// rotation, and caps the size. sharp's default pixel limit guards against decompression bombs.
async function reencodeBackground(buf) {
  try {
    return await sharp(buf, { animated: true }).rotate()
      .resize({ width: 3840, height: 2160, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 85 }).toBuffer();
  } catch {
    throw new HttpError(415, 'That image could not be read');
  }
}

api.post('/boards/:id/background', backgroundUpload.single('file'), async (req, res) => {
  const board = getBoard(req.params.id, 'owner');
  if (!req.file) throw new HttpError(400, 'No file uploaded');
  if (!sniffImage(req.file.buffer)) throw new HttpError(415, 'Choose a PNG, JPEG, WebP or GIF image');
  const out = await reencodeBackground(req.file.buffer);
  const file = uuid();
  fs.writeFileSync(path.join(BACKGROUND_DIR, file), out);
  setBackground(board, `image:${file}:image/webp`);
  logActivity(board.id, null, req.who, 'changed the board background');
  res.status(201).json({ ...getBoard(board.id), my_role: boardRole(board.id, req.user) });
});

api.get('/boards/:id/background', (req, res) => {
  const board = getBoard(req.params.id, 'viewer');
  if (!board.background?.startsWith('image:')) throw new HttpError(404, 'No background image');
  const [, file, mime] = board.background.split(':');
  res.type(mime);
  res.set('Content-Security-Policy', "sandbox; default-src 'none'");
  res.set('Cache-Control', 'private, max-age=86400');
  res.sendFile(path.join(BACKGROUND_DIR, path.basename(file)));
});

/* ---------- Lists ---------- */

api.post('/boards/:id/lists', (req, res) => {
  const board = getBoard(req.params.id);
  const id = uuid();
  const name = str(req.body.name, 120) || 'New list';
  db.prepare('INSERT INTO lists (id, board_id, name, position, due_date) VALUES (?, ?, ?, ?, ?)')
    .run(id, board.id, name, nextPos('lists', 'board_id', board.id), dateOrNull(req.body.due_date));
  logActivity(board.id, null, req.who, `added list "${name}"`);
  res.status(201).json(getList(id));
});

api.put('/boards/:id/lists/order', (req, res) => {
  const board = getBoard(req.params.id);
  const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
  const upd = db.prepare('UPDATE lists SET position = ? WHERE id = ? AND board_id = ?');
  db.transaction(() => ids.forEach((id, i) => upd.run(i, id, board.id)))();
  res.json({ ok: true });
});

api.patch('/lists/:id', (req, res) => {
  const list = getList(req.params.id);
  patch('lists', list.id, req.body, {
    name: (v) => str(v, 120) || list.name, due_date: dateOrNull, collapsed: bool, archived: bool,
    wip_limit: (v) => (Number.isInteger(v) && v > 0 ? Math.min(v, 999) : null),
  });
  if ('archived' in req.body) {
    logActivity(list.board_id, null, req.who, `${req.body.archived ? 'archived' : 'restored'} list "${list.name}"`);
  }
  res.json(getList(list.id));
});

// Archive every card in a list (the list itself stays).
api.post('/lists/:id/archive-cards', (req, res) => {
  const list = getList(req.params.id);
  const r = db.prepare('UPDATE cards SET archived = 1, updated_at = ? WHERE list_id = ? AND archived = 0').run(now(), list.id);
  if (r.changes) logActivity(list.board_id, null, req.who, `archived ${r.changes} card${r.changes === 1 ? '' : 's'} in "${list.name}"`);
  res.json({ archived: r.changes });
});

api.delete('/lists/:id', (req, res) => {
  const list = getList(req.params.id);
  const files = db.prepare('SELECT a.stored_name FROM attachments a JOIN cards c ON c.id = a.card_id WHERE c.list_id = ?').all(list.id);
  db.prepare('DELETE FROM lists WHERE id = ?').run(list.id);
  files.forEach((f) => removeUpload(f.stored_name));
  res.status(204).end();
});

/* ---------- Cards ---------- */

api.post('/lists/:id/cards', (req, res) => {
  const list = getList(req.params.id);
  const id = uuid();
  const title = str(req.body.title, CARD_TITLE_MAX) || 'New card';
  const description = typeof req.body.description === 'string' ? req.body.description.slice(0, 100000) : '';
  const t = now();
  db.transaction(() => {
    db.prepare(`INSERT INTO cards (id, list_id, title, description, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, list.id, title, description, nextPos('cards', 'list_id', list.id), t, t);
    logActivity(list.board_id, id, req.who, `added this card to ${list.name}`);
  })();
  runAutomations('card_added', { cardId: id, listId: list.id, who: req.who });
  res.status(201).json(getCard(id));
});

api.get('/cards/:id', (req, res) => {
  const card = getCard(req.params.id);
  const list = getList(card.list_id);
  const label_ids = db.prepare('SELECT label_id FROM card_labels WHERE card_id = ?').pluck().all(card.id);
  const member_ids = db.prepare('SELECT user_id FROM card_members WHERE card_id = ?').pluck().all(card.id);
  const checklists = db.prepare('SELECT * FROM checklists WHERE card_id = ? ORDER BY position').all(card.id);
  const items = db.prepare('SELECT * FROM checklist_items WHERE checklist_id = ? ORDER BY position');
  checklists.forEach((cl) => { cl.items = items.all(cl.id); });
  const attachments = db.prepare('SELECT * FROM attachments WHERE card_id = ? ORDER BY created_at DESC').all(card.id);
  const comments = db.prepare('SELECT * FROM comments WHERE card_id = ? ORDER BY created_at DESC').all(card.id);
  const activity = db.prepare('SELECT * FROM activity WHERE card_id = ? ORDER BY created_at DESC LIMIT 200').all(card.id);
  const depCards = (sql) => db.prepare(`SELECT c.id, c.title, c.completed FROM card_dependencies d JOIN cards c ON c.id = ${sql}`).all(card.id);
  const blocked_by = depCards('d.blocked_by_id WHERE d.card_id = ?');
  const blocking = depCards('d.card_id WHERE d.blocked_by_id = ?');
  const field_values = Object.fromEntries(db.prepare('SELECT field_id, value FROM card_field_values WHERE card_id = ?').all(card.id).map((v) => [v.field_id, v.value]));
  const parent = card.parent_id ? db.prepare('SELECT id, title, completed FROM cards WHERE id = ?').get(card.parent_id) || null : null;
  const children = db.prepare(`SELECT c.id, c.title, c.completed, c.priority, c.due_date, l.name AS list_name FROM cards c JOIN lists l ON l.id = c.list_id
    WHERE c.parent_id = ? AND c.archived = 0 ORDER BY c.created_at`).all(card.id);
  const time_entries = db.prepare(`SELECT t.*, u.display_name AS user_name FROM time_entries t LEFT JOIN users u ON u.id = t.user_id
    WHERE t.card_id = ? ORDER BY t.started_at DESC LIMIT 100`).all(card.id);
  res.json({ card: { ...card, list_name: list.name, label_ids, member_ids, field_values, blocked_by, blocking, parent, children, my_role: boardRole(card.board_id, req.user) }, checklists, attachments, comments, activity, time_entries, fields: boardFields(card.board_id), mirrors: cardMirrors(card.id, req.user) });
});

api.patch('/cards/:id', (req, res) => {
  const card = getCard(req.params.id);
  const b = req.body;
  db.transaction(() => {
    patch('cards', card.id, b, {
      title: (v) => str(v, CARD_TITLE_MAX) || card.title,
      description: (v) => (typeof v === 'string' ? v.slice(0, 100000) : ''),
      start_date: dateOrNull, due_date: dateOrNull, completed: bool, archived: bool, is_template: bool,
      cover: (v) => cleanCover(v, card.id),
      recurrence: (v) => (RECURRENCES.includes(v) ? v : null),
      priority: cleanPriority, estimate: cleanEstimate,
      parent_id: (v) => cleanParent(v, card),
      sprint_id: (v) => cleanSprint(v, card.board_id),
    });
    if ('completed' in b && bool(b.completed) !== card.completed) {
      db.prepare('UPDATE cards SET completed_at = ? WHERE id = ?').run(b.completed ? now() : null, card.id);
    }
    touchCard(card.id);
    const log = (t, change) => logActivity(card.board_id, card.id, req.who, t, change);
    if ('completed' in b && bool(b.completed) !== card.completed) log(b.completed ? 'marked this card complete' : 'marked this card incomplete');
    if ('is_template' in b && bool(b.is_template) !== card.is_template) log(b.is_template ? 'made this card a template' : 'turned this template back into a card');
    if ('archived' in b && bool(b.archived) !== card.archived) log(b.archived ? 'archived this card' : 'restored this card');
    // Restoring a card whose list is archived would leave it invisible, so bring the list back too.
    if ('archived' in b && !b.archived) {
      const list = db.prepare('SELECT * FROM lists WHERE id = ?').get(card.list_id);
      if (list.archived) {
        db.prepare('UPDATE lists SET archived = 0 WHERE id = ?').run(list.id);
        log(`restored list "${list.name}" with this card`);
      }
    }
    if ('title' in b && str(b.title) && str(b.title, CARD_TITLE_MAX) !== card.title) log(`renamed this card to "${str(b.title, 300)}"`, { field: 'title', from: card.title, to: str(b.title, CARD_TITLE_MAX) });
    if ('description' in b && b.description !== card.description) forgetDoc(`card:${card.id}`);
    if ('description' in b && b.description !== card.description) log('updated the description', { field: 'description', from: card.description, to: typeof b.description === 'string' ? b.description.slice(0, 100000) : '' });
    if ('due_date' in b && dateOrNull(b.due_date) !== card.due_date) log(b.due_date ? `set the due date to ${b.due_date}` : 'removed the due date', { field: 'due_date', from: card.due_date, to: dateOrNull(b.due_date) });
    if ('start_date' in b && dateOrNull(b.start_date) !== card.start_date) log(b.start_date ? `set the start date to ${b.start_date}` : 'removed the start date', { field: 'start_date', from: card.start_date, to: dateOrNull(b.start_date) });
    if ('priority' in b && cleanPriority(b.priority) !== card.priority) log(`set the priority to ${PRIORITY_NAMES[cleanPriority(b.priority)]}`, { field: 'priority', from: PRIORITY_NAMES[card.priority || 0], to: PRIORITY_NAMES[cleanPriority(b.priority)] });
    if ('parent_id' in b && (b.parent_id || null) !== card.parent_id) log(b.parent_id ? 'made this a sub-card' : 'made this a top-level card');
    if ('recurrence' in b && (b.recurrence || null) !== card.recurrence) log(b.recurrence ? `set this card to repeat ${b.recurrence}` : 'stopped this card repeating');
  })();
  let next = null;
  if ('completed' in b && b.completed && !card.completed) next = repeatCard(getCard(card.id), req.who);
  if ('completed' in b && b.completed && !card.completed) runAutomations('card_completed', { cardId: card.id, who: req.who });
  res.json({ ...getCard(card.id), next_card_id: next });
});

export const PRIORITY_NAMES = ['none', 'low', 'medium', 'high', 'urgent'];
export const cleanPriority = (v) => { const n = Math.round(Number(v)); return n >= 0 && n <= 4 ? n : 0; };
const cleanEstimate = (v) => { if (v === null || v === '' || v === undefined) return null; const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 10000 ? Math.round(n * 100) / 100 : null; };
// A parent must be on the same board and can't be the card itself or one of its descendants.
function cleanParent(v, card) {
  if (!v) return null;
  const p = db.prepare('SELECT c.id, c.parent_id, l.board_id FROM cards c JOIN lists l ON l.id = c.list_id WHERE c.id = ?').get(String(v));
  if (!p || p.board_id !== card.board_id) throw new HttpError(400, 'A parent card must be on the same board');
  for (let cur = p, depth = 0; cur; depth++) {
    if (cur.id === card.id || depth > 50) throw new HttpError(400, 'That would put the card inside itself');
    cur = cur.parent_id && db.prepare('SELECT id, parent_id FROM cards WHERE id = ?').get(cur.parent_id);
  }
  return p.id;
}
function cleanSprint(v, boardId) {
  if (!v) return null;
  if (!db.prepare('SELECT 1 FROM sprints WHERE id = ? AND board_id = ?').get(String(v), boardId)) throw new HttpError(400, 'That sprint is not on this board');
  return String(v);
}

// Covers are 'color:<css color>' or 'image:<attachment id on this card>'.
function cleanCover(v, cardId) {
  const s = str(v, 80);
  if (!s) return null;
  if (s.startsWith('color:')) return colorOr(s.slice(6), null) ? s : null;
  if (s.startsWith('image:') && db.prepare("SELECT 1 FROM attachments WHERE id = ? AND card_id = ? AND mime LIKE 'image/%'").get(s.slice(6), cardId)) return s;
  throw new HttpError(400, 'Covers are a color or an image attached to this card');
}

// Move a card to (list_id, index). All positions in the target list are rewritten in one transaction.
api.post('/cards/:id/move', (req, res) => {
  const card = getCard(req.params.id);
  const target = getList(req.body.list_id || card.list_id);
  if (target.board_id !== card.board_id) throw new HttpError(400, 'Cannot move a card to another board');
  db.transaction(() => {
    const ids = db.prepare('SELECT id FROM cards WHERE list_id = ? AND id != ? AND archived = 0 ORDER BY position')
      .pluck().all(target.id, card.id);
    const index = Math.max(0, Math.min(ids.length, Number.isInteger(req.body.index) ? req.body.index : ids.length));
    ids.splice(index, 0, card.id);
    const upd = db.prepare('UPDATE cards SET list_id = ?, position = ? WHERE id = ?');
    ids.forEach((id, i) => upd.run(target.id, i, id));
    if (target.id !== card.list_id) {
      const from = getList(card.list_id);
      touchCard(card.id);
      logActivity(card.board_id, card.id, req.who, `moved this card from ${from.name} to ${target.name}`, { field: 'list', from: from.name, to: target.name });
    }
  })();
  if (target.id !== card.list_id) runAutomations('card_moved', { cardId: card.id, listId: target.id, who: req.who });
  res.json(getCard(card.id));
});

api.delete('/cards/:id', (req, res) => {
  const card = getCard(req.params.id);
  const files = db.prepare('SELECT stored_name FROM attachments WHERE card_id = ?').all(card.id);
  db.transaction(() => {
    // Logged first so the entry keeps the card's title; its card_id is cleared when the card goes.
    logActivity(card.board_id, card.id, req.who, `deleted the card "${card.title.slice(0, 300)}"`);
    db.prepare('DELETE FROM cards WHERE id = ?').run(card.id);
  })();
  files.forEach((f) => removeUpload(f.stored_name));
  res.status(204).end();
});

/* ---------- Labels ---------- */

api.post('/boards/:id/labels', (req, res) => {
  const board = getBoard(req.params.id);
  const id = uuid();
  db.prepare('INSERT INTO labels (id, board_id, name, color) VALUES (?, ?, ?, ?)')
    .run(id, board.id, str(req.body.name, 60), colorOr(req.body.color, '#64748b'));
  res.status(201).json(db.prepare('SELECT * FROM labels WHERE id = ?').get(id));
});

api.patch('/labels/:id', (req, res) => {
  const label = getLabel(req.params.id);
  patch('labels', label.id, req.body, { name: (v) => str(v, 60), color: (v) => colorOr(v, label.color) });
  res.json(db.prepare('SELECT * FROM labels WHERE id = ?').get(label.id));
});

api.delete('/labels/:id', (req, res) => {
  getLabel(req.params.id);
  db.prepare('DELETE FROM labels WHERE id = ?').run(req.params.id);
  res.status(204).end();
});

api.put('/cards/:id/labels/:labelId', (req, res) => {
  const card = getCard(req.params.id);
  const label = db.prepare('SELECT * FROM labels WHERE id = ? AND board_id = ?').get(req.params.labelId, card.board_id) || notFound('Label');
  const r = db.prepare('INSERT OR IGNORE INTO card_labels (card_id, label_id) VALUES (?, ?)').run(card.id, label.id);
  if (r.changes) logActivity(card.board_id, card.id, req.who, `added label "${label.name || label.color}"`);
  res.json({ ok: true });
});

api.delete('/cards/:id/labels/:labelId', (req, res) => {
  const card = getCard(req.params.id);
  const label = db.prepare('SELECT * FROM labels WHERE id = ?').get(req.params.labelId);
  const r = db.prepare('DELETE FROM card_labels WHERE card_id = ? AND label_id = ?').run(card.id, req.params.labelId);
  if (r.changes && label) logActivity(card.board_id, card.id, req.who, `removed label "${label.name || label.color}"`);
  res.status(204).end();
});

/* ---------- Card members ---------- */

api.put('/cards/:id/members/:userId', (req, res) => {
  const card = getCard(req.params.id);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.userId) || notFound('User');
  if (!boardRole(card.board_id, user)) throw new HttpError(400, `${user.display_name} can't open this board. Share it with them first.`);
  const r = db.prepare('INSERT OR IGNORE INTO card_members (card_id, user_id) VALUES (?, ?)').run(card.id, user.id);
  if (r.changes) logActivity(card.board_id, card.id, req.who, user.id === req.user.id ? 'joined this card' : `added ${user.display_name} to this card`);
  if (r.changes && user.id !== req.user.id) {
    notify({ userId: user.id, kind: 'assigned', boardId: card.board_id, cardId: card.id, actor: req.who.name, text: `${req.who.name} added you to "${card.title}"` });
  }
  res.json({ ok: true });
});

api.delete('/cards/:id/members/:userId', (req, res) => {
  const card = getCard(req.params.id);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.userId);
  const r = db.prepare('DELETE FROM card_members WHERE card_id = ? AND user_id = ?').run(card.id, req.params.userId);
  if (r.changes && user) logActivity(card.board_id, card.id, req.who, user.id === req.user.id ? 'left this card' : `removed ${user.display_name} from this card`);
  res.status(204).end();
});

/* ---------- Checklists (sublists) ---------- */

api.post('/cards/:id/checklists', (req, res) => {
  const card = getCard(req.params.id);
  const id = uuid();
  const title = str(req.body.title, 200) || 'Checklist';
  db.prepare('INSERT INTO checklists (id, card_id, title, position, due_date) VALUES (?, ?, ?, ?, ?)')
    .run(id, card.id, title, nextPos('checklists', 'card_id', card.id), dateOrNull(req.body.due_date));
  logActivity(card.board_id, card.id, req.who, `added checklist "${title}"`);
  res.status(201).json({ ...db.prepare('SELECT * FROM checklists WHERE id = ?').get(id), items: [] });
});

api.patch('/checklists/:id', (req, res) => {
  const cl = getChecklist(req.params.id);
  patch('checklists', cl.id, req.body, { title: (v) => str(v, 200) || cl.title, due_date: dateOrNull });
  if ('due_date' in req.body && dateOrNull(req.body.due_date) !== cl.due_date) {
    logActivity(cl.board_id, cl.card_id, req.who, req.body.due_date ? `set "${cl.title}" due ${req.body.due_date}` : `removed the due date from "${cl.title}"`);
  }
  res.json(db.prepare('SELECT * FROM checklists WHERE id = ?').get(cl.id));
});

api.delete('/checklists/:id', (req, res) => {
  const cl = getChecklist(req.params.id);
  db.prepare('DELETE FROM checklists WHERE id = ?').run(cl.id);
  logActivity(cl.board_id, cl.card_id, req.who, `removed checklist "${cl.title}"`);
  res.status(204).end();
});

api.post('/checklists/:id/items', (req, res) => {
  const cl = getChecklist(req.params.id);
  const id = uuid();
  db.prepare('INSERT INTO checklist_items (id, checklist_id, text, due_date, position) VALUES (?, ?, ?, ?, ?)')
    .run(id, cl.id, str(req.body.text, 500) || 'Item', dateOrNull(req.body.due_date), nextPos('checklist_items', 'checklist_id', cl.id));
  res.status(201).json(db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(id));
});

api.patch('/items/:id', (req, res) => {
  const item = getItem(req.params.id);
  patch('checklist_items', item.id, req.body, { text: (v) => str(v, 500) || item.text, done: bool, due_date: dateOrNull });
  if ('done' in req.body && bool(req.body.done) !== item.done) {
    logActivity(item.board_id, item.card_id, req.who, `${req.body.done ? 'completed' : 'unchecked'} "${item.text}"`);
    const open = db.prepare(`SELECT COUNT(*) AS n FROM checklist_items i JOIN checklists cl ON cl.id = i.checklist_id
      WHERE cl.card_id = ? AND i.done = 0`).get(item.card_id).n;
    if (req.body.done && open === 0) runAutomations('checklist_completed', { cardId: item.card_id, who: req.who });
  }
  res.json(db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(item.id));
});

api.delete('/items/:id', (req, res) => {
  getItem(req.params.id);
  db.prepare('DELETE FROM checklist_items WHERE id = ?').run(req.params.id);
  res.status(204).end();
});

/* ---------- Attachments ---------- */

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, _file, cb) => cb(null, uuid()),
  }),
  limits: { fileSize: Number(process.env.MAX_UPLOAD_MB || 25) * 1024 * 1024 },
});

function removeUpload(stored) {
  fs.rm(path.join(UPLOAD_DIR, path.basename(stored)), { force: true }, () => {});
}

api.post('/cards/:id/attachments', upload.single('file'), (req, res) => {
  if (!req.file) throw new HttpError(400, 'No file uploaded');
  let card;
  try { card = getCard(req.params.id); } catch (e) { removeUpload(req.file.filename); throw e; }
  // multer decodes the multipart filename as latin1; restore UTF-8.
  const filename = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  const id = uuid();
  db.prepare('INSERT INTO attachments (id, card_id, filename, stored_name, mime, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, card.id, filename, req.file.filename, req.file.mimetype, req.file.size, now());
  logActivity(card.board_id, card.id, req.who, `attached ${filename}`);
  res.status(201).json(db.prepare('SELECT * FROM attachments WHERE id = ?').get(id));
});

api.get('/attachments/:id', (req, res) => {
  const a = getAttachment(req.params.id);
  // Only show images, PDFs, video and audio inline. Anything else (HTML, SVG…) could run script on
  // our origin, so it is always downloaded; the sandbox CSP is a second guard.
  const safeInline = /^(image\/(png|jpeg|gif|webp|avif|bmp)|application\/pdf|video\/(mp4|webm)|audio\/(mpeg|ogg|wav|webm))$/.test(a.mime || '');
  res.type(safeInline ? a.mime : 'application/octet-stream');
  // (Chrome's PDF viewer refuses to run in a sandbox, so PDFs keep the normal policy.)
  if (a.mime !== 'application/pdf') res.set('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'");
  const disposition = req.query.inline && safeInline ? 'inline' : 'attachment';
  res.set('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
  res.sendFile(path.join(UPLOAD_DIR, a.stored_name));
});

api.delete('/attachments/:id', (req, res) => {
  const a = getAttachment(req.params.id);
  db.prepare('DELETE FROM attachments WHERE id = ?').run(a.id);
  db.prepare('UPDATE cards SET cover = NULL WHERE id = ? AND cover = ?').run(a.card_id, `image:${a.id}`);
  removeUpload(a.stored_name);
  logActivity(a.board_id, a.card_id, req.who, `removed attachment ${a.filename}`);
  res.status(204).end();
});

/* ---------- Custom fields ---------- */

// Per-board fields. Values are stored as text: numbers as digits, dates as YYYY-MM-DD, checkboxes
// as "1", selects as the chosen option. Editors manage fields; an empty value clears it.
const FIELD_TYPES = ['text', 'number', 'date', 'select', 'checkbox'];
const boardFields = (boardId) => db.prepare('SELECT * FROM board_fields WHERE board_id = ? ORDER BY position, rowid').all(boardId)
  .map((f) => ({ ...f, options: JSON.parse(f.options), show_on_card: !!f.show_on_card }));
const getField = (id, level) => guard(db.prepare('SELECT * FROM board_fields WHERE id = ?').get(id), 'Field', level);
const cleanOptions = (v) => (Array.isArray(v) ? [...new Set(v.map((o) => str(o, 60)).filter(Boolean))].slice(0, 50) : []);

function cleanFieldValue(field, v) {
  if (v === null || v === undefined || v === '' || v === false) return null;
  switch (field.type) {
    case 'number': { const n = Number(v); if (!Number.isFinite(n)) throw new HttpError(400, `${field.name} must be a number`); return String(n); }
    case 'date': return dateOrNull(v);
    case 'checkbox': return v ? '1' : null;
    case 'select': {
      const o = str(String(v), 60);
      if (!JSON.parse(field.options).includes(o)) throw new HttpError(400, `"${o}" is not an option for ${field.name}`);
      return o;
    }
    default: return str(String(v), 1000) || null;
  }
}

api.post('/boards/:id/fields', (req, res) => {
  const board = getBoard(req.params.id, 'editor');
  const name = str(req.body.name, 60);
  if (!name) throw new HttpError(400, 'Field name is required');
  const type = FIELD_TYPES.includes(req.body.type) ? req.body.type : 'text';
  const position = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 FROM board_fields WHERE board_id = ?').pluck().get(board.id);
  const id = uuid();
  db.prepare('INSERT INTO board_fields (id, board_id, name, type, options, show_on_card, position) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, board.id, name, type, JSON.stringify(type === 'select' ? cleanOptions(req.body.options) : []), req.body.show_on_card === false ? 0 : 1, position);
  logActivity(board.id, null, req.who, `added the field "${name}"`);
  res.status(201).json(boardFields(board.id).find((f) => f.id === id));
});

api.patch('/fields/:id', (req, res) => {
  const field = getField(req.params.id, 'editor');
  patch('board_fields', field.id, req.body, {
    name: (v) => str(v, 60) || field.name,
    options: (v) => JSON.stringify(field.type === 'select' ? cleanOptions(v) : []),
    show_on_card: (v) => (v ? 1 : 0),
    position: (v) => (Number.isInteger(v) ? v : field.position),
  });
  res.json(boardFields(field.board_id).find((f) => f.id === field.id));
});

api.delete('/fields/:id', (req, res) => {
  const field = getField(req.params.id, 'editor');
  db.prepare('DELETE FROM board_fields WHERE id = ?').run(field.id);
  logActivity(field.board_id, null, req.who, `removed the field "${field.name}"`);
  res.status(204).end();
});

api.put('/cards/:id/fields/:fieldId', (req, res) => {
  const card = getCard(req.params.id);
  const field = getField(req.params.fieldId);
  if (field.board_id !== card.board_id) throw new HttpError(400, 'That field belongs to another board');
  const value = cleanFieldValue(field, req.body.value);
  if (value === null) db.prepare('DELETE FROM card_field_values WHERE card_id = ? AND field_id = ?').run(card.id, field.id);
  else db.prepare(`INSERT INTO card_field_values (card_id, field_id, value) VALUES (?, ?, ?)
      ON CONFLICT (card_id, field_id) DO UPDATE SET value = excluded.value`).run(card.id, field.id, value);
  touchCard(card.id);
  res.json({ field_id: field.id, value });
});

/* ---------- Repeating cards ---------- */

// Completing a repeating card makes the next one: a fresh copy in the same spot with its dates
// moved forward one period (copyCard already unticks checklists). The finished card stops repeating.
const RECURRENCES = ['daily', 'weekly', 'monthly'];
export function shiftDate(v, recurrence) {
  if (!v) return v;
  const [y, m, d] = v.slice(0, 10).split('-').map(Number);
  let date;
  if (recurrence === 'monthly') {
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); // last day of next month
    date = new Date(Date.UTC(y, m, Math.min(d, last)));
  } else {
    date = new Date(Date.UTC(y, m - 1, d + (recurrence === 'weekly' ? 7 : 1)));
  }
  return date.toISOString().slice(0, 10) + v.slice(10);
}

function repeatCard(card, who) {
  if (!RECURRENCES.includes(card.recurrence)) return null;
  const list = getList(card.list_id);
  const index = db.prepare('SELECT COUNT(*) FROM cards WHERE list_id = ? AND archived = 0 AND position < ?').pluck().get(list.id, card.position);
  const id = copyCard(card, list, { who, index });
  db.transaction(() => {
    db.prepare('UPDATE cards SET recurrence = ?, completed = 0, start_date = ?, due_date = ? WHERE id = ?')
      .run(card.recurrence, shiftDate(card.start_date, card.recurrence), shiftDate(card.due_date, card.recurrence), id);
    db.prepare('UPDATE cards SET recurrence = NULL WHERE id = ?').run(card.id);
  })();
  logActivity(card.board_id, id, who, `created the next ${card.recurrence} repeat of this card`);
  return id;
}

/* ---------- Dependencies ---------- */

// "This card is blocked by that card" (same board). Refuses links that would make a loop.
function wouldCycle(cardId, blockerId) {
  const seen = new Set();
  const next = db.prepare('SELECT blocked_by_id FROM card_dependencies WHERE card_id = ?').pluck();
  const stack = [blockerId];
  while (stack.length) {
    const id = stack.pop();
    if (id === cardId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...next.all(id));
  }
  return false;
}

api.put('/cards/:id/blockers/:blockerId', (req, res) => {
  const card = getCard(req.params.id);
  const blocker = getCard(req.params.blockerId, 'viewer');
  if (blocker.board_id !== card.board_id) throw new HttpError(400, 'Dependencies must be on the same board');
  if (blocker.id === card.id || wouldCycle(card.id, blocker.id)) throw new HttpError(400, 'That would make a loop of cards blocking each other');
  const r = db.prepare('INSERT OR IGNORE INTO card_dependencies (card_id, blocked_by_id) VALUES (?, ?)').run(card.id, blocker.id);
  if (r.changes) logActivity(card.board_id, card.id, req.who, `marked this card as blocked by "${blocker.title}"`);
  res.status(204).end();
});

api.delete('/cards/:id/blockers/:blockerId', (req, res) => {
  const card = getCard(req.params.id);
  const r = db.prepare('DELETE FROM card_dependencies WHERE card_id = ? AND blocked_by_id = ?').run(card.id, String(req.params.blockerId));
  if (r.changes) logActivity(card.board_id, card.id, req.who, 'removed a blocker');
  res.status(204).end();
});

/* ---------- Comments ---------- */

api.post('/cards/:id/comments', (req, res) => {
  const card = getCard(req.params.id, 'commenter');
  const body = typeof req.body.body === 'string' ? req.body.body.trim().slice(0, 20000) : '';
  if (!body) throw new HttpError(400, 'Comment is empty');
  const id = uuid();
  db.prepare('INSERT INTO comments (id, card_id, author, user_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, card.id, req.who.name, req.who.id, body, now());
  notifyMentions({ body, card, who: req.who });
  res.status(201).json(db.prepare('SELECT * FROM comments WHERE id = ?').get(id));
});

api.delete('/comments/:id', (req, res) => {
  const c = guard(db.prepare(`SELECT cm.*, l.board_id FROM comments cm JOIN cards c ON c.id = cm.card_id
    JOIN lists l ON l.id = c.list_id WHERE cm.id = ?`).get(req.params.id), 'Comment', 'viewer');
  if (c.user_id !== req.user.id && RANK[boardRole(c.board_id, req.user)] < RANK.admin) throw new HttpError(403, 'You can only delete your own comments');
  db.prepare('DELETE FROM comments WHERE id = ?').run(c.id);
  res.status(204).end();
});

api.use((_req, _res) => { throw new HttpError(404, 'Not found'); });

// eslint-disable-next-line no-unused-vars
api.use((err, _req, res, _next) => {
  const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message || 'Server error' });
});

// @ts-check
// Live co-editing of card descriptions and board wiki pages.
// The server keeps each open document's text, a version number and the recent edits. Clients send
// one edit at a time against the version they last saw; older edits are rebased past newer ones,
// saved, and broadcast to everyone else on the board's live stream.
import express from 'express';
import { db, now, logActivity } from './db.js';
import { boardRole, RANK } from './access.js';
import { broadcast } from './realtime.js';
import { applyEdit, rebaseAll } from './collabText.js';

export const collabRouter = express.Router();

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
export const MAX_TEXT = 100000;
const LOG_SIZE = 500;

/** @type {Map<string, { boardId: string, text: string, version: number, log: { version: number, edit: any }[], lastLog: Map<string, number>, used: number }>} */
const docs = new Map();
// Documents nobody has touched for an hour are dropped from memory (their text is in the database).
setInterval(() => { for (const [k, d] of docs) if (Date.now() - d.used > 60 * 60e3) docs.delete(k); }, 10 * 60e3).unref();

// key: "card:<id>" (its description) or "wiki:<boardId>".
function locate(key) {
  const [kind, id] = String(key).split(':');
  if (kind === 'card') {
    const c = db.prepare('SELECT c.id, c.description, c.title, l.board_id FROM cards c JOIN lists l ON l.id = c.list_id WHERE c.id = ?').get(id);
    if (!c) fail(404, 'Card not found');
    return { kind, id, boardId: c.board_id, text: c.description || '' };
  }
  if (kind === 'wiki') {
    if (!db.prepare('SELECT 1 FROM boards WHERE id = ?').get(id)) fail(404, 'Board not found');
    return { kind, id, boardId: id, text: db.prepare('SELECT body FROM board_wikis WHERE board_id = ?').pluck().get(id) || '' };
  }
  return fail(400, 'Unknown document');
}

function open(key) {
  let d = docs.get(key);
  if (!d) {
    const l = locate(key);
    d = { boardId: l.boardId, text: l.text, version: 0, log: [], lastLog: new Map(), used: Date.now() };
    docs.set(key, d);
  }
  d.used = Date.now();
  return d;
}

// Other code that changes a description (PATCH /cards/:id) resets the live copy so it reloads.
export function forgetDoc(key) { docs.delete(key); }

function access(req, d, level) {
  const role = boardRole(d.boardId, req.user);
  if (!role) fail(404, 'Not found');
  if (RANK[role] < RANK[level]) fail(403, 'You have view-only access to this board');
}

collabRouter.get('/collab/:key', (req, res) => {
  const d = open(req.params.key);
  access(req, d, 'viewer');
  res.json({ version: d.version, text: d.text });
});

// { version, edit: { from, to, insert } } → { version, edit } (the edit as applied).
// 409 { version, text } when the edit is too old to rebase; the client resyncs and retries.
collabRouter.post('/collab/:key', (req, res) => {
  const key = String(req.params.key);
  const d = open(key);
  access(req, d, 'editor');
  const base = Number(req.body?.version);
  const e = req.body?.edit;
  if (!e || typeof e.insert !== 'string' || !Number.isInteger(e.from) || !Number.isInteger(e.to) || e.from < 0 || e.to < e.from) fail(400, 'Bad edit');
  if (!Number.isInteger(base) || base > d.version) return res.status(409).json({ version: d.version, text: d.text });
  const since = d.log.filter((x) => x.version > base);
  if (since.length !== d.version - base) return res.status(409).json({ version: d.version, text: d.text });
  const edit = rebaseAll({ from: e.from, to: e.to, insert: e.insert }, since.map((x) => x.edit));
  const text = applyEdit(d.text, edit);
  if (text.length > MAX_TEXT) fail(413, 'That is too long');
  const old = d.text;
  d.text = text;
  d.version += 1;
  d.log.push({ version: d.version, edit });
  if (d.log.length > LOG_SIZE) d.log.splice(0, d.log.length - LOG_SIZE);
  save(key, d, req, old);
  broadcast(d.boardId, 'collab', { key, version: d.version, edit, by: { id: req.user.id, name: req.user.display_name } }, req.get('X-Client-Id'));
  res.json({ version: d.version, edit });
});

// Saves straight away; the activity log gets one entry per person per 10 minutes of editing.
function save(key, d, req, old) {
  const [kind, id] = key.split(':');
  const who = { name: req.user.display_name, id: req.user.id };
  const quiet = Date.now() - (d.lastLog.get(req.user.id) || 0) > 10 * 60e3;
  if (kind === 'card') {
    db.prepare('UPDATE cards SET description = ?, updated_at = ? WHERE id = ?').run(d.text, now(), id);
    if (quiet) logActivity(d.boardId, id, who, 'edited the description live', { field: 'description', from: old, to: d.text });
  } else {
    db.prepare(`INSERT INTO board_wikis (board_id, body, updated_at, updated_by) VALUES (?, ?, ?, ?)
      ON CONFLICT (board_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at, updated_by = excluded.updated_by`).run(id, d.text, now(), req.user.id);
    if (quiet) logActivity(d.boardId, null, who, 'edited the board wiki');
  }
  if (quiet) d.lastLog.set(req.user.id, Date.now());
}

// Wiki page metadata for the board's Wiki view.
collabRouter.get('/boards/:id/wiki', (req, res) => {
  const role = boardRole(req.params.id, req.user);
  if (!role) fail(404, 'Board not found');
  const w = db.prepare(`SELECT w.*, u.display_name AS updated_by_name FROM board_wikis w LEFT JOIN users u ON u.id = w.updated_by
    WHERE w.board_id = ?`).get(req.params.id);
  const d = docs.get(`wiki:${req.params.id}`);
  res.json({ body: d ? d.text : w?.body || '', version: d ? d.version : 0, updated_at: w?.updated_at || null, updated_by_name: w?.updated_by_name || null });
});

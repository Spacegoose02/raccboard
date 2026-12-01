// Public intake forms: a shareable page anyone can fill in (no account) that turns each answer into
// a card on the board. Board admins design the questions and choose the list and labels.
import express from 'express';
import { randomBytes } from 'node:crypto';
import { db, uuid, now, logActivity } from './db.js';
import { assertBoard } from './access.js';
import { rateLimiter } from './security.js';
import { runAutomations } from './features.js';

export const formsRouter = express.Router();
export const publicFormsRouter = express.Router();

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
export const FIELD_TYPES = ['text', 'textarea', 'email', 'number', 'date', 'select', 'checkbox'];
const MAX_FIELDS = 30;
const MAX_FORMS = 20;
const submits = rateLimiter({ windowMs: 60 * 60e3, max: Number(process.env.FORM_HOURLY_LIMIT || 30) });

// Field definitions coming from the editor: [{ key?, label, type, required, options?, maps_to? }].
// maps_to: 'title' (card title), 'due_date', or nothing (goes into the description).
export function cleanFields(fields) {
  if (!Array.isArray(fields) || !fields.length) fail(400, 'Add at least one question');
  if (fields.length > MAX_FIELDS) fail(400, `A form can have at most ${MAX_FIELDS} questions`);
  const used = new Set();
  const out = fields.map((f, i) => {
    const label = clip(f?.label, 200) || fail(400, `Question ${i + 1} needs a label`);
    const type = FIELD_TYPES.includes(f?.type) ? f.type : 'text';
    let key = clip(f?.key, 40).replace(/[^\w-]/g, '') || `q${i + 1}`;
    while (used.has(key)) key = `${key}_`;
    used.add(key);
    const options = type === 'select' ? (Array.isArray(f.options) ? f.options : []).map((o) => clip(o, 100)).filter(Boolean).slice(0, 50) : undefined;
    if (type === 'select' && !options.length) fail(400, `"${label}" needs at least one choice`);
    const maps_to = ['title', 'due_date'].includes(f?.maps_to) ? f.maps_to : null;
    if (maps_to === 'due_date' && type !== 'date') fail(400, 'Only a date question can set the due date');
    return { key, label, type, required: !!f?.required, ...(options ? { options } : {}), ...(maps_to ? { maps_to } : {}), help: clip(f?.help, 300) || undefined };
  });
  if (!out.some((f) => f.maps_to === 'title')) {
    const first = out.find((f) => ['text', 'email', 'select'].includes(f.type));
    if (first) first.maps_to = 'title';
  }
  if (out.filter((f) => f.maps_to === 'title').length > 1) fail(400, 'Only one question can be the card title');
  return out;
}

// Check answers against the fields and build the card: { title, description, due_date }.
export function buildCard(form, answers) {
  const a = answers && typeof answers === 'object' ? answers : {};
  const values = {};
  for (const f of form.fields) {
    let v = a[f.key];
    if (f.type === 'checkbox') v = v === true || v === 'true' || v === 'on' || v === '1';
    else v = clip(v, f.type === 'textarea' ? 20000 : 1000);
    if (f.required && (v === '' || v === false)) fail(400, `Please answer "${f.label}"`);
    if (v !== '' && v !== false) {
      if (f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) fail(400, `"${f.label}" needs a valid email address`);
      if (f.type === 'number' && !Number.isFinite(Number(v))) fail(400, `"${f.label}" needs a number`);
      if (f.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) fail(400, `"${f.label}" needs a date`);
      if (f.type === 'select' && !f.options.includes(v)) fail(400, `Choose one of the options for "${f.label}"`);
    }
    values[f.key] = v;
  }
  const titleField = form.fields.find((f) => f.maps_to === 'title');
  const title = clip(titleField && values[titleField.key], 300) || `${form.title} response`;
  const dueField = form.fields.find((f) => f.maps_to === 'due_date');
  // Answers are shown as plain text: escape Markdown so a submitter can't add links or images.
  const md = (s) => String(s).replace(/([\\`*_{}[\]()#+!|<>~-])/g, '\\$1');
  const lines = form.fields.filter((f) => f.maps_to !== 'title').map((f) => {
    const v = values[f.key];
    const shown = f.type === 'checkbox' ? (v ? 'Yes' : 'No') : v === '' ? '—' : md(v).replace(/\n/g, '  \n');
    return `**${md(f.label)}**  \n${shown}`;
  });
  return { title, description: `*Submitted with the form "${md(form.title)}"*\n\n${lines.join('\n\n')}`, due_date: (dueField && values[dueField.key]) || null };
}

const parse = (row) => row && { ...row, fields: JSON.parse(row.fields), label_ids: JSON.parse(row.label_ids || '[]'), enabled: !!row.enabled };
const getForm = (id) => parse(db.prepare('SELECT * FROM forms WHERE id = ?').get(id)) || fail(404, 'Form not found');

function cleanSettings(boardId, b) {
  const list = b.list_id && db.prepare('SELECT id FROM lists WHERE id = ? AND board_id = ? AND archived = 0').pluck().get(String(b.list_id), boardId);
  if (!list) fail(400, 'Choose the list new cards go into');
  const labelIds = (Array.isArray(b.label_ids) ? b.label_ids : []).map(String)
    .filter((id) => db.prepare('SELECT 1 FROM labels WHERE id = ? AND board_id = ?').get(id, boardId)).slice(0, 10);
  return {
    title: clip(b.title, 120) || fail(400, 'Give the form a title'),
    intro: clip(b.intro, 2000),
    thanks: clip(b.thanks, 500),
    list_id: list,
    label_ids: JSON.stringify(labelIds),
    fields: JSON.stringify(cleanFields(b.fields)),
    enabled: b.enabled === false ? 0 : 1,
  };
}

/* ---------- Managing forms (board admins) ---------- */

formsRouter.get('/boards/:id/forms', (req, res) => {
  assertBoard(req.params.id, 'admin');
  res.json(db.prepare('SELECT * FROM forms WHERE board_id = ? ORDER BY created_at').all(req.params.id).map(parse));
});

formsRouter.post('/boards/:id/forms', (req, res) => {
  assertBoard(req.params.id, 'admin');
  if (db.prepare('SELECT COUNT(*) FROM forms WHERE board_id = ?').pluck().get(req.params.id) >= MAX_FORMS) fail(400, `A board can have at most ${MAX_FORMS} forms`);
  const s = cleanSettings(req.params.id, req.body || {});
  const id = uuid();
  db.prepare(`INSERT INTO forms (id, board_id, token, title, intro, thanks, list_id, label_ids, fields, enabled, created_by, created_at)
    VALUES (@id, @board_id, @token, @title, @intro, @thanks, @list_id, @label_ids, @fields, @enabled, @created_by, @created_at)`)
    .run({ ...s, id, board_id: req.params.id, token: randomBytes(18).toString('base64url'), created_by: req.user.id, created_at: now() });
  logActivity(req.params.id, null, req.who, `created the form "${s.title}"`);
  res.status(201).json(getForm(id));
});

formsRouter.patch('/forms/:id', (req, res) => {
  const form = getForm(req.params.id);
  assertBoard(form.board_id, 'admin');
  const b = { ...form, label_ids: form.label_ids, ...req.body };
  const s = cleanSettings(form.board_id, b);
  const tokenNow = req.body?.rotate ? randomBytes(18).toString('base64url') : form.token;
  db.prepare(`UPDATE forms SET title = @title, intro = @intro, thanks = @thanks, list_id = @list_id, label_ids = @label_ids,
    fields = @fields, enabled = @enabled, token = @token WHERE id = @id`).run({ ...s, token: tokenNow, id: form.id });
  res.json(getForm(form.id));
});

formsRouter.delete('/forms/:id', (req, res) => {
  const form = getForm(req.params.id);
  assertBoard(form.board_id, 'admin');
  db.prepare('DELETE FROM forms WHERE id = ?').run(form.id);
  logActivity(form.board_id, null, req.who, `deleted the form "${form.title}"`);
  res.status(204).end();
});

/* ---------- The public form (no sign-in) ---------- */

const publicForm = (token) => {
  const t = String(token);
  const form = t.length >= 20 && parse(db.prepare('SELECT * FROM forms WHERE token = ?').get(t));
  if (!form || !form.enabled) fail(404, 'This form is closed or does not exist');
  return form;
};

publicFormsRouter.get('/forms/:token', (req, res) => {
  const form = publicForm(req.params.token);
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex');
  const board = db.prepare('SELECT name, color FROM boards WHERE id = ?').get(form.board_id);
  res.json({ title: form.title, intro: form.intro, fields: form.fields, board: { name: board.name, color: board.color } });
});

// { answers: { key: value }, website?: honeypot }. Rate limited per IP and per form.
publicFormsRouter.post('/forms/:token', (req, res) => {
  const form = publicForm(req.params.token);
  const ip = req.ip || 'unknown';
  if (submits.blocked(ip) || submits.blocked(`form:${form.id}`)) fail(429, 'Too many submissions. Please try again later.');
  // Bots fill every field, including this hidden one; pretend it worked.
  if (req.body?.website) return res.status(201).json({ thanks: form.thanks || 'Thanks! Your response was sent.' });
  const card = buildCard(form, req.body?.answers);
  submits.hit(ip);
  submits.hit(`form:${form.id}`);
  const list = db.prepare('SELECT * FROM lists WHERE id = ? AND archived = 0').get(form.list_id)
    || db.prepare('SELECT * FROM lists WHERE board_id = ? AND archived = 0 ORDER BY position LIMIT 1').get(form.board_id)
    || fail(409, 'This form cannot take responses right now');
  const id = uuid();
  const ts = now();
  const who = { name: `Form: ${form.title}`, id: null };
  db.transaction(() => {
    const pos = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 FROM cards WHERE list_id = ?').pluck().get(list.id);
    db.prepare('INSERT INTO cards (id, list_id, title, description, due_date, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, list.id, card.title, card.description, card.due_date, pos, ts, ts);
    for (const l of form.label_ids) db.prepare('INSERT OR IGNORE INTO card_labels (card_id, label_id) VALUES (?, ?)').run(id, l);
    db.prepare('UPDATE forms SET submit_count = submit_count + 1, last_submit_at = ? WHERE id = ?').run(ts, form.id);
    logActivity(form.board_id, id, who, `added this card to ${list.name} from a form response`);
  })();
  runAutomations('card_added', { cardId: id, listId: list.id, who });
  res.status(201).json({ thanks: form.thanks || 'Thanks! Your response was sent.' });
});

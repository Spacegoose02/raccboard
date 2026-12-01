// CSV export and import of a board's cards, for spreadsheets and moving data between tools.
import express from 'express';
import { db, uuid, now, logActivity } from './db.js';
import { assertBoard, boardUsers } from './access.js';

export const csvRouter = express.Router();

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'];
export const CSV_COLUMNS = ['List', 'Title', 'Description', 'Labels', 'Members', 'Start date', 'Due date', 'Completed', 'Priority', 'Estimate', 'Created', 'Card ID'];
export const MAX_IMPORT_ROWS = 5000;

/* ---------- CSV text ---------- */

// Spreadsheet apps run cells starting with = + - @ as formulas, so those get a leading apostrophe.
const cell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows) => rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';

// RFC 4180: quoted fields may hold commas, doubled quotes and line breaks. Also accepts \n endings,
// semicolon-separated files (Excel in many locales) and a UTF-8 BOM.
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const sep = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i++; } else if (ch === '"') quoted = false; else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === sep) { row.push(field); field = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/* ---------- Export ---------- */

export function boardCsv(boardId) {
  const cards = db.prepare(`SELECT c.*, l.name AS list_name FROM cards c JOIN lists l ON l.id = c.list_id
    WHERE l.board_id = ? AND c.archived = 0 AND l.archived = 0 AND COALESCE(c.is_template, 0) = 0 ORDER BY l.position, c.position`).all(boardId);
  const labels = db.prepare(`SELECT cl.card_id, lb.name, lb.color FROM card_labels cl JOIN labels lb ON lb.id = cl.label_id
    WHERE lb.board_id = ?`).all(boardId);
  const members = db.prepare(`SELECT cm.card_id, u.username FROM card_members cm JOIN users u ON u.id = cm.user_id
    JOIN cards c ON c.id = cm.card_id JOIN lists l ON l.id = c.list_id WHERE l.board_id = ?`).all(boardId);
  const group = (rows, key) => rows.reduce((m, r) => m.set(r.card_id, [...(m.get(r.card_id) || []), r[key] || r.color]), new Map());
  const labelsBy = group(labels, 'name');
  const membersBy = group(members, 'username');
  return toCsv([CSV_COLUMNS, ...cards.map((c) => [
    c.list_name, c.title, c.description, (labelsBy.get(c.id) || []).join('; '), (membersBy.get(c.id) || []).join('; '),
    c.start_date || '', c.due_date || '', c.completed ? 'yes' : 'no', PRIORITIES[c.priority || 0], c.estimate ?? '',
    c.created_at, c.id,
  ])]);
}

csvRouter.get('/boards/:id/export.csv', (req, res) => {
  assertBoard(req.params.id, 'viewer');
  const board = db.prepare('SELECT name FROM boards WHERE id = ?').get(req.params.id);
  const file = `${board.name.replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || 'board'}.csv`;
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${file}"`);
  // The BOM makes Excel read it as UTF-8.
  res.send('﻿' + boardCsv(req.params.id));
});

/* ---------- Import ---------- */

const norm = (s) => String(s || '').trim().toLowerCase();
const ALIASES = {
  list: ['list', 'status', 'column', 'stage'], title: ['title', 'name', 'card', 'card name', 'task', 'summary'],
  description: ['description', 'notes', 'details', 'body'], labels: ['labels', 'label', 'tags'],
  members: ['members', 'member', 'assignee', 'assignees', 'owner'], start_date: ['start date', 'start', 'start_date'],
  due_date: ['due date', 'due', 'due_date', 'deadline'], completed: ['completed', 'done', 'complete'],
  priority: ['priority'], estimate: ['estimate', 'points', 'story points'],
};

// Accepts YYYY-MM-DD (optionally with a time), or anything Date can read that has a year; else null.
export function cleanDate(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/.test(s)) return s;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  if (m) return `${m[1]}T${m[2]}`;
  if (!/\d{4}/.test(s)) return null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const yes = (v) => ['yes', 'y', 'true', '1', 'x', 'done', 'complete', 'completed'].includes(norm(v));
const split = (v) => String(v || '').split(/[;|]/).map((s) => s.trim()).filter(Boolean);

// Map the header row to fields; returns { field: columnIndex }.
export function mapHeader(header) {
  const cols = {};
  header.forEach((h, i) => {
    const key = Object.keys(ALIASES).find((k) => ALIASES[k].includes(norm(h).replace(/^'/, '')));
    if (key && cols[key] === undefined) cols[key] = i;
  });
  return cols;
}

// Adds every row as a new card. Lists and labels are matched by name (case-insensitive) or created;
// members are matched by username or display name among people who can open the board.
export function importCsv(boardId, text, who, { defaultList = 'Imported' } = {}) {
  const rows = parseCsv(text);
  if (rows.length < 2) fail(400, 'The CSV needs a header row and at least one card');
  const cols = mapHeader(rows[0]);
  if (cols.title === undefined) fail(400, 'The CSV needs a "Title" (or "Name") column');
  const data = rows.slice(1);
  if (data.length > MAX_IMPORT_ROWS) fail(400, `At most ${MAX_IMPORT_ROWS} cards per import`);
  const get = (r, k) => (cols[k] === undefined ? '' : String(r[cols[k]] ?? '').replace(/^'(?=[=+\-@])/, ''));

  const lists = new Map(db.prepare('SELECT id, name FROM lists WHERE board_id = ? AND archived = 0').all(boardId).map((l) => [norm(l.name), l]));
  const labels = new Map(db.prepare('SELECT id, name FROM labels WHERE board_id = ?').all(boardId).filter((l) => l.name).map((l) => [norm(l.name), l]));
  const people = db.prepare('SELECT id, username, display_name FROM users').all();
  const onBoard = new Set(boardUsers(boardId).map((u) => u.id));
  const person = (n) => people.find((u) => onBoard.has(u.id) && (norm(u.username) === norm(n) || norm(u.display_name) === norm(n)));

  const stats = { cards: 0, lists: 0, labels: 0, skipped: 0 };
  const t = now();
  db.transaction(() => {
    const listFor = (name) => {
      const key = norm(name) || norm(defaultList);
      if (!lists.has(key)) {
        const l = { id: uuid(), name: String(name || defaultList).trim().slice(0, 200) };
        const pos = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 FROM lists WHERE board_id = ?').pluck().get(boardId);
        db.prepare('INSERT INTO lists (id, board_id, name, position) VALUES (?, ?, ?, ?)').run(l.id, boardId, l.name, pos);
        lists.set(key, l);
        stats.lists++;
      }
      return lists.get(key);
    };
    const labelFor = (name) => {
      const key = norm(name);
      if (!labels.has(key)) {
        const l = { id: uuid(), name: name.slice(0, 60) };
        db.prepare("INSERT INTO labels (id, board_id, name, color) VALUES (?, ?, ?, '#64748b')").run(l.id, boardId, l.name);
        labels.set(key, l);
        stats.labels++;
      }
      return labels.get(key);
    };
    const insCard = db.prepare(`INSERT INTO cards (id, list_id, title, description, position, start_date, due_date, completed, completed_at, priority, estimate, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const nextPos = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 FROM cards WHERE list_id = ?').pluck();
    const addLabel = db.prepare('INSERT OR IGNORE INTO card_labels (card_id, label_id) VALUES (?, ?)');
    const addMember = db.prepare('INSERT OR IGNORE INTO card_members (card_id, user_id) VALUES (?, ?)');
    for (const r of data) {
      const title = get(r, 'title').trim().slice(0, 2000);
      if (!title) { stats.skipped++; continue; }
      const list = listFor(get(r, 'list'));
      const id = uuid();
      const done = yes(get(r, 'completed'));
      const pri = Math.max(0, PRIORITIES.indexOf(norm(get(r, 'priority'))));
      const est = Number(get(r, 'estimate'));
      insCard.run(id, list.id, title, get(r, 'description').slice(0, 100000), nextPos.get(list.id),
        cleanDate(get(r, 'start_date')), cleanDate(get(r, 'due_date')), done ? 1 : 0, done ? t : null, pri,
        get(r, 'estimate').trim() && Number.isFinite(est) && est >= 0 ? Math.round(est * 100) / 100 : null, t, t);
      split(get(r, 'labels')).forEach((n) => addLabel.run(id, labelFor(n).id));
      split(get(r, 'members')).forEach((n) => { const u = person(n); if (u) addMember.run(id, u.id); });
      stats.cards++;
    }
    logActivity(boardId, null, who, `imported ${stats.cards} card${stats.cards === 1 ? '' : 's'} from CSV`);
  })();
  return stats;
}

// Body: { csv: "<file text>" }.
csvRouter.post('/boards/:id/import/csv', (req, res) => {
  assertBoard(req.params.id, 'editor');
  if (typeof req.body?.csv !== 'string') fail(400, 'Send the file text as { csv }');
  res.status(201).json(importCsv(req.params.id, req.body.csv, req.who));
});

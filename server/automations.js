// Butler-style automation rules: "when <trigger> [in list] [if conditions], <action>".
// Event triggers run as people change cards; scheduled triggers run from a timer every few minutes.
import express from 'express';
import { db, uuid, now, logActivity } from './db.js';
import { assertBoard } from './access.js';
import { notify } from './notifications.js';

export const automationsRouter = express.Router();

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const cardRow = (id) => db.prepare('SELECT c.*, l.board_id FROM cards c JOIN lists l ON l.id = c.list_id WHERE c.id = ?').get(id);
const nextPos = (listId) => (db.prepare('SELECT MAX(position) AS m FROM cards WHERE list_id = ?').get(listId).m ?? -1) + 1;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

export const EVENT_TRIGGERS = ['card_added', 'card_moved', 'card_completed', 'checklist_completed'];
// Scheduled: due_soon / overdue / inactive fire once per card (per due date or per quiet spell);
// schedule fires on a calendar (daily, weekly or monthly) for every card that meets the conditions.
export const SCHEDULED_TRIGGERS = ['due_soon', 'overdue', 'inactive', 'schedule'];
export const TRIGGERS = [...EVENT_TRIGGERS, ...SCHEDULED_TRIGGERS];
export const ACTIONS = ['complete', 'uncomplete', 'archive', 'move_to_list', 'add_label', 'remove_label', 'join_actor',
  'set_due_days', 'remove_due', 'set_priority', 'notify_members', 'add_comment'];
export const CONDITIONS = ['has_label', 'lacks_label', 'in_list', 'not_in_list', 'has_member', 'unassigned', 'priority_at_least',
  'has_due', 'no_due', 'overdue', 'not_completed', 'completed'];

/* ---------- Conditions ---------- */

// All conditions must hold. today is YYYY-MM-DD.
export function matches(conditions, card, today = ymd(new Date())) {
  const labels = () => db.prepare('SELECT label_id FROM card_labels WHERE card_id = ?').pluck().all(card.id);
  const members = () => db.prepare('SELECT user_id FROM card_members WHERE card_id = ?').pluck().all(card.id);
  return (conditions || []).every(({ type, value }) => {
    switch (type) {
      case 'has_label': return labels().includes(value);
      case 'lacks_label': return !labels().includes(value);
      case 'in_list': return card.list_id === value;
      case 'not_in_list': return card.list_id !== value;
      case 'has_member': return members().includes(value);
      case 'unassigned': return members().length === 0;
      case 'priority_at_least': return (card.priority || 0) >= Number(value);
      case 'has_due': return !!card.due_date;
      case 'no_due': return !card.due_date;
      case 'overdue': return !!card.due_date && !card.completed && card.due_date.slice(0, 10) < today;
      case 'not_completed': return !card.completed;
      case 'completed': return !!card.completed;
      default: return true;
    }
  });
}

/* ---------- Actions ---------- */

// Applies one rule's action to a card. Returns true when something changed.
function applyAction(rule, cardId, who) {
  const c = cardRow(cardId);
  if (!c) return false;
  const by = { name: 'Automation', id: null };
  const log = (text) => logActivity(c.board_id, c.id, by, text);
  const touch = () => db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(now(), c.id);
  const v = rule.action_value;
  switch (rule.action) {
    case 'complete': if (c.completed) return false; db.prepare('UPDATE cards SET completed = 1, completed_at = ? WHERE id = ?').run(now(), c.id); touch(); log('marked this card complete'); return true;
    case 'uncomplete': if (!c.completed) return false; db.prepare('UPDATE cards SET completed = 0, completed_at = NULL WHERE id = ?').run(c.id); touch(); log('marked this card incomplete'); return true;
    case 'archive': if (c.archived) return false; db.prepare('UPDATE cards SET archived = 1 WHERE id = ?').run(c.id); touch(); log('archived this card'); return true;
    case 'remove_due': if (!c.due_date) return false; db.prepare('UPDATE cards SET due_date = NULL WHERE id = ?').run(c.id); touch(); log('removed the due date'); return true;
    case 'set_due_days': {
      const due = ymd(addDays(new Date(), Number(v) || 0));
      if (c.due_date === due) return false;
      db.prepare('UPDATE cards SET due_date = ? WHERE id = ?').run(due, c.id); touch(); log(`set the due date to ${due}`);
      return true;
    }
    case 'set_priority': {
      const p = Math.max(0, Math.min(4, Number(v) || 0));
      if ((c.priority || 0) === p) return false;
      db.prepare('UPDATE cards SET priority = ? WHERE id = ?').run(p, c.id); touch(); log(`set the priority to ${['none', 'low', 'medium', 'high', 'urgent'][p]}`);
      return true;
    }
    case 'add_label': {
      const l = db.prepare('SELECT * FROM labels WHERE id = ? AND board_id = ?').get(v, c.board_id);
      if (!l || !db.prepare('INSERT OR IGNORE INTO card_labels (card_id, label_id) VALUES (?, ?)').run(c.id, l.id).changes) return false;
      log(`added label "${l.name || l.color}"`);
      return true;
    }
    case 'remove_label': {
      const l = db.prepare('SELECT * FROM labels WHERE id = ? AND board_id = ?').get(v, c.board_id);
      if (!l || !db.prepare('DELETE FROM card_labels WHERE card_id = ? AND label_id = ?').run(c.id, l.id).changes) return false;
      log(`removed label "${l.name || l.color}"`);
      return true;
    }
    case 'join_actor':
      if (!who?.id || !db.prepare('INSERT OR IGNORE INTO card_members (card_id, user_id) VALUES (?, ?)').run(c.id, who.id).changes) return false;
      log(`added ${who.name} to this card`);
      return true;
    case 'move_to_list': {
      const to = db.prepare('SELECT * FROM lists WHERE id = ? AND board_id = ?').get(v, c.board_id);
      if (!to || to.id === c.list_id) return false;
      const from = db.prepare('SELECT name FROM lists WHERE id = ?').get(c.list_id);
      db.prepare('UPDATE cards SET list_id = ?, position = ? WHERE id = ?').run(to.id, nextPos(to.id), c.id);
      touch();
      log(`moved this card from ${from?.name} to ${to.name}`);
      return true;
    }
    case 'notify_members': {
      const members = db.prepare('SELECT user_id FROM card_members WHERE card_id = ?').pluck().all(c.id);
      const text = `${v ? `${v}: ` : ''}"${c.title.slice(0, 200)}"`;
      for (const u of members) notify({ userId: u, kind: 'automation', boardId: c.board_id, cardId: c.id, actor: 'Automation', text });
      return members.length > 0;
    }
    case 'add_comment': {
      if (!v) return false;
      db.prepare('INSERT INTO comments (id, card_id, author, user_id, body, created_at) VALUES (?, ?, ?, NULL, ?, ?)').run(uuid(), c.id, 'Automation', v, now());
      return true;
    }
    default: return false;
  }
}

const parseRule = (r) => ({ ...r, conditions: JSON.parse(r.conditions || '[]') });

let running = false;
// Runs the board's enabled event rules. Changes made by rules don't set off more rules, so they can't loop.
export function runAutomations(trigger, { cardId, listId, who }) {
  if (running) return;
  const card = cardRow(cardId);
  if (!card) return;
  const rules = db.prepare(`SELECT * FROM automations WHERE board_id = ? AND trigger = ? AND enabled = 1
    AND (trigger_list_id IS NULL OR trigger_list_id = ?) ORDER BY created_at`).all(card.board_id, trigger, listId || card.list_id).map(parseRule);
  if (!rules.length) return;
  running = true;
  try {
    for (const r of rules) {
      const c = cardRow(cardId);
      if (!c) break;
      if (!matches(r.conditions, c)) continue;
      applyAction(r, c.id, who);
    }
  } finally {
    running = false;
  }
}

/* ---------- Scheduled rules ---------- */

// Is a calendar schedule due? { every: 'day'|'week'|'month', day?: 0-6 (week) or 1-28 (month), hour: 0-23 }.
// It runs once per period, at or after the hour, and not twice in the same period.
export function scheduleDue(schedule, lastRunAt, at = new Date()) {
  const s = schedule || {};
  if (at.getHours() < (Number(s.hour) || 0)) return false;
  if (s.every === 'week' && at.getDay() !== Number(s.day ?? 1)) return false;
  if (s.every === 'month' && at.getDate() !== Number(s.day ?? 1)) return false;
  if (!lastRunAt) return true;
  return ymd(new Date(lastRunAt)) !== ymd(at);
}

const cardsOfBoard = (boardId, listId) => db.prepare(`SELECT c.*, l.board_id FROM cards c JOIN lists l ON l.id = c.list_id
  WHERE l.board_id = ? AND c.archived = 0 AND l.archived = 0 AND COALESCE(c.is_template, 0) = 0 ${listId ? 'AND c.list_id = ?' : ''}`)
  .all(...(listId ? [boardId, listId] : [boardId]));

// Picks the cards a scheduled rule acts on now, with the key that stops it firing twice for the same thing.
function scheduledTargets(rule, at) {
  const today = ymd(at);
  const n = Math.max(0, Number(rule.trigger_value) || 0);
  const cards = cardsOfBoard(rule.board_id, rule.trigger_list_id).filter((c) => matches(rule.conditions, c, today));
  switch (rule.trigger) {
    case 'due_soon': {
      const limit = ymd(addDays(at, n));
      return cards.filter((c) => !c.completed && c.due_date && c.due_date.slice(0, 10) >= today && c.due_date.slice(0, 10) <= limit).map((c) => [c, `due:${c.due_date}`]);
    }
    case 'overdue':
      return cards.filter((c) => !c.completed && c.due_date && c.due_date.slice(0, 10) < today).map((c) => [c, `overdue:${c.due_date}`]);
    case 'inactive': {
      const cutoff = addDays(at, -Math.max(1, n)).toISOString();
      return cards.filter((c) => !c.completed && c.updated_at < cutoff).map((c) => [c, `inactive:${c.updated_at}`]);
    }
    case 'schedule':
      return cards.map((c) => [c, null]);
    default: return [];
  }
}

// Runs every enabled scheduled rule once. Returns how many cards were changed.
export function runScheduledAutomations(at = new Date()) {
  let changed = 0;
  const rules = db.prepare(`SELECT a.* FROM automations a JOIN boards b ON b.id = a.board_id
    WHERE a.enabled = 1 AND b.archived = 0 AND a.trigger IN (${SCHEDULED_TRIGGERS.map(() => '?').join(',')})`).all(...SCHEDULED_TRIGGERS).map(parseRule);
  running = true;
  try {
    for (const r of rules) {
      if (r.trigger === 'schedule' && !scheduleDue(JSON.parse(r.trigger_value || '{}'), r.last_run_at, at)) continue;
      const done = db.prepare('INSERT OR IGNORE INTO automation_runs (rule_id, card_id, run_key, ran_at) VALUES (?, ?, ?, ?)');
      db.transaction(() => {
        for (const [card, key] of scheduledTargets(r, at)) {
          if (key && !done.run(r.id, card.id, key, now()).changes) continue;
          if (applyAction(r, card.id, null)) changed++;
        }
        db.prepare('UPDATE automations SET last_run_at = ? WHERE id = ?').run(at.toISOString(), r.id);
      })();
    }
  } finally {
    running = false;
  }
  return changed;
}

if (process.env.NODE_ENV !== 'test') {
  setInterval(() => { try { runScheduledAutomations(); } catch (e) { console.warn('Scheduled automations failed:', e.message); } }, 5 * 60e3).unref();
  setTimeout(() => { try { runScheduledAutomations(); } catch { /* retried on the interval */ } }, 20e3).unref();
}

/* ---------- Managing rules ---------- */

function cleanRule(boardId, b) {
  const trigger = TRIGGERS.includes(b.trigger) ? b.trigger : fail(400, 'Unknown trigger');
  const action = ACTIONS.includes(b.action) ? b.action : fail(400, 'Unknown action');
  const onBoard = (table, id) => !!id && !!db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND board_id = ?`).get(String(id), boardId);
  const listId = b.trigger_list_id ? String(b.trigger_list_id) : null;
  if (listId && !onBoard('lists', listId)) fail(400, 'That list is not on this board');
  let value = b.action_value == null ? null : String(b.action_value).slice(0, 500);
  if (action === 'move_to_list' && !onBoard('lists', value)) fail(400, 'Choose a list to move to');
  if (['add_label', 'remove_label'].includes(action) && !onBoard('labels', value)) fail(400, 'Choose a label');
  if (action === 'set_due_days') value = String(Math.max(0, Math.min(365, Math.round(Number(value) || 0))));
  if (action === 'set_priority') value = String(Math.max(0, Math.min(4, Math.round(Number(value) || 0))));
  if (action === 'add_comment' && !value?.trim()) fail(400, 'Write the comment to add');
  if (action === 'join_actor' && SCHEDULED_TRIGGERS.includes(trigger)) fail(400, 'Scheduled rules have nobody to add; pick another action');

  let triggerValue = null;
  if (['due_soon', 'inactive'].includes(trigger)) triggerValue = String(Math.max(trigger === 'inactive' ? 1 : 0, Math.min(365, Math.round(Number(b.trigger_value) || 0))));
  if (trigger === 'schedule') {
    const s = typeof b.trigger_value === 'string' ? JSON.parse(b.trigger_value || '{}') : (b.trigger_value || {});
    const every = ['day', 'week', 'month'].includes(s.every) ? s.every : fail(400, 'Choose how often the rule runs');
    const hour = Math.max(0, Math.min(23, Math.round(Number(s.hour) || 0)));
    const day = every === 'week' ? Math.max(0, Math.min(6, Math.round(Number(s.day ?? 1)))) : every === 'month' ? Math.max(1, Math.min(28, Math.round(Number(s.day) || 1))) : undefined;
    triggerValue = JSON.stringify({ every, hour, ...(day !== undefined ? { day } : {}) });
  }

  const conditions = (Array.isArray(b.conditions) ? b.conditions : []).slice(0, 10).map((c) => {
    const type = CONDITIONS.includes(c?.type) ? c.type : fail(400, 'Unknown condition');
    let cv = c.value == null ? null : String(c.value);
    if (['has_label', 'lacks_label'].includes(type) && !onBoard('labels', cv)) fail(400, 'Choose a label for the condition');
    if (['in_list', 'not_in_list'].includes(type) && !onBoard('lists', cv)) fail(400, 'Choose a list for the condition');
    if (type === 'priority_at_least') cv = String(Math.max(0, Math.min(4, Number(cv) || 0)));
    return { type, ...(cv !== null && !['unassigned', 'has_due', 'no_due', 'overdue', 'not_completed', 'completed'].includes(type) ? { value: cv } : {}) };
  });
  return { trigger, listId, action, value, triggerValue, conditions: JSON.stringify(conditions) };
}

const getRule = (id) => parseRule(db.prepare('SELECT * FROM automations WHERE id = ?').get(id) || fail(404, 'Rule not found'));

automationsRouter.get('/boards/:id/automations', (req, res) => {
  assertBoard(req.params.id, 'viewer');
  res.json(db.prepare('SELECT * FROM automations WHERE board_id = ? ORDER BY created_at').all(req.params.id).map(parseRule));
});

automationsRouter.post('/boards/:id/automations', (req, res) => {
  assertBoard(req.params.id, 'editor');
  const r = cleanRule(req.params.id, req.body || {});
  const id = uuid();
  db.prepare(`INSERT INTO automations (id, board_id, trigger, trigger_list_id, trigger_value, conditions, action, action_value, enabled, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`).run(id, req.params.id, r.trigger, r.listId, r.triggerValue, r.conditions, r.action, r.value, now());
  res.status(201).json(getRule(id));
});

automationsRouter.patch('/automations/:id', (req, res) => {
  const rule = getRule(req.params.id);
  assertBoard(rule.board_id, 'editor');
  if ('enabled' in req.body) db.prepare('UPDATE automations SET enabled = ? WHERE id = ?').run(req.body.enabled ? 1 : 0, rule.id);
  res.json(getRule(rule.id));
});

automationsRouter.delete('/automations/:id', (req, res) => {
  const rule = getRule(req.params.id);
  assertBoard(rule.board_id, 'editor');
  db.prepare('DELETE FROM automations WHERE id = ?').run(rule.id);
  res.status(204).end();
});

// "Run now" for a scheduled rule (ignores its calendar, still skips cards it already handled).
automationsRouter.post('/automations/:id/run', (req, res) => {
  const rule = getRule(req.params.id);
  assertBoard(rule.board_id, 'editor');
  if (!SCHEDULED_TRIGGERS.includes(rule.trigger)) fail(400, 'Only scheduled rules can be run by hand');
  let changed = 0;
  running = true;
  try {
    const done = db.prepare('INSERT OR IGNORE INTO automation_runs (rule_id, card_id, run_key, ran_at) VALUES (?, ?, ?, ?)');
    db.transaction(() => {
      for (const [card, key] of scheduledTargets(rule, new Date())) {
        if (key && !done.run(rule.id, card.id, key, now()).changes) continue;
        if (applyAction(rule, card.id, req.who)) changed++;
      }
      db.prepare('UPDATE automations SET last_run_at = ? WHERE id = ?').run(now(), rule.id);
    })();
  } finally {
    running = false;
  }
  res.json({ changed });
});

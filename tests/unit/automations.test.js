import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { describeSchedule } from '../../client/src/automations.js';

let db; let auto;
const ins = (sql, ...args) => db.prepare(sql).run(...args);
const card = (id) => db.prepare('SELECT * FROM cards WHERE id = ?').get(id);
const rule = (r) => ins(`INSERT INTO automations (id, board_id, trigger, trigger_list_id, trigger_value, conditions, action, action_value, enabled, created_at)
  VALUES (@id, 'b', @trigger, @list, @tv, @conditions, @action, @value, 1, 'x')`,
{ list: null, tv: null, value: null, conditions: '[]', ...r });

beforeAll(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-auto-'));
  process.env.NODE_ENV = 'test';
  ({ db } = await import('../../server/db.js'));
  auto = await import('../../server/automations.js');
  ins("INSERT INTO users (id, username, display_name, role, created_at) VALUES ('u', 'sam', 'Sam', 'user', 'x')");
  ins("INSERT INTO boards (id, name, created_at, owner_id) VALUES ('b', 'B', 'x', 'u')");
  ins("INSERT INTO lists (id, board_id, name, position) VALUES ('todo', 'b', 'Todo', 0), ('done', 'b', 'Done', 1)");
  ins("INSERT INTO labels (id, board_id, name, color) VALUES ('urgent', 'b', 'Urgent', '#f00')");
});

beforeEach(() => {
  for (const t of ['automation_runs', 'automations', 'cards', 'notifications']) ins(`DELETE FROM ${t}`);
});

const addCard = (id, extra = {}) => ins(`INSERT INTO cards (id, list_id, title, due_date, completed, updated_at, created_at, priority)
  VALUES (@id, @list, @title, @due, @done, @updated, 'x', @priority)`,
{ id, list: 'todo', title: id, due: null, done: 0, updated: new Date().toISOString(), priority: 0, ...extra });

describe('conditions', () => {
  it('only run event rules on cards that match', () => {
    addCard('a'); addCard('b2');
    ins("INSERT INTO card_labels (card_id, label_id) VALUES ('a', 'urgent')");
    rule({ id: 'r', trigger: 'card_completed', conditions: JSON.stringify([{ type: 'has_label', value: 'urgent' }]), action: 'move_to_list', value: 'done' });
    auto.runAutomations('card_completed', { cardId: 'a' });
    auto.runAutomations('card_completed', { cardId: 'b2' });
    expect(card('a').list_id).toBe('done');
    expect(card('b2').list_id).toBe('todo');
  });
  it('combine with AND', () => {
    addCard('c', { priority: 3 });
    expect(auto.matches([{ type: 'priority_at_least', value: '3' }, { type: 'unassigned' }], { ...card('c'), board_id: 'b' })).toBe(true);
    expect(auto.matches([{ type: 'priority_at_least', value: '4' }, { type: 'unassigned' }], { ...card('c'), board_id: 'b' })).toBe(false);
  });
});

describe('scheduled rules', () => {
  const at = new Date(2026, 11, 7, 10); // Monday 7 Dec 2026, 10:00
  it('act once per card when a card is due soon', () => {
    addCard('soon', { due: '2026-12-08' }); addCard('later', { due: '2026-12-30' });
    rule({ id: 'r', trigger: 'due_soon', tv: '2', action: 'set_priority', value: '4' });
    expect(auto.runScheduledAutomations(at)).toBe(1);
    expect(card('soon').priority).toBe(4);
    expect(card('later').priority).toBe(0);
    ins("UPDATE cards SET priority = 0 WHERE id = 'soon'");
    expect(auto.runScheduledAutomations(at)).toBe(0); // already handled for this due date
  });
  it('act on overdue and stale cards', () => {
    addCard('late', { due: '2026-12-01' });
    addCard('stale', { updated: new Date(2026, 10, 1).toISOString() });
    rule({ id: 'o', trigger: 'overdue', action: 'add_label', value: 'urgent' });
    rule({ id: 'i', trigger: 'inactive', tv: '14', action: 'archive' });
    auto.runScheduledAutomations(at);
    expect(db.prepare("SELECT label_id FROM card_labels WHERE card_id = 'late'").pluck().get()).toBe('urgent');
    expect(card('stale').archived).toBe(1);
  });
  it('run calendar rules once on the right day and hour, for cards that match', () => {
    addCard('d1', { list: 'done', done: 1 }); addCard('t1');
    rule({ id: 's', trigger: 'schedule', tv: JSON.stringify({ every: 'week', day: 1, hour: 9 }), list: 'done', action: 'archive' });
    expect(auto.runScheduledAutomations(new Date(2026, 11, 7, 8))).toBe(0); // before 09:00
    expect(auto.runScheduledAutomations(at)).toBe(1);
    expect(card('d1').archived).toBe(1);
    expect(card('t1').archived).toBe(0);
    addCard('d2', { list: 'done', done: 1 });
    expect(auto.runScheduledAutomations(new Date(2026, 11, 7, 15))).toBe(0); // already ran today
    expect(auto.runScheduledAutomations(new Date(2026, 11, 8, 10))).toBe(0); // Tuesday
  });
  it('notify card members', () => {
    addCard('n', { due: '2026-12-01' });
    ins("INSERT INTO card_members (card_id, user_id) VALUES ('n', 'u')");
    rule({ id: 'm', trigger: 'overdue', action: 'notify_members', value: 'Overdue' });
    auto.runScheduledAutomations(at);
    expect(db.prepare("SELECT text FROM notifications WHERE user_id = 'u'").pluck().get()).toBe('Overdue: "n"');
  });
});

describe('scheduleDue and describeSchedule', () => {
  it('reads schedules', () => {
    expect(auto.scheduleDue({ every: 'month', day: 1, hour: 0 }, null, new Date(2026, 11, 1, 0, 5))).toBe(true);
    expect(auto.scheduleDue({ every: 'month', day: 1, hour: 0 }, null, new Date(2026, 11, 2))).toBe(false);
    expect(describeSchedule({ every: 'week', day: 1, hour: 9 })).toBe('every Monday at 09:00');
    expect(describeSchedule({ every: 'month', day: 2, hour: 18 })).toBe('on the 2nd of every month at 18:00');
  });
});

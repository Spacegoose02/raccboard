import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { describeChange, groupByDay } from '../../client/src/activity.js';

describe('activity change text', () => {
  it('describes a field change in one line', () => {
    expect(describeChange({ field: 'due_date', old_value: '2026-11-01', new_value: '2026-11-08' })).toBe('Due date: 2026-11-01 → 2026-11-08');
    expect(describeChange({ field: 'title', old_value: null, new_value: 'New' })).toBe('Title: (empty) → New');
  });
  it('leaves descriptions and plain entries to other display', () => {
    expect(describeChange({ field: 'description', old_value: 'a', new_value: 'b' })).toBeNull();
    expect(describeChange({ text: 'joined this card' })).toBeNull();
  });
  it('shortens long values', () => {
    expect(describeChange({ field: 'title', old_value: 'x'.repeat(200), new_value: 'y' }).length).toBeLessThan(100);
  });
  it('groups entries by day, keeping order', () => {
    const at = (d, h) => new Date(2026, 10, d, h).toISOString();
    const g = groupByDay([{ created_at: at(3, 9) }, { created_at: at(3, 8) }, { created_at: at(2, 20) }]);
    expect(g.map((x) => [x.day, x.items.length])).toEqual([['2026-11-03', 2], ['2026-11-02', 1]]);
  });
});

describe('audit log storage', () => {
  let db; let logActivity; let boardActivity;
  const who = { name: 'Sam', id: null };
  beforeAll(async () => {
    process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-activity-'));
    ({ db, logActivity, boardActivity } = await import('../../server/db.js'));
    db.prepare("INSERT INTO boards (id, name, created_at) VALUES ('b1', 'Board', '2026-01-01')").run();
    db.prepare("INSERT INTO lists (id, board_id, name) VALUES ('l1', 'b1', 'Todo')").run();
    db.prepare("INSERT INTO cards (id, list_id, title, created_at, updated_at) VALUES ('c1', 'l1', 'Paint', '2026-01-01', '2026-01-01')").run();
  });

  it('records the card title and old/new values', () => {
    logActivity('b1', 'c1', who, 'set the due date', { field: 'due_date', from: null, to: '2026-12-01' });
    const [a] = boardActivity('b1').items;
    expect(a).toMatchObject({ card_id: 'c1', card_title: 'Paint', field: 'due_date', old_value: null, new_value: '2026-12-01', actor: 'Sam' });
  });

  it('keeps history after the card is deleted', () => {
    logActivity('b1', 'c1', who, 'deleted the card "Paint"');
    db.prepare("DELETE FROM cards WHERE id = 'c1'").run();
    const items = boardActivity('b1').items;
    expect(items.length).toBe(2);
    expect(items.every((a) => a.card_id === null && a.card_title === 'Paint')).toBe(true);
  });

  it('pages newest first without repeating rows', () => {
    for (let i = 0; i < 7; i++) logActivity('b1', null, who, `step ${i}`);
    const seen = [];
    let before = null;
    do {
      const page = boardActivity('b1', { limit: 3, before });
      seen.push(...page.items.map((a) => a.id));
      before = page.next;
    } while (before);
    expect(seen.length).toBe(9);
    expect(new Set(seen).size).toBe(9);
  });

  it('filters to card entries', () => {
    expect(boardActivity('b1', { cardsOnly: true }).items.length).toBe(2);
  });
});

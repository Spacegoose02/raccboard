import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

let csv; let db;
beforeAll(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-csv-'));
  ({ db } = await import('../../server/db.js'));
  csv = await import('../../server/csv.js');
  db.prepare("INSERT INTO users (id, username, display_name, role, created_at) VALUES ('u1', 'sam', 'Sam Smith', 'user', 'x')").run();
  db.prepare("INSERT INTO boards (id, name, created_at, owner_id) VALUES ('b1', 'B', 'x', 'u1')").run();
  db.prepare("INSERT INTO lists (id, board_id, name, position) VALUES ('l1', 'b1', 'To do', 0)").run();
});

describe('CSV text', () => {
  it('round-trips quotes, commas and line breaks', () => {
    const rows = [['a', 'b,c'], ['say "hi"', 'two\nlines']];
    expect(csv.parseCsv(csv.toCsv(rows))).toEqual(rows);
  });
  it('defuses spreadsheet formulas on export', () => {
    expect(csv.toCsv([['=SUM(A1)', '+1', 'ok']])).toBe("'=SUM(A1),'+1,ok\r\n");
  });
  it('reads semicolon files, a BOM and LF endings, skipping blank lines', () => {
    expect(csv.parseCsv('﻿Title;List\nOne;Todo\n\nTwo;Done\n')).toEqual([['Title', 'List'], ['One', 'Todo'], ['Two', 'Done']]);
  });
  it('maps common header names', () => {
    expect(csv.mapHeader(['Name', 'Status', 'Assignee', 'Deadline', 'Tags'])).toEqual({ title: 0, list: 1, members: 2, due_date: 3, labels: 4 });
  });
  it('normalises dates', () => {
    expect(csv.cleanDate('2026-12-24')).toBe('2026-12-24');
    expect(csv.cleanDate('2026-12-24 09:30')).toBe('2026-12-24T09:30');
    expect(csv.cleanDate('soon')).toBeNull();
    expect(csv.cleanDate('')).toBeNull();
  });
});

describe('import and export', () => {
  const who = { name: 'Sam', id: 'u1' };
  it('imports cards, matching lists, labels and members, and creating what is missing', () => {
    const text = 'Title,List,Labels,Members,Due date,Completed,Priority\n'
      + 'Paint,to do,Urgent; House,sam,2026-12-24,no,high\n'
      + 'Sand,Doing,House,Nobody,,yes,\n'
      + ',Doing,,,,,\n';
    const r = csv.importCsv('b1', text, who);
    expect(r).toEqual({ cards: 2, lists: 1, labels: 2, skipped: 1 });
    const paint = db.prepare("SELECT * FROM cards WHERE title = 'Paint'").get();
    expect(paint).toMatchObject({ list_id: 'l1', due_date: '2026-12-24', completed: 0, priority: 3 });
    expect(db.prepare('SELECT COUNT(*) FROM card_labels WHERE card_id = ?').pluck().get(paint.id)).toBe(2);
    expect(db.prepare('SELECT user_id FROM card_members WHERE card_id = ?').pluck().all(paint.id)).toEqual(['u1']);
    expect(db.prepare("SELECT completed FROM cards WHERE title = 'Sand'").pluck().get()).toBe(1);
  });
  it('exports what it imported', () => {
    const rows = csv.parseCsv(csv.boardCsv('b1'));
    expect(rows[0]).toEqual(csv.CSV_COLUMNS);
    const paint = rows.find((r) => r[1] === 'Paint');
    expect(paint.slice(0, 9)).toEqual(['To do', 'Paint', '', 'Urgent; House', 'sam', '', '2026-12-24', 'no', 'high']);
  });
  it('refuses files without a title column', () => {
    expect(() => csv.importCsv('b1', 'List\nTodo\n', who)).toThrow(/Title/);
  });
});

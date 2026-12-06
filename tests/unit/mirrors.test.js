import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { roadmapModel } from '../../client/src/roadmap.js';

let db; let mirrors;
const owner = { id: 'u1', role: 'user' };
const stranger = { id: 'u2', role: 'user' };

beforeAll(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-mirrors-'));
  ({ db } = await import('../../server/db.js'));
  mirrors = await import('../../server/mirrors.js');
  const run = (sql) => db.prepare(sql).run();
  run("INSERT INTO users (id, username, display_name, role, created_at) VALUES ('u1', 'sam', 'Sam', 'user', 'x'), ('u2', 'kim', 'Kim', 'user', 'x')");
  run("INSERT INTO boards (id, name, created_at, owner_id, position) VALUES ('home', 'Home', 'x', 'u1', 0), ('work', 'Work', 'x', 'u1', 1)");
  run("INSERT INTO board_shares (id, board_id, user_id, role, created_at) VALUES ('s', 'work', 'u2', 'viewer', 'x')");
  run("INSERT INTO lists (id, board_id, name, position) VALUES ('hl', 'home', 'Todo', 0), ('wl', 'work', 'Inbox', 0)");
  run(`INSERT INTO cards (id, list_id, title, start_date, due_date, created_at, updated_at) VALUES
    ('epic', 'hl', 'Kitchen', NULL, NULL, 'x', 'x'), ('sub1', 'hl', 'Tiles', '2026-12-01', '2026-12-05', 'x', 'x'),
    ('sub2', 'hl', 'Paint', '2026-12-10', '2026-12-12', 'x', 'x'), ('loose', 'hl', 'No dates', NULL, NULL, 'x', 'x')`);
  run("UPDATE cards SET parent_id = 'epic' WHERE id IN ('sub1', 'sub2')");
  run("UPDATE cards SET completed = 1 WHERE id = 'sub1'");
  run("INSERT INTO card_mirrors (id, card_id, board_id, list_id, position, created_at) VALUES ('m1', 'sub2', 'work', 'wl', 0, 'x')");
});

describe('mirrored cards', () => {
  it('show on the other board in the mirror\'s list, marked with their home board', () => {
    const [c] = mirrors.mirroredCards('work', owner);
    expect(c).toMatchObject({ id: 'sub2', mirror_id: 'm1', list_id: 'wl', origin_board_id: 'home', origin_board_name: 'Home', label_ids: [] });
  });
  it('are hidden from people who cannot open the home board', () => {
    expect(mirrors.mirroredCards('work', stranger)).toEqual([]);
  });
  it('are listed on the card for boards the viewer can open', () => {
    expect(mirrors.cardMirrors('sub2', owner).map((m) => m.board_name)).toEqual(['Work']);
    expect(mirrors.cardMirrors('sub2', stranger).map((m) => m.board_name)).toEqual(['Work']);
  });
  it('go away with the card', () => {
    db.prepare("INSERT INTO cards (id, list_id, title, created_at, updated_at) VALUES ('tmp', 'hl', 'Tmp', 'x', 'x')").run();
    db.prepare("INSERT INTO card_mirrors (id, card_id, board_id, list_id, created_at) VALUES ('m2', 'tmp', 'work', 'wl', 'x')").run();
    db.prepare("DELETE FROM cards WHERE id = 'tmp'").run();
    expect(db.prepare("SELECT COUNT(*) FROM card_mirrors WHERE id = 'm2'").pluck().get()).toBe(0);
  });
});

describe('roadmap', () => {
  it('spans epics over their sub-cards and skips undated cards', () => {
    const [home] = mirrors.roadmap(owner);
    const epic = home.items.find((i) => i.id === 'epic');
    expect(epic).toMatchObject({ epic: true, start: '2026-12-01', end: '2026-12-12', progress: 0.5 });
    expect(home.items.some((i) => i.id === 'loose')).toBe(false);
  });
  it('only covers boards you can see', () => {
    expect(mirrors.roadmap(stranger).map((b) => b.id)).toEqual([]);
  });
  it('lays out epics with their sub-cards beneath', () => {
    const m = roadmapModel(mirrors.roadmap(owner), '2026-12-01');
    expect(m.rows.map((r) => (r.kind === 'board' ? `#${r.board.name}` : `${r.child ? '-' : ''}${r.item.id}`))).toEqual(['#Home', 'epic', '-sub1', '-sub2']);
    expect(m.days).toBeGreaterThanOrEqual(61);
  });
});

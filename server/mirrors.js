// @ts-check
// Mirrored cards (one card shown on several boards) and the cross-board roadmap.
import express from 'express';
import { db, uuid, now, logActivity } from './db.js';
import { assertBoard, boardRole, RANK, VISIBLE_BOARDS_SQL, visibleParams } from './access.js';

export const mirrorsRouter = express.Router();

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const MAX_MIRRORS = 20;

/** @param {string} id */
const cardWithBoard = (id) => db.prepare('SELECT c.*, l.board_id FROM cards c JOIN lists l ON l.id = c.list_id WHERE c.id = ?').get(id) || fail(404, 'Card not found');

// Mirrors of a card on boards this user can open.
/** @param {string} cardId @param {any} user */
export function cardMirrors(cardId, user) {
  return db.prepare(`SELECT m.*, b.name AS board_name, l.name AS list_name FROM card_mirrors m
    JOIN boards b ON b.id = m.board_id JOIN lists l ON l.id = m.list_id WHERE m.card_id = ? ORDER BY b.name COLLATE NOCASE`)
    .all(cardId).filter((m) => boardRole(m.board_id, user));
}

// Cards mirrored onto a board, as rows shaped like the board's own cards. Only cards whose home board
// the viewer can open are included; labels belong to the home board, so they're left off.
/** @param {string} boardId @param {any} user */
export function mirroredCards(boardId, user) {
  return db.prepare(`SELECT c.*, m.id AS mirror_id, m.list_id AS list_id, m.position AS position,
      hl.board_id AS origin_board_id, hb.name AS origin_board_name,
      (SELECT COUNT(*) FROM comments WHERE card_id = c.id) AS comment_count,
      (SELECT COUNT(*) FROM attachments WHERE card_id = c.id) AS attachment_count,
      (SELECT COUNT(*) FROM checklist_items i JOIN checklists cl ON cl.id = i.checklist_id WHERE cl.card_id = c.id) AS check_total,
      (SELECT COUNT(*) FROM checklist_items i JOIN checklists cl ON cl.id = i.checklist_id WHERE cl.card_id = c.id AND i.done = 1) AS check_done,
      (SELECT json_group_array(user_id) FROM card_members WHERE card_id = c.id) AS member_ids
    FROM card_mirrors m JOIN cards c ON c.id = m.card_id JOIN lists hl ON hl.id = c.list_id JOIN boards hb ON hb.id = hl.board_id
    JOIN lists ml ON ml.id = m.list_id
    WHERE m.board_id = ? AND c.archived = 0 AND hl.archived = 0 AND ml.archived = 0 ORDER BY m.position`).all(boardId)
    .filter((c) => boardRole(c.origin_board_id, user))
    .map((c) => ({ ...c, member_ids: JSON.parse(c.member_ids), label_ids: [], blocked_by: [], image_ids: [], field_values: {}, sub_total: 0, sub_done: 0 }));
}

// { board_id, list_id }: show the card on another board too. Needs editor on both boards.
mirrorsRouter.post('/cards/:id/mirrors', (req, res) => {
  const card = cardWithBoard(req.params.id);
  assertBoard(card.board_id, 'editor');
  const list = db.prepare('SELECT * FROM lists WHERE id = ? AND archived = 0').get(String(req.body?.list_id || '')) || fail(400, 'Choose a list to mirror the card into');
  if (req.body?.board_id && req.body.board_id !== list.board_id) fail(400, 'That list is on another board');
  if (list.board_id === card.board_id) fail(400, 'The card already lives on this board');
  assertBoard(list.board_id, 'editor');
  if (db.prepare('SELECT 1 FROM card_mirrors WHERE card_id = ? AND board_id = ?').get(card.id, list.board_id)) fail(409, 'The card is already mirrored on that board');
  if (db.prepare('SELECT COUNT(*) FROM card_mirrors WHERE card_id = ?').pluck().get(card.id) >= MAX_MIRRORS) fail(400, `A card can be mirrored on at most ${MAX_MIRRORS} boards`);
  const id = uuid();
  const pos = db.prepare(`SELECT MAX(p) FROM (SELECT MAX(position) AS p FROM cards WHERE list_id = ? UNION ALL SELECT MAX(position) FROM card_mirrors WHERE list_id = ?)`).pluck().get(list.id, list.id);
  db.transaction(() => {
    db.prepare('INSERT INTO card_mirrors (id, card_id, board_id, list_id, position, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, card.id, list.board_id, list.id, (pos ?? -1) + 1, req.user.id, now());
    const boardName = db.prepare('SELECT name FROM boards WHERE id = ?').pluck().get(list.board_id);
    logActivity(card.board_id, card.id, req.who, `mirrored this card to "${boardName}"`);
    logActivity(list.board_id, null, req.who, `mirrored "${card.title.slice(0, 200)}" into ${list.name}`);
  })();
  res.status(201).json(cardMirrors(card.id, req.user));
});

/** @param {string} id */
const getMirror = (id) => db.prepare('SELECT * FROM card_mirrors WHERE id = ?').get(id) || fail(404, 'Mirror not found');

// Editors of either board can remove a mirror; the card itself stays on its home board.
mirrorsRouter.delete('/mirrors/:id', (req, res) => {
  const m = getMirror(req.params.id);
  const home = cardWithBoard(m.card_id);
  const can = (b) => (RANK[boardRole(b, req.user)] || 0) >= RANK.editor;
  if (!can(m.board_id) && !can(home.board_id)) assertBoard(m.board_id, 'editor');
  assertBoard(m.board_id, 'viewer'); // marks the board as changed for live updates
  db.prepare('DELETE FROM card_mirrors WHERE id = ?').run(m.id);
  res.status(204).end();
});

// { list_id, index }: move a mirror within its board. index counts the list's cards and mirrors together.
mirrorsRouter.post('/mirrors/:id/move', (req, res) => {
  const m = getMirror(req.params.id);
  assertBoard(m.board_id, 'editor');
  const list = db.prepare('SELECT * FROM lists WHERE id = ? AND board_id = ?').get(String(req.body?.list_id || m.list_id), m.board_id) || fail(400, 'Mirrors stay on their board');
  db.transaction(() => {
    const items = db.prepare(`SELECT 'card' AS kind, id, position FROM cards WHERE list_id = ? AND archived = 0
      UNION ALL SELECT 'mirror', id, position FROM card_mirrors WHERE list_id = ? AND id != ? ORDER BY position`).all(list.id, list.id, m.id);
    const index = Math.max(0, Math.min(items.length, Number.isInteger(req.body?.index) ? req.body.index : items.length));
    items.splice(index, 0, { kind: 'mirror', id: m.id, position: 0 });
    const upCard = db.prepare('UPDATE cards SET position = ? WHERE id = ?');
    const upMirror = db.prepare('UPDATE card_mirrors SET position = ?, list_id = ? WHERE id = ?');
    items.forEach((it, i) => (it.kind === 'card' ? upCard.run(i, it.id) : upMirror.run(i, list.id, it.id)));
  })();
  res.json(getMirror(m.id));
});

/* ---------- Cross-board roadmap ---------- */

// Every dated card and every parent card ("epic") on the boards you can see, one row group per board.
// Epics without their own dates span their sub-cards' dates.
/** @param {any} user */
export function roadmap(user) {
  const boards = db.prepare(`SELECT b.id, b.name, b.color FROM boards b WHERE ${VISIBLE_BOARDS_SQL} AND b.archived = 0 AND b.completed_at IS NULL
    ORDER BY b.position, b.created_at`).all(...visibleParams(user));
  const cardsOf = db.prepare(`SELECT c.id, c.title, c.start_date, c.due_date, c.completed, c.parent_id, l.name AS list_name,
      (SELECT COUNT(*) FROM cards s WHERE s.parent_id = c.id AND s.archived = 0) AS sub_total,
      (SELECT COUNT(*) FROM cards s WHERE s.parent_id = c.id AND s.archived = 0 AND s.completed = 1) AS sub_done,
      (SELECT MIN(COALESCE(s.start_date, s.due_date)) FROM cards s WHERE s.parent_id = c.id AND s.archived = 0) AS sub_start,
      (SELECT MAX(COALESCE(s.due_date, s.start_date)) FROM cards s WHERE s.parent_id = c.id AND s.archived = 0) AS sub_end
    FROM cards c JOIN lists l ON l.id = c.list_id
    WHERE l.board_id = ? AND c.archived = 0 AND l.archived = 0 AND COALESCE(c.is_template, 0) = 0
    ORDER BY l.position, c.position`);
  return boards.map((b) => {
    const items = [];
    for (const c of cardsOf.all(b.id)) {
      const epic = c.sub_total > 0;
      let start = c.start_date || c.due_date || (epic ? c.sub_start : null);
      let end = c.due_date || c.start_date || (epic ? c.sub_end : null);
      if (!start && !end) continue;
      start = (start || end).slice(0, 10);
      end = (end || start).slice(0, 10);
      if (end < start) [start, end] = [end, start];
      items.push({ id: c.id, title: c.title, list_name: c.list_name, start, end, completed: !!c.completed, epic,
        progress: epic ? c.sub_done / c.sub_total : (c.completed ? 1 : 0), parent_id: c.parent_id });
    }
    return { ...b, items };
  }).filter((b) => b.items.length);
}

mirrorsRouter.get('/roadmap', (req, res) => {
  const epicsOnly = req.query.epics === '1';
  res.json(roadmap(req.user).map((b) => ({ ...b, items: epicsOnly ? b.items.filter((i) => i.epic) : b.items })).filter((b) => b.items.length));
});

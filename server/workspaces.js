// @ts-check
// Workspaces: each person's own folders for grouping boards on the home screen. They don't change
// who can open a board; two people can file the same shared board in different workspaces.
import express from 'express';
import { db, uuid, now } from './db.js';
import { boardRole } from './access.js';

export const workspacesRouter = express.Router();

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const cleanName = (v) => String(v ?? '').trim().slice(0, 80);
const MAX_WORKSPACES = 100;

/** @param {string} userId */
export const listWorkspaces = (userId) => db.prepare(`SELECT w.*, (SELECT COUNT(*) FROM workspace_boards wb WHERE wb.workspace_id = w.id) AS board_count
  FROM workspaces w WHERE w.user_id = ? ORDER BY w.position, w.created_at`).all(userId);

/** @param {string} id @param {string} userId */
function getWorkspace(id, userId) {
  return db.prepare('SELECT * FROM workspaces WHERE id = ? AND user_id = ?').get(id, userId) || fail(404, 'Workspace not found');
}

workspacesRouter.get('/workspaces', (req, res) => res.json(listWorkspaces(req.user.id)));

workspacesRouter.post('/workspaces', (req, res) => {
  const name = cleanName(req.body?.name) || fail(400, 'Give the workspace a name');
  const count = db.prepare('SELECT COUNT(*) FROM workspaces WHERE user_id = ?').pluck().get(req.user.id);
  if (count >= MAX_WORKSPACES) fail(400, `You can have at most ${MAX_WORKSPACES} workspaces`);
  const id = uuid();
  const position = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 FROM workspaces WHERE user_id = ?').pluck().get(req.user.id);
  db.prepare('INSERT INTO workspaces (id, user_id, name, position, created_at) VALUES (?, ?, ?, ?, ?)').run(id, req.user.id, name, position, now());
  res.status(201).json(getWorkspace(id, req.user.id));
});

// { name?, collapsed?, index? } — index moves the workspace to that place in your list.
workspacesRouter.patch('/workspaces/:id', (req, res) => {
  const ws = getWorkspace(req.params.id, req.user.id);
  const b = req.body || {};
  db.transaction(() => {
    if ('name' in b) db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(cleanName(b.name) || ws.name, ws.id);
    if ('collapsed' in b) db.prepare('UPDATE workspaces SET collapsed = ? WHERE id = ?').run(b.collapsed ? 1 : 0, ws.id);
    if (Number.isInteger(b.index)) {
      const ids = db.prepare('SELECT id FROM workspaces WHERE user_id = ? AND id != ? ORDER BY position, created_at').pluck().all(req.user.id, ws.id);
      ids.splice(Math.max(0, Math.min(ids.length, b.index)), 0, ws.id);
      const upd = db.prepare('UPDATE workspaces SET position = ? WHERE id = ?');
      ids.forEach((id, i) => upd.run(i, id));
    }
  })();
  res.json(getWorkspace(ws.id, req.user.id));
});

// Deleting a workspace keeps its boards; they go back to "Your boards".
workspacesRouter.delete('/workspaces/:id', (req, res) => {
  const ws = getWorkspace(req.params.id, req.user.id);
  db.prepare('DELETE FROM workspaces WHERE id = ?').run(ws.id);
  res.status(204).end();
});

// { workspace_id: id | null } files one of your boards in a workspace (null takes it out).
workspacesRouter.put('/boards/:id/workspace', (req, res) => {
  // Personal filing: checked with boardRole, not assertBoard, so it isn't broadcast or sent to webhooks.
  if (!boardRole(req.params.id, req.user)) fail(404, 'Board not found');
  const target = req.body?.workspace_id ? getWorkspace(String(req.body.workspace_id), req.user.id) : null;
  db.transaction(() => {
    db.prepare('DELETE FROM workspace_boards WHERE user_id = ? AND board_id = ?').run(req.user.id, req.params.id);
    if (target) db.prepare('INSERT INTO workspace_boards (user_id, board_id, workspace_id) VALUES (?, ?, ?)').run(req.user.id, req.params.id, target.id);
  })();
  res.json({ board_id: req.params.id, workspace_id: target?.id || null });
});

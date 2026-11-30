import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { canComment, canEdit, canManage, roleBadge } from '../../client/src/roles.js';

describe('client role helpers', () => {
  it('orders viewer < commenter < editor < admin = owner', () => {
    expect([canComment('viewer'), canComment('commenter'), canComment('editor')]).toEqual([false, true, true]);
    expect([canEdit('commenter'), canEdit('editor'), canEdit('admin')]).toEqual([false, true, true]);
    expect([canManage('editor'), canManage('admin'), canManage('owner')]).toEqual([false, true, true]);
    expect(canEdit(undefined)).toBe(false);
  });
  it('badges everyone but admins and owners', () => {
    expect(roleBadge('commenter')).toContain('Commenter');
    expect(roleBadge('admin')).toBeNull();
  });
});

describe('server board roles', () => {
  let db; let access;
  const user = (id, role = 'user') => ({ id, role });
  beforeAll(async () => {
    process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-roles-'));
    ({ db } = await import('../../server/db.js'));
    access = await import('../../server/access.js');
    const ins = db.prepare("INSERT INTO users (id, username, display_name, role, created_at) VALUES (?, ?, ?, ?, 'x')");
    ins.run('o', 'owner', 'Owner', 'user');
    ins.run('g', 'guest', 'Guest', 'guest');
    ins.run('u', 'user', 'User', 'user');
    db.prepare("INSERT INTO boards (id, name, created_at, owner_id) VALUES ('b', 'B', 'x', 'o')").run();
  });
  const share = (userId, role) => db.prepare(`INSERT INTO board_shares (id, board_id, user_id, role, created_at) VALUES (?, 'b', ?, ?, 'x')
    ON CONFLICT (board_id, user_id) WHERE user_id IS NOT NULL DO UPDATE SET role = excluded.role`).run(`${userId}-${role}`, userId, role);

  it('treats legacy owner shares as admins', () => {
    expect(access.effectiveRole('owner', user('u'))).toBe('admin');
    expect(access.effectiveRole('nonsense', user('u'))).toBeNull();
  });
  it('caps guests at editor', () => {
    share('g', 'admin');
    expect(access.boardRole('b', user('g', 'guest'))).toBe('editor');
    expect(access.boardRole('b', user('o'))).toBe('owner');
  });
  it('gives commenters their own level', () => {
    share('u', 'commenter');
    expect(access.boardRole('b', user('u'))).toBe('commenter');
    expect(access.RANK.commenter).toBeGreaterThan(access.RANK.viewer);
    expect(access.RANK.commenter).toBeLessThan(access.RANK.editor);
  });
  it('refuses guests where only members may act', () => {
    expect(() => access.assertNotGuest(user('g', 'guest'))).toThrow(/Guests cannot/);
    expect(() => access.assertNotGuest(user('u'))).not.toThrow();
  });
  it('marks the one-time role conversion as done', () => {
    expect(db.prepare("SELECT value FROM app_settings WHERE key = 'board_roles_v2'").pluck().get()).toBe('1');
  });
});

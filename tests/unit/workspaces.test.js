import { describe, expect, it } from 'vitest';
import { groupBoards } from '../../client/src/workspaces.js';

describe('groupBoards', () => {
  const ws = [{ id: 'w1', name: 'Home' }, { id: 'w2', name: 'Work' }];
  const boards = [
    { id: 'a', my_role: 'owner', workspace_id: 'w2' },
    { id: 'b', my_role: 'owner', workspace_id: null },
    { id: 'c', my_role: 'editor', workspace_id: 'w2' },
    { id: 'd', my_role: 'viewer' },
    { id: 'e', my_role: 'owner', workspace_id: 'gone' },
  ];
  const g = groupBoards(boards, ws);
  it('keeps workspace order and files boards into them', () => {
    expect(g.workspaces.map((w) => [w.id, w.boards.map((b) => b.id)])).toEqual([['w1', []], ['w2', ['a', 'c']]]);
  });
  it('leaves unfiled boards in Your boards or Shared, including ones from a deleted workspace', () => {
    expect(g.mine.map((b) => b.id)).toEqual(['b', 'e']);
    expect(g.shared.map((b) => b.id)).toEqual(['d']);
  });
  it('does not mutate the workspaces passed in', () => expect(ws[0].boards).toBeUndefined());
});

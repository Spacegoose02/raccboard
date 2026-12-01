import { describe, expect, it } from 'vitest';
import { dropIndex, laneMoves } from '../../client/src/lanes.js';

const card = { id: 'c1' };

describe('laneMoves', () => {
  it('swaps a member or label', () => {
    expect(laneMoves('member', 'u1', 'u2', card)).toEqual([
      { method: 'del', path: '/cards/c1/members/u1' }, { method: 'put', path: '/cards/c1/members/u2' }]);
    expect(laneMoves('label', 'none', 'l1', card)).toEqual([{ method: 'put', path: '/cards/c1/labels/l1' }]);
    expect(laneMoves('label', 'l1', 'none', card)).toEqual([{ method: 'del', path: '/cards/c1/labels/l1' }]);
  });
  it('sets priority, sprint and parent', () => {
    expect(laneMoves('priority', '0', '4', card)).toEqual([{ method: 'patch', path: '/cards/c1', body: { priority: 4 } }]);
    expect(laneMoves('sprint', 's1', 'none', card)[0].body).toEqual({ sprint_id: null });
    expect(laneMoves('parent', 'none', 'p1', card)[0].body).toEqual({ parent_id: 'p1' });
  });
  it('does nothing within a lane or for a parent card in its own lane', () => {
    expect(laneMoves('member', 'u1', 'u1', card)).toEqual([]);
    expect(laneMoves('parent', 'c1', 'p2', card)).toEqual([]);
    expect(laneMoves('parent', 'none', 'c1', card)).toEqual([]);
  });
});

describe('dropIndex', () => {
  it('lands after the lane\'s last card in the list', () => {
    expect(dropIndex(['a', 'b', 'c', 'd'], ['b'], 'x')).toBe(2);
    expect(dropIndex(['a', 'b'], [], 'x')).toBe(2);
  });
  it('ignores the dragged card\'s own spot', () => {
    expect(dropIndex(['x', 'a', 'b'], ['a'], 'x')).toBe(1);
  });
});

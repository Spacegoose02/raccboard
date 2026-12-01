// What dropping a card into another swimlane means: the API calls that give it the new lane's value.
// Lane keys are a person, label, priority, sprint or parent card id, or 'none' for the catch-all lane.
// Returns [{ method, path, body? }].
export function laneMoves(by, fromKey, toKey, card) {
  if (fromKey === toKey) return [];
  const id = card.id;
  const none = (k) => k === 'none';
  switch (by) {
    case 'member':
    case 'label': {
      const kind = by === 'member' ? 'members' : 'labels';
      const calls = [];
      if (!none(fromKey)) calls.push({ method: 'del', path: `/cards/${id}/${kind}/${fromKey}` });
      if (!none(toKey)) calls.push({ method: 'put', path: `/cards/${id}/${kind}/${toKey}` });
      return calls;
    }
    case 'priority':
      return [{ method: 'patch', path: `/cards/${id}`, body: { priority: Number(toKey) } }];
    case 'sprint':
      return [{ method: 'patch', path: `/cards/${id}`, body: { sprint_id: none(toKey) ? null : toKey } }];
    case 'parent':
      // A parent card shows in its own lane; it can't become its own sub-card.
      if (toKey === id) return [];
      if (fromKey === id) return [];
      return [{ method: 'patch', path: `/cards/${id}`, body: { parent_id: none(toKey) ? null : toKey } }];
    default:
      return [];
  }
}

// Where a card dropped into a lane cell should go in the list: just after that lane's last card in
// the list (so it lands next to its new lane-mates), or at the end when the cell is empty.
export function dropIndex(column, laneCardIds, cardId) {
  const rest = column.filter((c) => c !== cardId);
  let last = -1;
  rest.forEach((c, i) => { if (laneCardIds.includes(c)) last = i; });
  return last === -1 ? rest.length : last + 1;
}

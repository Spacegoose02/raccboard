// Split active boards into your workspaces (in order) and the unfiled "Your boards" / "Shared with you".
export function groupBoards(boards, workspaces) {
  const byId = new Map(workspaces.map((w) => [w.id, { ...w, boards: [] }]));
  const mine = [];
  const shared = [];
  for (const b of boards) {
    const ws = b.workspace_id && byId.get(b.workspace_id);
    if (ws) ws.boards.push(b);
    else if (b.my_role === 'owner') mine.push(b);
    else shared.push(b);
  }
  return { workspaces: [...byId.values()], mine, shared };
}

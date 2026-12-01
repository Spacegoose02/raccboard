// Board roles, lowest to highest: viewer < commenter < editor < admin; the owner counts as an admin.
export const RANK = { viewer: 1, commenter: 2, editor: 3, admin: 4, owner: 4 };

export const BOARD_ROLES = [
  { id: 'viewer', label: 'Viewer', hint: 'can read the board' },
  { id: 'commenter', label: 'Commenter', hint: 'can read and comment' },
  { id: 'editor', label: 'Editor', hint: 'can change lists and cards' },
  { id: 'admin', label: 'Admin', hint: 'can also share, rename and delete' },
];

const at = (role, level) => (RANK[role] || 0) >= RANK[level];
export const canComment = (role) => at(role, 'commenter');
export const canEdit = (role) => at(role, 'editor');
export const canManage = (role) => at(role, 'admin');

// Badge shown to people who aren't board admins.
export function roleBadge(role) {
  return { viewer: '👁 View only', commenter: '💬 Commenter', editor: '✎ Editor' }[role] || null;
}

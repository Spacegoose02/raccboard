// Where a tapped push notification should go, from its data payload.
export function pushTarget(data = {}) {
  if (data.board_id && data.card_id) return `/b/${data.board_id}/c/${data.card_id}`;
  if (data.board_id) return `/b/${data.board_id}`;
  return '/';
}

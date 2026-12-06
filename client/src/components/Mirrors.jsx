import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { canEdit as roleCanEdit } from '../roles.js';

// "🔗 Also on": boards this card is mirrored onto. It's the same card everywhere, so edits show on every board.
export function CardMirrors({ card, mirrors = [], run, readOnly }) {
  const [adding, setAdding] = useState(false);
  const [boards, setBoards] = useState([]);
  const [boardId, setBoardId] = useState('');
  const [lists, setLists] = useState([]);
  const [listId, setListId] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!adding) return;
    api.get('/boards').then((all) => setBoards(all.filter((b) => !b.archived && b.id !== card.board_id && roleCanEdit(b.my_role)
      && !mirrors.some((m) => m.board_id === b.id)))).catch((e) => setError(e.message));
  }, [adding, card.board_id, mirrors]);
  useEffect(() => {
    setLists([]); setListId('');
    if (boardId) api.get(`/boards/${boardId}`).then((d) => { setLists(d.lists); setListId(d.lists[0]?.id || ''); }).catch((e) => setError(e.message));
  }, [boardId]);

  const add = () => run(async () => {
    await api.post(`/cards/${card.id}/mirrors`, { board_id: boardId, list_id: listId });
    setAdding(false); setBoardId('');
  });

  if (readOnly && !mirrors.length) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h4>🔗 Also on other boards</h4>
        {!readOnly && !adding && <button className="btn" onClick={() => setAdding(true)}>Mirror to a board</button>}
      </div>
      {mirrors.length === 0 && !adding && <p className="muted small">Show this card on another board too. It stays one card: changes appear everywhere.</p>}
      <ul className="mirror-list">
        {mirrors.map((m) => (
          <li key={m.id}>
            <button className="link-btn" onClick={() => navigate(`/b/${m.board_id}/c/${card.id}`)}>{m.board_name}</button>
            <span className="muted small"> · {m.list_name}</span>
            {!readOnly && <button className="icon-btn" title="Remove from that board" aria-label={`Remove from ${m.board_name}`}
              onClick={() => run(() => api.del(`/mirrors/${m.id}`))}>✕</button>}
          </li>
        ))}
      </ul>
      {adding && (
        <div className="row mirror-add">
          <select value={boardId} onChange={(e) => setBoardId(e.target.value)} aria-label="Board">
            <option value="">Choose a board…</option>
            {boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          {boardId && (
            <select value={listId} onChange={(e) => setListId(e.target.value)} aria-label="List">
              {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          )}
          <button className="btn primary" disabled={!listId} onClick={add}>Mirror</button>
          <button className="btn" onClick={() => { setAdding(false); setBoardId(''); }}>Cancel</button>
        </div>
      )}
      {error && <p className="error small">{error}</p>}
    </section>
  );
}

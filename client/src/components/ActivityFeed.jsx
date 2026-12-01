import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { userById } from '../auth.js';
import { timeAgo } from '../dates.js';
import { navigate } from '../router.js';
import { describeChange, groupByDay } from '../activity.js';
import { Avatar } from './Avatar.jsx';

// One recorded change: a one-line "old → new", or a collapsible before/after for descriptions.
export function ChangeDetail({ entry }) {
  const line = describeChange(entry);
  if (line) return <div className="muted small change-line">{line}</div>;
  if (entry.field !== 'description') return null;
  return (
    <details className="change-block">
      <summary className="small muted">Show what changed</summary>
      <div className="change-cols">
        <div><div className="small muted">Before</div><pre>{entry.old_value || '(empty)'}</pre></div>
        <div><div className="small muted">After</div><pre>{entry.new_value || '(empty)'}</pre></div>
      </div>
    </details>
  );
}

// "moved this card from A to B" with "this card" turned into a link to the card (or its old title once deleted).
function EntryText({ entry, onOpen }) {
  if (!entry.card_title) return entry.text;
  const ref = entry.card_id
    ? <button className="link-btn" onClick={onOpen}>{entry.card_title}</button>
    : <span className="muted">{entry.card_title} (deleted)</span>;
  const i = entry.text.indexOf('this card');
  if (i < 0) return <>{entry.text} · {ref}</>;
  return <>{entry.text.slice(0, i)}{ref}{entry.text.slice(i + 9)}</>;
}

// Board activity feed: everything that happened on the board, newest first, filterable by person.
export default function ActivityFeed({ boardId, people = [], onClose }) {
  const [items, setItems] = useState([]);
  const [next, setNext] = useState(null);
  const [person, setPerson] = useState('');
  const [cardsOnly, setCardsOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async (before) => {
    setLoading(true);
    const q = new URLSearchParams();
    if (before) q.set('before', before);
    if (person) q.set('user', person);
    if (cardsOnly) q.set('cards', '1');
    try {
      const r = await api.get(`/boards/${boardId}/activity?${q}`);
      setItems((prev) => (before ? [...prev, ...r.items] : r.items));
      setNext(r.next);
      setError('');
    } catch (e) { setError(e.message); }
    setLoading(false);
  }, [boardId, person, cardsOnly]);
  useEffect(() => { load(null); }, [load]);

  const openCard = (a) => { if (a.card_id) { onClose(); navigate(`/b/${boardId}/c/${a.card_id}`); } };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal activity-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="section-head">
          <h3>🕘 Board activity</h3>
          <button className="icon-btn" onClick={onClose} title="Close">✕</button>
        </div>
        <div className="row activity-filters">
          <select value={person} onChange={(e) => setPerson(e.target.value)} aria-label="Filter by person">
            <option value="">Everyone</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.display_name}</option>)}
          </select>
          <label className="small"><input type="checkbox" checked={cardsOnly} onChange={(e) => setCardsOnly(e.target.checked)} /> Cards only</label>
        </div>
        {error && <p className="error">{error}</p>}
        {!loading && !items.length && !error && <p className="muted">Nothing has happened here yet.</p>}
        {groupByDay(items).map((g) => (
          <section key={g.day}>
            <h4 className="activity-day">{new Date(`${g.day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</h4>
            <ul className="feed">
              {g.items.map((a) => {
                const who = userById(a.user_id);
                const name = who?.display_name || a.actor;
                return (
                  <li key={a.id} className="activity">
                    <Avatar user={who} name={name} size={28} />
                    <div className="grow">
                      <div><b>{name}</b> <EntryText entry={a} onOpen={() => openCard(a)} /></div>
                      <ChangeDetail entry={a} />
                      <div className="muted small" title={new Date(a.created_at).toLocaleString()}>{timeAgo(a.created_at)}</div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {next && <button className="btn" disabled={loading} onClick={() => load(next)}>{loading ? 'Loading…' : 'Show older'}</button>}
      </div>
    </div>
  );
}

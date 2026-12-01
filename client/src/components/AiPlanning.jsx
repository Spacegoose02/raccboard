import { useEffect, useState } from 'react';
import { api } from '../api.js';

const PRIORITY = ['None', 'Low', 'Medium', 'High', 'Urgent'];

function Modal({ title, onClose, children, wide }) {
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className={`modal ai-modal ${wide ? 'wide' : ''}`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="section-head"><h3>{title}</h3><button className="icon-btn" onClick={onClose} aria-label="Close">✕</button></div>
        {children}
        <p className="muted small">Written by AI; check before you keep it.</p>
      </div>
    </div>
  );
}

// "✨ Cards from text": paste notes, review the proposed cards, create the ones you keep.
export function TextToCards({ boardId, lists, onClose, onDone }) {
  const [text, setText] = useState('');
  const [cards, setCards] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const propose = async () => {
    setBusy(true); setError('');
    try { const r = await api.post(`/boards/${boardId}/ai/cards`, { text }); setCards(r.cards.map((c) => ({ ...c, keep: true }))); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const edit = (i, patch) => setCards((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const create = async () => {
    setBusy(true); setError('');
    let made = 0;
    try {
      for (const c of cards.filter((x) => x.keep && x.title.trim())) {
        const card = await api.post(`/lists/${c.list_id}/cards`, { title: c.title, description: c.description });
        if (c.due_date) await api.patch(`/cards/${card.id}`, { due_date: c.due_date });
        if (c.checklist.length) {
          const cl = await api.post(`/cards/${card.id}/checklists`, { title: 'Steps' });
          for (const t of c.checklist) await api.post(`/checklists/${cl.id}/items`, { text: t });
        }
        made++;
      }
      onDone(); onClose();
    } catch (e) { setError(`${made} created, then: ${e.message}`); }
    setBusy(false);
  };
  return (
    <Modal title="✨ Cards from text" onClose={onClose} wide>
      {!cards ? (
        <>
          <p className="muted small">Paste meeting notes, an email or a to-do brain dump. AI suggests cards; nothing is added until you choose.</p>
          <textarea rows={8} maxLength={8000} value={text} onChange={(e) => setText(e.target.value)} autoFocus placeholder="We need to book the venue by Friday, Sam will send invites, and someone should order the cake…" />
          <div className="row"><button className="btn primary" disabled={busy || !text.trim()} onClick={propose}>{busy ? 'Reading…' : 'Suggest cards'}</button></div>
        </>
      ) : (
        <>
          {cards.length === 0 && <p className="muted">No tasks found in that text.</p>}
          <ul className="ai-list">
            {cards.map((c, i) => (
              <li key={i} className={c.keep ? '' : 'off'}>
                <input type="checkbox" checked={c.keep} onChange={(e) => edit(i, { keep: e.target.checked })} aria-label="Keep this card" />
                <div className="grow stack">
                  <input value={c.title} onChange={(e) => edit(i, { title: e.target.value })} aria-label="Title" />
                  {c.description && <span className="muted small">{c.description}</span>}
                  <div className="row wrap small">
                    <select value={c.list_id} onChange={(e) => edit(i, { list_id: e.target.value })} aria-label="List">{lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
                    <input type="date" value={c.due_date || ''} onChange={(e) => edit(i, { due_date: e.target.value || null })} aria-label="Due date" />
                    {c.checklist.length > 0 && <span className="muted">☑ {c.checklist.length} step{c.checklist.length === 1 ? '' : 's'}</span>}
                  </div>
                </div>
              </li>
            ))}
          </ul>
          <div className="row">
            <button className="btn primary" disabled={busy || !cards.some((c) => c.keep)} onClick={create}>{busy ? 'Creating…' : `Create ${cards.filter((c) => c.keep).length} card${cards.filter((c) => c.keep).length === 1 ? '' : 's'}`}</button>
            <button className="btn" onClick={() => setCards(null)}>Back</button>
          </div>
        </>
      )}
      {error && <p className="error small">{error}</p>}
    </Modal>
  );
}

// "✨ Triage": suggestions for unlabeled cards (or one list); apply them one by one or all at once.
export function Triage({ boardId, lists, labels, onClose, onDone }) {
  const [listId, setListId] = useState('');
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true); setError(''); setItems(null);
    try { setItems((await api.post(`/boards/${boardId}/ai/triage`, { list_id: listId || null })).suggestions); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  useEffect(() => { run(); }, [listId]); // eslint-disable-line react-hooks/exhaustive-deps
  const listName = (id) => lists.find((l) => l.id === id)?.name || '?';
  const label = (id) => labels.find((l) => l.id === id);
  const apply = async (s) => {
    await api.patch(`/cards/${s.card_id}`, { priority: s.priority });
    await api.post(`/cards/${s.card_id}/move`, { list_id: s.list_id });
    for (const id of s.label_ids) await api.put(`/cards/${s.card_id}/labels/${id}`);
    setItems((xs) => xs.filter((x) => x.card_id !== s.card_id));
  };
  const applyAll = async () => {
    setBusy(true);
    try { for (const s of items) await apply(s); onDone(); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  return (
    <Modal title="✨ Triage" onClose={() => { onDone(); onClose(); }} wide>
      <div className="row wrap">
        <span className="small">Suggest a list, labels and priority for</span>
        <select value={listId} onChange={(e) => setListId(e.target.value)} aria-label="Which cards">
          <option value="">open cards without labels</option>
          {lists.map((l) => <option key={l.id} value={l.id}>cards in {l.name}</option>)}
        </select>
      </div>
      {busy && !items && <p className="muted">Looking at the cards…</p>}
      {items && items.length === 0 && <p className="muted">Nothing to triage here.</p>}
      {items && items.length > 0 && (
        <>
          <ul className="ai-list">
            {items.map((s) => (
              <li key={s.card_id}>
                <div className="grow">
                  <b>{s.title}</b>
                  <div className="small">→ {listName(s.list_id)} · {PRIORITY[s.priority]} priority{s.label_ids.map((id) => label(id) && <span key={id} className="label-chip" style={{ background: label(id).color }}>{label(id).name}</span>)}</div>
                  <div className="muted small">{s.reason}</div>
                </div>
                <button className="btn" disabled={busy} onClick={() => apply(s).catch((e) => setError(e.message))}>Apply</button>
                <button className="icon-btn" aria-label="Skip" onClick={() => setItems((xs) => xs.filter((x) => x.card_id !== s.card_id))}>✕</button>
              </li>
            ))}
          </ul>
          <div className="row"><button className="btn primary" disabled={busy} onClick={applyAll}>Apply all</button></div>
        </>
      )}
      {error && <p className="error small">{error}</p>}
    </Modal>
  );
}

// Sprint write-up for a standup or retro.
export function SprintSummary({ sprint, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.get(`/sprints/${sprint.id}/ai/summary`).then(setData).catch((e) => setError(e.message)); }, [sprint.id]);
  return (
    <Modal title={`✨ ${sprint.name}`} onClose={onClose}>
      {error ? <p className="error">{error}</p> : !data ? <p className="muted">Reading the sprint…</p> : (
        <>
          <p className="muted small">{data.stats.done} of {data.stats.cards} cards done{data.stats.points ? ` · ${data.stats.points_done} of ${data.stats.points} points` : ''}</p>
          <p className="ai-summary">{data.summary}</p>
          <button className="btn" onClick={() => navigator.clipboard?.writeText(data.summary)}>Copy</button>
        </>
      )}
    </Modal>
  );
}

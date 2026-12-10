import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { APP_NAME } from '../config.js';
import { confirmDialog } from '../dialog.js';

const TYPES = [
  ['text', 'Short answer'], ['textarea', 'Paragraph'], ['email', 'Email'], ['number', 'Number'],
  ['date', 'Date'], ['select', 'Dropdown'], ['checkbox', 'Checkbox'],
];
const blankField = () => ({ label: '', type: 'text', required: false });
const starter = (lists) => ({
  title: 'Request form', intro: '', thanks: '', list_id: lists[0]?.id || '', label_ids: [], enabled: true,
  fields: [
    { label: 'What do you need?', type: 'text', required: true, maps_to: 'title' },
    { label: 'Details', type: 'textarea', required: false },
    { label: 'Your email', type: 'email', required: false },
  ],
});

// "📝 Forms" inside the board's Sharing and intake drawer: public forms whose answers become cards.
export function FormsSection({ boardId, lists, labels = [], origin, copy }) {
  const [forms, setForms] = useState([]);
  const [editing, setEditing] = useState(null); // form being edited (or a new one, without id)
  const [error, setError] = useState('');
  const load = useCallback(() => api.get(`/boards/${boardId}/forms`).then(setForms).catch((e) => setError(e.message)), [boardId]);
  useEffect(() => { load(); }, [load]);
  const url = (f) => `${origin}/#/f/${f.token}`;
  const act = async (fn) => { setError(''); try { await fn(); } catch (e) { setError(e.message); return false; } load(); return true; };

  if (editing) {
    return <FormEditor form={editing} lists={lists} labels={labels} error={error} onCancel={() => { setEditing(null); setError(''); }}
      onSave={async (f) => { if (await act(() => (f.id ? api.patch(`/forms/${f.id}`, f) : api.post(`/boards/${boardId}/forms`, f)))) setEditing(null); }} />;
  }
  return (
    <section>
      <h4>📝 Forms</h4>
      <p className="muted small">A public page anyone can fill in, no account needed. Each response becomes a card in the list you choose.</p>
      {forms.map((f) => (
        <div key={f.id} className="form-row stack">
          <div className="row">
            <b className="grow">{f.title}</b>
            <span className="muted small">{f.submit_count} response{f.submit_count === 1 ? '' : 's'}{f.enabled ? '' : ' · closed'}</span>
          </div>
          {f.enabled && <input readOnly value={url(f)} onFocus={(e) => e.target.select()} aria-label="Form link" />}
          <div className="row wrap">
            {f.enabled && <button className="btn" onClick={() => copy(url(f))}>Copy link</button>}
            {f.enabled && <a className="btn" href={url(f)} target="_blank" rel="noreferrer">Open</a>}
            <button className="btn" onClick={() => setEditing(f)}>Edit</button>
            <button className="btn" onClick={() => act(() => api.patch(`/forms/${f.id}`, { enabled: !f.enabled }))}>{f.enabled ? 'Close' : 'Reopen'}</button>
            <button className="btn" onClick={async () => (await confirmDialog('Make a new link? The old one stops working.')) && act(() => api.patch(`/forms/${f.id}`, { rotate: true }))}>New link</button>
            <button className="btn danger" onClick={async () => (await confirmDialog(`Delete the form "${f.title}"? Cards it already made stay.`)) && act(() => api.del(`/forms/${f.id}`))}>Delete</button>
          </div>
        </div>
      ))}
      {error && <p className="error small">{error}</p>}
      <button className="btn primary" disabled={!lists.length} onClick={() => setEditing(starter(lists))}>+ New form</button>
    </section>
  );
}

function FormEditor({ form, lists, labels, error, onSave, onCancel }) {
  const [f, setF] = useState(() => structuredClone(form));
  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  const setField = (i, patch) => set({ fields: f.fields.map((q, j) => (j === i ? { ...q, ...patch } : q)) });
  const move = (i, d) => { const a = [...f.fields]; [a[i], a[i + d]] = [a[i + d], a[i]]; set({ fields: a }); };
  return (
    <section className="form-editor stack">
      <h4>{form.id ? 'Edit form' : 'New form'}</h4>
      <label className="field">Title<input value={f.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} /></label>
      <label className="field">Intro (optional)<textarea rows={2} value={f.intro} onChange={(e) => set({ intro: e.target.value })} /></label>
      <label className="field">New cards go to
        <select value={f.list_id || ''} onChange={(e) => set({ list_id: e.target.value })}>
          {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </label>
      {labels.length > 0 && (
        <div className="field">Labels on new cards
          <div className="row wrap">
            {labels.map((l) => (
              <label key={l.id} className="small"><input type="checkbox" checked={f.label_ids.includes(l.id)}
                onChange={(e) => set({ label_ids: e.target.checked ? [...f.label_ids, l.id] : f.label_ids.filter((x) => x !== l.id) })} /> {l.name || l.color}</label>
            ))}
          </div>
        </div>
      )}
      <h4>Questions</h4>
      {f.fields.map((q, i) => (
        <div key={i} className="form-q stack">
          <div className="row wrap">
            <input className="grow" placeholder="Question" value={q.label} onChange={(e) => setField(i, { label: e.target.value })} aria-label={`Question ${i + 1}`} />
            <select value={q.type} onChange={(e) => setField(i, { type: e.target.value, maps_to: q.maps_to === 'due_date' && e.target.value !== 'date' ? undefined : q.maps_to })} aria-label="Answer type">
              {TYPES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
            </select>
          </div>
          {q.type === 'select' && (
            <input placeholder="Choices, separated by commas" value={(q.options || []).join(', ')}
              onChange={(e) => setField(i, { options: e.target.value.split(',').map((s) => s.trim()) })} aria-label="Choices" />
          )}
          <div className="row wrap small">
            <label><input type="checkbox" checked={!!q.required} onChange={(e) => setField(i, { required: e.target.checked })} /> Required</label>
            {['text', 'email', 'select'].includes(q.type) && (
              <label><input type="radio" name="title-q" checked={q.maps_to === 'title'}
                onChange={() => set({ fields: f.fields.map((x, j) => ({ ...x, maps_to: j === i ? 'title' : x.maps_to === 'title' ? undefined : x.maps_to })) })} /> Card title</label>
            )}
            {q.type === 'date' && (
              <label><input type="checkbox" checked={q.maps_to === 'due_date'} onChange={(e) => setField(i, { maps_to: e.target.checked ? 'due_date' : undefined })} /> Sets the due date</label>
            )}
            <span className="grow" />
            <button className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)} title="Move up" aria-label="Move up">↑</button>
            <button className="icon-btn" disabled={i === f.fields.length - 1} onClick={() => move(i, 1)} title="Move down" aria-label="Move down">↓</button>
            <button className="icon-btn" onClick={() => set({ fields: f.fields.filter((_, j) => j !== i) })} title="Remove question" aria-label="Remove question">✕</button>
          </div>
        </div>
      ))}
      <button className="btn" onClick={() => set({ fields: [...f.fields, blankField()] })}>+ Add a question</button>
      <label className="field">Thank-you message (optional)<input value={f.thanks} placeholder="Thanks! Your response was sent." onChange={(e) => set({ thanks: e.target.value })} /></label>
      {error && <p className="error small">{error}</p>}
      <div className="row">
        <button className="btn primary" onClick={() => onSave(f)}>Save form</button>
        <button className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </section>
  );
}

// The public page at #/f/:token. No sign-in.
export default function PublicForm({ token }) {
  const [form, setForm] = useState(null);
  const [answers, setAnswers] = useState({});
  const [error, setError] = useState('');
  const [thanks, setThanks] = useState('');
  const [busy, setBusy] = useState(false);
  const [trap, setTrap] = useState('');
  useEffect(() => {
    api.get(`/forms/${token}`).then((f) => { setForm(f); document.title = `${f.title} · ${APP_NAME}`; }).catch((e) => setError(e.message));
  }, [token]);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { const r = await api.post(`/forms/${token}`, { answers, website: trap }); setThanks(r.thanks); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  if (!form) return <div className="page public-form"><p className={error ? 'error' : 'muted'}>{error || 'Loading…'}</p></div>;
  if (thanks) {
    return (
      <div className="page public-form" style={{ '--board-accent': form.board.color || 'var(--accent)' }}><div className="panel stack">
        <h2>{form.title}</h2><p>{thanks}</p>
        <button className="btn" onClick={() => { setThanks(''); setAnswers({}); }}>Send another response</button>
      </div></div>
    );
  }
  const set = (k, v) => setAnswers((a) => ({ ...a, [k]: v }));
  return (
    <div className="page public-form" style={{ '--board-accent': form.board.color || 'var(--accent)' }}>
      <form className="panel stack" onSubmit={submit}>
        <h2>{form.title}</h2>
        {form.intro && <p className="form-intro">{form.intro}</p>}
        {form.fields.map((q) => {
          const id = `q-${q.key}`;
          const common = { id, required: q.required, value: answers[q.key] ?? '', onChange: (e) => set(q.key, e.target.value) };
          return (
            <div key={q.key} className="field">
              {q.type === 'checkbox' ? (
                <label htmlFor={id}><input id={id} type="checkbox" checked={!!answers[q.key]} onChange={(e) => set(q.key, e.target.checked)} required={q.required} /> {q.label}</label>
              ) : (
                <>
                  <label htmlFor={id}>{q.label}{q.required && <span aria-hidden> *</span>}</label>
                  {q.type === 'textarea' ? <textarea rows={5} maxLength={20000} {...common} />
                    : q.type === 'select' ? <select {...common}><option value="">Choose…</option>{q.options.map((o) => <option key={o} value={o}>{o}</option>)}</select>
                      : <input type={q.type} maxLength={1000} {...common} />}
                </>
              )}
              {q.help && <span className="muted small">{q.help}</span>}
            </div>
          );
        })}
        {/* Hidden from people; bots fill it in. */}
        <input className="hp-field" tabIndex={-1} autoComplete="off" aria-hidden="true" value={trap} onChange={(e) => setTrap(e.target.value)} name="website" />
        {error && <p className="error">{error}</p>}
        <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send'}</button>
        <p className="muted small">Sent to the board "{form.board.name}" on {APP_NAME}.</p>
      </form>
    </div>
  );
}

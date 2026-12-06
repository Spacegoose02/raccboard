import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Markdown } from './Markdown.jsx';
import { keepCaret, useCollab } from '../collab.js';

// A Markdown document several people can edit at once (card descriptions, board wikis).
// Reading shows the rendered text; Edit opens a live editor that saves as you type.
export function LiveDoc({ docKey, value, heading, readOnly, onDone, placeholder, emptyText = 'Nothing here yet.', rows = 8 }) {
  const [editing, setEditing] = useState(false);
  if (readOnly || !editing) {
    return (
      <section className="section">
        <div className="section-head">
          <h4>{heading}</h4>
          {!readOnly && value && <button className="btn" onClick={() => setEditing(true)}>Edit</button>}
        </div>
        {value
          ? <div onClick={(e) => { if (!readOnly && e.target.tagName !== 'A' && e.target.tagName !== 'INPUT') setEditing(true); }}><Markdown>{value}</Markdown></div>
          : readOnly ? <p className="muted">{emptyText}</p>
            : <button className="placeholder-box" onClick={() => setEditing(true)}>{placeholder}</button>}
      </section>
    );
  }
  return <LiveEditor docKey={docKey} heading={heading} rows={rows} onDone={() => { setEditing(false); onDone?.(); }} />;
}

function LiveEditor({ docKey, heading, rows, onDone }) {
  const { text, setText, ready, saving, error, editors, caret } = useCollab(docKey);
  const [tab, setTab] = useState('write');
  const area = useRef(null);
  const pendingCaret = useRef(null);
  // Someone else's edit landed: keep our cursor where it was relative to the text around it.
  caret.current = (_before, _after, op) => { pendingCaret.current = keepCaret(area.current, op); };
  // Focus once the text has loaded (the box is read-only until then).
  useEffect(() => { if (ready) area.current?.focus(); }, [ready]);
  useLayoutEffect(() => {
    if (pendingCaret.current && area.current) { area.current.setSelectionRange(...pendingCaret.current); pendingCaret.current = null; }
  }, [text]);
  return (
    <section className="section">
      <div className="section-head">
        <h4>{heading}</h4>
        <span className="muted small live-status">
          {editors.length ? `✎ ${editors.join(', ')} ${editors.length === 1 ? 'is' : 'are'} editing · ` : ''}
          {error ? <span className="error">{error}</span> : !ready ? 'Connecting…' : saving ? 'Saving…' : '● Live · saved'}
        </span>
      </div>
      <div className="md-editor">
        <div className="tabs">
          <button className={tab === 'write' ? 'active' : ''} onClick={() => setTab('write')}>Write</button>
          <button className={tab === 'preview' ? 'active' : ''} onClick={() => setTab('preview')}>Preview</button>
        </div>
        {tab === 'write' ? (
          <textarea ref={area} autoFocus rows={rows} value={text} readOnly={!ready} onChange={(e) => setText(e.target.value)}
            placeholder="Markdown: **bold**, _italic_, - lists, [links](https://…), - [ ] tasks, tables…"
            onKeyDown={(e) => { if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.stopPropagation(); onDone(); } }} />
        ) : (
          <div className="md-preview">{text ? <Markdown>{text}</Markdown> : <p className="muted">Nothing to preview.</p>}</div>
        )}
        <div className="row">
          <button className="btn primary" onClick={onDone}>Done</button>
          <span className="muted hint">Changes save as you type, and others editing see them live.</span>
        </div>
      </div>
    </section>
  );
}

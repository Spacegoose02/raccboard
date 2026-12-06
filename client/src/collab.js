// Live co-editing in the browser. The board's live stream delivers other people's edits as
// 'rb:collab' window events; our own edits go to POST /collab/:key one at a time.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { createSession } from './collabSession.js';

export { createSession };

// useCollab('card:<id>') → { text, setText, ready, saving, error, editors }. Only call with a key while editing.
export function useCollab(key) {
  const [text, setTextState] = useState('');
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [editors, setEditors] = useState([]); // names of others typing in the last few seconds
  const session = useRef(null);
  const timer = useRef(null);
  const caret = useRef(null); // (before, after, op) => void, set by the textarea owner

  useEffect(() => {
    if (!key) return undefined;
    let alive = true;
    const send = async (version, edit) => {
      try { return await api.post(`/collab/${key}`, { version, edit }); } catch (e) {
        if (e.status === 409 || /409/.test(e.message)) return { conflict: await api.get(`/collab/${key}`) };
        throw e;
      }
    };
    api.get(`/collab/${key}`).then((doc) => {
      if (!alive) return;
      const s = createSession(doc, send);
      s.onChange = (before, after, op) => { setTextState(after); caret.current?.(before, after, op); };
      session.current = s;
      setTextState(doc.text);
      setReady(true);
    }).catch((e) => setError(e.message));
    const seen = new Map();
    const onEvent = (ev) => {
      const d = ev.detail;
      if (d.key !== key || !session.current) return;
      session.current.receive(d.version, d.edit);
      // A gap that doesn't fill (a missed event) is fixed by fetching the document again.
      if (session.current.queue.size) setTimeout(() => { if (session.current?.queue.size) api.get(`/collab/${key}`).then((doc) => session.current.resync(doc)); }, 1500);
      if (d.by?.name) {
        seen.set(d.by.id, { name: d.by.name, at: Date.now() });
        setEditors([...seen.values()].filter((x) => Date.now() - x.at < 5000).map((x) => x.name));
      }
    };
    window.addEventListener('rb:collab', onEvent);
    const tidy = setInterval(() => setEditors([...seen.values()].filter((x) => Date.now() - x.at < 5000).map((x) => x.name)), 2000);
    return () => { alive = false; window.removeEventListener('rb:collab', onEvent); clearInterval(tidy); clearTimeout(timer.current); session.current?.flush(); session.current = null; setReady(false); };
  }, [key]);

  const setText = useCallback((t) => {
    setTextState(t);
    const s = session.current;
    if (!s) return;
    s.setLocal(t);
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      setSaving(true);
      try { await s.flush(); setError(''); } catch (e) { setError(e.message); }
      setSaving(false);
    }, 250);
  }, []);

  return { text, setText, ready, saving, error, editors, caret };
}

// Keeps a textarea's cursor in place when someone else's edit lands before it.
export function keepCaret(textarea, op) {
  if (!textarea || !op?.edit || document.activeElement !== textarea) return null;
  const { selectionStart: a, selectionEnd: b } = textarea;
  const map = (p) => (p <= op.edit.from ? p : p >= op.edit.to ? p + op.edit.insert.length - (op.edit.to - op.edit.from) : op.edit.from + op.edit.insert.length);
  return [map(a), map(b)];
}

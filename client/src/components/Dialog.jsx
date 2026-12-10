import { useEffect, useRef, useState } from 'react';
import { setDialogHost } from '../dialog.js';

// Shows confirmDialog / promptDialog requests one at a time, in order.
export function DialogHost() {
  const [items, setItems] = useState([]);
  const [value, setValue] = useState('');
  const inputRef = useRef(null);
  const okRef = useRef(null);
  const current = items[0];

  useEffect(() => {
    setDialogHost((item) => setItems((xs) => [...xs, item]));
    return () => setDialogHost(null);
  }, []);

  const close = (result) => {
    current.resolve(result);
    setItems((xs) => xs.slice(1));
  };

  useEffect(() => {
    if (!current) return undefined;
    setValue(current.defaultValue ?? '');
    const t = setTimeout(() => (current.kind === 'prompt' ? inputRef.current?.select() : okRef.current?.focus()), 0);
    // Esc closes only the dialog, not the card or the board's filters underneath it.
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      e.preventDefault();
      close(current.kind === 'confirm' ? false : null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => { clearTimeout(t); window.removeEventListener('keydown', onKey, true); };
  }, [current]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!current) return null;
  const ok = () => close(current.kind === 'confirm' ? true : value);
  const cancel = () => close(current.kind === 'confirm' ? false : null);
  const danger = current.danger ?? (current.kind === 'confirm' && /\b(delete|remove|revoke|disconnect|archive|unlink|leave|turn off)\b/i.test(current.message));
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) cancel(); }}>
      <form className="dialog" role={current.kind === 'confirm' ? 'alertdialog' : 'dialog'} aria-modal="true" aria-labelledby="rb-dialog-msg"
        onSubmit={(e) => { e.preventDefault(); ok(); }}>
        <p id="rb-dialog-msg" className="dialog-message">{current.message}</p>
        {current.kind === 'prompt' && (
          <input ref={inputRef} className="input" value={value} onChange={(e) => setValue(e.target.value)} aria-labelledby="rb-dialog-msg" />
        )}
        <div className="dialog-actions">
          <button type="button" className="btn subtle" onClick={cancel}>{current.cancelLabel || 'Cancel'}</button>
          <button ref={okRef} type="submit" className={`btn ${danger ? 'danger' : 'primary'}`}>{current.okLabel || 'OK'}</button>
        </div>
      </form>
    </div>
  );
}

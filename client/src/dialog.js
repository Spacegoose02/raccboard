// In-app replacements for window.alert / confirm / prompt, so messages match the theme and work
// the same in the browser, the Android app and the desktop app.
//   notify(message) / notifyError(message) → shows a toast, never blocks
//   confirmDialog(message, options?)       → Promise<boolean>
//   promptDialog(message, defaultValue?)   → Promise<string | null> (null when cancelled)
// <DialogHost /> (components/Dialog.jsx) shows them. Without a host the browser's own dialogs are used.

let host = null;
const queue = [];

export function setDialogHost(fn) {
  host = fn;
  if (fn) while (queue.length) fn(queue.shift());
}

function ask(req) {
  return new Promise((resolve) => {
    const item = { ...req, resolve };
    if (host) host(item);
    else if (typeof window === 'undefined') resolve(req.kind === 'confirm' ? false : null);
    else if (req.kind === 'confirm') resolve(window.confirm(req.message));
    else resolve(window.prompt(req.message, req.defaultValue ?? ''));
  });
}

/** @param {string} message @param {{ okLabel?: string, cancelLabel?: string, danger?: boolean }} [options] */
export const confirmDialog = (message, options = {}) => ask({ kind: 'confirm', message: String(message), ...options });

/** @param {string} message @param {string} [defaultValue] */
export const promptDialog = (message, defaultValue = '') => ask({ kind: 'prompt', message: String(message), defaultValue: defaultValue == null ? '' : String(defaultValue) });

function toast(message, kind) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('rb:undo', { detail: { label: String(message), kind } }));
}
/** A short message that something worked. @param {string} message */
export const notify = (message) => toast(message, 'info');
/** A short message that something went wrong. @param {string} message */
export const notifyError = (message) => toast(message, 'error');

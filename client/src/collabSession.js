import { applyEdit, editBetween, rebase } from '../../server/collabText.js';

// The pure state machine, kept separate from React so it can be unit tested.
// base/version: the server's text as far as we know; local: what the person sees (base + their unsent edits).
export function createSession({ version, text }, send) {
  const s = { base: text, version, local: text, inflight: false, queue: new Map(), onChange: () => {} };
  // Apply server edits strictly in version order (stream events and our acks can arrive out of order).
  const drain = () => {
    while (s.queue.has(s.version + 1)) {
      const op = s.queue.get(s.version + 1);
      s.queue.delete(s.version + 1);
      if (op.mine) {
        s.base = applyEdit(s.base, op.edit);
      } else {
        const mine = editBetween(s.base, s.local);
        const before = s.local;
        s.base = applyEdit(s.base, op.edit);
        s.local = applyEdit(s.base, rebase(mine, op.edit));
        s.onChange(before, s.local, op);
      }
      s.version += 1;
    }
  };
  s.receive = (version, edit, mine = false) => {
    if (version <= s.version) return;
    s.queue.set(version, { edit, mine });
    drain();
    // An unsent change waiting for missing versions goes out once they have arrived.
    if (s.waiting && !s.queue.size && !s.inflight) { s.waiting = false; s.flush().catch(() => {}); }
  };
  // Replace everything we know with the server's copy, keeping our unsent edit on top.
  s.resync = ({ version: v, text: t }) => {
    const mine = editBetween(s.base, s.local);
    const theirs = editBetween(s.base, t);
    const before = s.local;
    s.base = t;
    s.version = v;
    s.queue.clear();
    s.local = applyEdit(t, rebase(mine, theirs));
    if (before !== s.local) s.onChange(before, s.local, { edit: theirs });
  };
  s.setLocal = (t) => { s.local = t; };
  // Sends the next edit if nothing is in flight. send() resolves { version, edit } or { conflict: {version, text} }.
  s.flush = async () => {
    if (s.inflight) return;
    if (s.queue.size) { s.waiting = true; return; } // our base is behind; wait for the missing edits
    const edit = editBetween(s.base, s.local);
    if (!edit) return;
    s.inflight = true;
    try {
      const r = await send(s.version, edit);
      if (r.conflict) s.resync(r.conflict);
      else s.receive(r.version, r.edit, true);
    } finally {
      s.inflight = false;
    }
    if (editBetween(s.base, s.local)) {
      if (s.queue.size) s.waiting = true;
      else await s.flush();
    }
  };
  return s;
}

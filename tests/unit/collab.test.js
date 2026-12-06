import { describe, expect, it } from 'vitest';
import { applyEdit, editBetween, mapPos, rebase, rebaseAll } from '../../server/collabText.js';
import { createSession } from '../../client/src/collabSession.js';

describe('text edits', () => {
  it('finds the single changed region', () => {
    expect(editBetween('hello world', 'hello brave world')).toEqual({ from: 6, to: 6, insert: 'brave ' });
    expect(editBetween('abc', 'abc')).toBeNull();
    expect(applyEdit('hello world', editBetween('hello world', 'help'))).toBe('help');
  });
  it('maps positions through an edit', () => {
    const e = { from: 2, to: 4, insert: 'XYZ' };
    expect(mapPos(1, e)).toBe(1);
    expect(mapPos(6, e)).toBe(7);
    expect(mapPos(3, e, 'left')).toBe(2);
    expect(mapPos(3, e, 'right')).toBe(5);
  });
  it('rebases an insert past an earlier insert elsewhere', () => {
    const text = 'The cat sat.';
    const a = { from: 4, to: 4, insert: 'big ' }; // first
    const b = { from: 11, to: 11, insert: ' down' }; // made on the old text
    expect(applyEdit(applyEdit(text, a), rebase(b, a))).toBe('The big cat sat down.');
  });
  // One edit is one range, so a deletion that spans someone else's fresh insert removes it too.
  it('keeps a deletion that spans a concurrent insert in one piece', () => {
    const text = 'one two three';
    const first = { from: 6, to: 6, insert: 'X' }; // "one twXo three"
    const del = { from: 4, to: 8, insert: '' }; // delete "two "
    expect(applyEdit(applyEdit(text, first), rebase(del, first))).toBe('one three');
  });
});

// Two editors and a server, with messages delivered in a controlled order.
function simulate(initial) {
  const server = { text: initial, version: 0, log: [] };
  const post = (version, edit) => {
    const since = server.log.filter((x) => x.version > version).map((x) => x.edit);
    const applied = rebaseAll(edit, since);
    server.text = applyEdit(server.text, applied);
    server.version += 1;
    server.log.push({ version: server.version, edit: applied });
    return { version: server.version, edit: applied };
  };
  const clients = [];
  const mk = () => {
    const outbox = [];
    const c = createSession({ version: 0, text: initial }, (version, edit) => new Promise((resolve) => outbox.push({ version, edit, resolve })));
    c.outbox = outbox;
    clients.push(c);
    return c;
  };
  // Deliver a client's pending request: the server applies it, acks it and broadcasts it.
  const deliver = async (c) => {
    const m = c.outbox.shift();
    const r = post(m.version, m.edit);
    for (const o of clients) if (o !== c) o.pending = [...(o.pending || []), r];
    m.resolve(r);
    await new Promise((res) => setTimeout(res, 0));
  };
  const broadcastTo = (c) => { for (const r of c.pending || []) c.receive(r.version, r.edit); c.pending = []; };
  return { server, mk, deliver, broadcastTo };
}

describe('live sessions', () => {
  it('converge when two people type at the same time', async () => {
    const sim = simulate('Shopping list:\n');
    const a = sim.mk();
    const b = sim.mk();
    a.setLocal('Shopping list:\n- milk\n');
    b.setLocal('Groceries. Shopping list:\n');
    const fa = a.flush();
    const fb = b.flush();
    await sim.deliver(a); // a's edit lands first
    await sim.deliver(b); // b's was made on the old version and is rebased
    await fa; await fb;
    sim.broadcastTo(a);
    sim.broadcastTo(b);
    expect(sim.server.text).toBe('Groceries. Shopping list:\n- milk\n');
    expect(a.local).toBe(sim.server.text);
    expect(b.local).toBe(sim.server.text);
  });

  it('keeps unsent typing when someone else\'s edit arrives', () => {
    const s = createSession({ version: 0, text: 'abc' }, async () => ({}));
    s.setLocal('abcXYZ'); // typed, not yet sent
    s.receive(1, { from: 0, to: 0, insert: '>> ' });
    expect(s.base).toBe('>> abc');
    expect(s.local).toBe('>> abcXYZ');
  });

  it('applies edits in version order even when they arrive out of order', () => {
    const s = createSession({ version: 0, text: '' }, async () => ({}));
    s.receive(2, { from: 1, to: 1, insert: 'b' });
    expect(s.base).toBe('');
    s.receive(1, { from: 0, to: 0, insert: 'a' });
    expect(s.base).toBe('ab');
    expect(s.version).toBe(2);
  });

  it('resyncs onto the server copy and keeps local typing', () => {
    const s = createSession({ version: 3, text: 'hello' }, async () => ({}));
    s.setLocal('hello!');
    s.resync({ version: 9, text: 'oh hello' });
    expect(s.local).toBe('oh hello!');
    expect(s.version).toBe(9);
  });
});

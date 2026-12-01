// @ts-check
// Text edits for live co-editing, shared by the server and the browser (no Node or DOM APIs).
// An edit replaces text[from, to) with insert. The server orders everyone's edits; anyone whose edit
// was based on an older version has it moved ("rebased") past the edits that landed first.

/** @typedef {{ from: number, to: number, insert: string }} Edit */

/** The one changed region between two texts (common prefix and suffix trimmed). @returns {Edit | null} */
export function editBetween(a, b) {
  if (a === b) return null;
  let start = 0;
  const max = Math.min(a.length, b.length);
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) { endA--; endB--; }
  return { from: start, to: endA, insert: b.slice(start, endB) };
}

/** @param {string} text @param {Edit | null} e */
export function applyEdit(text, e) {
  if (!e) return text;
  const from = Math.max(0, Math.min(text.length, e.from));
  const to = Math.max(from, Math.min(text.length, e.to));
  return text.slice(0, from) + e.insert + text.slice(to);
}

/**
 * Where a position ends up after an edit. Positions inside replaced text move to its edge:
 * 'left' to the start, 'right' to the end. An insert exactly at the position goes before it ('right').
 * @param {number} pos @param {Edit} e @param {'left' | 'right'} bias
 */
export function mapPos(pos, e, bias = 'right') {
  const delta = e.insert.length - (e.to - e.from);
  if (pos < e.from) return pos;
  if (pos > e.to) return pos + delta;
  if (pos === e.from && pos === e.to) return bias === 'left' ? pos : pos + e.insert.length; // pure insert at pos
  if (pos === e.from && bias === 'left') return e.from;
  if (pos === e.to && pos !== e.from) return pos + delta;
  return bias === 'left' ? e.from : e.from + e.insert.length;
}

/** Move an edit made on the old text so it applies after `first`. @param {Edit | null} e @param {Edit | null} first @returns {Edit | null} */
export function rebase(e, first) {
  if (!e || !first) return e;
  const from = mapPos(e.from, first, e.from === e.to ? 'right' : 'left');
  const to = Math.max(from, e.from === e.to ? from : mapPos(e.to, first, 'left'));
  return { from, to, insert: e.insert };
}

/** Rebase an edit through several edits that were applied in order. */
export const rebaseAll = (e, edits) => edits.reduce((acc, x) => rebase(acc, x), e);

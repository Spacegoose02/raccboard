import { addDays, daysBetween } from './dates.js';

// Layout for the roadmap: the date range to draw and one row per item, grouped under board headers.
// Rows: { kind: 'board', board } or { kind: 'item', board, item, child? }.
export function roadmapModel(boards, today) {
  const items = boards.flatMap((b) => b.items);
  if (!items.length) return { rows: [], first: today, days: 0 };
  let first = items.reduce((m, i) => (i.start < m ? i.start : m), items[0].start);
  let last = items.reduce((m, i) => (i.end > m ? i.end : m), items[0].end);
  first = addDays(first < today ? first : today, -7);
  last = addDays(last > today ? last : today, 14);
  if (daysBetween(first, last) < 60) last = addDays(first, 60);
  const rows = [];
  const byStart = (x, y) => x.start.localeCompare(y.start);
  for (const b of boards) {
    rows.push({ kind: 'board', board: b });
    // Epics first, each followed by its own dated sub-cards; then everything else by start date.
    const used = new Set();
    for (const e of b.items.filter((i) => i.epic).sort(byStart)) {
      rows.push({ kind: 'item', board: b, item: e });
      used.add(e.id);
      for (const s of b.items.filter((i) => i.parent_id === e.id && !i.epic).sort(byStart)) {
        rows.push({ kind: 'item', board: b, item: s, child: true });
        used.add(s.id);
      }
    }
    for (const i of b.items.filter((x) => !used.has(x.id)).sort(byStart)) rows.push({ kind: 'item', board: b, item: i });
  }
  return { rows, first, days: daysBetween(first, last) + 1 };
}

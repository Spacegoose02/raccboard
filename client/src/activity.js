// Helpers for activity / audit log entries ({ field, old_value, new_value, ... }).

const FIELD_NAMES = { title: 'Title', description: 'Description', due_date: 'Due date', start_date: 'Start date', priority: 'Priority', list: 'List' };

const short = (v, n = 80) => {
  if (v === null || v === undefined || v === '') return '(empty)';
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

// "Due date: 2026-11-01 → 2026-11-08", or null when the entry has no recorded change.
export function describeChange(entry) {
  if (!entry?.field) return null;
  const name = FIELD_NAMES[entry.field] || entry.field;
  if (entry.field === 'description') return null; // too long for one line; shown as a before/after block
  return `${name}: ${short(entry.old_value)} → ${short(entry.new_value)}`;
}

// Group entries by local calendar day for the board feed: [{ day: 'YYYY-MM-DD', items }].
export function groupByDay(items) {
  const groups = [];
  for (const it of items) {
    const d = new Date(it.created_at);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.items.push(it);
    else groups.push({ day, items: [it] });
  }
  return groups;
}

import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { describeSchedule } from '../automations.js';
import { notify } from '../dialog.js';

// Butler-style rules: "when <trigger> [in list] [if conditions], <action>".
const TRIGGERS = {
  card_added: 'a card is added to',
  card_moved: 'a card is moved to',
  card_completed: 'a card is marked complete in',
  checklist_completed: 'all checklist items are done on a card in',
  due_soon: '⏰ a card is due within N days in',
  overdue: '⏰ a card becomes overdue in',
  inactive: '⏰ a card has had no changes for N days in',
  schedule: '⏰ on a schedule, for every card in',
};
const SCHEDULED = ['due_soon', 'overdue', 'inactive', 'schedule'];
const ACTIONS = {
  complete: 'mark it complete',
  uncomplete: 'mark it incomplete',
  join_actor: 'add the person who did it',
  add_label: 'add label…',
  remove_label: 'remove label…',
  move_to_list: 'move it to…',
  set_due_days: 'set due in N days',
  remove_due: 'remove the due date',
  set_priority: 'set priority…',
  notify_members: 'notify its members',
  add_comment: 'add a comment…',
  archive: 'archive it',
};
const CONDITIONS = {
  has_label: 'it has label…',
  lacks_label: "it doesn't have label…",
  in_list: 'it is in list…',
  not_in_list: 'it is not in list…',
  has_member: 'it has member…',
  unassigned: 'it has no members',
  priority_at_least: 'priority is at least…',
  has_due: 'it has a due date',
  no_due: 'it has no due date',
  overdue: 'it is overdue',
  not_completed: 'it is not complete',
  completed: 'it is complete',
};
const PRIORITY = ['none', 'low', 'medium', 'high', 'urgent'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const blank = { trigger: 'card_moved', trigger_list_id: '', trigger_value: '', schedule: { every: 'week', day: 1, hour: 9 }, conditions: [], action: 'complete', action_value: '' };

export default function Automations({ boardId, lists, labels, people = [], canEdit }) {
  const [rules, setRules] = useState(null);
  const [draft, setDraft] = useState(blank);
  const [error, setError] = useState('');
  const load = useCallback(() => api.get(`/boards/${boardId}/automations`).then(setRules).catch((e) => setError(e.message)), [boardId]);
  useEffect(() => { load(); }, [load]);
  const act = async (fn) => { setError(''); try { await fn(); } catch (e) { setError(e.message); return false; } load(); return true; };

  const listName = (id) => lists.find((l) => l.id === id)?.name || 'a deleted list';
  const labelName = (id) => labels.find((l) => l.id === id)?.name || '?';
  const personName = (id) => people.find((p) => p.id === id)?.display_name || '?';
  const condText = (c) => {
    if (['has_label', 'lacks_label'].includes(c.type)) return `${c.type === 'has_label' ? 'it has' : "it doesn't have"} label "${labelName(c.value)}"`;
    if (['in_list', 'not_in_list'].includes(c.type)) return `it is ${c.type === 'in_list' ? '' : 'not '}in "${listName(c.value)}"`;
    if (c.type === 'has_member') return `${personName(c.value)} is on it`;
    if (c.type === 'priority_at_least') return `priority is ${PRIORITY[c.value]} or higher`;
    return CONDITIONS[c.type];
  };
  const describe = (r) => {
    const where = r.trigger_list_id ? `"${listName(r.trigger_list_id)}"` : 'any list';
    let when = TRIGGERS[r.trigger].replace('⏰ ', '');
    if (['due_soon', 'inactive'].includes(r.trigger)) when = when.replace('N', r.trigger_value);
    if (r.trigger === 'schedule') when = `${describeSchedule(JSON.parse(r.trigger_value || '{}'))}, for every card in`;
    let what = ACTIONS[r.action];
    if (r.action === 'move_to_list') what = `move it to "${listName(r.action_value)}"`;
    if (['add_label', 'remove_label'].includes(r.action)) what = `${r.action === 'add_label' ? 'add' : 'remove'} label "${labelName(r.action_value)}"`;
    if (r.action === 'set_due_days') what = `set the due date ${r.action_value} day${r.action_value === '1' ? '' : 's'} from now`;
    if (r.action === 'set_priority') what = `set priority to ${PRIORITY[r.action_value]}`;
    if (r.action === 'add_comment') what = `comment "${r.action_value}"`;
    if (r.action === 'notify_members' && r.action_value) what = `notify its members ("${r.action_value}")`;
    return (
      <>{SCHEDULED.includes(r.trigger) ? '⏰ ' : ''}When {when} <b>{where}</b>
        {r.conditions?.length > 0 && <>, if {r.conditions.map(condText).join(' and ')}</>}, <b>{what}</b></>
    );
  };
  const needsValue = ['add_label', 'remove_label', 'move_to_list', 'set_due_days', 'set_priority', 'add_comment'].includes(draft.action);
  const set = (k) => (e) => setDraft((d) => ({ ...d, [k]: e.target.value, ...(k === 'action' ? { action_value: '' } : {}), ...(k === 'trigger' ? { trigger_value: '' } : {}) }));
  const setCond = (i, patch) => setDraft((d) => ({ ...d, conditions: d.conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)) }));
  const setSchedule = (patch) => setDraft((d) => ({ ...d, schedule: { ...d.schedule, ...patch } }));
  const scheduled = SCHEDULED.includes(draft.trigger);
  const save = () => act(async () => {
    await api.post(`/boards/${boardId}/automations`, {
      ...draft, trigger_list_id: draft.trigger_list_id || null,
      trigger_value: draft.trigger === 'schedule' ? draft.schedule : draft.trigger_value,
    });
    setDraft((d) => ({ ...d, action_value: '', conditions: [] }));
  });

  if (!rules) return <p className={error ? 'error' : 'muted'}>{error || 'Loading…'}</p>;
  return (
    <div className="stack">
      <p className="muted small">Rules run when anyone changes a card. ⏰ rules run on their own about every 5 minutes, and only once per card for each due date or quiet spell. Changes made by a rule don&apos;t set off other rules.</p>
      <div className="rules">
        {rules.length === 0 && <p className="muted">No rules yet.</p>}
        {rules.map((r) => (
          <div key={r.id} className={`rule-row ${r.enabled ? '' : 'off'}`}>
            <span className="grow">⚡ {describe(r)}</span>
            {canEdit && <>
              {SCHEDULED.includes(r.trigger) && (
                <button className="btn" title="Run this rule now"
                  onClick={() => act(async () => { const x = await api.post(`/automations/${r.id}/run`); notify(`Changed ${x.changed} card${x.changed === 1 ? '' : 's'}.`); })}>Run now</button>
              )}
              <label className="check-row"><input type="checkbox" checked={!!r.enabled} onChange={() => act(() => api.patch(`/automations/${r.id}`, { enabled: !r.enabled }))} /> On</label>
              <button className="icon-btn" title="Delete rule" aria-label="Delete rule" onClick={() => act(() => api.del(`/automations/${r.id}`))}>🗑</button>
            </>}
          </div>
        ))}
      </div>
      {error && <p className="error small">{error}</p>}
      {canEdit && (
        <div className="new-rule">
          <span>When</span>
          <select value={draft.trigger} onChange={set('trigger')} aria-label="Trigger">{Object.entries(TRIGGERS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          {['due_soon', 'inactive'].includes(draft.trigger) && (
            <input type="number" min={draft.trigger === 'inactive' ? 1 : 0} max="365" style={{ width: 70 }} value={draft.trigger_value} onChange={set('trigger_value')} placeholder="days" aria-label="Days" />
          )}
          {draft.trigger === 'schedule' && (
            <>
              <select value={draft.schedule.every} onChange={(e) => setSchedule({ every: e.target.value, day: 1 })} aria-label="How often">
                <option value="day">every day</option><option value="week">every week on</option><option value="month">every month on day</option>
              </select>
              {draft.schedule.every === 'week' && (
                <select value={draft.schedule.day} onChange={(e) => setSchedule({ day: Number(e.target.value) })} aria-label="Weekday">{DAYS.map((n, i) => <option key={i} value={i}>{n}</option>)}</select>
              )}
              {draft.schedule.every === 'month' && (
                <input type="number" min="1" max="28" style={{ width: 60 }} value={draft.schedule.day} onChange={(e) => setSchedule({ day: Number(e.target.value) })} aria-label="Day of month" />
              )}
              <span>at</span>
              <select value={draft.schedule.hour} onChange={(e) => setSchedule({ hour: Number(e.target.value) })} aria-label="Hour">
                {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
              </select>
            </>
          )}
          <select value={draft.trigger_list_id} onChange={set('trigger_list_id')} aria-label="List">
            <option value="">any list</option>
            {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
          {draft.conditions.map((c, i) => (
            <span key={i} className="rule-cond">
              <span>{i === 0 ? 'if' : 'and'}</span>
              <select value={c.type} onChange={(e) => setCond(i, { type: e.target.value, value: '' })} aria-label="Condition">
                {Object.entries(CONDITIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              {['has_label', 'lacks_label'].includes(c.type) && (
                <select value={c.value} onChange={(e) => setCond(i, { value: e.target.value })} aria-label="Label"><option value="">Choose a label</option>{labels.map((l) => <option key={l.id} value={l.id}>{l.name || l.color}</option>)}</select>
              )}
              {['in_list', 'not_in_list'].includes(c.type) && (
                <select value={c.value} onChange={(e) => setCond(i, { value: e.target.value })} aria-label="List"><option value="">Choose a list</option>{lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
              )}
              {c.type === 'has_member' && (
                <select value={c.value} onChange={(e) => setCond(i, { value: e.target.value })} aria-label="Person"><option value="">Choose a person</option>{people.map((p) => <option key={p.id} value={p.id}>{p.display_name}</option>)}</select>
              )}
              {c.type === 'priority_at_least' && (
                <select value={c.value} onChange={(e) => setCond(i, { value: e.target.value })} aria-label="Priority">{PRIORITY.map((n, k) => <option key={k} value={k}>{n}</option>)}</select>
              )}
              <button className="icon-btn" aria-label="Remove condition" onClick={() => setDraft((d) => ({ ...d, conditions: d.conditions.filter((_, j) => j !== i) }))}>✕</button>
            </span>
          ))}
          {draft.conditions.length < 10 && <button className="btn subtle" onClick={() => setDraft((d) => ({ ...d, conditions: [...d.conditions, { type: 'has_label', value: '' }] }))}>+ condition</button>}
          <span>then</span>
          <select value={draft.action} onChange={set('action')} aria-label="Action">
            {Object.entries(ACTIONS).filter(([k]) => !(scheduled && k === 'join_actor')).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          {draft.action === 'move_to_list' && (
            <select value={draft.action_value} onChange={set('action_value')} aria-label="Target list"><option value="">Choose a list</option>{lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
          )}
          {['add_label', 'remove_label'].includes(draft.action) && (
            <select value={draft.action_value} onChange={set('action_value')} aria-label="Label"><option value="">Choose a label</option>{labels.map((l) => <option key={l.id} value={l.id}>{l.name || l.color}</option>)}</select>
          )}
          {draft.action === 'set_due_days' && <input type="number" min="0" max="365" style={{ width: 80 }} value={draft.action_value} onChange={set('action_value')} placeholder="days" aria-label="Days" />}
          {draft.action === 'set_priority' && (
            <select value={draft.action_value} onChange={set('action_value')} aria-label="Priority"><option value="">Choose</option>{PRIORITY.map((n, k) => <option key={k} value={k}>{n}</option>)}</select>
          )}
          {['add_comment', 'notify_members'].includes(draft.action) && (
            <input value={draft.action_value} onChange={set('action_value')} maxLength={500} placeholder={draft.action === 'add_comment' ? 'Comment text' : 'Message (optional)'} aria-label="Text" />
          )}
          <button className="btn primary" onClick={save}
            disabled={(needsValue && draft.action_value === '') || (['due_soon', 'inactive'].includes(draft.trigger) && draft.trigger_value === '')
              || draft.conditions.some((c) => ['has_label', 'lacks_label', 'in_list', 'not_in_list', 'has_member'].includes(c.type) && !c.value)}>
            Add rule
          </button>
        </div>
      )}
    </div>
  );
}

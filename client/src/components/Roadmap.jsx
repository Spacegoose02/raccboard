import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { addDays, daysBetween, fromYmd, ymd } from '../dates.js';
import { roadmapModel } from '../roadmap.js';

const ROW = 30;
const LABEL = 240;
const SCALES = { week: 14, month: 5, quarter: 2 }; // px per day

// Cross-board roadmap: dated cards and epics (cards with sub-cards) from every board you can see.
export default function Roadmap() {
  const [boards, setBoards] = useState(null);
  const [error, setError] = useState('');
  const [epicsOnly, setEpicsOnly] = useState(false);
  const [scale, setScale] = useState('month');
  useEffect(() => {
    api.get(`/roadmap${epicsOnly ? '?epics=1' : ''}`).then(setBoards).catch((e) => setError(e.message));
  }, [epicsOnly]);
  const today = ymd(new Date());
  const model = useMemo(() => roadmapModel(boards || [], today), [boards, today]);

  const DAY = SCALES[scale];
  const head = (
    <div className="roadmap-bar">
      <h2>Roadmap</h2>
      <p className="muted small grow">Dated cards and epics (cards with sub-cards) from every board you can open. Epics without dates span their sub-cards.</p>
      <label className="small"><input type="checkbox" checked={epicsOnly} onChange={(e) => setEpicsOnly(e.target.checked)} /> Epics only</label>
      <select value={scale} onChange={(e) => setScale(e.target.value)} aria-label="Zoom">
        <option value="week">Weeks</option><option value="month">Months</option><option value="quarter">Quarters</option>
      </select>
    </div>
  );
  if (error) return <div className="page wide">{head}<p className="error">{error}</p></div>;
  if (!boards) return <div className="page wide">{head}<p className="muted">Loading…</p></div>;
  if (!model.rows.length) return <div className="page wide">{head}<p className="muted">Nothing on the roadmap yet. Give cards start or due dates, or add sub-cards to a card to make it an epic.</p></div>;

  const { rows, first, days } = model;
  const x = (d) => daysBetween(first, d) * DAY;
  const width = days * DAY;
  const height = rows.length * ROW;
  const marks = [];
  for (let i = 0; i < days; i++) {
    const d = fromYmd(addDays(first, i));
    if (d.getDate() === 1 && (scale !== 'quarter' || d.getMonth() % 3 === 0)) {
      marks.push({ i, label: d.toLocaleDateString(undefined, { month: 'short', year: scale === 'week' ? undefined : 'numeric' }) });
    } else if (scale === 'week' && d.getDay() === 1) marks.push({ i, label: String(d.getDate()), minor: true });
  }
  return (
    <div className="page wide">
      {head}
      <div className="timeline-scroll roadmap">
        <div className="timeline-grid" style={{ width: LABEL + width }}>
          <div className="timeline-head" style={{ paddingLeft: LABEL }}>
            <div className="timeline-months" style={{ width }}>
              {marks.map((m) => <span key={m.i} className={m.minor ? 'minor' : ''} style={{ left: m.i * DAY }}>{m.label}</span>)}
            </div>
          </div>
          <div className="timeline-body" style={{ height }}>
            <div className="timeline-labels" style={{ width: LABEL }}>
              {rows.map((r, i) => (r.kind === 'board'
                ? <button key={`b${r.board.id}`} className="timeline-label roadmap-board" style={{ top: i * ROW, height: ROW, '--tile': r.board.color || 'var(--accent)' }}
                  onClick={() => navigate(`/b/${r.board.id}`)}>{r.board.name}</button>
                : <button key={r.item.id} className={`timeline-label ${r.child ? 'roadmap-child' : ''}`} style={{ top: i * ROW, height: ROW }}
                  title={`${r.item.title} · ${r.item.list_name}`} onClick={() => navigate(`/b/${r.board.id}/c/${r.item.id}`)}>
                  {r.item.epic ? '🗂 ' : ''}{r.item.title}
                </button>))}
            </div>
            <svg className="timeline-chart" width={width} height={height} style={{ left: LABEL }} role="img" aria-label="Roadmap">
              {marks.filter((m) => !m.minor).map((m) => <line key={m.i} x1={m.i * DAY} x2={m.i * DAY} y1={0} y2={height} className="rm-grid" />)}
              <line x1={x(today) + DAY / 2} x2={x(today) + DAY / 2} y1={0} y2={height} className="tl-today" />
              {rows.map((r, i) => {
                if (r.kind === 'board') return <rect key={`b${r.board.id}`} x={0} y={i * ROW} width={width} height={ROW} className="rm-board-row" />;
                const it = r.item;
                const w = Math.max(DAY, (daysBetween(it.start, it.end) + 1) * DAY - 2);
                const fill = r.board.color || undefined;
                return (
                  <g key={it.id} className={`tl-bar ${it.completed ? 'done' : ''}`} onClick={() => navigate(`/b/${r.board.id}/c/${it.id}`)}>
                    <title>{`${it.title}: ${it.start}${it.end !== it.start ? ` → ${it.end}` : ''}${it.epic ? ` · ${Math.round(it.progress * 100)}% done` : ''}`}</title>
                    <rect x={x(it.start) + 1} y={i * ROW + 7} width={w} height={ROW - 14} rx={4} style={{ fill, opacity: it.epic ? 0.45 : 1 }} />
                    {it.epic && it.progress > 0 && <rect x={x(it.start) + 1} y={i * ROW + 7} width={w * it.progress} height={ROW - 14} rx={4} style={{ fill }} />}
                  </g>
                );
              })}
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
}

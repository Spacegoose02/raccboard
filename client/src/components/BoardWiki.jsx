import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { timeAgo } from '../dates.js';
import { LiveDoc } from './LiveDoc.jsx';

// 📖 Wiki: one Markdown page per board for notes, how-tos and decisions, edited live by the team.
export default function BoardWiki({ boardId, canEdit }) {
  const [wiki, setWiki] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => api.get(`/boards/${boardId}/wiki`).then(setWiki).catch((e) => setError(e.message)), [boardId]);
  useEffect(() => { load(); }, [load]);
  if (error) return <div className="page"><p className="error">{error}</p></div>;
  if (!wiki) return <div className="page"><p className="muted">Loading…</p></div>;
  return (
    <div className="board-wiki">
      <div className="panel">
        <LiveDoc docKey={`wiki:${boardId}`} value={wiki.body} heading="📖 Board wiki" readOnly={!canEdit} onDone={load} rows={18}
          placeholder="Start the board's wiki: goals, how you work, links, decisions… (Markdown supported)"
          emptyText="This board has no wiki page yet." />
        {wiki.updated_at && <p className="muted small">Last edited {timeAgo(wiki.updated_at)}{wiki.updated_by_name ? ` by ${wiki.updated_by_name}` : ''}.</p>}
      </div>
    </div>
  );
}

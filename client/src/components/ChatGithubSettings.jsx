import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { IS_NATIVE } from '../config.js';
import { getSettings } from '../settings.js';
import { canManage } from '../roles.js';
import { confirmDialog } from '../dialog.js';

const when = (t) => (t ? new Date(t).toLocaleString() : 'never');
const origin = () => (IS_NATIVE ? (getSettings().serverUrl || '').replace(/\/+$/, '') : window.location.origin);
const EVENTS = { cards: 'Card changes', completed: 'Only completed cards', all: 'Everything on the board' };

// Settings → API & webhooks: Slack/Discord channels and GitHub, per board you manage.
export default function ChatGithubSettings() {
  const [boards, setBoards] = useState([]);
  const [board, setBoard] = useState('');
  useEffect(() => {
    api.get('/boards').then((all) => {
      const mine = all.filter((b) => !b.archived && canManage(b.my_role));
      setBoards(mine);
      setBoard(mine[0]?.id || '');
    }).catch(() => {});
  }, []);
  if (!boards.length) return null;
  return (
    <div className="integration-block">
      <h4>Slack, Discord and GitHub</h4>
      <select value={board} onChange={(e) => setBoard(e.target.value)} aria-label="Board">
        {boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
      {board && <ChatHooks key={`c${board}`} boardId={board} />}
      {board && <Github key={`g${board}`} boardId={board} />}
    </div>
  );
}

function ChatHooks({ boardId }) {
  const [hooks, setHooks] = useState([]);
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState('cards');
  const [msg, setMsg] = useState('');
  const load = useCallback(() => api.get(`/boards/${boardId}/chat-hooks`).then(setHooks).catch((e) => setMsg(e.message)), [boardId]);
  useEffect(() => { load(); }, [load]);
  const act = async (fn) => { setMsg(''); try { await fn(); } catch (e) { setMsg(e.message); } load(); };
  return (
    <section className="stack">
      <h5>💬 Post to Slack or Discord</h5>
      <p className="muted small">Paste an incoming-webhook URL (Slack: <i>Apps → Incoming Webhooks</i>; Discord: <i>Channel settings → Integrations → Webhooks</i>). Changes are posted in small batches.</p>
      <form className="row wrap" onSubmit={(e) => { e.preventDefault(); act(async () => { await api.post(`/boards/${boardId}/chat-hooks`, { url, events }); setUrl(''); }); }}>
        <input className="grow" type="url" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://hooks.slack.com/services/… or https://discord.com/api/webhooks/…" aria-label="Webhook URL" />
        <select value={events} onChange={(e) => setEvents(e.target.value)} aria-label="What to post">
          {Object.entries(EVENTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button className="btn primary">Add channel</button>
      </form>
      <ul className="backup-list">
        {hooks.map((h) => (
          <li key={h.id}>
            <span>{h.kind === 'slack' ? 'Slack' : 'Discord'} · {EVENTS[h.events]} · {h.url_hint} · last {h.last_status || 'not sent'} {h.last_sent_at ? `(${when(h.last_sent_at)})` : ''}</span>
            <span>
              <button className="btn subtle" onClick={() => act(async () => { const r = await api.post(`/boards/${boardId}/chat-hooks/${h.id}/test`); setMsg(`Test message: ${r.status}`); })}>Test</button>
              <button className="btn subtle" onClick={() => act(() => api.del(`/boards/${boardId}/chat-hooks/${h.id}`))}>Delete</button>
            </span>
          </li>
        ))}
      </ul>
      {msg && <p className="muted small">{msg}</p>}
    </section>
  );
}

function Github({ boardId }) {
  const [gh, setGh] = useState(null);
  const [lists, setLists] = useState([]);
  const [secret, setSecret] = useState('');
  const [msg, setMsg] = useState('');
  const load = useCallback(() => api.get(`/boards/${boardId}/github`).then(setGh).catch((e) => setMsg(e.message)), [boardId]);
  useEffect(() => { load(); api.get(`/boards/${boardId}`).then((d) => setLists(d.lists)).catch(() => {}); }, [load, boardId]);
  const act = async (fn) => { setMsg(''); try { await fn(); } catch (e) { setMsg(e.message); } load(); };
  if (!gh) return null;
  const url = gh.enabled && `${origin()}/api/github/${gh.token}`;
  const turnOn = (rotate) => act(async () => { const r = await api.post(`/boards/${boardId}/github`, { list_id: gh.list_id || lists[0]?.id, rotate }); if (r.secret) setSecret(r.secret); });
  return (
    <section className="stack">
      <h5>🐙 GitHub issues and pull requests</h5>
      <p className="muted small">New issues and pull requests become cards. Closing an issue or merging a pull request completes its card; reopening brings it back.</p>
      {!gh.enabled ? <button className="btn primary" onClick={() => turnOn(false)}>Turn on</button> : (
        <>
          <label className="field">New cards go to
            <select value={gh.list_id || ''} onChange={(e) => act(() => api.post(`/boards/${boardId}/github`, { list_id: e.target.value }))}>
              <option value="">First list</option>
              {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </label>
          <p className="small">In your repository: <b>Settings → Webhooks → Add webhook</b>. Payload URL:</p>
          <input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Payload URL" />
          <p className="small">Content type <code>application/json</code>, events <b>Issues</b> and <b>Pull requests</b>, and the secret{secret ? ' below.' : ' shown when you turned it on (make a new one if you lost it).'}</p>
          {secret && <p className="secret-once">Secret (shown once): <code>{secret}</code></p>}
          <p className="muted small">Last event: {gh.last_event || 'none yet'} {gh.last_event_at ? `(${when(gh.last_event_at)})` : ''}</p>
          <div className="row">
            <button className="btn" onClick={async () => (await confirmDialog('Make a new URL and secret? Update the webhook in GitHub afterwards.')) && turnOn(true)}>New URL and secret</button>
            <button className="btn danger" onClick={async () => (await confirmDialog('Turn off GitHub for this board?')) && act(() => api.del(`/boards/${boardId}/github`))}>Turn off</button>
          </div>
        </>
      )}
      {msg && <p className="muted small">{msg}</p>}
    </section>
  );
}

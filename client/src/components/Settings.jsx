import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { APP_MASCOT, APP_NAME, COLORS, IS_NATIVE, THEMES } from '../config.js';
import { navigate } from '../router.js';
import { updateSettings, useSettings } from '../settings.js';
import { ServerForm } from './ServerSetup.jsx';
import { Avatar, RACCOONS, RaccoonFace } from './Avatar.jsx';
import { ColorPicker, Menu } from './ui.jsx';
import { loadUsers, setCurrentUser, signOut, useAuth } from '../auth.js';
import { SharePanel } from './Share.jsx';
import CalendarSettings from './CalendarSettings.jsx';
import EmailSettings from './EmailSettings.jsx';
import SignInSettings from './SignInSettings.jsx';
import BackupSettings from './BackupSettings.jsx';
import IntegrationSettings from './IntegrationSettings.jsx';
import { canManage } from '../roles.js';
import { confirmDialog, notifyError, promptDialog } from '../dialog.js';

// Every setting lives on this one page, grouped into sections.
const SECTIONS = [
  { id: 'profile', label: 'Profile' },
  { id: 'users', label: 'Users', admin: true },
  { id: 'teams', label: 'Teams & families' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'signin', label: 'Sign-in', admin: true },
  { id: 'email', label: 'Email', admin: true },
  { id: 'backups', label: 'Backups', admin: true },
  { id: 'integrations', label: 'API & webhooks' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'boards', label: 'Boards & labels' },
  IS_NATIVE && { id: 'server', label: 'Server' },
  { id: 'about', label: 'About' },
].filter(Boolean);

export default function Settings({ boardId }) {
  const { user } = useAuth();
  const sections = SECTIONS.filter((s) => !s.admin || user?.role === 'admin');
  const refs = useRef({});
  const scrollTo = (id) => refs.current[id]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  useEffect(() => { if (boardId) setTimeout(() => scrollTo('boards'), 50); }, [boardId]);
  // Coming back from Google's consent screen.
  useEffect(() => { if (window.location.hash.includes('google=')) setTimeout(() => scrollTo('calendar'), 50); }, []);
  const section = (id) => (el) => { refs.current[id] = el; };

  return (
    <div className="page settings">
      <h2>Settings</h2>
      <div className="settings-layout">
        <nav className="settings-nav">
          {sections.map((s) => <button key={s.id} onClick={() => scrollTo(s.id)}>{s.label}</button>)}
        </nav>
        <div className="settings-body">
          <section className="panel" ref={section('profile')}><ProfileSettings /></section>
          {user?.role === 'admin' && <section className="panel" ref={section('users')}><UsersSettings /></section>}
          <section className="panel" ref={section('teams')}><TeamsSettings /></section>
          <section className="panel" ref={section('calendar')}><CalendarSettings /></section>
          {user?.role === 'admin' && <section className="panel" ref={section('signin')}><SignInSettings /></section>}
          {user?.role === 'admin' && <section className="panel" ref={section('email')}><EmailSettings /></section>}
          {user?.role === 'admin' && <section className="panel" ref={section('backups')}><BackupSettings /></section>}
          <section className="panel" ref={section('integrations')}><IntegrationSettings /></section>
          <section className="panel" ref={section('appearance')}><ThemeSettings /></section>
          <section className="panel" ref={section('boards')}><BoardSettings initialBoardId={boardId} /></section>
          {IS_NATIVE && (
            <section className="panel" ref={section('server')}>
              <h3>Server</h3>
              <p className="muted">The {APP_NAME} server this app talks to.</p>
              <ServerForm buttonLabel="Save server" />
            </section>
          )}
          <section className="panel" ref={section('about')}>
            <h3>About</h3>
            <p className="muted">{APP_MASCOT} {APP_NAME}: a self-hosted Kanban board. Data lives on your server in a single SQLite file.</p>
          </section>
        </div>
      </div>
    </div>
  );
}

function ProfileSettings() {
  const { user } = useAuth();
  const [form, setForm] = useState({ username: user.username, display_name: user.display_name, email: user.email });
  const [pw, setPw] = useState({ current_password: '', new_password: '', confirm: '' });
  const [msg, setMsg] = useState({ profile: '', password: '', avatar: '' });
  const fileRef = useRef(null);
  const note = (k, v) => setMsg((m) => ({ ...m, [k]: v }));
  const save = async (body, key, done = 'Saved ✓') => {
    try {
      const u = await api.patch('/auth/me', body);
      setCurrentUser(u);
      if (key === 'profile') setForm((f) => ({ ...f, username: u.username })); // show the saved (lowercase) form
      note(key, done);
      return true;
    } catch (e) { note(key, e.message); return false; }
  };
  const savePassword = async () => {
    if (pw.new_password !== pw.confirm) { note('password', 'New passwords do not match'); return; }
    const ok = await save({ current_password: pw.current_password, new_password: pw.new_password }, 'password', 'Password changed ✓ Other devices were signed out.');
    if (ok) setPw({ current_password: '', new_password: '', confirm: '' });
  };
  const uploadPhoto = async (file) => {
    if (!file) return;
    try { setCurrentUser(await api.upload('/auth/me/photo', file, 'photo')); note('avatar', 'Photo saved ✓'); } catch (e) { note('avatar', e.message); }
  };
  const pick = (avatar) => save({ avatar }, 'avatar', 'Avatar saved ✓');

  return (
    <>
      <h3>Profile</h3>
      <div className="profile-head">
        <Avatar user={user} size={64} />
        <div>
          <div className="profile-name">{user.display_name}</div>
          <div className="muted">@{user.username}{user.role === 'admin' ? ' · admin' : ''}{user.oidc ? ' · single sign-on' : ''}</div>
        </div>
        <div className="spacer" />
        <button className="btn" onClick={signOut}>Sign out</button>
      </div>

      <h4>Avatar</h4>
      <div className="avatar-grid">
        {RACCOONS.map((_, i) => (
          <button key={i} className={`avatar-choice ${user.avatar === `raccoon:${i}` ? 'selected' : ''}`} onClick={() => pick(`raccoon:${i}`)} aria-label={`Raccoon ${i + 1}`}>
            <RaccoonFace index={i} size={48} />
          </button>
        ))}
        <button className={`avatar-choice text ${!user.avatar ? 'selected' : ''}`} onClick={() => pick('')}>Initials</button>
        <button className={`avatar-choice text ${user.avatar.startsWith('photo:') ? 'selected' : ''}`} onClick={() => fileRef.current?.click()}>Upload photo</button>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => { uploadPhoto(e.target.files[0]); e.target.value = ''; }} />
      </div>
      {msg.avatar && <p className="muted small">{msg.avatar}</p>}

      <h4>Details</h4>
      <div className="form-grid">
        <label className="field">Username (to sign in)
          <input value={form.username} maxLength={32} autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="username"
            onChange={(e) => setForm({ ...form, username: e.target.value })} />
        </label>
        <label className="field">Display name (shown to others)<input value={form.display_name} maxLength={60} onChange={(e) => setForm({ ...form, display_name: e.target.value })} /></label>
        <label className="field">Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
      </div>
      <div className="row">
        <button className="btn primary" onClick={() => save(form, 'profile')}>Save details</button>
        {msg.profile && <span className="muted small">{msg.profile}</span>}
      </div>

      <h4>{user.has_password ? 'Change password' : 'Set a password'}</h4>
      {!user.has_password && <p className="muted small">You sign in with single sign-on. A password also lets you sign in from the Android app.</p>}
      <div className="form-grid">
        {user.has_password && (
          <label className="field">Current password
            <input type="password" autoComplete="current-password" value={pw.current_password} onChange={(e) => setPw({ ...pw, current_password: e.target.value })} />
          </label>
        )}
        <label className="field">New password
          <input type="password" autoComplete="new-password" minLength={8} value={pw.new_password} onChange={(e) => setPw({ ...pw, new_password: e.target.value })} />
        </label>
        <label className="field">Confirm new password
          <input type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
        </label>
      </div>
      <div className="row">
        <button className="btn" disabled={!pw.new_password} onClick={savePassword}>{user.has_password ? 'Change password' : 'Set password'}</button>
        {msg.password && <span className="muted small">{msg.password}</span>}
      </div>
      <SsoLink user={user} />
    </>
  );
}

// Link or unlink your own single sign-on (e.g. TinyAuth) login.
function SsoLink({ user }) {
  const { oidc } = useAuth();
  const hash = window.location.hash;
  const back = new URLSearchParams(hash.split('?')[1] || '');
  const [msg, setMsg] = useState(back.get('sso') === 'linked' ? 'Linked ✓' : back.get('sso_error') || '');
  if (!oidc?.configured && !user.oidc) return null;
  const name = oidc?.name || 'single sign-on';
  const unlink = async () => {
    if (!(await confirmDialog(`Unlink ${name}? You'll sign in with your username and password.`))) return;
    try { setCurrentUser(await api.del('/auth/me/oidc')); setMsg('Unlinked ✓'); } catch (e) { setMsg(e.message); }
  };
  return (
    <>
      <h4>Single sign-on</h4>
      {user.oidc ? (
        <div className="row wrap">
          <span className="muted small">This account is linked to {name}.</span>
          <button className="btn danger" onClick={unlink}>Unlink</button>
        </div>
      ) : IS_NATIVE ? (
        <p className="muted small">Link {name} from Settings → Profile on the web.</p>
      ) : (
        <div className="row wrap">
          <span className="muted small">Sign in with {name} once to link it to this account.</span>
          <a className="btn" href={`/api/auth/oidc/start?link=1&return=${encodeURIComponent('/settings')}`}>Link {name} account</a>
        </div>
      )}
      {msg && <p className={msg.includes('✓') ? 'muted small' : 'error small'}>{msg}</p>}
    </>
  );
}

function UsersSettings() {
  const { user: me, users, oidc } = useAuth();
  const ssoName = oidc?.name || 'single sign-on';
  const empty = { username: '', display_name: '', password: '', role: 'user' };
  const [form, setForm] = useState(empty);
  const [msg, setMsg] = useState('');
  const act = async (fn, ok = '') => {
    try { await fn(); setMsg(ok); } catch (e) { setMsg(e.message); }
    loadUsers();
  };
  const add = () => act(async () => { await api.post('/users', form); setForm(empty); }, `Added ${form.username} ✓`);
  const [resetFor, setResetFor] = useState(null);
  const [renameFor, setRenameFor] = useState(null);

  return (
    <>
      <h3>Users</h3>
      <p className="muted">Everyone who can sign in. Admins add people, reset passwords and manage roles.</p>
      <div className="user-list">
        {users.map((u) => (
          <div key={u.id} className="user-row">
            <Avatar user={u} size={36} />
            <div className="grow">
              <div><b>{u.display_name}</b></div>
              <div className="small">Signs in as <code>{u.username}</code></div>
              <div className="muted small">{u.role}{u.oidc ? ' · single sign-on' : ''}{u.oidc_pending ? ` · links to "${u.oidc_pending}" on next sign-on` : ''}{u.email ? ` · ${u.email}` : ''}</div>
            </div>
            {u.id !== me.id && (
              <Menu items={[
                !u.oidc && { label: u.oidc_pending ? 'Change single sign-on link' : 'Link single sign-on account', onClick: async () => {
                  const v = (await promptDialog(`Their ${ssoName} username or email. It links the first time they sign in with ${ssoName}.`, u.oidc_pending || ''));
                  if (v !== null) act(() => api.patch(`/users/${u.id}`, { oidc_link: v }), v.trim() ? `${u.display_name} will be linked on their next ${ssoName} sign-in ✓` : 'Link cancelled ✓');
                } },
                (u.oidc || u.oidc_pending) && { label: 'Unlink single sign-on', onClick: async () => (await confirmDialog(`Unlink ${u.display_name} from ${ssoName}?${u.has_password ? '' : ' They have no password, so reset it so they can still sign in.'}`)) && act(() => api.patch(`/users/${u.id}`, { oidc_unlink: true, oidc_link: '' }), 'Unlinked ✓') },
                u.role !== 'admin' && { label: 'Make admin', onClick: () => act(() => api.patch(`/users/${u.id}`, { role: 'admin' })) },
                u.role !== 'user' && { label: 'Make regular user', onClick: () => act(() => api.patch(`/users/${u.id}`, { role: 'user' })) },
                u.role !== 'guest' && { label: 'Make guest (only boards shared with them)', onClick: () => act(() => api.patch(`/users/${u.id}`, { role: 'guest' })) },
                { label: 'Change username', onClick: () => setRenameFor(u) },
                { label: 'Reset password', onClick: () => setResetFor(u) },
                { label: 'Delete user', danger: true, onClick: async () => (await confirmDialog(`Delete ${u.display_name}? Their comments stay, unlinked from the account.`)) && act(() => api.del(`/users/${u.id}`)) },
              ]} />
            )}
          </div>
        ))}
      </div>
      {renameFor && (
        <UsernameDialog
          user={renameFor}
          onCancel={() => setRenameFor(null)}
          onSave={async (username) => {
            const u = await api.patch(`/users/${renameFor.id}`, { username });
            setMsg(`${renameFor.display_name} now signs in as "${u.username}" ✓ Their password is unchanged.`);
            setRenameFor(null);
            loadUsers();
          }}
        />
      )}
      {resetFor && (
        <PasswordDialog
          title={`New password for ${resetFor.display_name} (@${resetFor.username})`}
          onCancel={() => setResetFor(null)}
          onSave={async (password) => {
            await api.patch(`/users/${resetFor.id}`, { password });
            setMsg(`Password for @${resetFor.username} reset ✓ They were signed out everywhere.`);
            setResetFor(null);
          }}
        />
      )}
      <h4>Add a user</h4>
      <div className="form-grid">
        <label className="field">Username<input autoCapitalize="off" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></label>
        <label className="field">Display name<input value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} /></label>
        <label className="field">Temporary password<input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
        <label className="field">Role
          <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            <option value="user">User</option>
            <option value="admin">Admin</option>
            <option value="guest">Guest (only boards shared with them)</option>
          </select>
        </label>
      </div>
      <div className="row">
        <button className="btn primary" disabled={!form.username || !form.password} onClick={add}>Add user</button>
        {msg && <span className="muted small">{msg}</span>}
      </div>
    </>
  );
}

function ThemeSettings() {
  const settings = useSettings();
  return (
    <>
      <h3>Theme</h3>
      <div className="theme-grid">
        {THEMES.map((t) => (
          <button key={t.id} className={`theme-option ${settings.theme === t.id ? 'selected' : ''}`} onClick={() => updateSettings({ theme: t.id })}>
            <div className="theme-preview" style={{ background: t.swatch[0] }}>
              <div className="tp-list" style={{ background: t.swatch[1] }}>
                <div className="tp-card" style={{ background: t.swatch[2] }} />
                <div className="tp-card" style={{ background: t.swatch[2] }} />
                <div className="tp-accent" style={{ background: t.swatch[3] }} />
              </div>
              <div className="tp-list" style={{ background: t.swatch[1] }}>
                <div className="tp-card" style={{ background: t.swatch[2] }} />
              </div>
            </div>
            <span>{settings.theme === t.id ? '● ' : ''}{t.name}</span>
          </button>
        ))}
      </div>
    </>
  );
}

function BoardSettings({ initialBoardId }) {
  const [boards, setBoards] = useState(null);
  const [selected, setSelected] = useState(initialBoardId || '');
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');

  const loadBoards = useCallback(() => api.get('/boards').then((all) => {
    const b = all.filter((x) => canManage(x.my_role));
    setBoards(b);
    setSelected((cur) => (cur && b.some((x) => x.id === cur) ? cur : b[0]?.id || ''));
  }).catch((e) => setError(e.message)), []);
  const loadDetail = useCallback(() => {
    if (!selected) { setDetail(null); return; }
    api.get(`/boards/${selected}`).then(setDetail).catch((e) => setError(e.message));
  }, [selected]);
  useEffect(() => { loadBoards(); }, [loadBoards]);
  useEffect(() => { loadDetail(); }, [loadDetail]);

  const act = async (fn) => {
    try { await fn(); } catch (e) { notifyError(e.message); }
    loadBoards();
    loadDetail();
  };

  if (error) return <><h3>Boards & labels</h3><p className="error">{error}</p></>;
  if (!boards) return <><h3>Boards & labels</h3><p className="muted">Loading…</p></>;
  if (!boards.length) return <><h3>Boards & labels</h3><p className="muted">You don't own any boards yet. <a href="#/">Create one</a>.</p></>;

  const board = detail?.board;
  const status = (b) => (b.archived ? ' (archived)' : b.completed_at ? ' (completed)' : '');
  return (
    <>
      <h3>Boards & labels</h3>
      <label className="field">Board
        <select value={selected} onChange={(e) => setSelected(e.target.value)}>
          {boards.map((b) => <option key={b.id} value={b.id}>{b.name}{status(b)}</option>)}
        </select>
      </label>
      {board && board.id === selected && (
        <div className="stack board-settings">
          <BoardNameColor key={board.id} board={board} onSave={(patch) => act(() => api.patch(`/boards/${board.id}`, patch))} />

          <h4>Sharing</h4>
          <SharePanel key={board.id} boardId={board.id} />

          <h4>Labels (statuses)</h4>
          <div className="label-editor">
            {detail.labels.map((l) => (
              <LabelRow key={l.id} label={l}
                onSave={(patch) => act(() => api.patch(`/labels/${l.id}`, patch))}
                onDelete={async () => (await confirmDialog(`Delete label "${l.name}" from every card on this board?`)) && act(() => api.del(`/labels/${l.id}`))} />
            ))}
            <NewLabel onAdd={(name, color) => act(() => api.post(`/boards/${board.id}/labels`, { name, color }))} />
          </div>

          <h4>Status</h4>
          <div className="row wrap">
            <button className="btn" onClick={() => navigate(`/b/${board.id}`)}>Open board</button>
            <button className="btn" onClick={() => act(() => api.patch(`/boards/${board.id}`, { completed: !board.completed_at }))}>
              {board.completed_at ? '↺ Reopen board' : '✓ Complete board'}
            </button>
            <button className="btn" onClick={() => act(() => api.patch(`/boards/${board.id}`, { archived: !board.archived }))}>
              {board.archived ? 'Restore board' : 'Archive board'}
            </button>
            <button className="btn danger" onClick={async () => {
              if ((await promptDialog(`Type the board name to delete it forever:\n${board.name}`)) === board.name) {
                act(async () => { await api.del(`/boards/${board.id}`); setSelected(''); });
              }
            }}>Delete forever</button>
          </div>
        </div>
      )}
    </>
  );
}

function BoardNameColor({ board, onSave }) {
  const [name, setName] = useState(board.name);
  return (
    <>
      <label className="field">Name
        <div className="row">
          <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && name.trim() && onSave({ name })} />
          <button className="btn primary" disabled={!name.trim() || name === board.name} onClick={() => onSave({ name })}>Rename</button>
        </div>
      </label>
      <label className="field">Color</label>
      <ColorPicker colors={COLORS} value={board.color} onChange={(color) => onSave({ color })} />
    </>
  );
}

function LabelRow({ label, onSave, onDelete }) {
  const [name, setName] = useState(label.name);
  const [open, setOpen] = useState(false);
  return (
    <div className="label-row">
      <button className="swatch label-swatch" style={{ background: label.color }} onClick={() => setOpen((o) => !o)} aria-label="Change color" />
      <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)}
        onBlur={() => name !== label.name && onSave({ name })} onKeyDown={(e) => e.key === 'Enter' && e.target.blur()} />
      <button className="icon-btn" onClick={onDelete} title="Delete label" aria-label="Delete label">🗑</button>
      {open && <div className="label-colors"><ColorPicker colors={COLORS} value={label.color} onChange={(color) => { setOpen(false); onSave({ color }); }} /></div>}
    </div>
  );
}

function NewLabel({ onAdd }) {
  const [name, setName] = useState('');
  const [color, setColor] = useState(COLORS[9]);
  const add = () => { if (!name.trim()) return; onAdd(name.trim(), color); setName(''); };
  return (
    <div className="stack new-label">
      <div className="row">
        <span className="swatch label-swatch" style={{ background: color }} />
        <input placeholder="New label name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className="btn" onClick={add}>Add</button>
      </div>
      <ColorPicker colors={COLORS} value={color} onChange={setColor} />
    </div>
  );
}

function TeamsSettings() {
  const { user: me, users, oidc } = useAuth();
  const ssoName = oidc?.name || 'single sign-on';
  const [teams, setTeams] = useState(null);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState('');
  const load = useCallback(() => api.get('/teams').then(setTeams).catch((e) => setMsg(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const act = async (fn) => {
    setMsg('');
    try { await fn(); } catch (e) { setMsg(e.message); }
    load();
  };
  const create = () => { if (name.trim()) { act(() => api.post('/teams', { name })); setName(''); } };

  return (
    <>
      <h3>Teams & families</h3>
      <p className="muted">Group people (a household, a family, a project crew) and share boards with the whole group at once from a board's Share button.</p>
      {msg && <p className="error">{msg}</p>}
      {teams?.map((t) => {
        const myRole = t.members.find((m) => m.id === me.id)?.team_role;
        const manage = myRole === 'owner' || me.role === 'admin';
        const memberIds = new Set(t.members.map((m) => m.id));
        return (
          <div key={t.id} className="team-card">
            <div className="row spread">
              <InlineTeamName team={t} editable={manage} onSave={(n) => act(() => api.patch(`/teams/${t.id}`, { name: n }))} />
              {manage
                ? <button className="btn danger subtle" onClick={async () => (await confirmDialog(`Delete team "${t.name}"? Boards shared with it lose that access.`)) && act(() => api.del(`/teams/${t.id}`))}>Delete team</button>
                : <button className="btn subtle" onClick={async () => (await confirmDialog(`Leave "${t.name}"?`)) && act(() => api.del(`/teams/${t.id}/members/${me.id}`))}>Leave</button>}
            </div>
            <div className="team-members">
              {t.members.map((m) => (
                <div key={m.id} className="user-row">
                  <Avatar user={m} size={30} />
                  <div className="grow"><b>{m.display_name}</b>{m.id === me.id ? ' (you)' : ''} <span className="muted small">{m.team_role === 'owner' ? '· owner' : ''}</span></div>
                  {manage && m.id !== me.id && (
                    <Menu items={[
                      { label: m.team_role === 'owner' ? 'Make member' : 'Make owner', onClick: () => act(() => api.put(`/teams/${t.id}/members/${m.id}`, { role: m.team_role === 'owner' ? 'member' : 'owner' })) },
                      { label: 'Remove from team', danger: true, onClick: () => act(() => api.del(`/teams/${t.id}/members/${m.id}`)) },
                    ]} />
                  )}
                </div>
              ))}
            </div>
            {manage && (
              <select value="" onChange={(e) => e.target.value && act(() => api.put(`/teams/${t.id}/members/${e.target.value}`))} aria-label="Add someone">
                <option value="">+ Add someone…</option>
                {users.filter((u) => !memberIds.has(u.id)).map((u) => <option key={u.id} value={u.id}>{u.display_name} (@{u.username})</option>)}
              </select>
            )}
          </div>
        );
      })}
      {teams?.length === 0 && <p className="muted small">No teams yet.</p>}
      {me?.role !== 'guest' && <div className="row">
        <input placeholder="New team name, e.g. The Smiths" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
        <button className="btn primary" disabled={!name.trim()} onClick={create}>Create team</button>
      </div>}
    </>
  );
}

function InlineTeamName({ team, editable, onSave }) {
  const [name, setName] = useState(team.name);
  if (!editable) return <b className="team-name">👪 {team.name}</b>;
  return (
    <span className="row team-name">👪
      <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)}
        onBlur={() => name.trim() && name !== team.name && onSave(name)} onKeyDown={(e) => e.key === 'Enter' && e.target.blur()} />
    </span>
  );
}

// A real password form: masked by default, no auto-capitalize or autocorrect, typed twice.
function PasswordDialog({ title, onSave, onCancel }) {
  const [pw, setPw] = useState('');
  const [confirm2, setConfirm2] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (pw.length < 8) return setError('Use at least 8 characters');
    if (pw !== pw.trim()) return setError('Remove the space at the start or end');
    if (pw !== confirm2) return setError("The two passwords don't match");
    setBusy(true);
    try { await onSave(pw); } catch (err) { setError(err.message); setBusy(false); }
  };
  const field = { type: show ? 'text' : 'password', autoComplete: 'new-password', autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false };
  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <form className="modal small stack" onMouseDown={(e) => e.stopPropagation()} onSubmit={submit}>
        <h3>{title}</h3>
        <label className="field">New password<input {...field} autoFocus value={pw} onChange={(e) => setPw(e.target.value)} /></label>
        <label className="field">Type it again<input {...field} value={confirm2} onChange={(e) => setConfirm2(e.target.value)} /></label>
        <label className="check-field"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show password</label>
        {error && <p className="error small">{error}</p>}
        <div className="row">
          <button className="btn primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Set password'}</button>
          <button className="btn" type="button" onClick={onCancel}>Cancel</button>
        </div>
        <p className="muted small">They'll be signed out on all devices and can sign in with this password right away.</p>
      </form>
    </div>
  );
}

function UsernameDialog({ user, onSave, onCancel }) {
  const [name, setName] = useState(user.username);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const clean = name.trim().toLowerCase();
  const submit = async (e) => {
    e.preventDefault();
    if (!/^[a-z0-9._-]{2,32}$/.test(clean)) return setError('2-32 characters: letters, numbers, dot, dash or underscore');
    setBusy(true);
    try { await onSave(clean); } catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <form className="modal small stack" onMouseDown={(e) => e.stopPropagation()} onSubmit={submit}>
        <h3>Change username for {user.display_name}</h3>
        <label className="field">New username
          <input autoFocus value={name} maxLength={32} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => setName(e.target.value)} />
        </label>
        {clean && clean !== name && <p className="muted small">Will be saved as <code>{clean}</code></p>}
        {error && <p className="error small">{error}</p>}
        <div className="row">
          <button className="btn primary" type="submit" disabled={busy || !clean}>{busy ? 'Saving…' : 'Save'}</button>
          <button className="btn" type="button" onClick={onCancel}>Cancel</button>
        </div>
        <p className="muted small">This is what they type to sign in. Their password and everything else stay the same.</p>
      </form>
    </div>
  );
}

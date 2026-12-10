import { lazy, Suspense, useEffect, useState } from 'react';
import { APP_MASCOT, APP_NAME, IS_NATIVE } from './config.js';
import { startPush } from './push.js';
import { updateSettings, useSettings } from './settings.js';
import { pendingCount } from './offline.js';
import { CommandPalette } from './components/CommandPalette.jsx';
import { UndoToast } from './components/UndoToast.jsx';
import { DialogHost } from './components/Dialog.jsx';
import { NotificationBell } from './components/Notifications.jsx';
import { refreshAuth, signOut, useAuth } from './auth.js';
import Home from './components/Home.jsx';
import Board from './components/Board.jsx';
const Settings = lazy(() => import('./components/Settings.jsx'));
import ServerSetup from './components/ServerSetup.jsx';
import SignIn from './components/SignIn.jsx';
const CalendarView = lazy(() => import('./components/CalendarView.jsx'));
const MyWork = lazy(() => import('./components/MyWork.jsx'));
const Roadmap = lazy(() => import('./components/Roadmap.jsx'));
const PublicBoard = lazy(() => import('./components/PublicBoard.jsx'));
const PublicForm = lazy(() => import('./components/Forms.jsx'));
import { Avatar } from './components/Avatar.jsx';
import { Menu } from './components/ui.jsx';

// Tiny hash router: #/  ·  #/login  ·  #/calendar  ·  #/settings[/board/:boardId]  ·  #/b/:boardId  ·  #/b/:boardId/c/:cardId
function parse(hash) {
  const parts = hash.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean);
  if (parts[0] === 'calendar') return { page: 'calendar' };
  if (parts[0] === 'me') return { page: 'me' };
  if (parts[0] === 'roadmap') return { page: 'roadmap' };
  if (parts[0] === 'p' && parts[1]) return { page: 'public', token: parts[1] };
  if (parts[0] === 'f' && parts[1]) return { page: 'form', token: parts[1] };
  if (parts[0] === 'reset' && parts[1]) return { page: 'reset', token: parts[1] };
  if (parts[0] === 'settings') return { page: 'settings', boardId: parts[1] === 'board' ? parts[2] : null };
  if (parts[0] === 'b' && parts[1]) return { page: 'board', boardId: parts[1], cardId: parts[2] === 'c' ? parts[3] : null };
  return { page: 'home' };
}

export default function App() {
  const [route, setRoute] = useState(() => parse(window.location.hash));
  const { serverUrl } = useSettings();
  const auth = useAuth();
  const needsServer = IS_NATIVE && !serverUrl;
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);
  useEffect(() => {
    const down = () => setOffline(true);
    const up = () => setOffline(false);
    window.addEventListener('offline', down);
    window.addEventListener('online', up);
    window.addEventListener('rb:offline', down);
    window.addEventListener('rb:online', up);
    return () => ['offline', 'online', 'rb:offline', 'rb:online'].forEach((ev, i) => window.removeEventListener(ev, [down, up, down, up][i]));
  }, []);
  const [pending, setPending] = useState(pendingCount);
  useEffect(() => {
    const on = (e) => setPending(e.detail);
    window.addEventListener('rb:queue', on);
    return () => window.removeEventListener('rb:queue', on);
  }, []);

  useEffect(() => {
    const onHash = () => setRoute(parse(window.location.hash));
    const onChangeServer = () => updateSettings({ serverUrl: '', authToken: '' });
    window.addEventListener('hashchange', onHash);
    window.addEventListener('rb:change-server', onChangeServer);
    return () => { window.removeEventListener('hashchange', onHash); window.removeEventListener('rb:change-server', onChangeServer); };
  }, []);

  useEffect(() => { if (!needsServer) refreshAuth(); }, [needsServer, serverUrl]);
  useEffect(() => { if (auth.user) startPush(); }, [auth.user]);

  useEffect(() => {
    if (route.page !== 'board') document.title = route.page === 'settings' ? `Settings · ${APP_NAME}` : route.page === 'calendar' ? `Calendar · ${APP_NAME}` : route.page === 'me' ? `My work · ${APP_NAME}` : route.page === 'roadmap' ? `Roadmap · ${APP_NAME}` : APP_NAME;
  }, [route.page]);

  let content;
  if (needsServer) content = <ServerSetup onDone={() => { window.location.hash = '/'; }} />;
  else if (route.page === 'form') content = <Suspense fallback={<div className="page"><p className="muted">Loading…</p></div>}><PublicForm token={route.token} /></Suspense>;
  else if (route.page === 'public') content = <Suspense fallback={<div className="page"><p className="muted">Loading…</p></div>}><PublicBoard token={route.token} /></Suspense>;
  else if (auth.loading) content = <div className="page"><p className="muted">Loading…</p></div>;
  else if (auth.error && !auth.user) {
    content = (
      <div className="setup">
        <p className="error">Can't reach the server: {auth.error}</p>
        <button className="btn" onClick={refreshAuth}>Try again</button>
        {IS_NATIVE && <button className="btn" onClick={() => window.dispatchEvent(new Event('rb:change-server'))}>Change server</button>}
      </div>
    );
  } else if (route.page === 'reset') content = <SignIn key="reset" resetToken={route.token} />;
  else if (!auth.user) content = <SignIn key={auth.setupRequired ? 'setup' : 'login'} />;
  else {
    content = (
      <Suspense fallback={<div className="page"><p className="muted">Loading…</p></div>}>
        {route.page === 'home' && <Home />}
        {route.page === 'me' && <MyWork />}
        {route.page === 'roadmap' && <Roadmap />}
        {route.page === 'calendar' && <div className="page wide"><h2>Calendar</h2><p className="muted small">Everything with a date on every board you can open.</p><CalendarView /></div>}
        {route.page === 'settings' && <Settings key={route.boardId || ''} boardId={route.boardId} />}
        {route.page === 'board' && <Board key={route.boardId} boardId={route.boardId} cardId={route.cardId} />}
      </Suspense>
    );
  }

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="#/"><span className="mascot">{APP_MASCOT}</span>{APP_NAME}</a>
        {auth.user && (
          <nav className="topnav">
            <a href="#/" className={route.page === 'home' ? 'active' : ''}>Boards</a>
            <a href="#/me" className={route.page === 'me' ? 'active' : ''} title="Cards assigned to you on every board">✔<span className="hide-sm"> My work</span></a>
            <a href="#/roadmap" className={route.page === 'roadmap' ? 'active' : ''} title="Roadmap across all boards">🗺<span className="hide-sm"> Roadmap</span></a>
            <a href="#/calendar" className={route.page === 'calendar' ? 'active' : ''} title="Calendar">📅<span className="hide-sm"> Calendar</span></a>
            <button className="palette-btn" onClick={() => window.dispatchEvent(new Event('rb:palette'))} title="Search and commands (Ctrl+K)">🔍<span className="hide-sm"> Ctrl K</span></button>
            <a href="#/settings" className={route.page === 'settings' ? 'active' : ''} title="Settings">⚙<span className="hide-sm"> Settings</span></a>
            <NotificationBell />
            <Menu
              className="user-menu"
              label={<Avatar user={auth.user} size={30} />}
              items={[
                { label: `Signed in as ${auth.user.display_name}`, onClick: () => { window.location.hash = '/settings'; } },
                { label: 'Profile & settings', onClick: () => { window.location.hash = '/settings'; } },
                { label: 'Sign out', onClick: signOut },
              ]}
            />
          </nav>
        )}
      </header>
      {(offline || pending > 0) && (
        <div className="offline-banner" role="status">
          {offline ? "You're offline. Showing saved boards; edits sync when you reconnect." : 'Syncing offline changes…'}
          {pending > 0 && ` (${pending} waiting)`}
        </div>
      )}
      <main className="main">{content}</main>
      {auth.user && <CommandPalette />}
      <UndoToast />
      <DialogHost />
    </div>
  );
}

// API smoke test: node scripts/smoke.js [baseUrl]
// On a fresh server it creates the first (admin) account. On an existing one it signs in with
// SMOKE_USER / SMOKE_PASSWORD, which must be an admin.
const base = (process.argv[2] || process.env.BASE_URL || 'http://localhost:3000') + '/api';
const SMOKE_USER = process.env.SMOKE_USER || 'smoke';
const SMOKE_PASSWORD = process.env.SMOKE_PASSWORD || 'smoke-test-password';
const headers = { 'Content-Type': 'application/json' };

async function call(method, path, body, token) {
  const h = token ? { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } : headers;
  const res = await fetch(base + path, { method, headers: h, body: body && JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
const check = (cond, msg) => { if (!cond) throw new Error('FAILED: ' + msg); console.log('  ok -', msg); };

const health = await call('GET', '/health');
check(health.ok, 'health');

const anon = await fetch(base + '/boards');
check(anon.status === 401, 'API requires sign-in');
const status = await call('GET', '/auth/status');
const session = status.setupRequired
  ? await call('POST', '/auth/setup', { username: SMOKE_USER, password: SMOKE_PASSWORD, display_name: 'Smoke Test' })
  : await call('POST', '/auth/login', { username: SMOKE_USER, password: SMOKE_PASSWORD });
headers.Authorization = `Bearer ${session.token}`;
check(session.user.role === 'admin', status.setupRequired ? 'first account created as admin' : 'signed in');
const bad = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: SMOKE_USER, password: 'wrong-password' }) });
check(bad.status === 401, 'wrong password rejected');
const me = await call('PATCH', '/auth/me', { display_name: 'Smoke Test', avatar: 'raccoon:3' });
check(me.avatar === 'raccoon:3' && me.display_name === 'Smoke Test', 'profile and raccoon avatar saved');
const extraName = `smoke-${Date.now()}`;
const extra = await call('POST', '/users', { username: extraName, password: 'another-password', display_name: 'Extra' });
check((await call('GET', '/users')).some((u) => u.id === extra.id), 'admin creates a user');

// Security basics
const page = await fetch(base.replace(/\/api$/, '/api/health'));
check(page.headers.get('x-content-type-options') === 'nosniff' && /frame-ancestors 'none'/.test(page.headers.get('content-security-policy') || ''), 'security headers are sent');
const extraSession = await call('POST', '/auth/login', { username: extraName, password: 'another-password' });
const others = await call('GET', '/users', null, extraSession.token);
check(others.every((u) => u.id === extra.id || u.email === ''), "non-admins don't see other people's emails");
const forged = await fetch(base + '/boards', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `rb_session=${extraSession.token}`, Origin: 'https://evil.example' }, body: '{}' });
check(forged.status === 403, 'cross-site cookie writes are blocked');

const board = await call('POST', '/boards', { name: 'Smoke board' });
const badDate = await fetch(base + `/boards/${board.id}/lists`, { method: 'POST', headers, body: JSON.stringify({ name: 'x', due_date: 'tomorrow<script>' }) });
check(badDate.status === 400, 'invalid dates are rejected');
const evilLabel = await call('POST', `/boards/${board.id}/labels`, { name: 'x', color: 'red;background:url(//evil)' });
check(evilLabel.color === '#64748b', 'unsafe label colors fall back to the default');
check(board.id, 'create board');
const todo = await call('POST', `/boards/${board.id}/lists`, { name: 'To do' });
const doing = await call('POST', `/boards/${board.id}/lists`, { name: 'Doing' });
check(todo.id && doing.id, 'create two lists');

const card = await call('POST', `/lists/${todo.id}/cards`, { title: 'Paint the fence' });
const card2 = await call('POST', `/lists/${doing.id}/cards`, { title: 'Buy brushes' });
check(card.list_id === todo.id, 'create cards');

await call('POST', `/cards/${card.id}/move`, { list_id: doing.id, index: 0 });
let full = await call('GET', `/boards/${board.id}`);
const inDoing = full.cards.filter((c) => c.list_id === doing.id).map((c) => c.id);
check(inDoing[0] === card.id && inDoing[1] === card2.id, 'move card to top of other list');

const cl = await call('POST', `/cards/${card.id}/checklists`, { title: 'Supplies' });
const item = await call('POST', `/checklists/${cl.id}/items`, { text: 'Primer', due_date: '2026-11-01' });
await call('POST', `/checklists/${cl.id}/items`, { text: 'Paint' });
await call('PATCH', `/items/${item.id}`, { done: true });
await call('POST', `/cards/${card.id}/comments`, { body: 'Start on the **north** side.' });
const label = full.labels.find((l) => l.name === 'In progress');
await call('PUT', `/cards/${card.id}/labels/${label.id}`);
await call('PATCH', `/cards/${card.id}`, { completed: true, due_date: '2026-10-01' });

full = await call('GET', `/boards/${board.id}`);
const face = full.cards.find((c) => c.id === card.id);
check(face.check_total === 2 && face.check_done === 1, 'checklist progress on card face');
check(face.comment_count === 1 && face.label_ids.includes(label.id), 'comment count and label on card face');

const detail = await call('GET', `/cards/${card.id}`);
check(detail.checklists[0].items.length === 2, 'card detail has checklist items');
check(detail.activity.some((a) => a.text.startsWith('moved this card')), 'activity log records move');
check(detail.activity.every((a) => a.actor === 'Smoke Test' && a.user_id === session.user.id), 'activity records the signed-in user');
check(detail.comments[0].user_id === session.user.id, 'comment records the signed-in user');

const form = new FormData();
form.append('file', new Blob(['hello raccoon']), 'note.txt');
const up = await fetch(`${base}/cards/${card.id}/attachments`, { method: 'POST', body: form, headers: { Authorization: headers.Authorization } });
const att = await up.json();
const dl = await fetch(`${base}/attachments/${att.id}?access_token=${session.token}`).then((r) => r.text());
check(dl === 'hello raccoon', 'attachment upload and download');
const htmlForm = new FormData();
htmlForm.append('file', new Blob(['<script>alert(1)</script>'], { type: 'text/html' }), 'x.html');
const htmlAtt = await (await fetch(`${base}/cards/${card.id}/attachments`, { method: 'POST', body: htmlForm, headers: { Authorization: headers.Authorization } })).json();
const htmlDl = await fetch(`${base}/attachments/${htmlAtt.id}?inline=1`, { headers: { Authorization: headers.Authorization } });
check(/^attachment/.test(htmlDl.headers.get('content-disposition')) && htmlDl.headers.get('content-type').startsWith('application/octet-stream'), 'HTML attachments are never shown inline');

const cl2 = await call('POST', `/cards/${card2.id}/checklists`, { title: 'Shopping', due_date: '2026-12-24' });
check(cl2.due_date === '2026-12-24', 'checklist (sublist) created with due date');
await call('POST', `/checklists/${cl2.id}/items`, { text: 'Rollers' });
await call('PATCH', `/checklists/${cl2.id}`, { due_date: '2026-12-20' });
full = await call('GET', `/boards/${board.id}`);
check(full.cards.find((c) => c.id === card2.id).next_sub_due === '2026-12-20', 'next sublist due date on card face');
const dated = await call('GET', `/dates?board=${board.id}&from=2026-09-01&to=2026-12-31`);
check(['card', 'checklist', 'item'].every((t) => dated.some((d) => d.type === t)), 'calendar dates include cards, sublists and items');
const outside = await call('GET', `/dates?board=${board.id}&from=2027-01-01&to=2027-01-31`);
check(outside.length === 0, 'calendar date range is respected');
const feed = await call('GET', '/calendar/feed');
// The feed URL uses the server's public address; fetch the same path on the test server.
const local = (url) => base.replace(/\/api$/, '') + new URL(url).pathname;
const ics = await fetch(local(feed.url)).then((r) => r.text());
check(ics.startsWith('BEGIN:VCALENDAR') && ics.includes('SUMMARY:☑ Shopping · Buy brushes'), 'calendar feed (.ics) works without signing in');
const cardIcs = await fetch(`${base}/cards/${card2.id}/ics?access_token=${session.token}`).then((r) => r.text());
check(cardIcs.includes('DTSTART;VALUE=DATE:20261220'), 'card .ics download');
const reset = await call('POST', '/calendar/feed/reset');
const old = await fetch(local(feed.url));
check(reset.url !== feed.url && old.status === 404, 'resetting the feed link disables the old one');
await call('PATCH', `/lists/${todo.id}`, { due_date: '2026-11-30' });
const archivedCount = await call('POST', `/lists/${doing.id}/archive-cards`);
full = await call('GET', `/boards/${board.id}`);
check(archivedCount.archived === 2 && full.cards.length === 0, 'archive all cards in a list');
check(full.lists.find((l) => l.id === todo.id).due_date === '2026-11-30', 'list due date');

await call('PATCH', `/boards/${board.id}`, { completed: true });
const boards = await call('GET', '/boards');
check(boards.find((b) => b.id === board.id).completed_at, 'complete board');

/* ----- sharing, teams and card members ----- */
// Regression: an admin resets someone's password, and they can sign in with it (with any username case).
await call('PATCH', `/users/${extra.id}`, { password: 'reset-by-admin-1' });
const afterReset = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: extraName.toUpperCase(), password: 'reset-by-admin-1' }) });
check(afterReset.ok, 'admin password reset lets the user sign in');
const spaced = await fetch(`${base}/users/${extra.id}`, { method: 'PATCH', headers, body: JSON.stringify({ password: 'trailing-space ' }) });
check(spaced.status === 400, 'passwords with a leading or trailing space are rejected');
await call('PATCH', `/users/${extra.id}`, { password: 'another-password' });
// Usernames can be changed by the user or an admin; the old name stops working, the password stays.
const renamed = await call('PATCH', `/users/${extra.id}`, { username: `  ${extraName}-NEW ` });
check(renamed.username === `${extraName}-new`, 'admin renames a user (trimmed, lowercased)');
const oldName = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: extraName, password: 'another-password' }) });
check(oldName.status === 401, 'the old username no longer signs in');
const taken = await fetch(`${base}/users/${extra.id}`, { method: 'PATCH', headers, body: JSON.stringify({ username: SMOKE_USER }) });
check(taken.status === 409, 'renaming to a taken username is refused');
const extraToken = (await call('POST', '/auth/login', { username: `${extraName}-new`, password: 'another-password' })).token;
const self = await call('PATCH', '/auth/me', { username: extraName }, extraToken);
check(self.username === extraName, 'a user changes their own username in Profile');
const other = (await call('POST', '/auth/login', { username: extraName, password: 'another-password' })).token;
const status404 = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${other}` }, body: body && JSON.stringify(body) });
  return r.status;
};
const shared = await call('POST', '/boards', { name: 'Shared board' });
const sharedList = await call('POST', `/boards/${shared.id}/lists`, { name: 'Family' });
const sharedCard = await call('POST', `/lists/${sharedList.id}/cards`, { title: 'Plan the trip' });
check(!(await call('GET', '/boards', null, other)).some((b) => b.id === shared.id), 'boards are private by default');
check(await status404('GET', `/boards/${shared.id}`) === 404, 'no access looks like not found');

await call('PUT', `/boards/${shared.id}/shares`, { user_id: extra.id, role: 'viewer' });
const asViewer = await call('GET', `/boards/${shared.id}`, null, other);
check(asViewer.board.my_role === 'viewer' && asViewer.cards.length === 1, 'viewer can open a shared board');
check(await status404('POST', `/lists/${sharedList.id}/cards`, { title: 'nope' }) === 403, 'viewer cannot add cards');
check(await status404('PATCH', `/boards/${shared.id}`, { name: 'Hijacked' }) === 403, 'viewer cannot rename the board');
check(await status404('POST', `/cards/${sharedCard.id}/comments`, { body: 'Viewer comment' }) === 403, 'viewer cannot comment');

await call('PUT', `/boards/${shared.id}/shares`, { user_id: extra.id, role: 'commenter' });
await call('POST', `/cards/${sharedCard.id}/comments`, { body: 'Commenter comment' }, other);
check(true, 'commenter can comment');
check(await status404('PATCH', `/cards/${sharedCard.id}`, { title: 'nope' }) === 403, 'commenter cannot edit cards');

await call('PUT', `/boards/${shared.id}/shares`, { user_id: extra.id, role: 'admin' });
await call('PATCH', `/boards/${shared.id}`, { name: 'Shared board' }, other);
check((await call('GET', `/boards/${shared.id}/webhooks`, null, other)).length === 0, 'board admin can rename and manage the board');

await call('PUT', `/boards/${shared.id}/shares`, { user_id: extra.id, role: 'editor' });
await call('POST', `/lists/${sharedList.id}/cards`, { title: 'Book hotel' }, other);
check(await status404('DELETE', `/boards/${shared.id}`) === 403, 'editor can add cards but not delete the board');

// Guests: only boards shared with them, at most editor, no new boards or teams
await call('PATCH', `/users/${extra.id}`, { role: 'guest' });
check(await status404('POST', '/boards', { name: 'Guest board' }) === 403, 'guests cannot create boards');
check(await status404('POST', '/teams', { name: 'Guest team' }) === 403, 'guests cannot create teams');
await call('PUT', `/boards/${shared.id}/shares`, { user_id: extra.id, role: 'editor' });
check((await fetch(`${base}/boards/${shared.id}/shares`, { method: 'PUT', headers, body: JSON.stringify({ user_id: extra.id, role: 'admin' }) })).status === 400, 'guests cannot be board admins');
check((await call('GET', `/boards/${shared.id}`, null, other)).board.my_role === 'editor', 'guest edits a board shared with them');
check((await call('GET', '/users', null, other)).every((u) => u.id === extra.id || u.id === shared.owner_id || u.username === SMOKE_USER), 'guests only see people on their boards');
await call('PATCH', `/users/${extra.id}`, { role: 'user' });

const shareList = await call('GET', `/boards/${shared.id}/shares`);
await call('DELETE', `/boards/${shared.id}/shares/${shareList.shares[0].id}`);
check(await status404('GET', `/boards/${shared.id}`) === 404, 'removing a share revokes access');

const team = await call('POST', '/teams', { name: 'Smoke family' });
await call('PUT', `/teams/${team.id}/members/${extra.id}`);
await call('PUT', `/boards/${shared.id}/shares`, { team_id: team.id, role: 'editor' });
check((await call('GET', `/boards/${shared.id}`, null, other)).board.my_role === 'editor', 'sharing with a team gives its members access');

await call('PUT', `/cards/${sharedCard.id}/members/${extra.id}`);
const withMember = await call('GET', `/boards/${shared.id}`);
check(withMember.cards.find((c) => c.id === sharedCard.id).member_ids.includes(extra.id), 'card member shown on the card face');
check(withMember.people.some((p) => p.id === extra.id), 'board lists the people who can be added');
await call('DELETE', `/teams/${team.id}/members/${extra.id}`);
const nobody = await fetch(`${base}/cards/${sharedCard.id}/members/${extra.id}`, { method: 'PUT', headers });
check(nobody.status === 400, 'cannot add a member who has no access');
await call('DELETE', `/teams/${team.id}`);
await call('DELETE', `/boards/${shared.id}`);

// Activity feed / audit log
{
  const al = await call('POST', `/boards/${board.id}/lists`, { name: 'Audit' });
  const ac = await call('POST', `/lists/${al.id}/cards`, { title: 'Audited' });
  await call('PATCH', `/cards/${ac.id}`, { due_date: '2026-12-24' });
  const feed = await call('GET', `/boards/${board.id}/activity?cards=1`);
  check(feed.items[0]?.field === 'due_date' && feed.items[0].new_value === '2026-12-24' && feed.items[0].card_title === 'Audited', 'activity feed records old and new values');
  await call('DELETE', `/cards/${ac.id}`);
  const after = await call('GET', `/boards/${board.id}/activity?cards=1`);
  check(after.items[0]?.text.startsWith('deleted the card') && after.items.filter((a) => a.card_title === 'Audited').length >= 3, 'card history survives deleting the card');
  const page = await call('GET', `/boards/${board.id}/activity?limit=1`);
  check(page.items.length === 1 && page.next, 'activity feed pages');
}

// Workspaces (personal folders on the home screen)
{
  const ws = await call('POST', '/workspaces', { name: 'Smoke folder' });
  await call('PUT', `/boards/${board.id}/workspace`, { workspace_id: ws.id });
  check((await call('GET', '/boards')).find((b) => b.id === board.id).workspace_id === ws.id, 'a board can be filed in a workspace');
  check((await call('GET', '/workspaces')).find((w) => w.id === ws.id).board_count === 1, 'workspaces count their boards');
  await call('DELETE', `/workspaces/${ws.id}`);
  check((await call('GET', '/boards')).find((b) => b.id === board.id).workspace_id === null, 'deleting a workspace keeps its boards');
}

// CSV import and export
{
  const imported = await call('POST', `/boards/${board.id}/import/csv`, { csv: 'Title,List,Due date\nFrom CSV,CSV list,2026-12-31\n' });
  check(imported.cards === 1 && imported.lists === 1, 'CSV import adds cards and lists');
  const r = await fetch(`${base}/boards/${board.id}/export.csv`, { headers });
  const text = await r.text();
  check(r.headers.get('content-type').startsWith('text/csv') && text.includes('From CSV,') && text.includes('2026-12-31'), 'CSV export includes the cards');
}

// Push notification devices (FCM is off in the smoke server)
{
  check((await call('GET', '/push/status')).enabled === false, 'push is off without FCM_SERVICE_ACCOUNT');
  await call('POST', '/push/devices', { token: 'smoke-device-token' });
  check((await call('GET', '/push/status')).devices === 1, 'the app can register a device');
  await call('POST', '/push/devices/remove', { token: 'smoke-device-token' });
  check((await call('GET', '/push/status')).devices === 0, 'signing out removes the device');
}

// Mirrored cards and the cross-board roadmap
{
  const home = await call('POST', '/boards', { name: 'Mirror home' });
  const hl = await call('POST', `/boards/${home.id}/lists`, { name: 'Todo' });
  const away = await call('POST', '/boards', { name: 'Mirror away' });
  const al = await call('POST', `/boards/${away.id}/lists`, { name: 'Inbox' });
  const mc = await call('POST', `/lists/${hl.id}/cards`, { title: 'Shared task' });
  await call('PATCH', `/cards/${mc.id}`, { due_date: '2026-12-20' });
  const ms = await call('POST', `/cards/${mc.id}/mirrors`, { board_id: away.id, list_id: al.id });
  check(ms.length === 1 && ms[0].board_id === away.id, 'a card can be mirrored to another board');
  const awayData = await call('GET', `/boards/${away.id}`);
  const mirrored = awayData.cards.find((c) => c.id === mc.id);
  check(mirrored?.mirror_id && mirrored.list_id === al.id && mirrored.origin_board_name === 'Mirror home', 'the mirror shows on the other board');
  await call('PATCH', `/cards/${mc.id}`, { title: 'Shared task, renamed' });
  check((await call('GET', `/boards/${away.id}`)).cards.find((c) => c.id === mc.id).title === 'Shared task, renamed', 'edits show on every board');
  const dup = await fetch(`${base}/cards/${mc.id}/mirrors`, { method: 'POST', headers, body: JSON.stringify({ list_id: al.id }) });
  check(dup.status === 409, 'a card is mirrored once per board');
  const rm = await call('GET', '/roadmap');
  check(rm.some((b) => b.id === home.id && b.items.some((i) => i.id === mc.id && i.end === '2026-12-20')), 'the roadmap lists dated cards across boards');
  await call('DELETE', `/mirrors/${ms[0].id}`);
  check(!(await call('GET', `/boards/${away.id}`)).cards.some((c) => c.id === mc.id), 'removing a mirror leaves the card on its home board');
  await call('DELETE', `/boards/${home.id}`);
  await call('DELETE', `/boards/${away.id}`);
}

// Public intake forms
{
  const fb = await call('POST', '/boards', { name: 'Form board' });
  const fl = await call('POST', `/boards/${fb.id}/lists`, { name: 'Requests' });
  const form = await call('POST', `/boards/${fb.id}/forms`, { title: 'Ask us', list_id: fl.id, fields: [
    { label: 'What do you need?', type: 'text', required: true }, { label: 'Details', type: 'textarea' }] });
  check(form.token && form.fields[0].maps_to === 'title', 'a board admin creates a form');
  const pub = await fetch(`${base}/forms/${form.token}`);
  check(pub.ok && (await pub.json()).fields.length === 2, 'anyone can open the form without signing in');
  const post = (body) => fetch(`${base}/forms/${form.token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  check((await post({ answers: {} })).status === 400, 'required questions are checked');
  check((await post({ answers: { q1: 'New fence', q2: 'Back garden' } })).status === 201, 'a response is accepted without signing in');
  await post({ answers: { q1: 'Spam' }, website: 'http://spam' });
  const fd = await call('GET', `/boards/${fb.id}`);
  check(fd.cards.length === 1 && fd.cards[0].title === 'New fence' && fd.cards[0].list_id === fl.id, 'a response becomes a card; the honeypot catches bots');
  await call('PATCH', `/forms/${form.id}`, { enabled: false });
  check((await fetch(`${base}/forms/${form.token}`)).status === 404, 'a closed form is not found');
  await call('DELETE', `/boards/${fb.id}`);
}

// Conditional and scheduled automations
{
  const ab = await call('POST', '/boards', { name: 'Automation board' });
  const todo = await call('POST', `/boards/${ab.id}/lists`, { name: 'Todo' });
  const done = await call('POST', `/boards/${ab.id}/lists`, { name: 'Done' });
  const urgent = (await call('GET', `/boards/${ab.id}`)).labels[0];
  await call('POST', `/boards/${ab.id}/automations`, { trigger: 'card_completed', action: 'move_to_list', action_value: done.id,
    conditions: [{ type: 'has_label', value: urgent.id }] });
  const c1 = await call('POST', `/lists/${todo.id}/cards`, { title: 'Labelled' });
  const c2 = await call('POST', `/lists/${todo.id}/cards`, { title: 'Plain' });
  await call('PUT', `/cards/${c1.id}/labels/${urgent.id}`);
  await call('PATCH', `/cards/${c1.id}`, { completed: true });
  await call('PATCH', `/cards/${c2.id}`, { completed: true });
  const after = (await call('GET', `/boards/${ab.id}`)).cards;
  check(after.find((c) => c.id === c1.id).list_id === done.id && after.find((c) => c.id === c2.id).list_id === todo.id, 'rule conditions limit which cards a rule acts on');
  await call('PATCH', `/cards/${c2.id}`, { completed: false, due_date: '2020-01-01' });
  const od = await call('POST', `/boards/${ab.id}/automations`, { trigger: 'overdue', action: 'set_priority', action_value: '4' });
  check((await call('POST', `/automations/${od.id}/run`)).changed === 1, 'a scheduled rule can be run now');
  check((await call('GET', `/boards/${ab.id}`)).cards.find((c) => c.id === c2.id).priority === 4, 'the overdue rule changed the card');
  check((await call('POST', `/automations/${od.id}/run`)).changed === 0, 'scheduled rules handle each card once');
  const sch = await call('POST', `/boards/${ab.id}/automations`, { trigger: 'schedule', trigger_value: { every: 'week', day: 1, hour: 9 }, trigger_list_id: done.id, action: 'archive' });
  check(JSON.parse(sch.trigger_value).every === 'week', 'calendar rules are saved');
  await call('DELETE', `/boards/${ab.id}`);
}

// Live co-editing and the board wiki
{
  const cb = await call('POST', '/boards', { name: 'Co-edit board' });
  const cl = await call('POST', `/boards/${cb.id}/lists`, { name: 'Todo' });
  const cc = await call('POST', `/lists/${cl.id}/cards`, { title: 'Shared notes' });
  const key = `card:${cc.id}`;
  const doc = await call('GET', `/collab/${key}`);
  check(doc.version === 0 && doc.text === '', 'a description opens for live editing');
  const one = await call('POST', `/collab/${key}`, { version: 0, edit: { from: 0, to: 0, insert: 'milk\n' } });
  // A second person typed at the same time, based on version 0: their edit is rebased after the first.
  const two = await call('POST', `/collab/${key}`, { version: 0, edit: { from: 0, to: 0, insert: 'Shopping:\n' } });
  check(one.version === 1 && two.version === 2, 'concurrent edits are ordered');
  const card = await call('GET', `/cards/${cc.id}`);
  check(card.card.description === 'milk\nShopping:\n', 'edits are saved to the card as they arrive');
  const stale = await fetch(`${base}/collab/${key}`, { method: 'POST', headers, body: JSON.stringify({ version: 99, edit: { from: 0, to: 0, insert: 'x' } }) });
  check(stale.status === 409, 'an edit from an unknown version asks the editor to resync');
  await call('POST', `/collab/wiki:${cb.id}`, { version: 0, edit: { from: 0, to: 0, insert: '# How we work' } });
  check((await call('GET', `/boards/${cb.id}/wiki`)).body === '# How we work', 'the board wiki saves live edits');
  await call('DELETE', `/boards/${cb.id}`);
}

// Slack/Discord channels and GitHub
{
  const { createHmac } = await import('node:crypto');
  const gb = await call('POST', '/boards', { name: 'GitHub board' });
  const gl = await call('POST', `/boards/${gb.id}/lists`, { name: 'Triage' });
  const bad = await fetch(`${base}/boards/${gb.id}/chat-hooks`, { method: 'POST', headers, body: JSON.stringify({ url: 'http://127.0.0.1:9/x' }) });
  check(bad.status === 400, 'chat channels only accept Slack or Discord webhook URLs');
  const ch = await call('POST', `/boards/${gb.id}/chat-hooks`, { url: 'https://discord.com/api/webhooks/1/smoke', events: 'cards' });
  check(ch.kind === 'discord' && !ch.url, 'a Discord channel is added and its URL is not echoed back');
  const gh = await call('POST', `/boards/${gb.id}/github`, { list_id: gl.id });
  check(gh.token && gh.secret, 'GitHub gives a payload URL and a secret');
  const send = (event, payload, secret = gh.secret) => {
    const raw = JSON.stringify(payload);
    return fetch(`${base}/github/${gh.token}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': event,
      'X-Hub-Signature-256': `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}` }, body: raw });
  };
  const issue = { number: 42, title: 'Crash on save', html_url: 'https://github.com/acme/app/issues/42', user: { login: 'kim' } };
  check((await send('issues', { action: 'opened', issue, repository: { full_name: 'acme/app' } }, 'wrong')).status === 401, 'GitHub requests with a bad signature are refused');
  check((await send('issues', { action: 'opened', issue, repository: { full_name: 'acme/app' } })).ok, 'a signed GitHub event is accepted');
  let gcard = (await call('GET', `/boards/${gb.id}`)).cards.find((c) => c.title === '#42 Crash on save');
  check(gcard && gcard.list_id === gl.id, 'a new GitHub issue becomes a card');
  await send('issues', { action: 'closed', issue, repository: { full_name: 'acme/app' } });
  gcard = (await call('GET', `/boards/${gb.id}`)).cards.find((c) => c.id === gcard.id);
  check(gcard.completed === 1, 'closing the issue completes the card');
  await call('DELETE', `/boards/${gb.id}`);
}

// Regression checks for bug fixes
{
  const bl = await call('POST', `/boards/${board.id}/lists`, { name: 'Old stuff' });
  const bc = await call('POST', `/lists/${bl.id}/cards`, { title: 'Forgotten' });
  await call('PATCH', `/cards/${bc.id}`, { archived: true });
  await call('PATCH', `/lists/${bl.id}`, { archived: true });
  await call('PATCH', `/cards/${bc.id}`, { archived: false });
  check((await call('GET', `/boards/${board.id}`)).lists.some((l) => l.id === bl.id), 'restoring a card also restores its archived list');
  const sc = await call('POST', `/lists/${bl.id}/cards`, { title: 'Start only' });
  await call('PATCH', `/cards/${sc.id}`, { start_date: '2026-11-05' });
  check((await call('GET', `/dates?board=${board.id}`)).some((e) => e.id === sc.id && e.date === '2026-11-05'), 'cards with only a start date show on the calendar');
  const team = await call('POST', '/teams', { name: 'Smoke team' });
  const demote = await fetch(`${base}/teams/${team.id}/members/${session.user.id}`, { method: 'PUT', headers, body: JSON.stringify({ role: 'member' }) });
  check(demote.status === 400, "a team's only owner can't be demoted");
  await call('DELETE', `/teams/${team.id}`);
}


await call('DELETE', `/boards/${board.id}`);
await call('DELETE', `/users/${extra.id}`);
await call('POST', '/auth/logout');
const after = await fetch(base + '/boards', { headers });
check(after.status === 401, 'sign-out ends the session');
console.log('Smoke test passed.');

// @ts-check
// AI access: a Model Context Protocol (MCP) server at /api/mcp, plus a Markdown export of a board.
// MCP clients (Claude, IDE agents…) connect with a personal API token as a Bearer header.
// Every tool calls the normal REST API over loopback with the caller's own token, so board roles,
// read-only tokens, activity logging, webhooks and live updates all behave exactly as for the app.
import express from 'express';
import { readFileSync } from 'node:fs';

const APP_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const VERSION = '2025-06-18';
const port = () => Number(process.env.PORT || 3000);

/** Calls this server's REST API as the person making the MCP request. */
function caller(req) {
  return async (method, path, body) => {
    const r = await fetch(`http://127.0.0.1:${port()}/api${path}`, {
      method,
      headers: { Authorization: req.get('Authorization') || '', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 204) return null;
    const data = await r.json().catch(() => null);
    if (!r.ok) throw new Error(data?.error || `HTTP ${r.status}`);
    return data;
  };
}

/** One board as compact Markdown: lists in order, cards with id, labels, people, dates and checklist progress. */
export function boardMarkdown(b) {
  const labels = Object.fromEntries((b.labels || []).map((l) => [l.id, l.name]));
  const people = Object.fromEntries((b.people || []).map((p) => [p.id, p.display_name || p.username]));
  const out = [`# ${b.board.name}`, '', `board_id: ${b.board.id} · your role: ${b.board.my_role}`, ''];
  for (const list of b.lists || []) {
    const cards = (b.cards || []).filter((c) => c.list_id === list.id);
    out.push(`## ${list.name} (${cards.length}${list.wip_limit ? `/${list.wip_limit}` : ''})`, `list_id: ${list.id}`, '');
    for (const c of cards) {
      const bits = [];
      if (c.label_ids?.length) bits.push(`labels: ${c.label_ids.map((id) => labels[id] || id).join(', ')}`);
      if (c.member_ids?.length) bits.push(`people: ${c.member_ids.map((id) => people[id] || id).join(', ')}`);
      if (c.start_date) bits.push(`start ${c.start_date}`);
      if (c.due_date) bits.push(`due ${c.due_date}`);
      if (c.priority) bits.push(`priority ${c.priority}`);
      if (c.check_total) bits.push(`checklist ${c.check_done}/${c.check_total}`);
      if (c.blocked_by?.length) bits.push(`blocked by ${c.blocked_by.length}`);
      out.push(`- [${c.completed ? 'x' : ' '}] ${c.title} (card_id: ${c.id})${bits.length ? ` · ${bits.join(' · ')}` : ''}`);
      const desc = (c.description || '').trim();
      if (desc) out.push(`  ${desc.length > 300 ? `${desc.slice(0, 300)}…` : desc}`.replace(/\n/g, '\n  '));
    }
    out.push('');
  }
  return out.join('\n');
}

/** @typedef {{ name: string, description: string, inputSchema: object, readOnly?: boolean, run: (api: any, args: any) => Promise<any> }} Tool */
const str = (description) => ({ type: 'string', description });
/** @type {Tool[]} */
const TOOLS = [
  { name: 'list_boards', description: 'List the boards you can open, with ids, card counts and your role.', readOnly: true,
    inputSchema: { type: 'object', properties: {} },
    run: async (api) => (await api('GET', '/boards')).filter((b) => !b.archived)
      .map((b) => ({ id: b.id, name: b.name, role: b.my_role, cards: b.card_count, done: b.done_count, completed: !!b.completed })) },
  { name: 'get_board', description: 'Read a whole board as Markdown: lists in order and every open card with its id, labels, people, dates and checklist progress.', readOnly: true,
    inputSchema: { type: 'object', properties: { board_id: str('Board id from list_boards') }, required: ['board_id'] },
    run: async (api, a) => boardMarkdown(await api('GET', `/boards/${encodeURIComponent(a.board_id)}`)) },
  { name: 'search', description: 'Full-text search over card titles, descriptions and comments on every board you can see.', readOnly: true,
    inputSchema: { type: 'object', properties: { query: str('Words to search for') }, required: ['query'] },
    run: (api, a) => api('GET', `/search?q=${encodeURIComponent(a.query)}`) },
  { name: 'get_card', description: 'Read one card in full: description, checklists, comments, labels, members, dates and attachments.', readOnly: true,
    inputSchema: { type: 'object', properties: { card_id: str('Card id') }, required: ['card_id'] },
    run: (api, a) => api('GET', `/cards/${encodeURIComponent(a.card_id)}`) },
  { name: 'create_card', description: 'Add a card to the bottom of a list.',
    inputSchema: { type: 'object', properties: { list_id: str('List id from get_board'), title: str('Card title'), description: str('Markdown description (optional)') }, required: ['list_id', 'title'] },
    run: async (api, a) => { const c = await api('POST', `/lists/${encodeURIComponent(a.list_id)}/cards`, { title: a.title, description: a.description || '' }); return { id: c.id, title: c.title, list_id: c.list_id }; } },
  { name: 'update_card', description: 'Change a card. Only the fields you pass are changed. Dates are YYYY-MM-DD, or null to clear.',
    inputSchema: { type: 'object', properties: {
      card_id: str('Card id'), title: str('New title'), description: str('New Markdown description (replaces the old one)'),
      start_date: { type: ['string', 'null'] }, due_date: { type: ['string', 'null'] },
      completed: { type: 'boolean' }, archived: { type: 'boolean', description: 'true archives the card (it can be restored)' },
    }, required: ['card_id'] },
    run: async (api, { card_id, ...rest }) => {
      const body = Object.fromEntries(Object.entries(rest).filter(([k]) => ['title', 'description', 'start_date', 'due_date', 'completed', 'archived'].includes(k)));
      const c = await api('PATCH', `/cards/${encodeURIComponent(card_id)}`, body);
      return { id: c.id, title: c.title, completed: !!c.completed, due_date: c.due_date };
    } },
  { name: 'move_card', description: 'Move a card to another list on the same board, or reorder it. index 0 is the top; leave it out for the bottom.',
    inputSchema: { type: 'object', properties: { card_id: str('Card id'), list_id: str('Target list id'), index: { type: 'integer', minimum: 0 } }, required: ['card_id', 'list_id'] },
    run: async (api, a) => { await api('POST', `/cards/${encodeURIComponent(a.card_id)}/move`, { list_id: a.list_id, ...(Number.isInteger(a.index) ? { index: a.index } : {}) }); return { moved: true }; } },
  { name: 'add_comment', description: 'Comment on a card. Markdown and @username mentions work.',
    inputSchema: { type: 'object', properties: { card_id: str('Card id'), body: str('Comment text') }, required: ['card_id', 'body'] },
    run: async (api, a) => { const c = await api('POST', `/cards/${encodeURIComponent(a.card_id)}/comments`, { body: a.body }); return { id: c.id }; } },
  { name: 'add_checklist_item', description: "Add an item to a card's checklist. Creates a checklist named \"Checklist\" if the card has none.",
    inputSchema: { type: 'object', properties: { card_id: str('Card id'), text: str('Item text') }, required: ['card_id', 'text'] },
    run: async (api, a) => {
      const card = await api('GET', `/cards/${encodeURIComponent(a.card_id)}`);
      const cl = card.checklists?.[0] || await api('POST', `/cards/${encodeURIComponent(a.card_id)}/checklists`, { title: 'Checklist' });
      const item = await api('POST', `/checklists/${encodeURIComponent(cl.id)}/items`, { text: a.text });
      return { id: item.id, checklist_id: cl.id };
    } },
  { name: 'create_list', description: 'Add a list to the right end of a board.',
    inputSchema: { type: 'object', properties: { board_id: str('Board id'), name: str('List name') }, required: ['board_id', 'name'] },
    run: async (api, a) => { const l = await api('POST', `/boards/${encodeURIComponent(a.board_id)}/lists`, { name: a.name }); return { id: l.id, name: l.name }; } },
];

/** @param {Tool} t */
const toolInfo = ({ name, description, inputSchema, readOnly }) => ({ name, description, inputSchema, annotations: { readOnlyHint: !!readOnly, destructiveHint: false } });

export async function handleRpc(msg, api, scope) {
  const { id, method, params } = msg || {};
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const err = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof method !== 'string') return err(-32600, 'Invalid request');
  if (id === undefined) return null; // a notification: nothing to answer
  switch (method) {
    case 'initialize':
      return ok({ protocolVersion: params?.protocolVersion || VERSION, capabilities: { tools: {} },
        serverInfo: { name: 'raccboard', version: APP_VERSION },
        instructions: 'Raccboard Kanban boards. Start with list_boards, then get_board to see lists and card ids.' });
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS.filter((t) => scope !== 'read' || t.readOnly).map(toolInfo) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return err(-32602, `Unknown tool: ${params?.name}`);
      try {
        const out = await tool.run(api, params.arguments || {});
        return ok({ content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) }] });
      } catch (e) {
        return ok({ content: [{ type: 'text', text: e.message }], isError: true });
      }
    }
    default: return err(-32601, `Method not found: ${method}`);
  }
}

export const mcpRouter = express.Router();

// Streamable HTTP, stateless: each POST carries one JSON-RPC message (or a batch) and gets JSON back.
mcpRouter.post('/mcp', async (req, res) => {
  // Bearer only, so a web page can't drive it with someone's session cookie.
  if (!(req.get('Authorization') || '').startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Use a personal API token: Authorization: Bearer rb_…' });
  }
  const api = caller(req);
  const batch = Array.isArray(req.body);
  const replies = (await Promise.all((batch ? req.body : [req.body]).map((m) => handleRpc(m, api, req.apiTokenScope)))).filter(Boolean);
  if (!replies.length) return res.status(202).end();
  res.json(batch ? replies : replies[0]);
});
mcpRouter.get('/mcp', (_req, res) => res.status(405).set('Allow', 'POST').json({ error: 'This MCP server answers POST requests only' }));

// The same Markdown an agent sees, for pasting a board into any chat.
mcpRouter.get('/boards/:id/export.md', async (req, res) => {
  const r = await fetch(`http://127.0.0.1:${port()}/api/boards/${encodeURIComponent(req.params.id)}`, {
    headers: { Authorization: req.get('Authorization') || '', Cookie: req.get('Cookie') || '' },
  });
  const data = await r.json();
  if (!r.ok) return res.status(r.status).json(data);
  res.type('text/markdown').set('Content-Disposition', 'inline').send(boardMarkdown(data));
});

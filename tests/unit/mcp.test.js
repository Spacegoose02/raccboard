import { describe, it, expect } from 'vitest';
import { handleRpc, boardMarkdown } from '../../server/mcp.js';

const rpc = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, params });

describe('MCP server', () => {
  it('lists only read tools for a read-only token', async () => {
    const all = (await handleRpc(rpc('tools/list'), null, 'full')).result.tools;
    const ro = (await handleRpc(rpc('tools/list'), null, 'read')).result.tools;
    expect(all.map((t) => t.name)).toContain('create_card');
    expect(ro.map((t) => t.name).sort()).toEqual(['get_board', 'get_card', 'list_boards', 'search']);
  });

  it('calls tools through the REST API and reports API errors as tool errors', async () => {
    const calls = [];
    const api = async (method, path, body) => { calls.push([method, path, body]); if (path.includes('bad')) throw new Error('Not found'); return { id: 'c1', title: body?.title, list_id: 'l1' }; };
    const ok = await handleRpc(rpc('tools/call', { name: 'create_card', arguments: { list_id: 'l1', title: 'Hi' } }), api);
    expect(JSON.parse(ok.result.content[0].text)).toEqual({ id: 'c1', title: 'Hi', list_id: 'l1' });
    expect(calls[0]).toEqual(['POST', '/lists/l1/cards', { title: 'Hi', description: '' }]);
    const bad = await handleRpc(rpc('tools/call', { name: 'get_card', arguments: { card_id: 'bad' } }), api);
    expect(bad.result.isError).toBe(true);
  });

  it('ignores notifications and rejects unknown methods', async () => {
    expect(await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    expect((await handleRpc(rpc('nope'))).error.code).toBe(-32601);
  });

  it('renders a board as Markdown with ids', () => {
    const md = boardMarkdown({ board: { id: 'b1', name: 'Home', my_role: 'owner' }, lists: [{ id: 'l1', name: 'Todo' }],
      cards: [{ id: 'c1', list_id: 'l1', title: 'Fix sink', completed: 0, due_date: '2027-01-02', label_ids: [], member_ids: [] }], labels: [], people: [] });
    expect(md).toContain('## Todo (1)');
    expect(md).toContain('- [ ] Fix sink (card_id: c1) · due 2027-01-02');
  });
});

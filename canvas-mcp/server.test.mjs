import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('standard MCP HTTP client initializes, discovers tools, and forwards operations', async t => {
  const captured = [];
  const api = createServer(async (request, response) => {
    const userId = { 'Bearer ic_test_a': 'user-a', 'Bearer ic_test_b': 'user-b' }[request.headers.authorization];
    if (!userId) return send(response, 401, { code: 1 });
    if (request.url === '/api/v1/canvas/identity') return send(response, 200, { code: 0, data: { userId } });
    let body = ''; for await (const part of request) body += part;
    const value = request.method === 'POST' ? JSON.parse(body) : undefined;
    if (request.url === '/api/v1/canvas/projects') send(response, 200, { code: 0, data: [{ id: userId, updatedAt: 'v1' }] });
    else if (request.url === '/api/v1/canvas/projects/project-a') send(response, 200, { code: 0, data: { id: 'project-a', updatedAt: 'v1' } });
    else if (request.url === '/api/v1/canvas/projects/project-a/operations') { captured.push(value); send(response, 200, { code: 0, data: { projectId: 'project-a', updatedAt: 'v2', ok: true } }); }
    else send(response, 404, { code: 404, msg: 'missing' });
  });
  api.listen(0, '127.0.0.1'); await once(api, 'listening');
  const port = api.address().port;
  const root = await mkdtemp(path.join(os.tmpdir(), 'canvas-mcp-'));
  await mkdir(path.join(root, 'user-a', 'images'), { recursive: true });
  await writeFile(path.join(root, 'user-a', 'images', 'sample.png'), Buffer.from('isolated-image'));
  const service = spawn(process.execPath, ['server.mjs'], { cwd: new URL('.', import.meta.url), env: { ...process.env, PORT: '0', CANVAS_API_URL: `http://127.0.0.1:${port}`, CANVAS_WEB_URL: 'http://canvas.test', CANVAS_IMPORT_ROOT: root }, stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(async () => { service.kill(); api.close(); await rm(root, { recursive: true, force: true }); });
  const logs = []; service.stderr.on('data', chunk => logs.push(chunk.toString()));
  let address;
  for (let i = 0; i < 80; i++) {
    const match = logs.join('').match(/:(\d+)\/mcp/);
    if (match) { address = `http://127.0.0.1:${match[1]}/mcp`; break; }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(address, 'MCP server should start');
  const request = async (id, method, params = {}, authorization = 'Bearer ic_test_a') => {
    const response = await fetch(address, { method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json', 'Mcp-Protocol-Version': '2024-11-05' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
    assert.equal(response.status, 200); return response.json();
  };
  const initialized = await request(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test-client', version: '1' } });
  assert.equal(initialized.result.serverInfo.name, 'infinite-canvas-server');
  const listed = await request(2, 'tools/list');
  assert.ok(listed.result.tools.some(tool => tool.name === 'submit_generation'));
  const lists = await Promise.all(['a', 'b'].map((account, index) =>
    request(5 + index, 'tools/call', { name: 'list_canvases' }, 'Bearer ic_test_' + account)));
  assert.deepEqual(lists.map(item => item.result.structuredContent.projects[0].id), ['user-a', 'user-b']);
  const denied = await fetch(address, { method: 'POST', headers: { Authorization: 'Bearer ic_revoked' }, body: '{}' });
  assert.equal(denied.status, 401);
  const called = await request(3, 'tools/call', { name: 'create_text_node', arguments: { projectId: 'project-a', title: '标题', content: '正文' } });
  assert.equal(called.result.structuredContent.updatedAt, 'v2');
  assert.equal(captured[0].name, 'create_text_node');
  assert.deepEqual(captured[0].args, { title: '标题', content: '正文' });
  const imported = await request(4, 'tools/call', { name: 'import_image_path', arguments: { projectId: 'project-a', path: 'images/sample.png' } });
  assert.equal(imported.result.structuredContent.imported[0].projectId, 'project-a');
  assert.equal(captured[1].name, 'import_image_data');
  assert.equal(captured[1].args.dataBase64, Buffer.from('isolated-image').toString('base64'));
});

test('image path import rejects files outside the configured root', async t => {
  const api = createServer((request, response) => send(response, 200, { code: 0, data: { userId: 'user-a' } }));
  api.listen(0, '127.0.0.1'); await once(api, 'listening');
  const root = await mkdtemp(path.join(os.tmpdir(), 'canvas-mcp-root-'));
  const other = await mkdtemp(path.join(os.tmpdir(), 'canvas-mcp-outside-'));
  await writeFile(path.join(other, 'outside.png'), Buffer.from('image'));
  const service = spawn(process.execPath, ['server.mjs'], { cwd: new URL('.', import.meta.url), env: { ...process.env, PORT: '0', CANVAS_API_URL: `http://127.0.0.1:${api.address().port}`, CANVAS_WEB_URL: 'http://canvas.test', CANVAS_IMPORT_ROOT: root }, stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(async () => { service.kill(); api.close(); await rm(root, { recursive: true, force: true }); await rm(other, { recursive: true, force: true }); });
  const logs = []; service.stderr.on('data', chunk => logs.push(chunk.toString()));
  let address; for (let i = 0; i < 80; i++) { const match = logs.join('').match(/:(\d+)\/mcp/); if (match) { address = `http://127.0.0.1:${match[1]}/mcp`; break; } await new Promise(resolve => setTimeout(resolve, 25)); }
  assert.ok(address);
  const response = await fetch(address, { method: 'POST', headers: { Authorization: 'Bearer ic_test_a', 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'import_image_path', arguments: { projectId: 'project-a', path: path.join(other, 'outside.png') } } }) });
  const result = await response.json(); assert.match(result.error.message, /必须位于当前账号的导入目录内/);
});

function send(response, status, body) { response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body)); }

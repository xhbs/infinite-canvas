#!/usr/bin/env node
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { realpath, readFile } from 'node:fs/promises';
import path from 'node:path';

const port = Number(process.env.PORT || 3213);
const apiBase = (process.env.CANVAS_API_URL || '').replace(/\/+$/, '');
const webBase = (process.env.CANVAS_WEB_URL || '').replace(/\/+$/, '');
const mcpToken = process.env.CANVAS_MCP_TOKEN || '';
const apiToken = process.env.CANVAS_API_TOKEN || '';
const importRoot = process.env.CANVAS_IMPORT_ROOT ? path.resolve(process.env.CANVAS_IMPORT_ROOT) : '';
const protocolVersion = '2024-11-05';
const imageTypes = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'], ['.gif', 'image/gif'], ['.avif', 'image/avif']]);

if (!apiBase || !webBase || !mcpToken || !apiToken) throw new Error('必须配置 CANVAS_API_URL、CANVAS_WEB_URL、CANVAS_MCP_TOKEN 和 CANVAS_API_TOKEN');

const actionTools = [
  ['get_canvas_summary', '读取当前画布摘要、节点和任务状态。'], ['get_selected_nodes', '读取当前选中节点。'],
  ['query_canvas_nodes', '按 ID、关键词或类型查询节点。'], ['get_node', '读取节点详情。'],
  ['get_upstream_nodes', '读取节点的直接上游节点。'], ['get_downstream_nodes', '读取节点的直接下游节点。'],
  ['get_connected_nodes', '读取节点的直接关联节点。'], ['get_generation_config', '读取生成配置。'],
  ['get_voice_presets', '读取语音预设。'], ['create_voice_preset', '创建语音预设。'],
  ['update_voice_preset', '更新语音预设。'], ['delete_voice_preset', '删除语音预设。'],
  ['create_style', '创建生成风格。'], ['update_style', '更新生成风格。'],
  ['get_generation_task', '读取生成任务。'], ['set_agent_state', '保存创作阶段和确认状态。'],
  ['create_primary_script_node', '创建主剧本节点。'], ['create_text_node', '创建文本节点。'],
  ['import_image_data', '导入 Base64 图片并创建图片节点。'], ['update_text_node', '更新文本节点。'],
  ['update_node', '更新节点标题。'], ['delete_node', '删除节点。'], ['delete_nodes', '批量删除节点。'],
  ['create_connection', '创建节点连线。'], ['delete_connection', '删除节点连线。'],
  ['create_group', '创建节点分组。'], ['arrange_nodes', '整理节点布局。'], ['merge_images', '合并图片节点。'],
  ['generate_image', '创建图片生成节点。'], ['edit_image', '创建图片编辑节点。'],
  ['generate_video', '创建视频生成节点。'], ['generate_audio', '创建音频生成节点。'],
  ['get_media_task_status', '读取媒体任务状态。'], ['submit_generation', '显式提交画布生成任务。'],
  ['read_node_image', '读取图片节点的图像数据。'],
].map(([name, description]) => ({ name, description, inputSchema: {
  type: 'object',
  properties: {
    projectId: { type: 'string' }, nodeId: { type: 'string' }, nodeIds: stringArray(), keyword: { type: 'string' },
    type: { type: 'string', enum: ['image', 'panorama', 'text', 'config', 'video', 'audio', 'director', 'group'] },
    page: { type: 'integer', minimum: 1 }, pageSize: { type: 'integer', minimum: 1, maximum: 50 },
    name: { type: 'string' }, title: { type: 'string' }, content: { type: 'string' }, prompt: { type: 'string' },
    sourceNodeIds: stringArray(), imageNodeIds: stringArray(), fromNodeId: { type: 'string' }, toNodeId: { type: 'string' }, connectionId: { type: 'string' },
    size: { type: 'string' }, count: { type: 'integer', minimum: 1 }, seconds: { type: 'integer' }, generateAudio: { type: 'boolean' },
    nodeType: { type: 'string', enum: ['image', 'gif'] }, styleId: { type: 'string' }, voicePresetId: { type: 'string' },
    fileName: { type: 'string' }, mimeType: { type: 'string' }, dataBase64: { type: 'string' },
    phase: { type: 'string' }, brief: { type: 'string' }, approvedPlan: { type: 'string' }, approvedNodeIds: stringArray(), referenceNodeIds: stringArray(),
    appliesTo: { type: 'string', enum: ['image', 'video', 'both'] }, description: { type: 'string' }, roles: { type: 'array', items: { type: 'object' } },
    columns: { type: 'integer', minimum: 1, maximum: 5 }, rows: { type: 'integer', minimum: 1, maximum: 5 },
    voice: { type: 'string' }, instructions: { type: 'string' }, model: { type: 'string' }, operationId: { type: 'string' }, expectedUpdatedAt: { type: 'string' },
  },
  required: ['projectId'],
  additionalProperties: true,
} }));

const tools = [
  { name: 'list_canvases', description: '列出当前账号可访问的画布。', inputSchema: emptySchema() },
  { name: 'open_canvas', description: '读取指定画布详情并返回网页地址。', inputSchema: schema({ canvasId: 'string' }, ['canvasId']) },
  { name: 'create_canvas', description: '创建画布项目。', inputSchema: schema({ name: 'string' }, ['name']) },
  { name: 'import_image_path', description: '从 CANVAS_IMPORT_ROOT 共享目录读取图片并导入画布，支持 path 或 paths。', inputSchema: schema({ projectId: 'string', path: 'string', paths: { type: 'array', items: { type: 'string' } } }, ['projectId']) },
  ...actionTools.map(tool => ({ ...tool, inputSchema: { ...tool.inputSchema, properties: { projectId: { type: 'string' }, operationId: { type: 'string' }, expectedUpdatedAt: { type: 'string' }, ...tool.inputSchema.properties }, required: ['projectId'], additionalProperties: true } })),
];

function emptySchema() { return { type: 'object', properties: {}, additionalProperties: false }; }
function schema(properties, required) { return { type: 'object', properties: Object.fromEntries(Object.entries(properties).map(([key, type]) => [key, typeof type === 'string' ? { type } : type])), required, additionalProperties: false }; }
function stringArray() { return { type: 'array', items: { type: 'string' }, maxItems: 50 }; }
function envelopeResult(value) { return value?.data ?? value; }
async function api(pathname, method = 'GET', body) {
  const response = await fetch(apiBase + '/api/v1' + pathname, { method, headers: { Authorization: 'Bearer ' + apiToken, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(210_000) });
  const raw = await response.text();
  let payload; try { payload = raw ? JSON.parse(raw) : {}; } catch { throw new Error('画布 API 返回了无效 JSON'); }
  if (!response.ok || (payload && typeof payload.code === 'number' && payload.code !== 0)) throw new Error(payload?.msg || `画布 API 请求失败 (${response.status})`);
  return envelopeResult(payload);
}
function result(value) { return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value }; }
function projectId(args) { if (typeof args.projectId !== 'string' || !args.projectId.trim()) throw new Error('projectId 必须是非空字符串'); return encodeURIComponent(args.projectId); }
function safePath(root, candidate) {
  if (!root || typeof candidate !== 'string' || !candidate.trim()) throw new Error('必须配置共享目录并提供图片路径');
  return realpath(path.resolve(root, candidate));
}
async function importPath(args) {
  const file = await safePath(importRoot, args.path);
  const root = await realpath(importRoot);
  if (file !== root && !file.startsWith(root + path.sep)) throw new Error('图片路径必须位于 CANVAS_IMPORT_ROOT 内');
  const ext = path.extname(file).toLowerCase(); const mimeType = imageTypes.get(ext);
  if (!mimeType) throw new Error('图片格式仅支持 PNG、JPEG、WebP、GIF 和 AVIF');
  const bytes = await readFile(file); if (bytes.length > 40 * 1024 * 1024) throw new Error('图片不能超过 40 MB');
  return callOperation(args, 'import_image_data', { fileName: path.basename(file), mimeType, dataBase64: bytes.toString('base64') });
}
async function callOperation(args, name, operationArgs) {
  const id = projectId(args);
  const project = await api('/canvas/projects/' + id);
  const expectedUpdatedAt = args.expectedUpdatedAt || project.updatedAt;
  const businessArgs = operationArgs || Object.fromEntries(Object.entries(args).filter(([key]) => !['projectId', 'expectedUpdatedAt', 'operationId'].includes(key)));
  const value = await api('/canvas/projects/' + id + '/operations', 'POST', { operationId: args.operationId || randomUUID(), expectedUpdatedAt, name, args: businessArgs });
  return value;
}
async function invoke(name, args = {}) {
  if (name === 'list_canvases') return result(await api('/canvas/projects'));
  if (name === 'open_canvas') { const id = encodeURIComponent(args.canvasId || ''); const project = await api('/canvas/projects/' + id); return result({ project, url: webBase + '/canvas/' + id }); }
  if (name === 'create_canvas') {
    const now = new Date().toISOString(); const data = { id: randomUUID(), title: args.name, createdAt: now, updatedAt: now, nodes: [], connections: [], chatSessions: [], activeChatId: null, agentConfig: null, autoTitlePending: false, backgroundMode: 'lines', showImageInfo: false, viewport: { x: 0, y: 0, zoom: 1 }, sidePanel: {}, agentPanel: {} };
    return result(await api('/canvas/projects', 'POST', { data, expectedUpdatedAt: '' }));
  }
  if (name === 'import_image_path') {
    const files = Array.isArray(args.paths) ? args.paths : [args.path]; if (!files.length || files.some(file => typeof file !== 'string')) throw new Error('path 或 paths 必须提供图片路径');
    const imported = []; for (const file of files) imported.push(await importPath({ ...args, path: file })); return result({ imported });
  }
  if (!actionTools.some(tool => tool.name === name)) throw new Error('未知画布工具');
  return result(await callOperation(args, name));
}

const server = createServer(async (request, response) => {
  if (request.url !== '/mcp') { response.writeHead(404).end(); return; }
  if (request.headers.authorization !== 'Bearer ' + mcpToken) { response.writeHead(401).end(); return; }
  if (request.method !== 'POST') { response.writeHead(405, { Allow: 'POST' }).end(); return; }
  let body = ''; for await (const chunk of request) { body += chunk; if (body.length > 16 * 1024 * 1024) { response.writeHead(413).end(); return; } }
  let message; try { message = JSON.parse(body); } catch { response.writeHead(400).end(); return; }
  const headers = { 'Content-Type': 'application/json', 'Mcp-Protocol-Version': request.headers['mcp-protocol-version'] || protocolVersion };
  if (message.method?.startsWith('notifications/')) { response.writeHead(202, headers).end(); return; }
  let payload;
  try {
    let data;
    switch (message.method) {
      case 'initialize': data = { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'infinite-canvas-server', version: '1.0.0' } }; break;
      case 'ping': data = {}; break;
      case 'tools/list': data = { tools }; break;
      case 'tools/call': data = await invoke(message.params?.name, message.params?.arguments || {}); break;
      default: throw Object.assign(new Error('Method not found'), { code: -32601 });
    }
    payload = { jsonrpc: '2.0', id: message.id, result: data };
  } catch (error) { payload = { jsonrpc: '2.0', id: message.id, error: { code: error.code || -32000, message: error.message || '请求失败' } }; }
  response.writeHead(200, headers).end(JSON.stringify(payload));
});
server.listen(port, '0.0.0.0', () => process.stderr.write(`canvas-mcp listening on :${server.address().port}/mcp\n`));

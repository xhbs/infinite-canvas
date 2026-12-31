#!/usr/bin/env node
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { realpath, readFile } from 'node:fs/promises';
import path from 'node:path';

const port = Number(process.env.PORT || 3213);
const apiBase = (process.env.CANVAS_API_URL || '').replace(/\/+$/, '');
const webBase = (process.env.CANVAS_WEB_URL || '').replace(/\/+$/, '');
const importRoot = process.env.CANVAS_IMPORT_ROOT ? path.resolve(process.env.CANVAS_IMPORT_ROOT) : '';
const protocolVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const imageTypes = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'], ['.gif', 'image/gif'], ['.avif', 'image/avif']]);

if (!apiBase || !webBase) throw new Error('必须配置 CANVAS_API_URL 和 CANVAS_WEB_URL');

const configurableTasks = new Set(['generate_image', 'edit_image', 'generate_audio']);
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
  ['import_image_data', '已有 Base64 字符串时导入图片。工作区文件优先用 create_upload_url 和 import_asset，避免输出 Base64。'], ['update_text_node', '更新文本节点。'],
  ['update_node', '更新节点标题。'], ['delete_node', '删除节点。'], ['delete_nodes', '批量删除节点。'],
  ['create_connection', '创建节点连线。'], ['delete_connection', '删除节点连线。'],
  ['create_group', '创建节点分组。'], ['arrange_nodes', '整理节点布局。'], ['merge_images', '合并图片节点。'],
  ['generate_image', '创建图片生成节点。'], ['edit_image', '创建图片编辑节点。'],
  ['create_video_node', '只创建视频节点及来源连线，生成须在网页手动发起。请先查询 get_generation_config，无来源时传空数组。'], ['generate_audio', '创建音频生成节点。'],
  ['get_media_task_status', '读取媒体任务状态。'], ['submit_generation', '按 nodeId 提交图片或音频任务，会调用模型。视频需在网页手动生成。可传 model 和 channelId，默认使用账号配置。重试时复用 operationId。'],
  ['read_node_image', '读取图片节点的图像数据。'],
].map(([name, description]) => ({ name, description, inputSchema: {
  type: 'object',
  properties: {
    projectId: { type: 'string' }, nodeId: { type: 'string' }, nodeIds: stringArray(), keyword: { type: 'string' },
    type: { type: 'string', enum: ['image', 'panorama', 'text', 'config', 'video', 'audio', 'director', 'draft', 'group'] },
    page: { type: 'integer', minimum: 1 }, pageSize: { type: 'integer', minimum: 1, maximum: 50 },
    projectTitle: { type: 'string' }, name: { type: 'string' }, title: { type: 'string' }, content: { type: 'string' }, prompt: { type: 'string' },
    sourceNodeIds: stringArray(), imageNodeIds: stringArray(), fromNodeId: { type: 'string' }, toNodeId: { type: 'string' }, connectionId: { type: 'string' },
    ...(configurableTasks.has(name) ? { submit: { type: 'boolean', description: 'false 只创建节点，true 立即提交生成，可能产生费用。' } } : {}),
    size: { type: 'string' }, count: { type: 'integer', minimum: 1 }, seconds: { type: 'integer' }, generateAudio: { type: 'boolean' },
    nodeType: { type: 'string', enum: ['image', 'gif'] }, styleId: { type: 'string' }, voicePresetId: { type: 'string' },
    fileName: { type: 'string' }, mimeType: { type: 'string' }, dataBase64: { type: 'string' },
    phase: { type: 'string' }, brief: { type: 'string' }, approvedPlan: { type: 'string' }, approvedNodeIds: stringArray(), referenceNodeIds: stringArray(),
    appliesTo: { type: 'string', enum: ['image', 'video', 'both'] }, description: { type: 'string' }, roles: { type: 'array', items: { type: 'object' } },
    columns: { type: 'integer', minimum: 1, maximum: 5 }, rows: { type: 'integer', minimum: 1, maximum: 5 },
    channelId: { type: 'string' }, workflowRef: { type: 'object' },
    voice: { type: 'string' }, instructions: { type: 'string' }, model: { type: 'string' }, operationId: { type: 'string' }, expectedUpdatedAt: { type: 'string' },
  },
  required: ['projectId', ...(configurableTasks.has(name) ? ['prompt', 'submit'] : []),
    ...(name === 'create_video_node' ? ['prompt', 'sourceNodeIds'] : []),
    ...(name === 'create_primary_script_node' ? ['projectTitle', 'content'] : []),
    ...(name === 'submit_generation' ? ['nodeId', 'operationId'] : [])],
  additionalProperties: name !== 'create_video_node',
} }));

const tools = [
  { name: 'list_canvases', description: '列出当前账号可访问的画布。', inputSchema: emptySchema() },
  { name: 'open_canvas', description: '读取指定画布详情并返回网页地址。', inputSchema: schema({ projectId: 'string', canvasId: 'string' }, []) },
  { name: 'create_canvas', description: '创建独立画布，省略标题时自动命名。返回 projectId、title 和网页地址。', inputSchema: schema({ title: 'string', name: 'string' }, []) },
  {
    name: 'create_upload_url',
    description: '上传工作区或本机的图片、视频、音频时优先使用。每个文件单独传带扩展名的 fileName（仅文件名）。在文件所在机器用 curl -T 上传原文件，携带返回的临时 headers，成功后用 import_asset 导入。无需共享路径或 Base64。',
    inputSchema: schema({ fileName: 'string' }, ['fileName']),
  },
  {
    name: 'import_asset',
    description: '将已上传的本账号素材加入画布，传 projectId、上传返回的 assetId 和可选的 fileName 作为节点标题。返回 nodeId 可用于连线。同一素材重复调用默认复用节点，创建副本时指定新的 operationId。',
    inputSchema: schema({ projectId: 'string', assetId: 'string', fileName: 'string', operationId: 'string', expectedUpdatedAt: 'string' }, ['projectId', 'assetId']),
  },
  { name: 'import_image_path', description: '仅供已放入画布服务器账号导入目录的图片，传相对路径 path 或 paths。Bot 工作区或本机文件请用 create_upload_url 上传后调用 import_asset。', inputSchema: schema({ projectId: 'string', path: 'string', paths: { type: 'array', items: { type: 'string' } } }, ['projectId']) },
  ...actionTools,
];

function emptySchema() { return { type: 'object', properties: {}, additionalProperties: false }; }
function schema(properties, required) { return { type: 'object', properties: Object.fromEntries(Object.entries(properties).map(([key, type]) => [key, typeof type === 'string' ? { type } : type])), required, additionalProperties: false }; }
function stringArray() { return { type: 'array', items: { type: 'string' }, maxItems: 50 }; }
// 每个 HTTP 请求独立持有调用方凭据，避免并发调用时串用账号。
function createAPI(authorization) {
  return async (pathname, method = 'GET', body) => {
    const headers = { Authorization: authorization };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(apiBase + '/api/v1' + pathname, {
      method, headers, redirect: 'error',
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(210_000),
    });
    if (response.status === 401) throw Object.assign(new Error('个人 API 密钥无效或已撤销'), { status: 401 });
    const payload = await response.json();
    if (!response.ok || payload?.code !== 0) throw new Error(payload?.msg || '画布 API 调用失败');
    return payload.data;
  };
}

function result(value) {
  const structuredContent = Array.isArray(value) ? { projects: value } : value;
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent };
}

function projectId(args) {
  const id = args.projectId;
  if (typeof id !== 'string' || !id.trim() || id === '.' || id === '..' || /[\\/]/.test(id)) throw new Error('画布 ID 无效');
  return encodeURIComponent(id);
}

async function createUploadURL(api, args) {
  const { uploadPath, ...grant } = await api('/files/upload-tickets', 'POST', { fileName: args.fileName });
  return result({
    ...grant,
    uploadUrl: webBase + uploadPath,
    instructions: '在文件所在机器执行 curl --fail-with-body -sS -T "<文件路径>" -H "Authorization: <headers.Authorization 完整值>" "<uploadUrl>"。使用一次性请求头，勿展示凭据。响应 code 为 0 后把 data.assetId 和 data.fileName 传给 import_asset。上传失败需重新申请，导入失败可复用素材 ID。',
  });
}

async function importAsset(api, args) {
  if (typeof args.assetId !== 'string' || !args.assetId.trim()) throw new Error('请提供已上传的素材 ID');
  const assetId = args.assetId.trim();
  const operationId = args.operationId || 'import-' + assetId;
  const value = await callOperation(api, { ...args, operationId }, 'import_asset', { assetId, fileName: args.fileName });
  return result(value);
}

async function importPath(api, userId, args) {
  if (!importRoot || !/^[a-zA-Z0-9_-]+$/.test(userId)) throw new Error('账号导入目录不可用');
  const root = await realpath(importRoot);
  const directory = path.join(root, userId);
  const candidate = path.resolve(directory, args.path);
  if (!candidate.startsWith(directory + path.sep)) throw new Error('图片路径必须位于当前账号的导入目录内。工作区文件请用 create_upload_url 上传，再调用 import_asset');
  const file = await realpath(candidate).catch(() => null);
  if (!file || !file.startsWith(directory + path.sep)) throw new Error('图片路径不存在或超出当前账号的导入目录。工作区文件请用 create_upload_url 上传，再调用 import_asset');
  const mimeType = imageTypes.get(path.extname(file).toLowerCase());
  if (!mimeType) throw new Error('图片格式仅支持 PNG、JPEG、WebP、GIF 和 AVIF');
  const bytes = await readFile(file);
  if (bytes.length > 10 * 1024 * 1024) throw new Error('图片不能超过 10 MB');
  return callOperation(api, args, 'import_image_data', { fileName: path.basename(file), mimeType, dataBase64: bytes.toString('base64') });
}
async function callOperation(api, args, name, operationArgs) {
  const id = projectId(args);
  const project = await api('/canvas/projects/' + id);
  const expectedUpdatedAt = args.expectedUpdatedAt || project.updatedAt;
  const businessArgs = operationArgs || Object.fromEntries(Object.entries(args).filter(([key]) => !['projectId', 'expectedUpdatedAt', 'operationId'].includes(key)));
  const value = await api('/canvas/projects/' + id + '/operations', 'POST', { operationId: args.operationId || randomUUID(), expectedUpdatedAt, name, args: businessArgs });
  return value;
}
async function invoke(api, userId, name, args = {}) {
  if (name === 'list_canvases') return result(await api('/canvas/projects'));
  if (name === 'open_canvas') { const id = projectId({ projectId: args.projectId ?? args.canvasId }); const project = await api('/canvas/projects/' + id); return result({ projectId: project.id, title: project.title, project, url: webBase + '/canvas/' + id }); }
  if (name === 'create_canvas') {
    const title = args.title ?? args.name;
    if (title !== undefined && (typeof title !== 'string' || !title.trim() || title.length > 500)) throw new Error('画布标题无效');
    const now = new Date().toISOString();
    const data = {
      id: randomUUID(), title: title?.trim(), createdAt: now, updatedAt: now,
      nodes: [], connections: [], chatSessions: [], activeChatId: null, agentConfig: null,
      autoTitlePending: true, backgroundMode: 'lines', showImageInfo: false, viewport: { x: 0, y: 0, k: 1 },
      sidePanel: { open: true, width: 280 }, agentPanel: { open: false, width: 390 },
    };
    const project = await api('/canvas/projects', 'POST', { data, expectedUpdatedAt: '' });
    return result({ ...project, projectId: project.id, url: webBase + '/canvas/' + project.id });
  }
  if (name === 'create_upload_url') return createUploadURL(api, args);
  if (name === 'import_asset') return importAsset(api, args);
  if (name === 'import_image_path') {
    const files = Array.isArray(args.paths) ? args.paths : [args.path]; if (!files.length || files.some(file => typeof file !== 'string')) throw new Error('path 或 paths 必须提供图片路径');
    const imported = []; for (const file of files) imported.push(await importPath(api, userId, { ...args, path: file })); return result({ imported });
  }
  if (!actionTools.some(tool => tool.name === name)) throw new Error('未知画布工具');
  if (name === 'create_video_node' && ('submit' in args || !Array.isArray(args.sourceNodeIds))) {
    throw new Error('视频仅支持配置，请提供 sourceNodeIds 并在网页手动生成');
  }
  if (configurableTasks.has(name) && typeof args.submit !== 'boolean') throw new Error('请明确传入 submit 布尔值');
  const value = await callOperation(api, args, name);
  if (name === 'read_node_image' && value.image) {
    const { image, ...metadata } = value;
    return { content: [{ type: 'image', data: image.data, mimeType: image.mimeType }], structuredContent: metadata };
  }
  return result(value);
}

const server = createServer(async (request, response) => {
  if (request.url !== '/mcp') { response.writeHead(404).end(); return; }
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith('Bearer ic_')) { response.writeHead(401).end(); return; }
  if (request.method !== 'POST') { response.writeHead(405, { Allow: 'POST' }).end(); return; }
  const api = createAPI(authorization);
  let identity;
  try {
    identity = await api('/canvas/identity');
    if (!identity?.userId) throw new Error('缺少用户身份');
  } catch (error) {
    response.writeHead(error.status === 401 ? 401 : 502).end();
    return;
  }
  request.setEncoding('utf8');
  let body = ''; for await (const chunk of request) { body += chunk; if (body.length > 16 * 1024 * 1024) { response.writeHead(413).end(); return; } }
  let message; try { message = JSON.parse(body); } catch { response.writeHead(400).end(); return; }
  const requestedVersion = message?.method === 'initialize' ? message.params?.protocolVersion : request.headers['mcp-protocol-version'];
  const protocolVersion = protocolVersions.includes(requestedVersion) ? requestedVersion : protocolVersions[0];
  const headers = { 'Content-Type': 'application/json', 'Mcp-Protocol-Version': protocolVersion };
  if (typeof message?.method === 'string' && message.method.startsWith('notifications/')) { response.writeHead(202, headers).end(); return; }
  let payload;
  try {
    let data;
    switch (message.method) {
      case 'initialize': data = { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'infinite-canvas-server', version: '1.0.0' } }; break;
      case 'ping': data = {}; break;
      case 'tools/list': data = { tools }; break;
      case 'tools/call': data = await invoke(api, identity.userId, message.params?.name, message.params?.arguments || {}); break;
      default: throw Object.assign(new Error('Method not found'), { code: -32601 });
    }
    payload = { jsonrpc: '2.0', id: message.id, result: data };
  } catch (error) {
    if (error.status === 401) { response.writeHead(401).end(); return; }
    payload = { jsonrpc: '2.0', id: message.id, error: { code: error.code || -32000, message: error.message || '请求失败' } };
  }
  response.writeHead(200, headers).end(JSON.stringify(payload));
});
server.listen(port, '0.0.0.0', () => process.stderr.write(`canvas-mcp listening on :${server.address().port}/mcp\n`));

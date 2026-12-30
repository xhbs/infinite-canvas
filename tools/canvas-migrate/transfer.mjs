import { isDeepStrictEqual } from 'node:util';
import { mediaBlob, projectId } from './desktop.mjs';

const projectsPath = '/api/v1/canvas/projects';

export async function connect(server, token, batch) {
    const url = new URL(server);
    if (!['http:', 'https:'].includes(url.protocol) || url.href !== url.origin + '/') throw new Error('--server 需填写服务器根地址');
    if (!token) throw new Error('请指定 --token-file 或提供 CANVAS_TOKEN');
    if (batch.target && batch.target.server !== url.origin) throw new Error('服务器与清单不符');
    async function request(path, data, { allowMissing, uploadKey } = {}) {
        const headers = { Authorization: 'Bearer ' + token };
        if (uploadKey) headers['Idempotency-Key'] = uploadKey;
        let body = data;
        if (data && !(data instanceof FormData)) {
            headers['Content-Type'] = 'application/json';
            body = JSON.stringify(data);
        }
        const method = body ? 'POST' : 'GET';
        const response = await fetch(url.origin + path, { method, headers, body, redirect: 'error', cache: 'no-store' });
        if (path.endsWith('/content') && response.ok && response.body) return response.body;
        const result = await response.json().catch(() => null);
        if (allowMissing && response.status === 404 && result?.code && result.msg !== '接口不存在') return null;
        if (!response.ok || result?.code !== 0 || result.data == null) {
            if (response.status === 404 && path.startsWith('/api/files/')) {
                throw new Error('无法读取服务器文件元数据或内容。当前 Go 服务的 /api/files 路由未挂载用户鉴权上下文，且该对象也可能已不存在');
            }
            const message = typeof result?.msg === 'string' ? '，' + result.msg : '';
            throw new Error(method + ' ' + path + ' 失败，HTTP ' + response.status + '，业务码 ' + (result?.code ?? '未知') + message);
        }
        return result.data;
    }
    const user = await request('/api/auth/me');
    if (!user.id || user.role === 'guest') throw new Error('登录身份无效');
    if (batch.target && batch.target.userId !== user.id) throw new Error('目标账号与清单不符');
    if (batch.state === 'ready' && batch.inventory.media.length && user.role !== 'admin') {
        const storage = await request('/api/storage/config');
        if (!storage.allowUserGlobalProvider) throw new Error('当前账号未启用服务器文件上传');
    }
    batch.target = { server: url.origin, userId: user.id };
    return request;
}

async function checkFile(request, batch, file, verifyContent) {
    if (!verifyContent) return;
    const stored = batch.uploads[file.key];
    const id = /^server:([\w-]+)$/.exec(stored?.storageKey)?.[1];
    if (!id || !stored.url) throw new Error('缺少有效上传记录，' + file.key);
    const info = await request('/api/files/' + id);
    if (info.id !== id || info.bytes !== file.bytes || info.mimeType !== file.mimeType || info.createdBy !== batch.target.userId) {
        throw new Error('服务器文件与上传记录不符，' + file.key);
    }
    const original = await mediaBlob(batch.source, file);
    const stream = await request('/api/files/' + id + '/content');
    let offset = 0;
    for await (const chunk of stream) {
        const local = await original.slice(offset, offset + chunk.length).arrayBuffer();
        if (!Buffer.from(local).equals(chunk)) throw new Error('媒体内容不符，' + file.key);
        offset += chunk.length;
    }
    if (offset !== file.bytes) throw new Error('媒体下载不完整，' + file.key);
}

async function upload(request, batch, file, index, save) {
    const body = new FormData();
    body.append('file', await mediaBlob(batch.source, file), 'media');
    const result = await request('/api/v1/files', body, { uploadKey: batch.batchId + '-' + index });
    if (!result.id || result.storageKey !== 'server:' + result.id || !result.url || result.bytes !== file.bytes) {
        throw new Error('上传回执无效，' + file.key);
    }
    // 清单只保留可长期复用的地址，带签名的云链接改用同一文件的服务器地址。
    const url = result.url.includes('?') ? '/api/files/' + result.id + '/content' : result.url;
    batch.uploads[file.key] = { storageKey: result.storageKey, url };
    save();
}

function checkProject(batch, item, remote) {
    const marker = remote?.desktopMigration;
    if (remote?.id !== item.id || marker?.batchId !== batch.batchId || marker.sourceId !== item.sourceId) {
        throw new Error('服务器项目缺失或批次不符，' + item.id);
    }
    // 新建时服务器同时签发两个时间戳，任何后续修改都会改变 updatedAt。
    if (!remote.updatedAt || remote.updatedAt !== remote.createdAt || (batch.saved[item.id] && batch.saved[item.id] !== remote.updatedAt)) {
        throw new Error('服务器项目在导入后已修改，' + item.id);
    }
    if (remote.nodes?.length !== item.nodes || remote.connections?.length !== item.connections || marker.generationHistory?.length !== item.history) {
        throw new Error('项目节点、连线或历史记录数量不符，' + item.id);
    }
}

export async function transfer(request, batch, desktop, save, verifyOnly) {
    if (!isDeepStrictEqual(batch.inventory, desktop.inventory)) throw new Error('预检后副本已改变，请核对原副本');
    if (batch.inventory.errors.length) throw new Error('清单含预检错误，请修复后重新预检');
    if (verifyOnly && batch.state !== 'complete') throw new Error('批次尚未完成，请先续传');
    if (!verifyOnly) {
        if (batch.state === 'ready') batch.state = 'importing';
        save();
    }
    for (const [index, file] of batch.inventory.media.entries()) {
        if (!batch.uploads[file.key] && batch.state === 'importing') await upload(request, batch, file, index, save);
        await checkFile(request, batch, file, verifyOnly);
    }
    const readProject = desktop.projectReader(batch);
    for (const item of batch.inventory.projects) {
        const project = readProject(item);
        const path = projectsPath + '/' + item.id;
        const saved = batch.saved[item.id];
        let remote = await request(path, undefined, { allowMissing: !saved && batch.state === 'importing' });
        if (!remote) {
            // 先记录目标 ID，响应中断时可以从同一 ID 补读，也能安全识别未完成批次。
            batch.pending = item.id;
            save();
            const created = await request(projectsPath, { data: project, expectedUpdatedAt: '' });
            checkProject(batch, item, created);
            remote = await request(path);
        }
        checkProject(batch, item, remote);
        if (!isDeepStrictEqual(remote, { ...project, createdAt: remote.createdAt, updatedAt: remote.updatedAt })) {
            throw new Error('服务器项目与预期内容不符，' + item.id);
        }
        if (!saved && !verifyOnly) {
            batch.saved[item.id] = remote.updatedAt;
            delete batch.pending;
            save();
        }
    }
    if (!verifyOnly) {
        batch.state = 'complete';
        save();
    }
}

export async function rollback(request, batch, save, confirm) {
    if (confirm !== undefined && confirm !== batch.batchId) throw new Error('--confirm 与批次 ID 不符');
    if (batch.state === 'rolledBack') return;
    const versions = {};
    for (const [index, item] of batch.inventory.projects.entries()) {
        if (item.id !== projectId(batch.batchId, index)) throw new Error('清单中的目标 ID 与批次不符');
        if (!batch.saved[item.id] && batch.pending !== item.id) continue;
        const remote = await request(projectsPath + '/' + item.id, undefined, {
            allowMissing: batch.state === 'rollingBack' || batch.pending === item.id,
        });
        if (!remote) continue;
        checkProject(batch, item, remote);
        versions[item.id] = remote.updatedAt;
    }
    const ids = Object.keys(versions);
    if (!confirm) {
        console.log('回滚预览，待撤回画布 ' + ids.length + ' 个。确认时追加 --confirm ' + batch.batchId);
        return;
    }
    batch.state = 'rollingBack';
    batch.rollbackVersions = versions;
    save();
    if (ids.length) {
        for (const id of ids) {
            const item = batch.inventory.projects.find(project => project.id === id);
            const remote = await request(projectsPath + '/' + id);
            checkProject(batch, item, remote);
            if (remote.updatedAt !== batch.rollbackVersions[id]) throw new Error('服务器项目在回滚前发生变化，' + id);
        }
        const result = await request(projectsPath + '/delete', { ids });
        if (!result.deleted) throw new Error('服务器未确认删除');
        for (const id of ids) {
            if (await request(projectsPath + '/' + id, undefined, { allowMissing: true })) throw new Error('服务器仍有该项目，' + id);
        }
    }
    // 文件删除接口没有全局引用保护，媒体可能已被其他画布、素材或生成历史复用。
    batch.state = 'rolledBack';
    save();
}

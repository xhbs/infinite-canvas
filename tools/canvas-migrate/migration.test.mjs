import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const directory = dirname(fileURLToPath(import.meta.url));
const run = promisify(execFile);
const projectsPath = '/api/v1/canvas/projects';

function sample(t, missingKey) {
    const root = mkdtempSync(join(directory, '.migration-test-'));
    t.after(() => {
        if (dirname(root) === directory) rmSync(root, { recursive: true });
    });
    const source = join(root, '副本');
    const manifest = join(root, 'batch.json');
    const token = join(root, 'token');
    writeFileSync(token, 'test-only-token');
    mkdirSync(join(source, 'media'), { recursive: true });
    const db = new DatabaseSync(join(source, 'canvas.sqlite'));
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE canvas_projects(id TEXT PRIMARY KEY, title TEXT, updated_at TEXT, payload TEXT);' +
        'CREATE TABLE canvas_media(storage_key TEXT PRIMARY KEY, file_name TEXT UNIQUE, mime_type TEXT, byte_size INTEGER);' +
        'CREATE TABLE desktop_ai_call_logs(id TEXT PRIMARY KEY, node_id TEXT, started_at TEXT, payload TEXT)');
    const project = {
        id: 'original', title: 'image:pic', coverUrl: 'blob:preview', pendingAgentRequest: { prompt: 'private' },
        nodes: [
            { id: 'picture', type: 'image', metadata: { storageKey: 'image:pic', content: 'blob:preview', status: 'success',
                annotationDocument: { source: { storageKey: 'image:original', content: '' } },
                draft: { layers: [{ image: { storageKey: 'image:original' } }] } } },
            { id: 'movie', type: 'video', metadata: { videoTaskId: 'private', videoTaskTranslation: { apiKey: 'private' }, status: 'loading' } },
            { id: 'script', type: 'text', metadata: { content: 'image:pic' } },
        ],
        connections: [{ id: 'edge', fromNodeId: 'picture', toNodeId: 'movie' }],
    };
    db.prepare('INSERT INTO canvas_projects VALUES (?, ?, ?, ?)').run(project.id, project.title, '2026-01-01', JSON.stringify(project));
    db.prepare('INSERT INTO desktop_ai_call_logs VALUES (?, ?, ?, ?)').run('log', 'picture', '2026-01-01T00:00:00Z',
        JSON.stringify({ status: 200, durationMs: 10, requestBody: 'private', responseBody: 'private', endpoint: 'private' }));
    for (const key of ['image:pic', 'image:original', 'audio:sound']) {
        const file = key.split(':')[1] + '.blob';
        if (key !== missingKey) writeFileSync(join(source, 'media', file), key);
        db.prepare('INSERT INTO canvas_media VALUES (?, ?, ?, ?)').run(key, file, key.startsWith('audio:') ? 'audio/mpeg' : 'image/png', key.length);
    }
    db.close();
    const cli = (command, ...args) => run(process.execPath, [join(directory, 'index.mjs'), command, '--manifest', manifest, '--token-file', token, ...args], { windowsHide: true });
    return { cli, source, batch: () => JSON.parse(readFileSync(manifest, 'utf8')) };
}

test('缺少媒体时预检阻止导入，清单只记录索引和错误', async t => {
    const { cli, source, batch } = sample(t, 'image:original');
    await assert.rejects(cli('preflight', '--source', source), /image:original/);
    assert.equal(batch().state, 'invalid');
    assert.doesNotMatch(JSON.stringify(batch()), /private|test-only-token/);
    assert.deepEqual(readdirSync(source).sort(), ['canvas.sqlite', 'media']);
});

test('提交响应中断后续传，核对媒体映射、历史摘要和回滚保护', async t => {
    const { cli, source, batch } = sample(t);
    const files = new Map(), projects = new Map([['original', { id: 'original' }]]);
    let owner = 'owner', interrupt = true, corrupt = false, fileRouteHasUser = true, editOnRollbackCheck = '';
    const projectReads = new Map();
    const server = createServer(async (req, res) => {
        assert.equal(req.headers.authorization, 'Bearer test-only-token');
        const ok = data => res.end(JSON.stringify({ code: 0, data, msg: 'ok' }));
        const path = req.url;
        if (path === '/api/auth/me') return ok({ id: owner });
        const id = path.split('/').at(-1);
        if (path === '/api/storage/config') return ok({ allowUserGlobalProvider: true });
        if (path.endsWith('/content')) {
            if (!fileRouteHasUser) {
                res.writeHead(404);
                return res.end(JSON.stringify({ code: 1, msg: '文件不存在' }));
            }
            const file = files.get(path.split('/').at(-2));
            return res.end(corrupt ? 'bad' : file.mimeType.split('/')[0] + ':' + file.id);
        }
        if (path.startsWith('/api/files/')) {
            if (!fileRouteHasUser) {
                res.writeHead(404);
                return res.end(JSON.stringify({ code: 1, msg: '文件不存在' }));
            }
            return ok(files.get(id));
        }
        if (req.method === 'GET' && path.startsWith(projectsPath + '/')) {
            if (editOnRollbackCheck === id) {
                const reads = (projectReads.get(id) || 0) + 1;
                projectReads.set(id, reads);
                if (reads === 2) {
                    projects.get(id).updatedAt = 'changed-during-rollback';
                    editOnRollbackCheck = '';
                }
            }
            if (projects.has(id)) return ok(projects.get(id));
            res.writeHead(404);
            return res.end(JSON.stringify({ code: 1, msg: '画布项目不存在或已删除' }));
        }
        const request = new Request('http://localhost' + path, { method: req.method, headers: req.headers, body: req, duplex: 'half' });
        if (path === '/api/v1/files') {
            assert.equal(req.headers['idempotency-key'], batch().batchId + '-' + files.size);
            const file = (await request.formData()).get('file');
            const name = (await file.text()).split(':')[1];
            assert.ok(!files.has(name), '重复上传');
            const stored = { id: name, bytes: file.size, createdBy: owner, mimeType: file.type, storageKey: 'server:' + name, url: '/api/files/' + name + '/content' };
            files.set(name, stored);
            return ok(stored);
        }
        const body = await request.json();
        if (path === projectsPath) {
            assert.equal(body.expectedUpdatedAt, '');
            assert.ok(!projects.has(body.data.id), '重复创建');
            const now = new Date().toISOString();
            const saved = { ...body.data, createdAt: now, updatedAt: now };
            projects.set(saved.id, saved);
            if (interrupt) {
                interrupt = false;
                return res.destroy();
            }
            return ok(saved);
        }
        assert.equal(path, projectsPath + '/delete');
        assert.deepEqual(Object.keys(body), ['ids']);
        for (const key of body.ids) {
            projects.delete(key);
        }
        ok({ deleted: true });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const remote = (action, ...args) => cli(action, '--server', 'http://127.0.0.1:' + server.address().port, ...args);
    await cli('preflight', '--source', source);
    await assert.rejects(remote('import'), /fetch failed/);
    await remote('import');
    await remote('import');
    await remote('verify');
    fileRouteHasUser = false;
    await assert.rejects(remote('verify'), /未挂载用户鉴权上下文/);
    fileRouteHasUser = true;
    corrupt = true;
    await assert.rejects(remote('verify'), /媒体内容不符/);
    corrupt = false;
    const receipt = batch();
    assert.equal(files.size, 3);
    assert.equal(projects.size, 3);
    const [canvas, archive] = receipt.inventory.projects.map(item => projects.get(item.id));
    assert.equal(canvas.title, 'image:pic');
    assert.equal(canvas.nodes[2].metadata.content, 'image:pic');
    assert.equal(canvas.coverUrl, '/api/files/pic/content');
    const [pic, movie] = canvas.nodes.map(node => node.metadata);
    assert.equal(pic.storageKey, 'server:pic');
    assert.equal(pic.annotationDocument.source.content, '/api/files/original/content');
    assert.equal(pic.draft.layers[0].image.storageKey, 'server:original');
    assert.equal(movie.status, 'stopped');
    assert.equal(canvas.desktopMigration.generationHistory[0].status, 200);
    assert.equal(archive.nodes[0].metadata.storageKey, 'server:sound');
    assert.doesNotMatch(JSON.stringify([canvas, archive, receipt]), /private|test-only-token|blob:preview/);
    const undo = () => remote('rollback', '--confirm', receipt.batchId);
    await remote('rollback');
    await assert.rejects(remote('rollback', '--confirm', 'other'), /批次 ID/);
    owner = 'other';
    await assert.rejects(undo(), /目标账号/);
    owner = 'owner';
    editOnRollbackCheck = archive.id;
    await assert.rejects(undo(), /已修改/);
    assert.equal(projects.size, 3);
    archive.updatedAt = 'changed';
    await assert.rejects(undo(), /已修改/);
    assert.equal(projects.size, 3);
    archive.updatedAt = archive.createdAt;
    await undo();
    await undo();
    assert.deepEqual([...projects.keys()], ['original']);
    assert.equal(files.size, 3);
    await assert.rejects(remote('import'), /回滚流程/);
});

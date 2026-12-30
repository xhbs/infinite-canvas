import { accessSync, constants, existsSync, lstatSync, openAsBlob, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { replaceMediaReferences } from '../../web/src/lib/media-storage-references.ts';

const mediaFields = ['content', 'url', 'dataUrl', 'coverUrl'];
const taskFields = [
    'clientTaskId', 'taskId', 'taskBackend', 'errorDetails', 'startedAt', 'progress', 'workflowTaskId',
    'imageTaskId', 'imageTaskResultId', 'audioTaskId', 'audioTaskResultId',
    'videoTaskId', 'videoDraftTaskId', 'videoTaskVideoId', 'videoPreparationStage', 'videoTaskStatus',
    'videoTaskUpyunReferenceKeys', 'videoTaskTranslation', 'videoPollingError', 'videoTaskTerminal', 'upstreamVideoUrl',
];

function fileStamp(path) {
    const stat = lstatSync(path, { bigint: true });
    if (!stat.isFile() || !stat.size) throw new Error('需要非空普通文件');
    accessSync(path, constants.R_OK);
    return { bytes: Number(stat.size), modified: String(stat.mtimeNs) };
}

export async function mediaBlob(source, file) {
    if (!lstatSync(join(source, 'media')).isDirectory()) throw new Error('media 须为普通目录');
    const path = join(source, 'media', file.fileName);
    const stamp = fileStamp(path);
    if (stamp.modified !== file.modified || stamp.bytes !== file.bytes) throw new Error('预检后素材发生变化，' + file.key);
    return openAsBlob(path, { type: file.mimeType });
}

function readProject(row, replacements) {
    let project;
    try {
        project = JSON.parse(row.payload, (key, value) => {
            if (/^(apiKey|uploadApiKey|authorization|cookie|token|accessToken|refreshToken|password|secret|credentials?|requestBody|responseBody|videoTaskTranslation)$/i.test(key.replace(/[-_]/g, ''))) return undefined;
            return value;
        });
    } catch {
        throw new Error('项目 JSON 无效');
    }
    if (project?.id !== row.id || !/^[\w.-]{1,128}$/.test(row.id) || !Array.isArray(project.nodes) || !Array.isArray(project.connections)) {
        throw new Error('项目 ID 或节点和连线格式无效');
    }
    const ids = new Set();
    const text = new Map();
    for (const node of project.nodes) {
        if (!node?.id || typeof node.id !== 'string' || ids.has(node.id)) throw new Error('节点 ID 缺失或重复');
        ids.add(node.id);
        const metadata = node.metadata;
        if (!metadata) continue;
        // 文本节点可以逐字讲解素材键或临时地址，不能把正文替换为文件链接。
        if (node.type === 'text' && typeof metadata.content === 'string') {
            text.set(node.id, metadata.content);
            delete metadata.content;
        }
        if (['loading', 'stopping', 'pending', 'running', 'queued', 'processing'].includes(metadata.status)) metadata.status = 'stopped';
        for (const field of taskFields) delete metadata[field];
    }
    if (project.connections.some(edge => !ids.has(edge?.fromNodeId) || !ids.has(edge?.toNodeId))) throw new Error('连线端点缺失');
    delete project.pendingAgentRequest;
    project.autoTitlePending = false;
    if (!replacements) return project;
    const updated = replaceMediaReferences(project, replacements);
    for (const node of updated.nodes) {
        if (text.has(node.id)) node.metadata.content = text.get(node.id);
    }
    return updated;
}

function collectReferences(value, keys, aliases, unresolved) {
    if (!value || typeof value !== 'object') return;
    const key = value.storageKey;
    if (key) {
        if (typeof key !== 'string') throw new Error('素材键格式无效');
        keys.add(key);
    }
    for (const field of mediaFields) {
        const url = value[field];
        if (typeof url !== 'string') continue;
        if (key && field !== 'coverUrl' && /^(blob:|file:|data:(image|audio|video)\/)/i.test(url)) {
            if (aliases.has(url) && aliases.get(url) !== key && !url.startsWith('data:')) throw new Error('同一临时地址指向不同素材');
            aliases.set(url, key);
        } else if (/^(blob:|file:)/i.test(url)) {
            unresolved.add(url);
        }
    }
    for (const child of Object.values(value)) collectReferences(child, keys, aliases, unresolved);
}

// 调用日志含完整请求和响应，只从 SQLite 投影可归属到唯一画布的历史摘要。
function historyByProject(db, owners) {
    const history = new Map();
    let skipped = 0;
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='desktop_ai_call_logs'").get()) {
        const rows = db.prepare('SELECT node_id AS nodeId, started_at AS startedAt, ' +
            "json_extract(payload, '$.status') AS status, json_extract(payload, '$.durationMs') AS durationMs, " +
            "json_extract(payload, '$.failed') AS failed FROM (SELECT node_id, started_at, id, " +
            "CASE WHEN json_valid(payload) THEN payload END AS payload FROM desktop_ai_call_logs) ORDER BY started_at, id");
        for (const row of rows.iterate()) {
            const id = owners.get(row.nodeId);
            const time = Date.parse(row.startedAt);
            if (!id || !Number.isFinite(time) || !Number.isInteger(row.status) || !Number.isInteger(row.durationMs)) {
                skipped++;
                continue;
            }
            if (!history.has(id)) history.set(id, []);
            history.get(id).push({ ...row, startedAt: new Date(time).toISOString(), failed: Boolean(row.failed) });
        }
    }
    return { history, skipped };
}

function inspect(db, source, stamp) {
    const projects = [], media = [], errors = [];
    const owners = new Map(), aliases = new Map(), keys = new Set(), unresolved = new Set();
    const rows = db.prepare('SELECT id, updated_at AS updatedAt, payload FROM canvas_projects ORDER BY updated_at, id');
    for (const row of rows.iterate()) {
        try {
            const project = readProject(row);
            for (const node of project.nodes) owners.set(node.id, owners.has(node.id) ? null : row.id);
            collectReferences(project, keys, aliases, unresolved);
            projects.push({ sourceId: row.id, updatedAt: row.updatedAt, nodes: project.nodes.length, connections: project.connections.length });
        } catch (error) {
            errors.push('画布 ' + row.id + '，' + error.message);
        }
    }
    for (const url of unresolved) if (!aliases.has(url)) errors.push('存在无法匹配素材的临时地址');
    const { history, skipped } = historyByProject(db, owners);
    for (const project of projects) project.history = history.get(project.sourceId)?.length ?? 0;

    const directory = join(source, 'media');
    const names = new Set();
    if (existsSync(directory)) {
        if (!lstatSync(directory).isDirectory()) throw new Error('media 须为普通目录');
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
            if (entry.isFile() && entry.name.endsWith('.blob')) names.add(entry.name);
        }
    }
    const files = db.prepare('SELECT storage_key AS key, file_name AS fileName, mime_type AS mimeType, byte_size AS bytes FROM canvas_media ORDER BY storage_key');
    for (const file of files.iterate()) {
        const referenced = keys.delete(file.key);
        if (!/^[\w.-]{1,80}:[\w.-]{1,180}$/.test(file.key) || !/^[\w.-]+$/.test(file.fileName) ||
            !/^[\w.+-]+\/[\w.+-]+$/.test(file.mimeType)) {
            errors.push('素材索引无效，' + file.key);
            continue;
        }
        names.delete(file.fileName);
        try {
            const actual = fileStamp(join(directory, file.fileName));
            if (actual.bytes !== file.bytes) errors.push('素材大小与索引不一致，' + file.key);
            media.push({ ...file, modified: actual.modified, referenced });
        } catch {
            errors.push('素材文件缺失、为空或不可读，' + file.key);
        }
    }
    for (const key of keys) errors.push('引用的素材缺少索引，' + key);
    const orphanCount = media.filter(file => !file.referenced).length;
    if (orphanCount) projects.push({ sourceId: null, nodes: orphanCount, connections: 0, history: 0 });
    const inventory = { database: stamp, projects, media, skippedHistory: skipped, unindexedFiles: [...names].sort(), errors };
    return { inventory, aliases, history };
}

export function projectId(batchId, index) {
    return 'desktop-' + batchId + '-' + index;
}

export function openDesktop(source, batchId) {
    const path = join(source, 'canvas.sqlite');
    const stamp = fileStamp(path);
    for (const suffix of ['-wal', '-journal']) {
        if (existsSync(path + suffix) && lstatSync(path + suffix).size) throw new Error('副本含未合并的 SQLite 日志，请在桌面端退出后重新复制数据库和 media 目录');
    }
    // immutable 避免 SQLite 在离线副本旁创建 WAL 和共享内存文件。
    const db = new DatabaseSync(pathToFileURL(path).href + '?immutable=1', { readOnly: true });
    try {
        db.exec('PRAGMA trusted_schema=OFF');
        if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('SQLite 完整性检查失败');
        const { inventory, aliases, history } = inspect(db, source, stamp);
        inventory.projects.forEach((item, index) => { item.id = projectId(batchId, index); });
        const read = db.prepare('SELECT id, payload FROM canvas_projects WHERE id = ?');
        return {
            inventory,
            close: () => db.close(),
            projectReader(batch) {
                const replacements = new Map(inventory.media.map(file => [file.key, batch.uploads[file.key]]));
                for (const [url, key] of aliases) replacements.set(url, replacements.get(key));
                return item => {
                    const project = item.sourceId === null
                        ? mediaProject(item.id, inventory.media.filter(file => !file.referenced), replacements)
                        : readProject(read.get(item.sourceId), replacements);
                    return {
                        ...project, id: item.id, createdAt: batch.createdAt, updatedAt: batch.createdAt,
                        desktopMigration: {
                            batchId, sourceId: item.sourceId, sourceUpdatedAt: item.updatedAt ?? null,
                            generationHistory: history.get(item.sourceId) ?? [],
                        },
                    };
                };
            },
        };
    } catch (error) {
        db.close();
        throw error;
    }
}

// 独立画布让未引用的文件也可直接取用，避免覆盖账号已有的素材列表。
function mediaProject(id, files, replacements) {
    return {
        title: '桌面未引用素材', connections: [], chatSessions: [], activeChatId: null, agentConfig: null,
        autoTitlePending: false, backgroundMode: 'lines', showImageInfo: false, viewport: { x: 0, y: 0, k: 1 },
        sidePanel: { open: true, width: 280 }, agentPanel: { open: false, width: 390 },
        nodes: files.map((file, index) => {
            const { storageKey, url } = replacements.get(file.key);
            const kind = file.mimeType.split('/')[0];
            const type = ['image', 'video', 'audio'].includes(kind) ? kind : 'text';
            return {
                id: id + '-' + index, type, title: file.key, width: 320, height: 240,
                position: { x: 60 + index % 5 * 380, y: 60 + Math.floor(index / 5) * 320 },
                metadata: { status: 'success', storageKey, content: url, mimeType: file.mimeType, bytes: file.bytes },
            };
        }),
    };
}

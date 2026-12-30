import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { openDesktop } from './desktop.mjs';
import { connect, rollback, transfer } from './transfer.mjs';

const usage = 'Node.js 24，命令在仓库根目录运行。\n' +
    'node tools/canvas-migrate/index.mjs preflight --source <离线副本目录> --manifest <新清单.json> [--server <服务器根地址>]\n' +
    'node tools/canvas-migrate/index.mjs import --manifest <清单.json> --server <服务器根地址>\n' +
    'node tools/canvas-migrate/index.mjs verify --manifest <清单.json> --server <服务器根地址>\n' +
    'node tools/canvas-migrate/index.mjs rollback --manifest <清单.json> --server <服务器根地址> [--confirm <批次ID>]\n' +
    '副本目录包含 canvas.sqlite 和 media，清单放在副本外。联网时用 --token-file <令牌文件> 或 CANVAS_TOKEN 提供登录令牌。\n' +
    '同一清单重复 import 可续传。verify 会下载全部媒体与副本逐字节核对。\n' +
    'rollback 默认预览，确认后仅撤回本批未编辑的画布，保留服务器文件及清单映射。';

function summarize(batch) {
    const { projects, media, skippedHistory, unindexedFiles, errors } = batch.inventory;
    console.log(JSON.stringify({
        batchId: batch.batchId, state: batch.state, projects: projects.length,
        nodes: projects.reduce((total, project) => total + project.nodes, 0),
        connections: projects.reduce((total, project) => total + project.connections, 0),
        history: projects.reduce((total, project) => total + project.history, 0), skippedHistory,
        media: media.length, bytes: media.reduce((total, file) => total + file.bytes, 0),
        unreferencedMedia: media.filter(file => !file.referenced).length, unindexedFiles: unindexedFiles.length,
        uploaded: Object.keys(batch.uploads).length, saved: Object.keys(batch.saved).length, errors: errors.length,
    }));
}

function readManifest(path) {
    let batch;
    try {
        batch = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
        throw new Error('无法读取迁移清单，请核对路径和 JSON 格式');
    }
    if (batch?.version !== 1 || !/^[0-9a-f-]{36}$/.test(batch.batchId) || !batch.inventory || !batch.saved || !batch.uploads) {
        throw new Error('迁移清单无效');
    }
    if (!['ready', 'invalid'].includes(batch.state) && !batch.target) throw new Error('清单缺少目标账号');
    return batch;
}

function preflight(source, batchId) {
    const desktop = openDesktop(source, batchId);
    try {
        return {
            version: 1, batchId, createdAt: new Date().toISOString(), source,
            state: desktop.inventory.errors.length ? 'invalid' : 'ready',
            inventory: desktop.inventory, uploads: {}, saved: {},
        };
    } finally {
        desktop.close();
    }
}

async function run(command, options) {
    const manifest = join(realpathSync(dirname(resolve(options.manifest))), basename(options.manifest));
    const source = command === 'preflight' ? realpathSync(options.source) : null;
    if (source) {
        const path = relative(source, manifest);
        if (!isAbsolute(path) && !path.startsWith('..' + sep)) throw new Error('清单必须放在副本目录外');
    }
    // 独立锁文件不参与清单原子替换，进程异常退出时 SQLite 自动释放锁。
    const lock = new DatabaseSync(manifest + '.lock');
    try {
        lock.exec('BEGIN EXCLUSIVE');
        if (source && existsSync(manifest)) throw new Error('清单已存在，请指定新路径或使用原清单续传');
        const batch = source ? preflight(source, randomUUID()) : readManifest(manifest);
        const save = () => {
            const temp = manifest + '.' + randomUUID() + '.tmp';
            writeFileSync(temp, JSON.stringify(batch, null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true });
            renameSync(temp, manifest);
        };
        if (batch.state === 'invalid') {
            if (source) save();
            summarize(batch);
            throw new Error('预检失败，详情见清单。' + batch.inventory.errors[0]);
        }
        if (command !== 'rollback' && ['rollingBack', 'rolledBack'].includes(batch.state)) throw new Error('批次已进入回滚流程');
        if (['verify', 'rollback'].includes(command) && !batch.target) throw new Error('清单尚未绑定目标服务器');
        let request;
        if (options.server) {
            const token = options['token-file'] ? readFileSync(options['token-file'], 'utf8') : process.env.CANVAS_TOKEN;
            request = await connect(options.server, token?.trim(), batch);
        }
        if (source) {
            save();
        } else if (command === 'rollback') {
            await rollback(request, batch, save, options.confirm);
        } else {
            const desktop = openDesktop(batch.source, batch.batchId);
            try {
                await transfer(request, batch, desktop, save, command === 'verify');
            } finally {
                desktop.close();
            }
        }
        summarize(batch);
    } finally {
        lock.close();
    }
}

async function main() {
    const string = { type: 'string' };
    const { positionals, values } = parseArgs({
        allowPositionals: true,
        options: { source: string, manifest: string, server: string, 'token-file': string, confirm: string, help: { type: 'boolean' } },
    });
    if (values.help) return console.log(usage);
    const [command] = positionals;
    if (positionals.length !== 1 || !['preflight', 'import', 'verify', 'rollback'].includes(command) || !values.manifest ||
        (command === 'preflight' ? !values.source : !values.server || values.source) || (command !== 'rollback' && values.confirm)) {
        throw new Error(usage);
    }
    await run(command, values);
}

main().catch(error => {
    console.error(error.code?.startsWith('ERR_PARSE_ARGS') ? usage : error.message);
    process.exitCode = 1;
});

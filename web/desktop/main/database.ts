import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { CanvasProjectRecord, DesktopAICallLog, DesktopAICallLogInput, DesktopAICallLogList, DesktopMedia } from "../shared/desktop-api";

const MAX_PROJECT_BYTES = 256 * 1024 * 1024;
const MAX_MEDIA_BYTES = 1024 * 1024 * 1024;
const STORAGE_KEY_PATTERN = /^[\w.-]{1,80}:[\w.-]{1,180}$/;

export class CanvasDatabase {
    private readonly database: Database.Database;
    private readonly mediaDirectory: string;
    private readonly pendingMediaDeletes = new Set<string>();

    constructor(private readonly dataDirectory: string) {
        this.database = new Database(path.join(dataDirectory, "canvas.sqlite"));
        this.mediaDirectory = path.join(dataDirectory, "media");
        this.database.pragma("journal_mode = WAL");
        this.database.pragma("synchronous = FULL");
        this.database.exec(`
            CREATE TABLE IF NOT EXISTS canvas_projects (
                id TEXT PRIMARY KEY NOT NULL,
                title TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                payload TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS canvas_media (
                storage_key TEXT PRIMARY KEY NOT NULL,
                file_name TEXT NOT NULL UNIQUE,
                mime_type TEXT NOT NULL,
                byte_size INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS desktop_settings (
                key TEXT PRIMARY KEY NOT NULL,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS desktop_ai_call_logs (
                id TEXT PRIMARY KEY NOT NULL,
                node_id TEXT NOT NULL,
                started_at TEXT NOT NULL,
                payload TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_desktop_ai_call_logs_node_started
                ON desktop_ai_call_logs (node_id, started_at DESC, id DESC);
            PRAGMA user_version = 2;
        `);
    }

    async initialize() {
        await mkdir(this.mediaDirectory, { recursive: true });
    }

    listProjects(): CanvasProjectRecord[] {
        const rows = this.database
            .prepare("SELECT payload FROM canvas_projects ORDER BY updated_at DESC")
            .all() as Array<{ payload: string }>;
        return rows.map((row) => JSON.parse(row.payload) as CanvasProjectRecord);
    }

    saveProjects(projects: CanvasProjectRecord[], deletedIds: string[]) {
        const existing = this.database.prepare("SELECT payload FROM canvas_projects WHERE id = ?");
        const upsert = this.database.prepare(`
            INSERT INTO canvas_projects (id, title, updated_at, payload)
            VALUES (@id, @title, @updatedAt, @payload)
            ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                updated_at = excluded.updated_at,
                payload = excluded.payload
        `);
        const remove = this.database.prepare("DELETE FROM canvas_projects WHERE id = ?");
        const transaction = this.database.transaction(() => {
            for (const project of projects) {
                const id = this.validateProjectId(project?.id);
                const updatedAt = typeof project.updatedAt === "string" ? project.updatedAt : new Date().toISOString();
                const payload = JSON.stringify(project);
                if ((existing.get(id) as { payload: string } | undefined)?.payload === payload) continue;
                if (Buffer.byteLength(payload, "utf8") > MAX_PROJECT_BYTES) {
                    throw new Error("画布项目数据过大，未写入数据库");
                }
                upsert.run({
                    id,
                    title: typeof project.title === "string" ? project.title.slice(0, 500) : "未命名画布",
                    updatedAt,
                    payload,
                });
            }
            for (const id of deletedIds) remove.run(this.validateProjectId(id));
        });
        transaction();
        void this.cleanupPendingMedia();
    }

    deleteAllProjects() {
        this.database.prepare("DELETE FROM canvas_projects").run();
    }

    async readMedia(storageKey: string): Promise<DesktopMedia | null> {
        const key = this.validateStorageKey(storageKey);
        const row = this.database
            .prepare("SELECT file_name, mime_type FROM canvas_media WHERE storage_key = ?")
            .get(key) as { file_name: string; mime_type: string } | undefined;
        if (!row) return null;
        const fileName = path.basename(row.file_name);
        const data = await readFile(path.join(this.mediaDirectory, fileName));
        return { data: new Uint8Array(data), mimeType: row.mime_type };
    }

    async writeMedia(storageKey: string, input: Uint8Array, mimeType: string) {
        const key = this.validateStorageKey(storageKey);
        const bytes = Buffer.from(input);
        if (bytes.byteLength > MAX_MEDIA_BYTES) throw new Error("媒体文件超过 1 GiB 限制");
        const type = this.validateMimeType(mimeType);
        const fileName = `${randomUUID()}.blob`;
        const tempName = `${fileName}.tmp`;
        const tempPath = path.join(this.mediaDirectory, tempName);
        const finalPath = path.join(this.mediaDirectory, fileName);
        await writeFile(tempPath, bytes, { flag: "wx" });
        try {
            await rename(tempPath, finalPath);
            const previous = this.database
                .prepare("SELECT file_name FROM canvas_media WHERE storage_key = ?")
                .get(key) as { file_name: string } | undefined;
            this.database.prepare(`
                INSERT INTO canvas_media (storage_key, file_name, mime_type, byte_size)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(storage_key) DO UPDATE SET
                    file_name = excluded.file_name,
                    mime_type = excluded.mime_type,
                    byte_size = excluded.byte_size
            `).run(key, fileName, type, bytes.byteLength);
            if (previous) await rm(path.join(this.mediaDirectory, path.basename(previous.file_name)), { force: true });
        } catch (error) {
            await rm(tempPath, { force: true });
            await rm(finalPath, { force: true });
            throw error;
        }
    }

    async removeMedia(storageKeys: string[]) {
        const keys = [...new Set(storageKeys.map((key) => this.validateStorageKey(key)))];
        const referenced = this.getReferencedStorageKeys();
        keys.filter((key) => referenced.has(key)).forEach((key) => this.pendingMediaDeletes.add(key));
        const removable = keys.filter((key) => !referenced.has(key));
        const select = this.database.prepare("SELECT file_name FROM canvas_media WHERE storage_key = ?");
        const remove = this.database.prepare("DELETE FROM canvas_media WHERE storage_key = ?");
        const removedFiles = this.database.transaction(() => removable.flatMap((key) => {
            const row = select.get(key) as { file_name: string } | undefined;
            if (!row) return [];
            remove.run(key);
            return [path.basename(row.file_name)];
        }))();
        await Promise.all(removedFiles.map((fileName) => rm(path.join(this.mediaDirectory, fileName), { force: true })));
    }

    private async cleanupPendingMedia() {
        if (!this.pendingMediaDeletes.size) return;
        const referenced = this.getReferencedStorageKeys();
        const removable = [...this.pendingMediaDeletes].filter((key) => !referenced.has(key));
        if (!removable.length) return;
        removable.forEach((key) => this.pendingMediaDeletes.delete(key));
        await this.removeMedia(removable).catch(() => removable.forEach((key) => this.pendingMediaDeletes.add(key)));
    }

    async listMediaKeys() {
        return (this.database.prepare("SELECT storage_key FROM canvas_media").all() as Array<{ storage_key: string }>)
            .map((row) => row.storage_key);
    }

    async cleanupUnusedMedia() {
        const referenced = this.getReferencedStorageKeys();
        const stored = await this.listMediaKeys();
        await this.removeMedia(stored.filter((key) => !referenced.has(key)));
    }

    getSetting(key: string) {
        const row = this.database.prepare("SELECT value FROM desktop_settings WHERE key = ?").get(key) as { value: string } | undefined;
        return row?.value ?? null;
    }

    setSetting(key: string, value: string) {
        this.database.prepare(`
            INSERT INTO desktop_settings (key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(key, value);
    }

    saveAICallLog(input: DesktopAICallLogInput) {
        const log: DesktopAICallLog = {
            ...input,
            id: randomUUID(),
            userId: "",
            userDisplayName: "",
            failed: Boolean(input.failedAt || input.error || !input.status || input.status >= 400),
            credits: 0,
            createdAt: new Date().toISOString(),
        };
        this.database.prepare(`
            INSERT INTO desktop_ai_call_logs (id, node_id, started_at, payload)
            VALUES (?, ?, ?, ?)
        `).run(log.id, log.nodeId, log.startedAt, JSON.stringify(log));
    }

    listNodeAICallLogs(nodeId: string, page: number, pageSize: number): DesktopAICallLogList {
        const normalizedPage = Number.isInteger(page) ? Math.max(1, page) : 1;
        const normalizedPageSize = Number.isInteger(pageSize) ? Math.max(1, Math.min(100, pageSize)) : 20;
        const total = (this.database.prepare("SELECT COUNT(*) AS total FROM desktop_ai_call_logs WHERE node_id = ?")
            .get(nodeId) as { total: number }).total;
        const rows = this.database.prepare(`
            SELECT payload FROM desktop_ai_call_logs
            WHERE node_id = ?
            ORDER BY started_at DESC, id DESC
            LIMIT ? OFFSET ?
        `).all(nodeId, normalizedPageSize, (normalizedPage - 1) * normalizedPageSize) as Array<{ payload: string }>;
        return { items: rows.map(({ payload }) => JSON.parse(payload) as DesktopAICallLog), total };
    }

    close() {
        this.database.close();
    }

    private getReferencedStorageKeys() {
        const referenced = new Set<string>();
        const rows = this.database.prepare("SELECT payload FROM canvas_projects").all() as Array<{ payload: string }>;
        const visit = (value: unknown) => {
            if (!value || typeof value !== "object") return;
            if ("storageKey" in value && typeof value.storageKey === "string" && STORAGE_KEY_PATTERN.test(value.storageKey)) {
                referenced.add(value.storageKey);
            }
            Object.values(value).forEach((child) => {
                if (Array.isArray(child)) child.forEach(visit);
                else visit(child);
            });
        };
        rows.forEach(({ payload }) => visit(JSON.parse(payload)));
        return referenced;
    }

    private validateProjectId(value: unknown) {
        if (typeof value !== "string" || !/^[\w.-]{1,128}$/.test(value)) throw new Error("无效的画布项目 ID");
        return value;
    }

    private validateStorageKey(value: unknown) {
        if (typeof value !== "string" || !STORAGE_KEY_PATTERN.test(value)) throw new Error("无效的媒体存储键");
        return value;
    }

    private validateMimeType(value: unknown) {
        if (typeof value !== "string" || value.length > 128 || !/^[\w.+-]+\/[\w.+-]+$/.test(value)) return "application/octet-stream";
        return value;
    }
}

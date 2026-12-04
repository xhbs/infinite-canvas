import { app, dialog, ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type {
    CanvasProjectRecord,
    DesktopApiRequest,
    DesktopAICallLogInput,
    DesktopExternalRequest,
    DesktopNetworkRequest,
    DesktopUpyunReferenceDeleteRequest,
    DesktopUpyunReferenceUploadRequest,
} from "../shared/desktop-api";
import { CredentialVault } from "./credential-vault";
import type { CanvasDatabase } from "./database";
import { DesktopNetwork } from "./network";
import type { DesktopMcpServer } from "./mcp";
import type { DesktopMcpResult } from "../shared/desktop-api";

const MAX_LOG_BODY_BYTES = 256 * 1024;

function validateAICallLog(value: unknown): DesktopAICallLogInput {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("桌面 AI 日志格式无效");
    const input = value as Record<string, unknown>;
    const text = (key: string, maxLength: number, optional = false) => {
        const field = input[key];
        if (optional && field === undefined) return undefined;
        if (typeof field !== "string" || field.length > maxLength) throw new Error(`桌面 AI 日志字段无效：${key}`);
        return field;
    };
    const number = (key: string, max: number) => {
        const field = input[key];
        if (typeof field !== "number" || !Number.isInteger(field) || field < 0 || field > max) throw new Error(`桌面 AI 日志字段无效：${key}`);
        return field;
    };
    const requestBody = text("requestBody", MAX_LOG_BODY_BYTES)!;
    const responseBody = text("responseBody", MAX_LOG_BODY_BYTES)!;
    const nodeId = text("nodeId", 180)!;
    if (!nodeId.trim() || Buffer.byteLength(requestBody, "utf8") > MAX_LOG_BODY_BYTES || Buffer.byteLength(responseBody, "utf8") > MAX_LOG_BODY_BYTES) {
        throw new Error("桌面 AI 日志内容超出限制");
    }
    const startedAt = text("startedAt", 64)!;
    if (!Number.isFinite(Date.parse(startedAt))) throw new Error("桌面 AI 日志时间无效");
    return {
        nodeId,
        taskId: text("taskId", 180, true),
        stage: text("stage", 32, true),
        endpoint: text("endpoint", 4096)!,
        method: text("method", 16)!,
        model: text("model", 256)!,
        channelId: text("channelId", 180)!,
        channelName: text("channelName", 256)!,
        status: number("status", 599),
        durationMs: number("durationMs", 86_400_000),
        startedAt,
        completedAt: text("completedAt", 64)!,
        failedAt: text("failedAt", 64)!,
        requestBody,
        responseBody,
        error: text("error", 4096)!,
    };
}

export function registerIpcHandlers(
    window: BrowserWindow,
    database: CanvasDatabase,
    credentials: CredentialVault,
    network: DesktopNetwork,
    mcp: DesktopMcpServer,
    onFlushAck: (saved: boolean) => void,
) {
    const assertTrustedSender = (event: IpcMainInvokeEvent | IpcMainEvent) => {
        if (event.sender.id !== window.webContents.id) throw new Error("未授权的桌面调用来源");
        const senderUrl = event.senderFrame?.url?.split("#", 1)[0];
        const currentUrl = window.webContents.getURL().split("#", 1)[0];
        if (!senderUrl || senderUrl !== currentUrl) throw new Error("桌面调用必须来自主窗口");
    };

    const handle = <T extends unknown[]>(channel: string, listener: (event: IpcMainInvokeEvent, ...args: T) => unknown) => {
        ipcMain.handle(channel, (event, ...args) => {
            assertTrustedSender(event);
            return listener(event, ...args as T);
        });
    };

    handle("desktop:app:version", () => app.getVersion());
    handle("desktop:mcp:info", () => mcp.info);
    ipcMain.on("desktop:mcp:ready", (event, ready: boolean) => {
        assertTrustedSender(event);
        mcp.setReady(ready === true);
    });
    ipcMain.on("desktop:mcp:response", (event, id: string, result: DesktopMcpResult) => {
        assertTrustedSender(event);
        if (typeof id !== "string" || !result || typeof result.ok !== "boolean") return;
        mcp.respond(id, result);
    });
    handle("desktop:projects:list", () => database.listProjects());
    handle("desktop:projects:save", (_event, projects: CanvasProjectRecord[], deletedIds: string[]) => {
        if (!Array.isArray(projects) || projects.length > 10_000) throw new Error("画布项目列表无效");
        if (!Array.isArray(deletedIds) || deletedIds.length > 10_000) throw new Error("待删除项目列表无效");
        database.saveProjects(projects, deletedIds);
    });
    handle("desktop:projects:delete-all", () => database.deleteAllProjects());
    handle("desktop:media:read", (_event, storageKey: string) => database.readMedia(storageKey));
    handle("desktop:media:write", (_event, storageKey: string, data: Uint8Array, mimeType: string) => {
        if (!(data instanceof Uint8Array)) throw new Error("媒体数据格式无效");
        return database.writeMedia(storageKey, data, mimeType);
    });
    handle("desktop:media:remove", (_event, storageKeys: string[]) => {
        if (!Array.isArray(storageKeys) || storageKeys.length > 100_000) throw new Error("媒体删除列表无效");
        return database.removeMedia(storageKeys);
    });
    handle("desktop:media:keys", () => database.listMediaKeys());
    handle("desktop:media:cleanup", () => database.cleanupUnusedMedia());
    handle("desktop:files:save", async (_event, suggestedName: string, data: Uint8Array) => {
        if (typeof suggestedName !== "string" || suggestedName.length > 180 || /[\\/:*?"<>|]/.test(suggestedName)) {
            throw new Error("导出文件名无效");
        }
        if (!(data instanceof Uint8Array) || data.byteLength > 2 * 1024 * 1024 * 1024) throw new Error("导出文件大小无效");
        const { canceled, filePath } = await dialog.showSaveDialog(window, {
            title: "导出画布备份",
            defaultPath: suggestedName,
            filters: [{ name: "无限画布备份", extensions: ["zip"] }],
        });
        if (canceled || !filePath) return { canceled: true };
        const tempPath = `${filePath}.${randomUUID()}.tmp`;
        try {
            await writeFile(tempPath, Buffer.from(data), { flag: "wx" });
            await rename(tempPath, filePath);
            return { canceled: false, filePath };
        } catch (error) {
            await rm(tempPath, { force: true });
            throw error;
        }
    });
    handle("desktop:credentials:has", (_event, id: string) => credentials.has(id));
    handle("desktop:credentials:list", () => credentials.list());
    handle("desktop:credentials:set", (_event, id: string, secret: string, origins: string[]) => credentials.set(id, secret, origins));
    handle("desktop:credentials:bind-origin", (_event, id: string, origin: string) => credentials.bindOrigin(id, origin));
    handle("desktop:credentials:remove", (_event, id: string) => credentials.remove(id));
    handle("desktop:network:api", (_event, request: DesktopApiRequest) => network.requestApi(request));
    handle("desktop:network:provider", (_event, request: DesktopNetworkRequest) => network.requestProvider(request));
    handle("desktop:network:external", (_event, request: DesktopExternalRequest) => network.requestExternal(request));
    handle("desktop:upyun:upload", (_event, request: DesktopUpyunReferenceUploadRequest) => network.uploadUpyunReference(request));
    handle("desktop:upyun:delete", (_event, request: DesktopUpyunReferenceDeleteRequest) => network.deleteUpyunReference(request));
    handle("desktop:logs:add", (_event, input: unknown) => database.saveAICallLog(validateAICallLog(input)));
    handle("desktop:logs:list", (_event, nodeId: unknown, page: unknown, pageSize: unknown) => {
        if (typeof nodeId !== "string" || !nodeId.trim() || nodeId.length > 180) throw new Error("桌面节点 ID 无效");
        if (typeof page !== "number" || !Number.isInteger(page) || page < 1) throw new Error("桌面日志页码无效");
        if (typeof pageSize !== "number" || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new Error("桌面日志分页大小无效");
        return database.listNodeAICallLogs(nodeId, page, pageSize);
    });

    ipcMain.on("desktop:network:abort", (event, requestId: string) => {
        assertTrustedSender(event);
        network.abort(requestId);
    });
    ipcMain.on("desktop:lifecycle:flush-ack", (event, saved: boolean) => {
        assertTrustedSender(event);
        onFlushAck(saved === true);
    });
}

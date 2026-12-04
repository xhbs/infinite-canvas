import { app, dialog, ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type {
    CanvasProjectRecord,
    DesktopApiRequest,
    DesktopExternalRequest,
    DesktopNetworkRequest,
} from "../shared/desktop-api";
import { CredentialVault } from "./credential-vault";
import type { CanvasDatabase } from "./database";
import { DesktopNetwork } from "./network";
import type { DesktopMcpServer } from "./mcp";
import type { DesktopMcpResult } from "../shared/desktop-api";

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

    ipcMain.on("desktop:network:abort", (event, requestId: string) => {
        assertTrustedSender(event);
        network.abort(requestId);
    });
    ipcMain.on("desktop:lifecycle:flush-ack", (event, saved: boolean) => {
        assertTrustedSender(event);
        onFlushAck(saved === true);
    });
}

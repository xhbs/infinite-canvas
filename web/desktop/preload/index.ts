import { contextBridge, ipcRenderer } from "electron";

import type {
    CanvasProjectRecord,
    DesktopApiRequest,
    DesktopAICallLogInput,
    DesktopAICallLogList,
    DesktopExternalRequest,
    DesktopFileSaveResult,
    DesktopMedia,
    DesktopNetworkRequest,
    DesktopNetworkResponse,
    DesktopUpyunReferenceDeleteRequest,
    DesktopUpyunReferenceObject,
    DesktopUpyunReferenceUploadRequest,
    DesktopMcpInfo,
    DesktopMcpRequest,
    DesktopMcpResult,
} from "../shared/desktop-api";

const api = Object.freeze({
    mcp: Object.freeze({
        info: () => ipcRenderer.invoke("desktop:mcp:info") as Promise<DesktopMcpInfo>,
        ready: (ready: boolean) => ipcRenderer.send("desktop:mcp:ready", ready),
        respond: (id: string, result: DesktopMcpResult) => ipcRenderer.send("desktop:mcp:response", id, result),
        onRequest: (callback: (request: DesktopMcpRequest) => void) => {
            const listener = (_event: Electron.IpcRendererEvent, request: DesktopMcpRequest) => callback(request);
            ipcRenderer.on("desktop:mcp:request", listener);
            return () => ipcRenderer.removeListener("desktop:mcp:request", listener);
        },
    }),
    app: Object.freeze({
        getVersion: () => ipcRenderer.invoke("desktop:app:version") as Promise<string>,
    }),
    projects: Object.freeze({
        list: () => ipcRenderer.invoke("desktop:projects:list") as Promise<CanvasProjectRecord[]>,
        save: (projects: CanvasProjectRecord[], deletedIds: string[]) =>
            ipcRenderer.invoke("desktop:projects:save", projects, deletedIds) as Promise<void>,
        deleteAll: () => ipcRenderer.invoke("desktop:projects:delete-all") as Promise<void>,
    }),
    media: Object.freeze({
        read: (storageKey: string) => ipcRenderer.invoke("desktop:media:read", storageKey) as Promise<DesktopMedia | null>,
        write: (storageKey: string, data: Uint8Array, mimeType: string) =>
            ipcRenderer.invoke("desktop:media:write", storageKey, data, mimeType) as Promise<void>,
        remove: (storageKeys: string[]) => ipcRenderer.invoke("desktop:media:remove", storageKeys) as Promise<void>,
        keys: () => ipcRenderer.invoke("desktop:media:keys") as Promise<string[]>,
        cleanup: () => ipcRenderer.invoke("desktop:media:cleanup") as Promise<void>,
    }),
    files: Object.freeze({
        save: (suggestedName: string, data: Uint8Array) =>
            ipcRenderer.invoke("desktop:files:save", suggestedName, data) as Promise<DesktopFileSaveResult>,
    }),
    credentials: Object.freeze({
        has: (id: string) => ipcRenderer.invoke("desktop:credentials:has", id) as Promise<boolean>,
        list: () => ipcRenderer.invoke("desktop:credentials:list") as Promise<string[]>,
        set: (id: string, secret: string, origins: string[]) =>
            ipcRenderer.invoke("desktop:credentials:set", id, secret, origins) as Promise<void>,
        bindOrigin: (id: string, origin: string) =>
            ipcRenderer.invoke("desktop:credentials:bind-origin", id, origin) as Promise<void>,
        remove: (id: string) => ipcRenderer.invoke("desktop:credentials:remove", id) as Promise<void>,
    }),
    network: Object.freeze({
        requestApi: (request: DesktopApiRequest) =>
            ipcRenderer.invoke("desktop:network:api", request) as Promise<DesktopNetworkResponse>,
        requestProvider: (request: DesktopNetworkRequest) =>
            ipcRenderer.invoke("desktop:network:provider", request) as Promise<DesktopNetworkResponse>,
        requestExternal: (request: DesktopExternalRequest) =>
            ipcRenderer.invoke("desktop:network:external", request) as Promise<DesktopNetworkResponse>,
        abort: (requestId: string) => ipcRenderer.send("desktop:network:abort", requestId),
    }),
    upyun: Object.freeze({
        upload: (request: DesktopUpyunReferenceUploadRequest) =>
            ipcRenderer.invoke("desktop:upyun:upload", request) as Promise<DesktopUpyunReferenceObject>,
        delete: (request: DesktopUpyunReferenceDeleteRequest) =>
            ipcRenderer.invoke("desktop:upyun:delete", request) as Promise<void>,
    }),
    logs: Object.freeze({
        add: (log: DesktopAICallLogInput) => ipcRenderer.invoke("desktop:logs:add", log) as Promise<void>,
        list: (nodeId: string, page: number, pageSize: number) =>
            ipcRenderer.invoke("desktop:logs:list", nodeId, page, pageSize) as Promise<DesktopAICallLogList>,
    }),
    lifecycle: Object.freeze({
        onFlushRequested: (callback: () => void) => {
            const listener = () => callback();
            ipcRenderer.on("desktop:lifecycle:flush", listener);
            return () => ipcRenderer.removeListener("desktop:lifecycle:flush", listener);
        },
        acknowledgeFlush: (saved: boolean) => ipcRenderer.send("desktop:lifecycle:flush-ack", saved),
    }),
});

contextBridge.exposeInMainWorld("infiniteCanvas", api);

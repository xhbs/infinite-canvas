import type { CanvasProjectRecord, DesktopAICallLogInput, DesktopAICallLogList, DesktopApiRequest, DesktopExternalRequest, DesktopFileSaveResult, DesktopMedia, DesktopNetworkRequest, DesktopNetworkResponse, DesktopUpyunReferenceDeleteRequest, DesktopUpyunReferenceObject, DesktopUpyunReferenceUploadRequest } from "../shared/desktop-api";
import type { DesktopMcpInfo, DesktopMcpRequest, DesktopMcpResult } from "../shared/desktop-api";

declare global {
    interface Window {
        infiniteCanvas: {
            mcp: {
                info: () => Promise<DesktopMcpInfo>;
                ready: (ready: boolean) => void;
                respond: (id: string, result: DesktopMcpResult) => void;
                onRequest: (callback: (request: DesktopMcpRequest) => void) => () => void;
            };
            app: { getVersion: () => Promise<string> };
            projects: {
                list: () => Promise<CanvasProjectRecord[]>;
                save: (projects: CanvasProjectRecord[], deletedIds: string[]) => Promise<void>;
                deleteAll: () => Promise<void>;
            };
            media: {
                read: (storageKey: string) => Promise<DesktopMedia | null>;
                write: (storageKey: string, data: Uint8Array, mimeType: string) => Promise<void>;
                remove: (storageKeys: string[]) => Promise<void>;
                keys: () => Promise<string[]>;
                cleanup: () => Promise<void>;
            };
            files: {
                save: (suggestedName: string, data: Uint8Array) => Promise<DesktopFileSaveResult>;
            };
            credentials: {
                has: (id: string) => Promise<boolean>;
                list: () => Promise<string[]>;
                set: (id: string, secret: string, origins: string[]) => Promise<void>;
                bindOrigin: (id: string, origin: string) => Promise<void>;
                remove: (id: string) => Promise<void>;
            };
            network: {
                requestApi: (request: DesktopApiRequest) => Promise<DesktopNetworkResponse>;
                requestProvider: (request: DesktopNetworkRequest) => Promise<DesktopNetworkResponse>;
                requestExternal: (request: DesktopExternalRequest) => Promise<DesktopNetworkResponse>;
                abort: (requestId: string) => void;
            };
            upyun: {
                upload: (request: DesktopUpyunReferenceUploadRequest) => Promise<DesktopUpyunReferenceObject>;
                delete: (request: DesktopUpyunReferenceDeleteRequest) => Promise<void>;
            };
            logs: {
                add: (log: DesktopAICallLogInput) => Promise<void>;
                list: (nodeId: string, page: number, pageSize: number) => Promise<DesktopAICallLogList>;
            };
            lifecycle: {
                onFlushRequested: (callback: () => void) => () => void;
                acknowledgeFlush: (saved: boolean) => void;
            };
        };
    }
}

export {};

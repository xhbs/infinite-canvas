export type CanvasProjectRecord = {
    id: string;
    title?: string;
    updatedAt?: string;
    [key: string]: unknown;
};

export type DesktopNetworkRequest = {
    requestId: string;
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: Uint8Array;
};

export type DesktopNetworkResponse = {
    status: number;
    statusText: string;
    headers: Record<string, string>;
    body: Uint8Array;
};

export type DesktopApiRequest = Omit<DesktopNetworkRequest, "url"> & {
    path: string;
};

export type DesktopExternalRequest = Omit<DesktopNetworkRequest, "requestId"> & {
    requestId: string;
};

export type DesktopMedia = {
    data: Uint8Array;
    mimeType: string;
};

export type DesktopFileSaveResult = {
    canceled: boolean;
    filePath?: string;
};

export type DesktopMcpInfo = { url: string | null; error: string | null };
export type DesktopMcpRequest = { id: string; name: string; args: Record<string, unknown>; deadline: number };
export type DesktopMcpResult = { ok: boolean; code?: string; message?: string; [key: string]: unknown };

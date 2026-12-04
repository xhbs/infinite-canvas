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

export type DesktopAICallLogInput = {
    nodeId: string;
    taskId?: string;
    stage?: string;
    endpoint: string;
    method: string;
    model: string;
    channelId: string;
    channelName: string;
    status: number;
    durationMs: number;
    startedAt: string;
    completedAt: string;
    failedAt: string;
    requestBody: string;
    responseBody: string;
    error: string;
};

export type DesktopAICallLog = DesktopAICallLogInput & {
    id: string;
    userId: string;
    userDisplayName: string;
    failed: boolean;
    credits: number;
    createdAt: string;
};

export type DesktopAICallLogList = {
    items: Array<DesktopAICallLog & { nodeId?: string; taskId?: string; stage?: string }>;
    total: number;
};

export type DesktopExternalRequest = Omit<DesktopNetworkRequest, "requestId"> & {
    requestId: string;
};

export const DESKTOP_UPYUN_CREDENTIAL_ID = "upyun-reference";
export const DESKTOP_UPYUN_API_ORIGIN = "https://v0.api.upyun.com";

export type DesktopUpyunReferenceUploadRequest = {
    requestId: string;
    operator: string;
    bucket: string;
    publicBaseUrl: string;
    objectKey: string;
    mimeType: string;
    data: Uint8Array;
};

export type DesktopUpyunReferenceDeleteRequest = {
    requestId: string;
    operator: string;
    bucket: string;
    objectKey: string;
};

export type DesktopUpyunReferenceObject = { url: string; objectKey: string };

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

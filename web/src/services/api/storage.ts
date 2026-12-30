import { apiDelete, apiGet, apiPost } from "@/services/api/request";
import type { UserWebDAVStorageProvider } from "@/services/image-storage";

export type RegisteredStorageObject = {
    url: string;
    storageKey: string;
    bytes: number;
    mimeType: string;
};

export type StorageObjectInfo = {
    id: string;
    objectKey: string;
    publicUrl: string;
    mimeType: string;
    bytes: number;
    direct: boolean;
};

export function getStorageObjectInfo(id: string) {
    return apiGet<StorageObjectInfo>(`/api/files/${encodeURIComponent(id)}`);
}

export async function localStorageFileExists(storageKey: string) {
    const response = await fetch(`/api/files/${encodeURIComponent(storageKey.slice("server:".length))}`, { credentials: "same-origin" });
    if (response.status === 404) return false;
    const payload = await response.json() as { code: number; msg: string; data: StorageObjectInfo };
    if (!response.ok || payload.code !== 0 || !payload.data) throw new Error(payload.msg || "无法确认已上传素材，请稍后重试");
    return true;
}

export async function uploadLocalStorageFile(token: string, blob: Blob) {
    const body = new FormData();
    body.append("file", blob, "media");
    const response = await fetch("/api/v1/files", { method: "POST", credentials: "same-origin", headers: token ? { Authorization: `Bearer ${token}` } : {}, body });
    const payload = await response.json() as { code: number; msg: string; data: RegisteredStorageObject };
    if (!response.ok || payload.code !== 0 || !payload.data) throw new Error(payload.msg || "本机素材保存失败");
    return payload.data;
}

export function registerDirectStorageObject(
    token: string,
    payload: { provider: UserWebDAVStorageProvider; objectKey: string; mimeType: string; bytes: number },
) {
    return apiPost<RegisteredStorageObject>("/api/v1/files/direct", payload, token);
}

export function deleteDirectStorageObjectRecord(token: string, id: string) {
    return apiDelete<boolean>(`/api/v1/files/${encodeURIComponent(id)}/record`, token);
}

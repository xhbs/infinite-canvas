import { nanoid } from "nanoid";
import { useUserStore } from "@/stores/use-user-store";
import { isDesktopApp } from "@/services/desktop-media-storage";
import { DESKTOP_UPYUN_API_ORIGIN, DESKTOP_UPYUN_CREDENTIAL_ID } from "../../desktop/shared/desktop-api";

export type UpyunReferenceStorage = {
    enabled: boolean;
    operator: string;
    password: string;
    passwordConfigured?: boolean;
    bucket: string;
    publicBaseUrl: string;
};
export type UpyunReferenceObject = { url: string; objectKey: string };

type ApiEnvelope<T> = { code: number; data?: T; msg?: string };
const STORAGE_KEY = "infinite-canvas:upyun-reference-storage";

export function defaultUpyunReferenceStorage(): UpyunReferenceStorage {
    return { enabled: false, operator: "", password: "", passwordConfigured: false, bucket: "", publicBaseUrl: "" };
}

export function loadUpyunReferenceStorage(): UpyunReferenceStorage {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null") as Partial<UpyunReferenceStorage> | null;
        return {
            enabled: saved?.enabled === true,
            operator: saved?.operator || "",
            password: isDesktopApp() ? "" : saved?.password || "",
            passwordConfigured: isDesktopApp() ? saved?.passwordConfigured === true : Boolean(saved?.password),
            bucket: saved?.bucket || "",
            publicBaseUrl: saved?.publicBaseUrl || "",
        };
    } catch {
        return defaultUpyunReferenceStorage();
    }
}

export async function saveUpyunReferenceStorage(config: UpyunReferenceStorage) {
    if (config.enabled && !isUpyunReferenceStorageReady(config)) throw new Error("请填写完整的又拍云操作员、密码、服务名和公开 HTTPS 地址");
    if (!isDesktopApp()) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
        return;
    }
    const hasStoredPassword = config.passwordConfigured && await window.infiniteCanvas.credentials.has(DESKTOP_UPYUN_CREDENTIAL_ID);
    const passwordConfigured = Boolean(config.password.trim() || hasStoredPassword);
    if (config.password.trim()) {
        await window.infiniteCanvas.credentials.set(DESKTOP_UPYUN_CREDENTIAL_ID, config.password, [DESKTOP_UPYUN_API_ORIGIN]);
    } else if (config.enabled && config.passwordConfigured && !hasStoredPassword) {
        throw new Error("又拍云密码未保存，请重新填写");
    } else if (!passwordConfigured) {
        await window.infiniteCanvas.credentials.remove(DESKTOP_UPYUN_CREDENTIAL_ID);
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...config, password: "", passwordConfigured }));
}

export function isUpyunReferenceStorageReady(config: UpyunReferenceStorage) {
    try {
        const url = new URL(config.publicBaseUrl.trim());
        const hasPassword = Boolean(config.password.trim() || (isDesktopApp() && config.passwordConfigured));
        return Boolean(config.enabled && config.operator.trim() && hasPassword && /^[a-zA-Z0-9_-]{1,64}$/.test(config.bucket.trim()))
            && url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
    } catch {
        return false;
    }
}

export async function uploadUpyunReferenceFile(blob: Blob, fileName: string, signal?: AbortSignal): Promise<UpyunReferenceObject> {
    const config = loadUpyunReferenceStorage();
    if (!isUpyunReferenceStorageReady(config)) throw new Error("请先在配置中填写并启用又拍云参考素材存储");
    const maxMB = blob.type.startsWith("video/") ? 200 : 50;
    if (blob.size <= 0 || blob.size > maxMB * 1024 * 1024) throw new Error(`参考素材必须大于 0 且不超过 ${maxMB} MB`);
    if (isDesktopApp()) {
        const extension = (fileName.match(/\.([a-zA-Z0-9]{1,8})$/)?.[1] || (blob.type.startsWith("video/") ? "mp4" : "png")).toLowerCase();
        const date = new Date();
        const objectKey = `canvas-reference/desktop/${date.getUTCFullYear()}/${String(date.getUTCMonth() + 1).padStart(2, "0")}/${nanoid()}.${extension}`;
        const requestId = crypto.randomUUID();
        signal?.throwIfAborted();
        const abort = () => window.infiniteCanvas.network.abort(requestId);
        signal?.addEventListener("abort", abort, { once: true });
        try {
            const data = new Uint8Array(await blob.arrayBuffer());
            signal?.throwIfAborted();
            return await window.infiniteCanvas.upyun.upload({
                requestId,
                operator: config.operator,
                bucket: config.bucket,
                publicBaseUrl: config.publicBaseUrl,
                objectKey,
                mimeType: blob.type || "application/octet-stream",
                data,
            });
        } finally {
            signal?.removeEventListener("abort", abort);
        }
    }
    const { token, user } = useUserStore.getState();
    if (!token || !user?.id) throw new Error("使用又拍云上传前请先登录画布");

    const extension = (fileName.match(/\.([a-zA-Z0-9]{1,8})$/)?.[1] || (blob.type.startsWith("video/") ? "mp4" : "png")).toLowerCase();
    const date = new Date();
    const objectKey = `canvas-reference/${user.id}/${date.getUTCFullYear()}/${String(date.getUTCMonth() + 1).padStart(2, "0")}/${nanoid()}.${extension}`;
    const form = new FormData();
    form.append("operator", config.operator.trim());
    form.append("password", config.password);
    form.append("bucket", config.bucket.trim());
    form.append("publicBaseUrl", config.publicBaseUrl.trim());
    form.append("objectKey", objectKey);
    form.append("file", blob, fileName || `reference.${extension}`);

    let response: Response;
    try {
        response = await fetch("/api/v1/storage/upyun-reference-upload", {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
            body: form,
            signal,
        });
    } catch (error) {
        if (signal?.aborted) throw error;
        throw new Error("连接本机画布或又拍云失败，请确认画布服务运行且网络正常");
    }
    const payload = await response.json().catch(() => null) as ApiEnvelope<UpyunReferenceObject> | null;
    if (!response.ok || payload?.code !== 0 || !payload.data?.url || !payload.data.objectKey) {
        throw new Error(payload?.msg || `又拍云上传失败（HTTP ${response.status}）`);
    }
    return payload.data;
}

export async function deleteUpyunReferenceFile(objectKey: string) {
    const config = loadUpyunReferenceStorage();
    if (isDesktopApp()) {
        const requestId = crypto.randomUUID();
        await window.infiniteCanvas.upyun.delete({ requestId, operator: config.operator, bucket: config.bucket, objectKey });
        return;
    }
    const { token } = useUserStore.getState();
    if (!token || !config.operator.trim() || !config.password.trim() || !config.bucket.trim()) throw new Error("又拍云配置或登录状态不可用，暂时无法清理参考素材");
    const response = await fetch("/api/v1/storage/upyun-reference-upload", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ operator: config.operator.trim(), password: config.password, bucket: config.bucket.trim(), objectKey }),
    });
    const payload = await response.json().catch(() => null) as ApiEnvelope<boolean> | null;
    if (!response.ok || payload?.code !== 0) throw new Error(payload?.msg || `又拍云参考素材清理失败（HTTP ${response.status}）`);
}

import type { UpyunConfig } from "@/services/api/delivery";

const storageKey = "infinite-canvas:upyun-reference-storage";

export function readLegacyUpyun(): UpyunConfig | undefined {
    try {
        const value = JSON.parse(localStorage.getItem(storageKey) || "null");
        if (value && typeof value.password === "string" && value.password && typeof value.operator === "string" && typeof value.bucket === "string" && typeof value.publicBaseUrl === "string") {
            return { operator: value.operator, bucket: value.bucket, publicBaseUrl: value.publicBaseUrl, password: value.password, enabled: !!value.enabled };
        }
    } catch {
        return undefined;
    }
}

export function forgetLegacyUpyun(imported: UpyunConfig) {
    const saved = readLegacyUpyun();
    if (!saved || JSON.stringify(saved) !== JSON.stringify(imported)) return;
    try {
        localStorage.removeItem(storageKey);
    } catch {
        // 浏览器禁止修改本地存储时，账号配置仍已保存。
    }
}

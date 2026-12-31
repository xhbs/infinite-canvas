// 私有素材交给后端按当前账号读取。标注图和直连 WebDAV 由调用方传实际内容。
export function taskReferenceAddress(storageKey?: string, ...values: (string | undefined)[]) {
    let privatePath = "";
    for (const value of values) {
        if (!value || !/^(?:https?:\/\/|\/api\/files\/)/i.test(value)) continue;
        try {
            const url = new URL(value, window.location.origin);
            if (url.origin === window.location.origin && /^\/api\/files\/[^/]+(?:\/content)?\/?$/.test(url.pathname)) {
                if (!url.searchParams.has("direct")) privatePath = url.pathname;
            } else if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
                return url.href;
            }
        } catch {
            continue;
        }
    }
    if (storageKey?.startsWith("server:") && !storageKey.startsWith("server:webdav:")) {
        return "/api/files/" + encodeURIComponent(storageKey.slice("server:".length)) + "/content";
    }
    return privatePath;
}

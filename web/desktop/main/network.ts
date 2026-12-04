import type {
    DesktopApiRequest,
    DesktopExternalRequest,
    DesktopNetworkRequest,
    DesktopNetworkResponse,
} from "../shared/desktop-api";
import type { CanvasDatabase } from "./database";
import { CredentialVault } from "./credential-vault";

const CREDENTIAL_PREFIX = "desktop-credential:";
const MAX_REQUEST_BYTES = 1024 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 512 * 1024 * 1024;
const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
const REQUEST_ID_PATTERN = /^[\w-]{1,100}$/;
const SENSITIVE_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie"]);

export class DesktopNetwork {
    private readonly controllers = new Map<string, AbortController>();

    constructor(
        private readonly database: CanvasDatabase,
        private readonly credentials: CredentialVault,
    ) {}

    async requestApi(request: DesktopApiRequest): Promise<DesktopNetworkResponse> {
        if (!request.path.startsWith("/api/")) throw new Error("桌面 API 仅允许 /api/ 路径");
        const baseUrl = this.database.getSetting("apiBaseUrl");
        if (!baseUrl) throw new Error("这项功能需要网页服务，单机桌面版不可用");
        const base = this.validateApiBaseUrl(baseUrl);
        const url = new URL(request.path, base.origin);
        if (url.origin !== base.origin || !url.pathname.startsWith("/api/")) throw new Error("桌面 API 请求路径无效");
        const headers = { ...request.headers };
        await this.replaceCredentialMarkers(headers, url);
        return this.send({ ...request, url: url.href, headers }, false);
    }

    async requestProvider(request: DesktopNetworkRequest): Promise<DesktopNetworkResponse> {
        const url = new URL(request.url);
        if (url.username || url.password) throw new Error("服务地址不能包含用户名或密码");
        const headers = { ...request.headers };
        const hasCredential = Object.values(headers).some((value) => value.includes(CREDENTIAL_PREFIX)) ||
            [...url.searchParams.values()].some((value) => value.includes(CREDENTIAL_PREFIX));
        if (!hasCredential) {
            throw new Error("生成请求缺少桌面凭据标识");
        }
        await this.replaceCredentialMarkers(headers, url);
        return this.send({ ...request, url: url.href, headers }, false);
    }

    async requestExternal(request: DesktopExternalRequest): Promise<DesktopNetworkResponse> {
        const url = new URL(request.url);
        const method = request.method.toUpperCase();
        if (url.username || url.password || url.protocol !== "https:" && url.protocol !== "http:") {
            throw new Error("外部资源地址无效");
        }
        if (Object.keys(request.headers).some((header) => SENSITIVE_HEADERS.has(header.toLowerCase()))) {
            throw new Error("未授权的外部资源鉴权头");
        }
        const local = this.isLocalHost(url.hostname);
        if (!local && (url.protocol !== "https:" || !["GET", "HEAD"].includes(method))) {
            throw new Error("外部无凭据请求仅允许 HTTPS 读取");
        }
        return this.send({ ...request, url: url.href }, true);
    }

    abort(requestId: string) {
        if (!REQUEST_ID_PATTERN.test(requestId)) return;
        this.controllers.get(requestId)?.abort();
    }

    private async replaceCredentialMarkers(headers: Record<string, string>, url: URL) {
        const markers = new Set<string>();
        Object.values(headers).forEach((value) => {
            const marker = value.match(/desktop-credential:([\w:.-]{1,180})/);
            if (marker) markers.add(marker[1]);
        });
        for (const [key, value] of url.searchParams) {
            const marker = value.match(/desktop-credential:([\w:.-]{1,180})/);
            if (marker) markers.add(marker[1]);
        }
        if (markers.size > 1) throw new Error("单个请求不能混用多个凭据");
        const id = markers.values().next().value;
        if (!id) return;
        const secret = this.credentials.resolveForOrigin(id, url.origin);
        for (const [name, value] of Object.entries(headers)) {
            if (value.includes(`${CREDENTIAL_PREFIX}${id}`)) {
                headers[name] = value.replace(`${CREDENTIAL_PREFIX}${id}`, secret);
            }
        }
        for (const [key, value] of url.searchParams) {
            if (value.includes(`${CREDENTIAL_PREFIX}${id}`)) url.searchParams.set(key, value.replace(`${CREDENTIAL_PREFIX}${id}`, secret));
        }
    }

    private async send(request: DesktopNetworkRequest, allowRedirect: boolean): Promise<DesktopNetworkResponse> {
        const method = request.method.toUpperCase();
        if (!ALLOWED_METHODS.has(method)) throw new Error("桌面网络请求方法无效");
        if (request.body && request.body.byteLength > MAX_REQUEST_BYTES) throw new Error("请求文件超过 1 GiB 限制");
        if (!REQUEST_ID_PATTERN.test(request.requestId) || this.controllers.has(request.requestId)) {
            throw new Error("网络请求标识无效或重复");
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15 * 60 * 1000);
        this.controllers.set(request.requestId, controller);
        try {
            const response = await fetch(request.url, {
                method,
                headers: request.headers,
                body: method === "GET" || method === "HEAD" || !request.body ? undefined : Buffer.from(request.body),
                redirect: allowRedirect ? "follow" : "manual",
                signal: controller.signal,
            });
            const reader = response.body?.getReader();
            const chunks: Uint8Array[] = [];
            let total = 0;
            while (reader) {
                const { done, value } = await reader.read();
                if (done) break;
                total += value.byteLength;
                if (total > MAX_RESPONSE_BYTES) {
                    await reader.cancel();
                    throw new Error("服务响应超过 512 MiB 限制");
                }
                chunks.push(value);
            }
            const body = new Uint8Array(total);
            let offset = 0;
            for (const chunk of chunks) {
                body.set(chunk, offset);
                offset += chunk.byteLength;
            }
            const headers = Object.fromEntries(response.headers.entries());
            return { status: response.status, statusText: response.statusText, headers, body };
        } finally {
            clearTimeout(timer);
            this.controllers.delete(request.requestId);
        }
    }

    private validateApiBaseUrl(value: string) {
        const url = new URL(value);
        if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
            throw new Error("账号服务地址必须填写 origin，例如 https://api.example.com");
        }
        if (url.protocol !== "https:" && !(url.protocol === "http:" && this.isLocalHost(url.hostname))) {
            throw new Error("账号服务地址必须使用 HTTPS 或本机 HTTP");
        }
        return url;
    }

    private isLocalHost(hostname: string) {
        const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
        if (host === "localhost" || host === "::1" || host.endsWith(".local")) return true;
        const parts = host.split(".").map(Number);
        if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
        return parts[0] === 10 || parts[0] === 127 ||
            parts[0] === 192 && parts[1] === 168 ||
            parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31 ||
            parts[0] === 169 && parts[1] === 254;
    }
}

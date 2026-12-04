import type { DesktopApiRequest, DesktopNetworkRequest, DesktopNetworkResponse } from "../../desktop/shared/desktop-api";
import { isDesktopApp } from "@/services/desktop-media-storage";

const CREDENTIAL_MARKER = "desktop-credential:";
let nativeFetch: typeof window.fetch | null = null;

function headersToRecord(headers: Headers) {
    return Object.fromEntries(headers.entries());
}

function isSensitiveRequest(headers: Headers, url: URL) {
    if ([...headers.values()].some((value) => value.includes(CREDENTIAL_MARKER))) return true;
    return [...url.searchParams.values()].some((value) => value.includes(CREDENTIAL_MARKER));
}

export async function requestDesktopApi(request: Omit<DesktopApiRequest, "requestId">) {
    if (!isDesktopApp()) throw new Error("桌面 API 仅可在桌面应用中调用");
    return window.infiniteCanvas.network.requestApi({ ...request, requestId: crypto.randomUUID() });
}

export async function fetchDesktop(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (!isDesktopApp()) return fetch(input, init);
    const requestUrl = input instanceof Request ? input.url : input instanceof URL ? input.href : new URL(input, window.location.href).href;
    const request = input instanceof Request
        ? new Request(input, init)
        : new Request(requestUrl, init);
    const url = new URL(request.url);
    if (url.protocol === "blob:" || url.protocol === "data:") {
        if (!nativeFetch) throw new Error("桌面请求通道尚未初始化");
        return nativeFetch(input, init);
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new Error("桌面请求协议不受支持");
    }
    const requestId = crypto.randomUUID();
    const headers = headersToRecord(request.headers);
    const method = request.method.toUpperCase();
    const body = method === "GET" || method === "HEAD" ? undefined : new Uint8Array(await request.arrayBuffer());
    const signal = init?.signal || (input instanceof Request ? input.signal : undefined);
    const abort = () => window.infiniteCanvas.network.abort(requestId);
    if (signal?.aborted) throw new DOMException("The operation was aborted", "AbortError");
    signal?.addEventListener("abort", abort, { once: true });

    let response: DesktopNetworkResponse;
    try {
        if (url.pathname.startsWith("/api/")) {
            const apiRequest: Omit<DesktopApiRequest, "requestId"> = {
                path: `${url.pathname}${url.search}`,
                method,
                headers,
                body,
            };
            response = await window.infiniteCanvas.network.requestApi({ ...apiRequest, requestId });
        } else {
            const networkRequest: DesktopNetworkRequest = {
                requestId,
                url: request.url,
                method,
                headers,
                body,
            };
            response = isSensitiveRequest(request.headers, url)
                ? await window.infiniteCanvas.network.requestProvider(networkRequest)
                : await window.infiniteCanvas.network.requestExternal({ ...networkRequest, headers: stripSensitiveHeaders(request.headers) });
        }
    } finally {
        signal?.removeEventListener("abort", abort);
    }

    const responseHeaders = new Headers(response.headers);
    const responseBody = [204, 205, 304].includes(response.status)
        ? null
        : Uint8Array.from(response.body).buffer;
    return new Response(responseBody, { status: response.status, statusText: response.statusText, headers: responseHeaders });
}

function stripSensitiveHeaders(headers: Headers) {
    const safe = new Headers(headers);
    ["authorization", "proxy-authorization", "cookie", "set-cookie"].forEach((name) => safe.delete(name));
    return headersToRecord(safe);
}

export function installDesktopFetchTransport() {
    nativeFetch = window.fetch.bind(window);
    window.fetch = (input, init) => isDesktopApp()
        ? fetchDesktop(input, init)
        : nativeFetch!(input, init);
}

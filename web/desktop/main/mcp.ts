import type { BrowserWindow } from "electron";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { DESKTOP_MCP_TOOLS } from "../shared/desktop-mcp-tools";
import type { DesktopMcpInfo, DesktopMcpRequest, DesktopMcpResult } from "../shared/desktop-api";

const MAX_REQUEST_BYTES = 16 * 1024 * 1024;
const validator = new AjvJsonSchemaValidator();
const validators = new Map(DESKTOP_MCP_TOOLS.map(tool => [tool.name, validator.getValidator<Record<string, unknown>>(tool.inputSchema)]));

export class DesktopMcpServer {
    readonly info: DesktopMcpInfo = { url: null, error: null };
    private ready = false;
    private queue: Promise<unknown> = Promise.resolve();
    private queued = 0;
    private readonly pending = new Map<string, { finish: (result: DesktopMcpResult) => void }>();
    private readonly server = createServer((req, res) => {
        void this.handleHttp(req, res).catch(() => {
            if (!res.headersSent) res.writeHead(500);
            res.end();
        });
    });

    constructor(private readonly window: BrowserWindow, private readonly version: string) {
        window.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
            if (mainFrame && !inPlace) this.setReady(false);
        });
        window.webContents.on("render-process-gone", () => this.setReady(false));
        window.on("closed", () => this.stop());
    }

    async start(port = 3213) {
        try {
            await new Promise<void>((resolve, reject) => {
                this.server.once("error", reject);
                this.server.listen(port, "127.0.0.1", () => {
                    this.server.off("error", reject);
                    resolve();
                });
            });
            const address = this.server.address();
            this.info.url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : port}/mcp`;
        } catch (error) {
            this.info.error = (error as NodeJS.ErrnoException).code === "EADDRINUSE"
                ? `MCP 端口 ${port} 已被占用，请关闭占用程序后重启桌面画布。`
                : `MCP 启动失败：${error instanceof Error ? error.message : String(error)}`;
        }
    }

    setReady(ready: boolean) {
        this.ready = ready;
        if (!ready) for (const request of this.pending.values()) request.finish({ ok: false, code: "desktop_disconnected", message: "桌面画布已关闭或正在重新加载。" });
    }

    respond(id: string, result: DesktopMcpResult) {
        this.pending.get(id)?.finish(result);
    }

    stop() {
        this.setReady(false);
        this.server.close();
        this.server.closeAllConnections();
        this.info.url = null;
    }

    private callRenderer(name: string, args: Record<string, unknown>, signal: AbortSignal) {
        if (this.queued >= 32) return Promise.resolve<DesktopMcpResult>({ ok: false, code: "busy", message: "桌面工具请求过多，请稍后再试。" });
        this.queued++;
        const task = this.queue.then(() => new Promise<DesktopMcpResult>(resolve => {
            if (signal.aborted || !this.ready || this.window.isDestroyed()) {
                resolve({ ok: false, code: "desktop_not_ready", message: "桌面画布尚未就绪或请求已取消。" });
                return;
            }
            const id = randomUUID();
            const finish = (result: DesktopMcpResult) => {
                clearTimeout(timer);
                signal.removeEventListener("abort", abort);
                this.pending.delete(id);
                resolve(result);
            };
            const abort = () => finish({ ok: false, code: "cancelled", message: "请求已取消；已开始的操作请查询画布状态，勿重复提交。" });
            const timer = setTimeout(() => finish({ ok: false, code: "timeout", message: "画布操作超时，请先查询画布状态，勿重复提交。" }), 120_000);
            signal.addEventListener("abort", abort, { once: true });
            this.pending.set(id, { finish });
            const request: DesktopMcpRequest = { id, name, args, deadline: Date.now() + 120_000 };
            this.window.webContents.send("desktop:mcp:request", request);
        })).finally(() => { this.queued--; });
        this.queue = task.catch(() => undefined);
        return task;
    }

    private async handleHttp(req: IncomingMessage, res: ServerResponse) {
        const endpoint = this.info.url ? new URL(this.info.url) : null;
        if (!endpoint || req.headers.host !== endpoint.host || (req.headers.origin && req.headers.origin !== endpoint.origin)) {
            res.writeHead(403).end();
            return;
        }
        if (req.url !== "/mcp") { res.writeHead(404).end(); return; }
        if (req.method !== "POST") { res.writeHead(405, { Allow: "POST" }).end(); return; }
        if (!req.headers["content-type"]?.toLowerCase().startsWith("application/json")) { res.writeHead(415).end(); return; }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
            size += chunk.length;
            if (size > MAX_REQUEST_BYTES) { res.writeHead(413).end(); return; }
            chunks.push(chunk);
        }
        let body: unknown;
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
        catch { res.writeHead(400).end(); return; }
        const server = new Server({ name: "infinite-canvas-desktop", version: this.version }, { capabilities: { tools: {} }, instructions: "桌面原生画布。先 list_canvases，再 open_canvas；画布工具必须携带目标 projectId。修改结果返回后已保存本地。生成用 submit 明确决定是否提交，任务异步执行。" });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: DESKTOP_MCP_TOOLS }));
        server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
            const validate = validators.get(request.params.name);
            const validated = validate?.(request.params.arguments || {});
            const result: DesktopMcpResult = !validated?.valid
                ? { ok: false, code: "invalid_arguments", message: validated?.errorMessage || "不支持的桌面工具" }
                : await this.callRenderer(request.params.name, validated.data, extra.signal);
            const { image, ...summary } = result;
            const content: CallToolResult["content"] = [{ type: "text", text: JSON.stringify(summary) }];
            if (result.ok && image && typeof image === "object" && "data" in image && "mimeType" in image && typeof image.data === "string" && typeof image.mimeType === "string") {
                content.push({ type: "image", data: image.data, mimeType: image.mimeType });
            }
            return { content, isError: !result.ok };
        });
        res.once("close", () => { void server.close(); });
        await server.connect(transport);
        await transport.handleRequest(req, res, body);
    }
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DesktopMcpServer } from "./mcp";
import type { DesktopMcpRequest } from "../shared/desktop-api";

test("桌面 MCP 使用标准客户端，并限制来源、参数及窗口生命周期", async () => {
    const window = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        webContents: Object.assign(new EventEmitter(), { send: (_channel: string, request: DesktopMcpRequest) => {
            if (request.args.title === "pending") return;
            calls.push(request.name);
            setTimeout(() => server.respond(request.id, { ok: true, name: request.name }), 5);
        } }),
    });
    const calls: string[] = [];
    const server = new DesktopMcpServer(window as unknown as BrowserWindow, "test");
    const client = new Client({ name: "desktop-test", version: "1" });
    try {
        await server.start(0);
        assert.equal(server.info.error, null);
        const url = server.info.url!;
        assert.equal((await fetch(url, { method: "POST", headers: { Origin: "https://untrusted.invalid" } })).status, 403);
        assert.equal((await fetch(url, { headers: { Host: "untrusted.invalid" } })).status, 403);
        assert.equal((await fetch(url)).status, 405);
        await client.connect(new StreamableHTTPClientTransport(new URL(url)));
        const names = (await client.listTools()).tools.map(tool => tool.name);
        assert.ok(names.includes("create_canvas") && names.includes("read_node_image") && names.includes("generate_video"));
        assert.ok(!names.includes("set_agent_state") && !names.includes("read_skill_file") && !names.includes("create_voice_preset"));
        const unavailable = await client.callTool({ name: "list_canvases" });
        assert.equal(unavailable.isError, true);
        server.setReady(true);
        const invalid = await client.callTool({ name: "create_text_node", arguments: { title: "missing project and content" } });
        assert.equal(invalid.isError, true);
        assert.equal(calls.length, 0);
        const noSubmissionFlag = await client.callTool({ name: "generate_video", arguments: { projectId: "test", prompt: "test", sourceNodeIds: [] } });
        assert.equal(noSubmissionFlag.isError, true);
        const results = await Promise.all([client.callTool({ name: "list_canvases" }), client.callTool({ name: "create_canvas", arguments: { title: "test" } })]);
        assert.ok(results.every(result => result.isError === false));
        assert.deepEqual(calls, ["list_canvases", "create_canvas"]);
        const pending = client.callTool({ name: "create_canvas", arguments: { title: "pending" } });
        await new Promise(resolve => setTimeout(resolve, 30));
        window.webContents.emit("render-process-gone");
        assert.equal((await pending).isError, true);
    } finally {
        await client.close();
        server.stop();
    }
});

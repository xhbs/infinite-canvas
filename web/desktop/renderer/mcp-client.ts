import { flushSync } from "react-dom";
import { flushCanvasPersistence, useCanvasStore } from "@/app/(user)/canvas/stores/use-canvas-store";
import { currentDesktopCanvasId, executeDesktopCanvasTool, waitForDesktopCanvas } from "@/app/(user)/canvas/hooks/use-desktop-canvas-mcp";
import type { DesktopMcpRequest, DesktopMcpResult } from "../shared/desktop-api";

export function connectDesktopMcp() {
    let queue = Promise.resolve();
    let connected = true;
    const unsubscribe = window.infiniteCanvas.mcp.onRequest(request => {
        queue = queue.then(async () => {
            let result: DesktopMcpResult;
            try {
                if (!connected || Date.now() > request.deadline) throw new Error("请求已过期，未执行画布操作。");
                result = await executeRequest(request);
            } catch (error) {
                result = { ok: false, code: "desktop_tool_error", message: error instanceof Error ? error.message : "桌面工具执行失败" };
            }
            if (connected) window.infiniteCanvas.mcp.respond(request.id, result);
        });
    });
    window.infiniteCanvas.mcp.ready(true);
    return () => {
        connected = false;
        unsubscribe();
        window.infiniteCanvas.mcp.ready(false);
    };
}

async function executeRequest({ name, args }: DesktopMcpRequest): Promise<DesktopMcpResult> {
    flushSync(() => {});
    const store = useCanvasStore.getState();
    if (!store.hydrated) throw new Error("本地画布列表尚未加载完成，请稍后重试。");
    if (name === "list_canvases") return {
        ok: true,
        activeProjectId: currentDesktopCanvasId(),
        projects: store.projects.map(({ id, title, updatedAt, nodes }) => ({ id, title, updatedAt, nodeCount: nodes.length })),
    };
    if (name === "create_canvas" || name === "open_canvas") {
        const id = name === "create_canvas" ? store.createProject(args.title as string) : args.projectId as string;
        if (!useCanvasStore.getState().projects.some(project => project.id === id)) return { ok: false, code: "project_not_found", message: "未找到指定画布。" };
        await flushCanvasPersistence();
        window.location.hash = `/canvas/${encodeURIComponent(id)}`;
        await waitForDesktopCanvas(id);
        return { ok: true, projectId: id, title: useCanvasStore.getState().projects.find(project => project.id === id)?.title };
    }
    return executeDesktopCanvasTool(name, args);
}

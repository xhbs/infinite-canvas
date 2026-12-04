import { useEffect, useEffectEvent } from "react";
import type { DesktopMcpResult } from "../../../../../desktop/shared/desktop-api";

type CanvasExecutor = { projectId: string; execute: (name: string, args: Record<string, unknown>) => Promise<DesktopMcpResult> };
let activeCanvas: CanvasExecutor | null = null;
const listeners = new Set<() => void>();

export function useDesktopCanvasMcp(projectId: string, ready: boolean, execute: CanvasExecutor["execute"]) {
    const executeLatest = useEffectEvent(execute);
    useEffect(() => {
        if (!window.infiniteCanvas?.mcp || !ready) return;
        const executor = { projectId, execute: (name: string, args: Record<string, unknown>) => executeLatest(name, args) };
        activeCanvas = executor;
        listeners.forEach(listener => listener());
        return () => {
            if (activeCanvas === executor) activeCanvas = null;
            listeners.forEach(listener => listener());
        };
    }, [projectId, ready]);
}

export function currentDesktopCanvasId() {
    return activeCanvas?.projectId || null;
}

export function waitForDesktopCanvas(projectId: string) {
    return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { listeners.delete(check); reject(new Error("画布未能在 20 秒内加载完成，请查看桌面窗口。")); }, 20_000);
        const check = () => {
            if (activeCanvas?.projectId !== projectId) return;
            clearTimeout(timer);
            listeners.delete(check);
            resolve();
        };
        listeners.add(check);
        check();
    });
}

export async function executeDesktopCanvasTool(name: string, args: Record<string, unknown>) {
    const canvas = activeCanvas;
    if (!canvas || canvas.projectId !== args.projectId || window.location.hash !== `#/canvas/${encodeURIComponent(canvas.projectId)}`) {
        return { ok: false, code: "canvas_not_active", message: "目标画布未打开或尚未加载完成，请先调用 open_canvas。" };
    }
    return canvas.execute(name, args);
}

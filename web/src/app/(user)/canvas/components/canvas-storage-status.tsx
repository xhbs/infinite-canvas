"use client";

import { App } from "antd";
import { usePathname } from "next/navigation";
import { useUserStore } from "@/stores/use-user-store";
import { saveCanvasProjectsNow, useCanvasStore } from "../stores/use-canvas-store";
import { exportCanvasProjects } from "../utils/canvas-export";

export function CanvasStorageStatus() {
    const { message, modal } = App.useApp();
    const pathname = usePathname();
    const loadError = useCanvasStore((state) => state.loadError);
    const statuses = useCanvasStore((state) => state.saveStatus);
    const projectId = pathname.split("/")[2];
    const entries = Object.entries(statuses).filter(([id]) => !projectId || id === projectId);
    const failed = entries.find(([, status]) => status.state === "conflict" || status.state === "error");
    const run = (action: () => Promise<unknown>) => void action().catch((error) => message.error(error instanceof Error ? error.message : "操作失败"));
    const reload = (id: string) => modal.confirm({
        title: "读取最新画布？",
        content: "将使用电脑上已保存的版本。当前页面未保存的编辑会被丢弃；需要保留时，请先导出当前画布。",
        okText: "读取最新",
        cancelText: "取消",
        onOk: () => useCanvasStore.getState().reloadProject(id),
    });
    return <div role="status" aria-live="polite" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-5 py-1 text-xs text-muted-foreground">
        {loadError ? <><span>读取画布失败：{loadError}</span><button className="hover:text-foreground" onClick={() => run(() => useCanvasStore.getState().loadProjects(useUserStore.getState().token))}>重新读取</button></> : null}
        {failed ? <>
            <span>{failed[1].state === "conflict" ? "其他页面已修改画布，本页编辑尚未保存。" : `画布保存失败：${failed[1].message}`}</span>
            {failed[1].state !== "conflict" && failed[1].retryable ? <button className="hover:text-foreground" onClick={() => run(() => saveCanvasProjectsNow(useUserStore.getState().token))}>重试保存</button> : null}
            <button className="hover:text-foreground" onClick={() => run(async () => { const project = useCanvasStore.getState().openProject(failed[0]); if (project) await exportCanvasProjects([project]); })}>导出当前画布</button>
            <button className="hover:text-foreground" onClick={() => reload(failed[0])}>读取最新</button>
        </> : <span>{entries.some(([, status]) => status.state === "saving") ? "正在保存到电脑…" : "画布保存在电脑数据库"}</span>}
    </div>;
}

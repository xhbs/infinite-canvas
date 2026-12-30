import type { CanvasProject } from "@/app/(user)/canvas/stores/use-canvas-store";
import { apiGet, apiPost } from "@/services/api/request";
import { useUserStore } from "@/stores/use-user-store";
import { serverCanvasHeaders } from "@/services/api/canvas-context";

export async function listCanvasProjects(token: string) {
    return apiGet<CanvasProject[]>("/api/v1/canvas/projects", undefined, token);
}

export async function getCanvasProject(token: string, projectId: string) {
    return apiGet<CanvasProject>(`/api/v1/canvas/projects/${encodeURIComponent(projectId)}`, undefined, token);
}

export async function saveCanvasProject(
    token: string,
    project: CanvasProject,
    expectedUpdatedAt: string,
) {
    return apiPost<CanvasProject>(
        "/api/v1/canvas/projects",
        { data: project, expectedUpdatedAt },
        token,
    );
}

export async function runCanvasOperation<T>(token: string, projectId: string, expectedUpdatedAt: string, name: string, args: Record<string, unknown>) {
    return apiPost<T>(`/api/v1/canvas/projects/${encodeURIComponent(projectId)}/operations`, {
        operationId: crypto.randomUUID(),
        expectedUpdatedAt,
        name,
        args,
    }, token);
}

export async function stopCanvasTask(kind: "image" | "video" | "audio", id: string, workflow: boolean, source: "canvas" | "video-workbench" = "canvas") {
    const token = useUserStore.getState().token;
    if (!token && !useUserStore.getState().user) throw new Error("请先登录后再停止云端任务");
    return apiPost<{ stopped: boolean }>("/api/v1/canvas/tasks/stop", { kind, id, workflow, source }, token, serverCanvasHeaders());
}

export async function deleteCanvasProjects(ids: string[], token = useUserStore.getState().token) {
    const projectIds = Array.from(
        new Set(ids.map((id) => id.trim()).filter(Boolean)),
    );
    if ((!token && !useUserStore.getState().user) || !projectIds.length) return;
    return apiPost<{ deleted: boolean }>(
        "/api/v1/canvas/projects/delete",
        { ids: projectIds },
        token,
    );
}

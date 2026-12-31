import type { CanvasProject } from "@/app/(user)/canvas/stores/use-canvas-store";
import { apiGet, apiPost, authHeaders } from "@/services/api/request";
import { useUserStore } from "@/stores/use-user-store";
import { serverCanvasHeaders } from "@/services/api/canvas-context";

export async function listCanvasProjects(token: string) {
    return apiGet<CanvasProject[]>("/api/v1/canvas/projects", undefined, token);
}

export async function getCanvasProject(token: string, projectId: string, signal?: AbortSignal) {
    return apiGet<CanvasProject>(`/api/v1/canvas/projects/${encodeURIComponent(projectId)}`, undefined, token, signal);
}

export function getCanvasVersions(token: string, projectId: string | undefined, signal: AbortSignal) {
    return apiGet<Pick<CanvasProject, "id" | "updatedAt">[]>("/api/v1/canvas/versions", { projectId }, token, signal);
}

type CanvasEvent = "ready" | "heartbeat" | { projectId: string; updatedAt: string };

export async function* readCanvasEvents(token: string, signal: AbortSignal): AsyncGenerator<CanvasEvent> {
    const response = await fetch("/api/v1/canvas/events", {
        headers: { ...authHeaders(token), Accept: "text/event-stream" },
        credentials: "same-origin",
        cache: "no-store",
        signal,
    });
    if (!response.ok || !response.body || !response.headers.get("Content-Type")?.includes("text/event-stream")) throw new Error("画布事件连接失败");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) return;
        const messages = (buffer + decoder.decode(value, { stream: true })).split(/\r?\n\r?\n/);
        buffer = messages.pop() || "";
        for (const message of messages) {
            if (message.startsWith(":")) yield "heartbeat";
            const event = message.match(/^event:\s*(.+)$/m)?.[1];
            if (event === "ready") yield "ready";
            if (event !== "change") continue;
            const data = message.match(/^data:\s*(.+)$/m)?.[1];
            if (!data) continue;
            const change = JSON.parse(data);
            if (typeof change?.projectId === "string" && typeof change.updatedAt === "string") yield change;
        }
    }
}

export const videoTaskFields = [
    "status", "progress", "startedAt", "durationMs", "errorDetails", "taskBackend", "clientTaskId", "submissionId",
    "videoGenerationParentId", "videoTaskId", "videoTaskVideoId", "videoPreparationStage", "videoTaskStatus", "videoTaskTerminal",
    "videoPollingError", "videoTaskTranslation", "upstreamVideoUrl", "content", "storageKey", "mimeType",
    "bytes", "videoDraftTaskId", "videoDraft",
] as const;

const mediaTaskFields = [
    "status", "progress", "startedAt", "durationMs", "errorDetails", "taskBackend", "clientTaskId", "submissionId",
    "imageTaskId", "imageTaskResultId", "audioTaskId", "audioTaskResultId", "content", "storageKey", "mimeType", "bytes", "naturalWidth", "naturalHeight",
] as const;

export function taskFieldsFor(type: string) {
    if (type === "video") return videoTaskFields;
    if (["image", "gif", "panorama", "audio"].includes(type)) return mediaTaskFields;
    return [] as const;
}

export async function saveCanvasProject(
    token: string,
    project: CanvasProject,
    expectedUpdatedAt: string,
) {
    const nodes = project.nodes.map((node) => {
        if (!expectedUpdatedAt || !node.metadata?.clientTaskId || !taskFieldsFor(node.type).length) return node;
        // 节点编辑只提交可编辑属性，任务和结果由后端从当前画布保留。
        const metadata = { ...node.metadata };
        for (const key of taskFieldsFor(node.type)) delete metadata[key];
        return { ...node, metadata };
    });
    return apiPost<CanvasProject>(
        "/api/v1/canvas/projects",
        { data: { ...project, nodes }, expectedUpdatedAt },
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

export function recoverCanvasVideo(projectId: string, nodeId: string) {
    return apiPost<{ recovered: boolean }>("/api/v1/canvas/tasks/recover-video", { projectId, nodeId }, useUserStore.getState().token, serverCanvasHeaders(nodeId, projectId));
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

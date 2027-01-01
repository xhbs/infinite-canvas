import { create } from "zustand";

import { nanoid } from "nanoid";
import { deleteImagePreviews } from "@/services/image-storage";
import { deleteCanvasProjects, getCanvasProject, listCanvasProjects, saveCanvasProject, taskFieldsFor } from "@/services/api/canvas-tasks";
import { ApiError } from "@/services/api/request";
import { useUserStore } from "@/stores/use-user-store";
import { deleteAgentSessions, saveAgentSessions } from "../agent/agent-session-storage";
import type { CanvasBackgroundMode } from "@/lib/canvas-theme";
import type { CanvasAgentConfig, CanvasAssistantSession, CanvasConnection, CanvasNodeData, CanvasPendingAgentRequest, ViewportTransform } from "../types";

export type CanvasSidePanelState = {
    open: boolean;
    width: number;
};

export const DEFAULT_CANVAS_SIDE_PANEL: CanvasSidePanelState = { open: true, width: 280 };
export const DEFAULT_CANVAS_AGENT_PANEL: CanvasSidePanelState = { open: false, width: 390 };

export type CanvasProject = {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    chatSessions: CanvasAssistantSession[];
    activeChatId: string | null;
    agentConfig: CanvasAgentConfig | null;
    autoTitlePending: boolean;
    pendingAgentRequest?: CanvasPendingAgentRequest;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    viewport: ViewportTransform;
    sidePanel: CanvasSidePanelState;
    agentPanel: CanvasSidePanelState;
};

type ProjectPatch = Partial<Pick<CanvasProject, "title" | "nodes" | "connections" | "chatSessions" | "activeChatId" | "agentConfig" | "autoTitlePending" | "backgroundMode" | "showImageInfo" | "viewport" | "sidePanel" | "agentPanel" | "pendingAgentRequest">>;
export type CanvasSaveStatus = { state: "saving" | "saved" | "error" | "conflict"; message?: string; retryable?: boolean };
type CanvasStore = {
    hydrated: boolean;
    ownerToken: string;
    ownerId: string;
    loadError: string;
    projects: CanvasProject[];
    saveStatus: Record<string, CanvasSaveStatus>;
    loadProjects: (token: string) => Promise<void>;
    reset: () => void;
    reloadProject: (id: string, background?: boolean, signal?: AbortSignal) => Promise<void>;
    createProject: (title?: string, options?: { agentConfig?: CanvasAgentConfig; pendingAgentRequest?: CanvasPendingAgentRequest }) => string;
    importProject: (project: Partial<CanvasProject>) => string;
    openProject: (id: string) => CanvasProject | null;
    renameProject: (id: string, title: string) => void;
    deleteProjects: (ids: string[]) => Promise<void>;
    updateProject: (id: string, patch: ProjectPatch) => void;
    commitProject: (id: string, update: (project: CanvasProject) => Partial<CanvasProject>) => Promise<void>;
};

const initialViewport: ViewportTransform = { x: 0, y: 0, k: 1 };
const VIEW_ONLY_KEYS = new Set<string>(["viewport", "sidePanel", "agentPanel"]);
const versions = new Map<string, string>();
const pendingSaves = new Map<string, CanvasProject>();
const pendingContentDirty = new Set<string>();
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const savingProjects = new Map<string, Promise<void>>();
const commitQueues = new Map<string, Promise<void>>();
const deletingProjects = new Set<string>();
const reloadedAt = new Map<string, number>();
let loading: Promise<void> | null = null;
let generation = 0;
let localWriteSequence = 0;
let reloadSequence = 0;

function ownsCanvas(token: string) {
    const session = useUserStore.getState();
    const { ownerId, ownerToken } = useCanvasStore.getState();
    return Boolean(token || session.user) && session.token === token && ownerToken === token && ownerId === (session.user?.id || "");
}
function active(token: string, epoch: number) {
    return generation === epoch && ownsCanvas(token);
}
function requireAccount() {
    const { token } = useUserStore.getState();
    if (!ownsCanvas(token) || !useCanvasStore.getState().hydrated) throw new Error("请先登录并加载画布");
    return token;
}
function setStatus(id: string, status: CanvasSaveStatus) {
    useCanvasStore.setState((state) => ({ saveStatus: { ...state.saveStatus, [id]: status } }));
}

// 保存冲突时仍以服务器任务为准，保留本地位置、提示词和待保存的画布版本。
function mergeMediaResults(local: CanvasProject, remote: CanvasProject): CanvasProject {
    const byId = new Map(remote.nodes.map((node) => [node.id, node.metadata]));
    let changed = false;
    const nodes = local.nodes.map((node) => {
        const fieldsToMerge = taskFieldsFor(node.type);
        if (!fieldsToMerge.length) return node;
        const current = node.metadata;
        const result = byId.get(node.id);
        if (!result?.clientTaskId) return node;
        if (result.status !== "loading" && !current?.clientTaskId && current?.storageKey && current.storageKey !== result.storageKey) return node;
        if (fieldsToMerge.every((key) => current?.[key] === result[key])) return node;
        const fields = Object.fromEntries(fieldsToMerge.map((key) => [key, result[key]]));
        changed = true;
        return { ...node, metadata: { ...current, ...fields } };
    });
    if (!changed) return local;
    const merged = { ...local, nodes };
    if (pendingSaves.get(local.id) === local) pendingSaves.set(local.id, merged);
    return merged;
}

function publishProject(id: string, project: CanvasProject | null, taskOnly = false) {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("canvas-project-sync", { detail: { id, project, taskOnly } }));
}
function cancelSave(id: string) {
    clearTimeout(saveTimers.get(id));
    saveTimers.delete(id);
    pendingSaves.delete(id);
    pendingContentDirty.delete(id);
}
function hasViewOnlyPendingSave(id: string) {
    return pendingSaves.has(id) && !pendingContentDirty.has(id) && !savingProjects.has(id) && !commitQueues.has(id) && !deletingProjects.has(id);
}
function mergeViewState(remote: CanvasProject, local: CanvasProject): CanvasProject {
    return {
        ...remote,
        viewport: local.viewport,
        sidePanel: local.sidePanel,
        agentPanel: local.agentPanel,
    };
}
function busy(id: string) {
    return pendingSaves.has(id) || savingProjects.has(id) || deletingProjects.has(id) || commitQueues.has(id);
}
function recordSaveError(id: string, error: unknown) {
    setStatus(id, { state: error instanceof ApiError && error.status === 409 ? "conflict" : "error", message: error instanceof Error ? error.message : "保存失败", retryable: pendingSaves.has(id) });
}
function queueProjectSave(project: CanvasProject) {
    pendingSaves.set(project.id, project);
    clearTimeout(saveTimers.get(project.id));
    if (useCanvasStore.getState().saveStatus[project.id]?.state === "conflict") return;
    setStatus(project.id, { state: "saving" });
    saveTimers.set(project.id, setTimeout(() => {
        saveTimers.delete(project.id);
        // The failure remains visible and the unsaved edit stays in memory for retry.
        void flushProjectSave(project.id).catch(() => undefined);
    }, 400));
}
export async function flushProjectSave(id: string): Promise<void> {
    clearTimeout(saveTimers.get(id));
    saveTimers.delete(id);
    const token = requireAccount();
    const epoch = generation;
    const running = savingProjects.get(id);
    if (running) {
        await running;
        if (!active(token, epoch)) throw new Error("登录状态已变化");
        return flushProjectSave(id);
    }
    if (deletingProjects.has(id)) return;
    const status = useCanvasStore.getState().saveStatus[id];
    if (status?.state === "conflict") throw new Error(status.message);
    const project = pendingSaves.get(id);
    if (!project) return;
    const hadContentDirty = pendingContentDirty.has(id);
    pendingSaves.delete(id);
    pendingContentDirty.delete(id);
    setStatus(id, { state: "saving" });
    const saving = (async () => {
        try {
            const saved = await saveCanvasProject(token, project, versions.get(id) || "");
            if (!active(token, epoch)) return;
            versions.set(id, saved.updatedAt);
            localWriteSequence++;
            useCanvasStore.setState((state) => ({ projects: state.projects.map((item) => item.id === id ? { ...item, createdAt: saved.createdAt, updatedAt: saved.updatedAt } : item) }));
            setStatus(id, { state: pendingSaves.has(id) ? "saving" : "saved" });
        } catch (error) {
            if (active(token, epoch)) {
                // 纯视口/面板保存撞上远端（如 MCP）更新时，自动拉取最新画布内容并保留本机视口，避免误锁 409 冲突。
                if (error instanceof ApiError && error.status === 409 && !hadContentDirty && !pendingContentDirty.has(id)) {
                    try {
                        const latest = await getCanvasProject(token, id);
                        if (!active(token, epoch)) return;
                        const current = useCanvasStore.getState().openProject(id) || project;
                        const merged = mergeViewState(latest, current);
                        versions.set(id, latest.updatedAt);
                        reloadedAt.set(id, ++reloadSequence);
                        const saveStatus = { ...useCanvasStore.getState().saveStatus };
                        delete saveStatus[id];
                        useCanvasStore.setState((state) => ({
                            projects: state.projects.map((item) => item.id === id ? merged : item),
                            saveStatus,
                        }));
                        publishProject(id, merged);
                        const queued = pendingSaves.get(id);
                        if (queued) pendingSaves.set(id, mergeViewState(latest, queued));
                        return;
                    } catch (reloadError) {
                        if (reloadError instanceof ApiError && reloadError.status === 404 && active(token, epoch)) {
                            versions.delete(id);
                            reloadedAt.set(id, ++reloadSequence);
                            cancelSave(id);
                            const saveStatus = { ...useCanvasStore.getState().saveStatus };
                            delete saveStatus[id];
                            useCanvasStore.setState((state) => ({
                                projects: state.projects.filter((item) => item.id !== id),
                                saveStatus,
                            }));
                            publishProject(id, null);
                            return;
                        }
                    }
                }
                if (!pendingSaves.has(id)) pendingSaves.set(id, project);
                if (hadContentDirty) pendingContentDirty.add(id);
                recordSaveError(id, error);
            }
            throw error;
        }
    })();
    savingProjects.set(id, saving);
    try { await saving; }
    finally { if (savingProjects.get(id) === saving) savingProjects.delete(id); }
    if (active(token, epoch) && pendingSaves.has(id)) await flushProjectSave(id);
}

export async function saveCanvasProjectsNow(token: string) {
    if (requireAccount() !== token) throw new Error("登录状态已变化");
    await Promise.all([...new Set([...pendingSaves.keys(), ...savingProjects.keys()])].map(flushProjectSave));
}
export function hasUnsavedCanvasProjects() {
    return pendingSaves.size > 0 || savingProjects.size > 0 || commitQueues.size > 0 || deletingProjects.size > 0;
}

export async function canvasProjectsForCleanup() {
    const token = requireAccount();
    const epoch = generation;
    const remote = await listCanvasProjects(token);
    if (!active(token, epoch)) throw new Error("登录状态已变化");
    // Pending edits must not cause removal of files still referenced by the database.
    return [...remote, ...useCanvasStore.getState().projects];
}

export const useCanvasStore = create<CanvasStore>()((set, get) => ({
    hydrated: false,
    ownerToken: "", ownerId: "",
    loadError: "",
    projects: [],
    saveStatus: {},
    reset: () => {
        generation++;
        for (const id of saveTimers.keys()) cancelSave(id);
        pendingSaves.clear();
        pendingContentDirty.clear();
        savingProjects.clear();
        commitQueues.clear();
        deletingProjects.clear();
        versions.clear();
        reloadedAt.clear();
        loading = null;
        set({ hydrated: false, ownerToken: "", ownerId: "", loadError: "", projects: [], saveStatus: {} });
    },
    loadProjects: (token) => {
        const session = useUserStore.getState();
        const ownerId = session.user?.id || "";
        if ((!token && !ownerId) || session.token !== token) return Promise.resolve();
        if (get().ownerToken !== token || get().ownerId !== ownerId) {
            get().reset();
            set({ ownerToken: token, ownerId });
        }
        if (loading) return loading;
        const epoch = generation;
        const readSequence = localWriteSequence;
        const startReloadSeq = reloadSequence;
        const request = (async () => {
            try {
                const remote = await listCanvasProjects(token);
                if (!active(token, epoch) || localWriteSequence !== readSequence) return;
                const current = get().projects;
                const byId = new Map(current.map((project) => [project.id, project]));
                const changed: Array<{ project: CanvasProject; taskOnly: boolean }> = [];
                const projects: CanvasProject[] = [];
                for (const project of remote) {
                    const local = byId.get(project.id);
                    if ((reloadedAt.get(project.id) ?? 0) > startReloadSeq) {
                        if (local) projects.push(local);
                        continue;
                    }
                    if (local && hasViewOnlyPendingSave(project.id)) {
                        if (versions.get(project.id) === project.updatedAt) {
                            projects.push(local);
                            continue;
                        }
                        const merged = mergeViewState(project, local);
                        versions.set(project.id, project.updatedAt);
                        pendingSaves.set(project.id, merged);
                        changed.push({ project: merged, taskOnly: false });
                        projects.push(merged);
                        continue;
                    }
                    if (local && busy(project.id)) {
                        const merged = mergeMediaResults(local, project);
                        if (merged !== local) changed.push({ project: merged, taskOnly: true });
                        projects.push(merged);
                        continue;
                    }
                    if (local && versions.get(project.id) === project.updatedAt) {
                        projects.push(local);
                        continue;
                    }
                    versions.set(project.id, project.updatedAt);
                    if (local) changed.push({ project, taskOnly: false });
                    projects.push(project);
                }
                const remoteIds = new Set(remote.map((project) => project.id));
                const removed: string[] = [];
                for (const project of current) {
                    if (remoteIds.has(project.id)) continue;
                    if (busy(project.id) || (reloadedAt.get(project.id) ?? 0) > startReloadSeq) projects.push(project);
                    else { versions.delete(project.id); removed.push(project.id); }
                }
                set({ projects, hydrated: true, loadError: "" });
                changed.forEach(({ project, taskOnly }) => publishProject(project.id, project, taskOnly));
                removed.forEach((id) => publishProject(id, null));
            } catch (error) {
                if (active(token, epoch)) set({ loadError: error instanceof Error ? error.message : "读取画布失败" });
                throw error;
            }
        })();
        loading = request;
        void request.finally(() => { if (loading === request) loading = null; }).catch(() => undefined);
        return request;
    },
    reloadProject: async (id, background = false, signal) => {
        const baseline = get().openProject(id);
        const token = requireAccount();
        const epoch = generation;
        let project: CanvasProject | null = null;
        try {
            project = await getCanvasProject(token, id, signal);
        } catch (error) {
            if (!(error instanceof ApiError) || error.status !== 404) throw error;
        }
        if (!active(token, epoch)) throw new Error("登录状态已变化");
        if (background && hasViewOnlyPendingSave(id)) {
            if (!project) {
                cancelSave(id);
                versions.delete(id);
                reloadedAt.set(id, ++reloadSequence);
                const saveStatus = { ...get().saveStatus };
                delete saveStatus[id];
                set({ projects: get().projects.filter((item) => item.id !== id), saveStatus });
                publishProject(id, null);
                return;
            }
            if (project.updatedAt === baseline?.updatedAt) return;
            const current = get().openProject(id) || baseline;
            const merged = current ? mergeViewState(project, current) : project;
            versions.set(id, project.updatedAt);
            reloadedAt.set(id, ++reloadSequence);
            pendingSaves.set(id, merged);
            set({ projects: get().projects.map((item) => item.id === id ? merged : item) });
            publishProject(id, merged);
            return;
        }
        if (background && get().openProject(id) !== baseline) throw new Error("画布同步期间发生了改动");
        if (background && busy(id)) {
            const status = get().saveStatus[id]?.state;
            if (status !== "conflict" && status !== "error") throw new Error("画布正在保存");
            if (baseline && project) {
                const merged = mergeMediaResults(baseline, project);
                if (merged !== baseline) {
                    set({ projects: get().projects.map((item) => item.id === id ? merged : item) });
                    publishProject(id, merged, true);
                }
            }
            return;
        }
        if (background && project?.updatedAt === baseline?.updatedAt) return;
        if (savingProjects.has(id) || commitQueues.has(id) || deletingProjects.has(id)) throw new Error("画布正在保存，请稍后再同步");
        cancelSave(id);
        reloadedAt.set(id, ++reloadSequence);
        if (project) versions.set(id, project.updatedAt);
        else versions.delete(id);
        const saveStatus = { ...get().saveStatus };
        delete saveStatus[id];
        const projects = get().projects.flatMap((item) => item.id === id ? project ? [project] : [] : [item]);
        if (project && !baseline) projects.unshift(project);
        set({ projects, saveStatus });
        publishProject(id, project);
    },
    createProject: (title = "未命名画布", options) => get().importProject({ title, autoTitlePending: true, agentConfig: options?.agentConfig, pendingAgentRequest: options?.pendingAgentRequest, agentPanel: options?.pendingAgentRequest ? { ...DEFAULT_CANVAS_AGENT_PANEL, open: true } : DEFAULT_CANVAS_AGENT_PANEL }),
    importProject: (source) => {
        requireAccount();
        const now = new Date().toISOString();
        const project: CanvasProject = {
            id: nanoid(), title: source.title || "导入画布", createdAt: now, updatedAt: now,
            nodes: source.nodes || [], connections: source.connections || [], chatSessions: [], activeChatId: null,
            agentConfig: source.agentConfig || null, autoTitlePending: source.autoTitlePending ?? false,
            pendingAgentRequest: source.pendingAgentRequest, backgroundMode: source.backgroundMode || "lines",
            showImageInfo: source.showImageInfo || false, viewport: source.viewport || initialViewport,
            sidePanel: source.sidePanel || DEFAULT_CANVAS_SIDE_PANEL, agentPanel: source.agentPanel || DEFAULT_CANVAS_AGENT_PANEL,
        };
        const sessions = (source.chatSessions || []).map((session) => ({ ...session, codexThreadId: undefined, codexServiceId: undefined }));
        if (sessions.length) void saveAgentSessions(project.id, { sessions, activeSessionId: source.activeChatId || null });
        set({ projects: [project, ...get().projects] });
        pendingContentDirty.add(project.id);
        queueProjectSave(project);
        return project.id;
    },
    openProject: (id) => get().projects.find((project) => project.id === id) || null,
    renameProject: (id, title) => {
        if (title.trim()) get().updateProject(id, { title: title.trim(), autoTitlePending: false });
    },
    updateProject: (id, patch) => {
        requireAccount();
        if (deletingProjects.has(id)) return;
        const project = get().openProject(id);
        if (!project) return;
        const changedEntries = Object.entries(patch).filter(([key, value]) => project[key as keyof CanvasProject] !== value);
        if (!changedEntries.length) return;
        if (changedEntries.some(([key]) => !VIEW_ONLY_KEYS.has(key))) pendingContentDirty.add(id);
        const next = { ...project, ...patch };
        set({ projects: get().projects.map((item) => item.id === id ? next : item) });
        queueProjectSave(next);
    },
    deleteProjects: async (ids) => {
        const token = requireAccount();
        const epoch = generation;
        ids.forEach((id) => deletingProjects.add(id));
        try {
            await Promise.all(ids.map((id) => savingProjects.get(id)?.catch(() => undefined)));
            if (!active(token, epoch)) throw new Error("登录状态已变化");
            await deleteCanvasProjects(ids, token);
            if (!active(token, epoch)) return;
            localWriteSequence++;
            const removed = get().projects.filter((project) => ids.includes(project.id));
            const saveStatus = { ...get().saveStatus };
            ids.forEach((id) => { cancelSave(id); versions.delete(id); delete saveStatus[id]; });
            set({ projects: get().projects.filter((project) => !ids.includes(project.id)), saveStatus });
            void Promise.all(ids.map(deleteAgentSessions));
            void deleteImagePreviews(removed.flatMap((project) => project.nodes.map((node) => `canvas-node:${project.id}:${node.id}`)));
            ids.forEach((id) => publishProject(id, null));
        } finally {
            if (active(token, epoch)) ids.forEach((id) => deletingProjects.delete(id));
        }
    },
    commitProject: (id, update) => {
        const token = requireAccount();
        const epoch = generation;
        const previous = commitQueues.get(id) || Promise.resolve();
        const commit = previous.catch(() => undefined).then(async () => {
            await flushProjectSave(id);
            if (!active(token, epoch)) throw new Error("登录状态已变化");
            const baseline = get().openProject(id);
            if (!baseline || deletingProjects.has(id)) throw new Error("画布项目已关闭");
            const staged = { ...baseline, ...update(baseline) };
            setStatus(id, { state: "saving" });
            const saving = (async () => {
                const saved = await saveCanvasProject(token, staged, versions.get(id) || "");
                if (!active(token, epoch)) throw new Error("登录状态已变化");
                versions.set(id, saved.updatedAt);
                localWriteSequence++;
                const current = get().openProject(id);
                if (!current || deletingProjects.has(id)) return;
                let patch: Partial<CanvasProject>;
                try { patch = current === baseline ? staged : update(current); }
                catch (error) {
                    queueProjectSave(current);
                    throw error;
                }
                const next = { ...current, ...patch, updatedAt: saved.updatedAt };
                set({ projects: get().projects.map((item) => item.id === id ? next : item) });
                if (current !== baseline) queueProjectSave(next);
                else setStatus(id, { state: "saved" });
                publishProject(id, next);
            })();
            savingProjects.set(id, saving);
            try { await saving; }
            catch (error) { if (active(token, epoch)) recordSaveError(id, error); throw error; }
            finally { if (savingProjects.get(id) === saving) savingProjects.delete(id); }
            if (active(token, epoch)) await flushProjectSave(id);
        });
        commitQueues.set(id, commit);
        const cleanup = () => { if (commitQueues.get(id) === commit) commitQueues.delete(id); };
        void commit.then(cleanup, cleanup);
        return commit;
    },
}));

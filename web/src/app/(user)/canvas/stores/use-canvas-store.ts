import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { nanoid } from "nanoid";
import { localForageStorage } from "@/lib/localforage-storage";
import { deleteImagePreviews } from "@/services/image-storage";
import { listCanvasProjects, saveCanvasProject, syncCanvasProjects } from "@/services/api/canvas-tasks";
import { fetchUserConfig } from "@/services/api/user-config";
import { useUserStore } from "@/stores/use-user-store";
import { isDesktopApp } from "@/services/desktop-media-storage";
import type { CanvasBackgroundMode } from "@/lib/canvas-theme";
import { CanvasNodeType, type CanvasAgentConfig, type CanvasAssistantSession, type CanvasConnection, type CanvasNodeData, type CanvasPendingAgentRequest, type ViewportTransform } from "../types";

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

type CanvasStore = {
    hydrated: boolean;
    persistenceError: string | null;
    projects: CanvasProject[];
    createProject: (title?: string, options?: { agentConfig?: CanvasAgentConfig; pendingAgentRequest?: CanvasPendingAgentRequest }) => string;
    importProject: (project: Partial<CanvasProject>) => string;
    openProject: (id: string) => CanvasProject | null;
    renameProject: (id: string, title: string) => void;
    deleteProjects: (ids: string[]) => void;
    updateProject: (id: string, patch: Partial<Pick<CanvasProject, "nodes" | "connections" | "chatSessions" | "activeChatId" | "agentConfig" | "autoTitlePending" | "backgroundMode" | "showImageInfo" | "viewport" | "sidePanel" | "agentPanel" | "pendingAgentRequest">>) => void;
    syncWithRemote: (token: string, syncEnabled: boolean) => Promise<void>;
    setSyncEnabled: (enabled: boolean) => void;
};

const initialViewport: ViewportTransform = { x: 0, y: 0, k: 1 };
const CANVAS_STORE_KEY = "infinite-canvas:canvas_store";
type PersistedCanvasState = Pick<CanvasStore, "projects">;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let queuedPersistState: PersistedCanvasState | null = null;
let accountCanvasSyncEnabled = false;
const projectSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingProjectSaves = new Map<string, { token: string; project: CanvasProject }>();
const savingProjects = new Set<string>();
let desktopSaveTimer: ReturnType<typeof setTimeout> | null = null;
let desktopSavePromise: Promise<void> = Promise.resolve();
let desktopPersistedProjectIds = new Set<string>();
const desktopDeletedProjectIds = new Set<string>();
let suppressDesktopStorageWrite = false;

function setDesktopPersistenceError(persistenceError: string | null) {
    suppressDesktopStorageWrite = true;
    try {
        useCanvasStore.setState({ persistenceError });
    } finally {
        suppressDesktopStorageWrite = false;
    }
}
const projectSyncChannel = typeof window !== "undefined" && "BroadcastChannel" in window
    ? new BroadcastChannel("infinite-canvas:project-sync")
    : null;

function waitForUserStoreHydration() {
    if (useUserStore.persist.hasHydrated()) return Promise.resolve();

    return new Promise<void>((resolve) => {
        let unsubscribe = () => { };
        unsubscribe = useUserStore.persist.onFinishHydration(() => {
            unsubscribe();
            resolve();
        });
        if (useUserStore.persist.hasHydrated()) {
            unsubscribe();
            resolve();
        }
    });
}

async function flushProjectSave(id: string) {
    if (savingProjects.has(id) || projectSaveTimers.has(id)) return;
    const pending = pendingProjectSaves.get(id);
    pendingProjectSaves.delete(id);
    if (!pending || !accountCanvasSyncEnabled || useUserStore.getState().token !== pending.token) return;

    savingProjects.add(id);
    await saveCanvasProject(pending.token, pending.project).catch(() => undefined);
    savingProjects.delete(id);
    void flushProjectSave(id);
}

function queueProjectSave(project: CanvasProject) {
    const token = useUserStore.getState().token;
    const previous = projectSaveTimers.get(project.id);
    if (previous) clearTimeout(previous);
    projectSaveTimers.delete(project.id);
    if (!token || !accountCanvasSyncEnabled) {
        pendingProjectSaves.delete(project.id);
        return;
    }
    pendingProjectSaves.set(project.id, { token, project });
    projectSaveTimers.set(
        project.id,
        setTimeout(() => {
            projectSaveTimers.delete(project.id);
            void flushProjectSave(project.id);
        }, 400),
    );
}

function cancelProjectSaves(ids: string[]) {
    ids.forEach((id) => {
        pendingProjectSaves.delete(id);
        const timer = projectSaveTimers.get(id);
        if (!timer) return;
        clearTimeout(timer);
        projectSaveTimers.delete(id);
    });
}

async function reconcileCanvasProjects(
    token: string,
    remoteProjects: CanvasProject[],
    localProjects: CanvasProject[],
) {
    remoteProjects = await separateAgentSessions(remoteProjects);
    localProjects = await separateAgentSessions(localProjects);
    const remoteById = new Map(
        remoteProjects.map((project) => [project.id, project]),
    );
    const missingProjects = localProjects.filter(
        (project) => !remoteById.has(project.id),
    );
    const existingLocalProjects = localProjects.filter((project) =>
        remoteById.has(project.id),
    );
    const projects = missingProjects.length
        ? await syncCanvasProjects(token, missingProjects)
            .then((syncedProjects) =>
                mergeCanvasProjects(
                    syncedProjects,
                    existingLocalProjects,
                ),
            )
            .catch(() =>
                mergeCanvasProjects(remoteProjects, localProjects),
            )
        : mergeCanvasProjects(remoteProjects, existingLocalProjects);

    localProjects.forEach((project) => {
        const remote = remoteById.get(project.id);
        if (
            remote &&
            Date.parse(project.updatedAt || "") >
            Date.parse(remote.updatedAt || "")
        ) {
            queueProjectSave(project);
        }
    });

    return projects;
}

async function separateAgentSessions(projects: CanvasProject[]) {
    return projects.map((project) => ({ ...project, chatSessions: [], activeChatId: null }));
}

function sanitizeDesktopProject(project: CanvasProject): CanvasProject {
    const nodes = project.nodes.filter((node) => node.type !== CanvasNodeType.Director);
    const nodeIds = new Set(nodes.map((node) => node.id));
    return {
        ...project,
        nodes,
        connections: project.connections.filter((connection) => nodeIds.has(connection.fromNodeId) && nodeIds.has(connection.toNodeId)),
        chatSessions: [],
        activeChatId: null,
        agentConfig: null,
        pendingAgentRequest: undefined,
        agentPanel: DEFAULT_CANVAS_AGENT_PANEL,
    };
}

function trackDesktopProjectDeletions(projects: CanvasProject[]) {
    const projectIds = new Set(projects.map((project) => project.id));
    desktopPersistedProjectIds.forEach((id) => {
        if (!projectIds.has(id)) desktopDeletedProjectIds.add(id);
    });
}

function persistDesktopSnapshot(projects: CanvasProject[]) {
    const projectIds = new Set(projects.map((project) => project.id));
    const deletedIds = [...desktopDeletedProjectIds];
    const serializable = projects.map(sanitizeDesktopProject);
    desktopSavePromise = desktopSavePromise.catch(() => undefined).then(async () => {
        try {
            await window.infiniteCanvas.projects.save(serializable, deletedIds);
            deletedIds.forEach((id) => desktopDeletedProjectIds.delete(id));
            desktopPersistedProjectIds = projectIds;
            setDesktopPersistenceError(null);
        } catch (error) {
            const detail = error instanceof Error ? error.message : "画布写入本地数据库失败";
            setDesktopPersistenceError(detail);
            throw error;
        }
    });
    void desktopSavePromise.catch((error) => console.error("Failed to save local canvas projects", error));
}

function queueDesktopSave(projects: CanvasProject[]) {
    trackDesktopProjectDeletions(projects);
    desktopSaveTimer && clearTimeout(desktopSaveTimer);
    desktopSaveTimer = setTimeout(() => {
        desktopSaveTimer = null;
        persistDesktopSnapshot(projects);
    }, 350);
}

export async function flushCanvasPersistence() {
    if (!isDesktopApp()) return;
    if (desktopSaveTimer) {
        clearTimeout(desktopSaveTimer);
        desktopSaveTimer = null;
    }
    const projects = useCanvasStore.getState().projects;
    trackDesktopProjectDeletions(projects);
    persistDesktopSnapshot(projects);
    await desktopSavePromise;
}

const canvasStorage: PersistStorage<CanvasStore> = {
    getItem: async (name) => {
        if (isDesktopApp()) {
            let projects: CanvasProject[];
            try {
                projects = (await window.infiniteCanvas.projects.list()) as CanvasProject[];
            } catch (error) {
                setDesktopPersistenceError(error instanceof Error ? error.message : "无法读取本地画布数据库");
                throw error;
            }
            const localProjects = projects.map(sanitizeDesktopProject);
            desktopPersistedProjectIds = new Set(localProjects.map((project) => project.id));
            const state = { projects: localProjects };
            queuedPersistState = state;
            return { state, version: 0 } as unknown as StorageValue<CanvasStore>;
        }
        await waitForUserStoreHydration();
        const localValue = await localForageStorage.getItem(name);
        const token = useUserStore.getState().token;
        const localParsed = localValue
            ? (JSON.parse(localValue) as StorageValue<CanvasStore>)
            : null;
        const localProjects =
            (localParsed?.state as PersistedCanvasState)?.projects || [];
        const separatedLocalProjects = await separateAgentSessions(localProjects);
        const localHasData = Array.isArray(separatedLocalProjects) && separatedLocalProjects.length > 0;

        if (token) {
            try {
                const [userConfig, remoteProjects] = await Promise.all([
                    fetchUserConfig(token),
                    listCanvasProjects(token),
                ]);
                accountCanvasSyncEnabled =
                    userConfig.syncCapabilities?.userData === true;

                if (accountCanvasSyncEnabled && localHasData) {
                    const projects = await reconcileCanvasProjects(
                        token,
                        remoteProjects,
                        separatedLocalProjects,
                    );

                    const nextState = { projects };
                    const parsed = {
                        state: nextState,
                        version: 0,
                    } as unknown as StorageValue<CanvasStore>;
                    queuedPersistState = nextState;
                    await localForageStorage.setItem(
                        name,
                        JSON.stringify(parsed),
                    );
                    return parsed;
                }

                if (
                    remoteProjects.length > 0 &&
                    (accountCanvasSyncEnabled || !localHasData)
                ) {
                    const nextState = { projects: await separateAgentSessions(remoteProjects) };
                    const parsed = {
                        state: nextState,
                        version: 0,
                    } as unknown as StorageValue<CanvasStore>;
                    queuedPersistState = nextState;
                    await localForageStorage.setItem(
                        name,
                        JSON.stringify(parsed),
                    );
                    return parsed;
                }
            } catch (error) {
                console.error(
                    "Failed to hydrate canvas projects from remote",
                    error,
                );
            }
        }

        if (!localParsed) return null;
        const nextState = { ...localParsed.state, projects: separatedLocalProjects };
        queuedPersistState = nextState as PersistedCanvasState;
        await localForageStorage.setItem(name, JSON.stringify({ ...localParsed, state: nextState }));
        return { ...localParsed, state: nextState };
    },

    setItem: (name, value) => {
        if (isDesktopApp() && suppressDesktopStorageWrite) return;
        const nextState = value.state as PersistedCanvasState;
        if (
            queuedPersistState &&
            queuedPersistState.projects === nextState.projects
        ) {
            return;
        }
        queuedPersistState = nextState;
        if (isDesktopApp()) {
            queueDesktopSave(nextState.projects);
            return;
        }
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            saveTimer = null;
            void localForageStorage.setItem(name, JSON.stringify(value));
        }, 400);
    },
    removeItem: (name) => isDesktopApp() ? window.infiniteCanvas.projects.deleteAll() : localForageStorage.removeItem(name),
};

export const useCanvasStore = create<CanvasStore>()(
    persist(
        (set, get) => ({
            hydrated: false,
            persistenceError: null,
            projects: [],
            createProject: (title = "未命名画布", options) => {
                const now = new Date().toISOString();
                const id = nanoid();
                const project: CanvasProject = {
                    id,
                    title,
                    createdAt: now,
                    updatedAt: now,
                    nodes: [],
                    connections: [],
                    chatSessions: [],
                    activeChatId: null,
                    agentConfig: options?.agentConfig || null,
                    autoTitlePending: true,
                    pendingAgentRequest: options?.pendingAgentRequest,
                    backgroundMode: "lines",
                    showImageInfo: false,
                    viewport: initialViewport,
                    sidePanel: DEFAULT_CANVAS_SIDE_PANEL,
                    agentPanel: options?.pendingAgentRequest ? { ...DEFAULT_CANVAS_AGENT_PANEL, open: true } : DEFAULT_CANVAS_AGENT_PANEL,
                };
                set((state) => ({
                    projects: [project, ...state.projects],
                }));
                queueProjectSave(project);
                return id;
            },
            importProject: (source) => {
                const now = new Date().toISOString();
                const nodes = (source.nodes || []).filter((node) => !isDesktopApp() || node.type !== CanvasNodeType.Director);
                const nodeIds = new Set(nodes.map((node) => node.id));
                const project: CanvasProject = {
                    id: nanoid(),
                    title: source.title || "导入画布",
                    createdAt: source.createdAt || now,
                    updatedAt: now,
                    nodes,
                    connections: (source.connections || []).filter((connection) => !isDesktopApp() || nodeIds.has(connection.fromNodeId) && nodeIds.has(connection.toNodeId)),
                    chatSessions: [],
                    activeChatId: null,
                    agentConfig: source.agentConfig || null,
                    autoTitlePending: false,
                    backgroundMode: source.backgroundMode || "lines",
                    showImageInfo: source.showImageInfo || false,
                    viewport: source.viewport || initialViewport,
                    sidePanel: source.sidePanel || DEFAULT_CANVAS_SIDE_PANEL,
                    agentPanel: source.agentPanel || DEFAULT_CANVAS_AGENT_PANEL,
                };
                set((state) => ({
                    projects: [project, ...state.projects],
                }));
                queueProjectSave(project);
                return project.id;
            },
            openProject: (id) =>
                get().projects.find((item) => item.id === id) || null,
            renameProject: (id, title) => {
                const project = get().projects.find(
                    (item) => item.id === id,
                );
                if (!project) return;
                const nextProject = {
                    ...project,
                    title: title.trim() || project.title,
                    autoTitlePending: false,
                    updatedAt: new Date().toISOString(),
                };
                set((state) => ({
                    projects: state.projects.map((item) =>
                        item.id === id ? nextProject : item,
                    ),
                }));
                queueProjectSave(nextProject);
            },
            deleteProjects: (ids) => {
                cancelProjectSaves(ids);
                void deleteImagePreviews(
                    get().projects
                        .filter((project) => ids.includes(project.id))
                        .flatMap((project) => project.nodes.map((node) => `canvas-node:${project.id}:${node.id}`)),
                );
                set((state) => ({
                    projects: state.projects.filter(
                        (project) => !ids.includes(project.id),
                    ),
                }));
            },
            updateProject: (id, patch) => {
                const project = get().projects.find(
                    (item) => item.id === id,
                );
                if (!project) return;
                if (Object.entries(patch).every(([key, value]) => project[key as keyof CanvasProject] === value)) return;
                const nextProject = {
                    ...project,
                    ...patch,
                    updatedAt: new Date().toISOString(),
                };
                set((state) => ({
                    projects: state.projects.map((item) =>
                        item.id === id ? nextProject : item,
                    ),
                }));
                queueProjectSave(nextProject);
                if (patch.nodes !== project.nodes || patch.connections !== project.connections) {
                    projectSyncChannel?.postMessage(nextProject);
                }
            },
            syncWithRemote: async (token, syncEnabled) => {
                if (isDesktopApp()) return;
                accountCanvasSyncEnabled = syncEnabled;
                if (!syncEnabled) return;
                const localProjects = get().projects;
                const remoteProjects = await listCanvasProjects(token).catch(
                    () => null,
                );
                if (!remoteProjects) return;
                const projects = await reconcileCanvasProjects(
                    token,
                    remoteProjects,
                    localProjects,
                );
                if (saveTimer) {
                    clearTimeout(saveTimer);
                    saveTimer = null;
                }
                const nextState = { projects };
                queuedPersistState = nextState;
                set(nextState);
                await localForageStorage.setItem(
                    CANVAS_STORE_KEY,
                    JSON.stringify({ state: nextState, version: 0 }),
                );
            },
            setSyncEnabled: (enabled) => {
                accountCanvasSyncEnabled = enabled;
            },
        }),
        {
            name: CANVAS_STORE_KEY,
            storage: canvasStorage,
            partialize: (state) =>
                ({
                    projects: state.projects.map((project) => ({ ...project, chatSessions: [], activeChatId: null })),
                }) as unknown as StorageValue<CanvasStore>["state"],
            onRehydrateStorage: () => () => {
                useCanvasStore.setState({ hydrated: true });
            },
        },
    ),
);

projectSyncChannel?.addEventListener("message", (event: MessageEvent<CanvasProject>) => {
    const incomingProject = event.data;
    if (!incomingProject?.id) return;
    useCanvasStore.setState((state) => ({
        projects: state.projects.map((project) => project.id === incomingProject.id ? incomingProject : project),
    }));
    window.dispatchEvent(new CustomEvent("canvas-project-sync", { detail: incomingProject }));
});

export function mergeCanvasProjects(
    remoteProjects: CanvasProject[],
    localProjects: CanvasProject[],
): CanvasProject[] {
    const projects = new Map<string, CanvasProject>();
    [...localProjects, ...remoteProjects].forEach((project) => {
        const previous = projects.get(project.id);
        if (
            !previous ||
            Date.parse(project.updatedAt || "") >=
            Date.parse(previous.updatedAt || "")
        ) {
            projects.set(project.id, project);
        }
    });
    return Array.from(projects.values()).sort(
        (a, b) =>
            Date.parse(b.updatedAt || "") -
            Date.parse(a.updatedAt || ""),
    );
}

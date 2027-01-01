import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { ApiError } from "@/services/api/request";

let token = "owner";
let remote = [];
let writes = 0;
let revision = 0;
const copy = (value) => structuredClone(value);
const fixture = () => ({ id: "canvas", title: "画布", createdAt: "v0", updatedAt: "v0", nodes: [], connections: [], chatSessions: [], activeChatId: null, agentConfig: null, autoTitlePending: false, backgroundMode: "lines", showImageInfo: false, viewport: { x: 0, y: 0, k: 1 }, sidePanel: { open: true, width: 280 }, agentPanel: { open: false, width: 390 } });
const api = {};
function databaseSave(_token, project, expected) {
    writes++;
    const current = remote.find((item) => item.id === project.id);
    if ((current?.updatedAt || "") !== expected) return Promise.reject(new ApiError("版本冲突", 409));
    const saved = { ...copy(project), updatedAt: `v${++revision}` };
    remote = [...remote.filter((item) => item.id !== saved.id), saved];
    return Promise.resolve(copy(saved));
}
const { taskFieldsFor, readCanvasEvents } = await import("@/services/api/canvas-tasks");
mock.module("@/services/api/canvas-tasks", () => ({
    taskFieldsFor,
    getCanvasProject: (...args) => api.get(...args),
    listCanvasProjects: (...args) => api.list(...args),
    saveCanvasProject: (...args) => api.save(...args),
    deleteCanvasProjects: (...args) => api.remove(...args),
}));
mock.module("@/stores/use-user-store", () => ({ useUserStore: { getState: () => ({ token }) } }));
mock.module("@/services/image-storage", () => ({ deleteImagePreviews: async () => {} }));
mock.module("../agent/agent-session-storage", () => ({ deleteAgentSessions: async () => {}, saveAgentSessions: async () => {} }));
const { useCanvasStore, saveCanvasProjectsNow, hasUnsavedCanvasProjects, canvasProjectsForCleanup } = await import("./use-canvas-store");
const state = () => useCanvasStore.getState();

beforeEach(async () => {
    state().reset(); token = "owner"; writes = 0; revision = 0; remote = [fixture()];
    api.list = async () => copy(remote);
    api.get = async (_token, id) => {
        const project = remote.find((item) => item.id === id);
        if (!project) throw new ApiError("画布已删除", 404);
        return copy(project);
    };
    api.save = databaseSave;
    api.remove = async (ids) => { remote = remote.filter((item) => !ids.includes(item.id)); };
    await state().loadProjects(token);
});
afterEach(() => state().reset());

test("reads database only and refreshes nodes without writing them back", async () => {
    expect(useCanvasStore.persist).toBeUndefined();
    remote[0] = { ...fixture(), updatedAt: "tablet", nodes: [{ id: "tablet-node" }] };
    await state().loadProjects(token);
    expect(state().openProject("canvas").nodes).toEqual([{ id: "tablet-node" }]);
    expect(writes).toBe(0);
    expect(hasUnsavedCanvasProjects()).toBe(false);
});
test("canvas events use the project login token and handle frames split across chunks", async () => {
    const originalFetch = globalThis.fetch;
    const fetchEvents = mock(() => new Response(new ReadableStream({
        start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode('event: ready\r\ndata: {}\r'));
            controller.enqueue(encoder.encode('\n\r\nevent: change\ndata: {"projectId":"canvas","updatedAt":"v1"}\n\n'));
            controller.close();
        },
    }), { headers: { "Content-Type": "text/event-stream" } }));
    globalThis.fetch = fetchEvents;
    try {
        const events = [];
        for await (const event of readCanvasEvents(token, new AbortController().signal)) events.push(event);
        const [url, options] = fetchEvents.mock.calls[0];
        expect(url).toBe("/api/v1/canvas/events");
        expect(options.headers.Authorization).toBe(`Bearer ${token}`);
        expect(options.credentials).toBe("same-origin");
        expect(events).toEqual(["ready", { projectId: "canvas", updatedAt: "v1" }]);
    } finally {
        globalThis.fetch = originalFetch;
    }
});
test("background sync adds, updates and removes MCP projects without saving", async () => {
    remote.push({ ...fixture(), id: "mcp" });
    await state().reloadProject("mcp", true);
    expect(state().projects.map(({ id }) => id)).toEqual(["mcp", "canvas"]);
    remote[1] = { ...remote[1], updatedAt: "v1", nodes: [{ id: "script" }] };
    await state().reloadProject("mcp", true);
    expect(state().openProject("mcp").nodes).toEqual([{ id: "script" }]);
    remote.pop();
    await state().reloadProject("mcp", true);
    expect(state().projects.map(({ id }) => id)).toEqual(["canvas"]);
    expect(writes).toBe(0);
});
test("a delayed background snapshot cannot overwrite an edit made during the read", async () => {
    remote[0].updatedAt = "v1";
    const reading = state().reloadProject("canvas", true);
    state().updateProject("canvas", { title: "正在编辑" });
    await expect(reading).rejects.toThrow("画布同步期间发生了改动");
    expect(state().openProject("canvas").title).toBe("正在编辑");
    expect(hasUnsavedCanvasProjects()).toBe(true);
});
test("creates and saves nodes to the database", async () => {
    const id = state().createProject("新画布");
    state().updateProject(id, { nodes: [{ id: "new-node" }] });
    await saveCanvasProjectsNow(token);
    expect(remote.find((project) => project.id === id).nodes).toEqual([{ id: "new-node" }]);
    expect(state().saveStatus[id].state).toBe("saved");
});
test("rejects an old page, keeps its edits in memory, and reloads explicitly", async () => {
    state().updateProject("canvas", { nodes: [{ id: "desktop" }] });
    remote[0] = { ...fixture(), updatedAt: "tablet", nodes: [{ id: "tablet" }] };
    await expect(saveCanvasProjectsNow(token)).rejects.toThrow("版本冲突");
    expect(state().saveStatus.canvas.state).toBe("conflict");
    await state().reloadProject("canvas", true);
    expect(state().openProject("canvas").nodes[0].id).toBe("desktop");
    await state().loadProjects(token);
    expect(state().openProject("canvas").nodes[0].id).toBe("desktop");
    expect(remote[0].nodes[0].id).toBe("tablet");
    await state().reloadProject("canvas");
    expect(state().openProject("canvas").nodes[0].id).toBe("tablet");
    expect(hasUnsavedCanvasProjects()).toBe(false);
});
test("failed saves stay unsaved and can be retried", async () => {
    api.save = async () => { throw new Error("断网"); };
    state().updateProject("canvas", { title: "尚未保存" });
    await expect(saveCanvasProjectsNow(token)).rejects.toThrow("断网");
    expect(state().saveStatus.canvas.state).toBe("error");
    expect(hasUnsavedCanvasProjects()).toBe(true);
    api.save = databaseSave;
    await saveCanvasProjectsNow(token);
    expect(remote[0].title).toBe("尚未保存");
    expect(hasUnsavedCanvasProjects()).toBe(false);
});
test("a delayed list response cannot undo a save or resurrect a deletion", async () => {
    let finish;
    const old = copy(remote);
    api.list = () => new Promise((resolve) => { finish = resolve; });
    const reading = state().loadProjects(token);
    state().updateProject("canvas", { title: "已保存" });
    await saveCanvasProjectsNow(token);
    finish(old); await reading;
    expect(state().openProject("canvas").title).toBe("已保存");
    const readingAgain = state().loadProjects(token);
    await state().deleteProjects(["canvas"]);
    finish(old); await readingAgain;
    expect(state().openProject("canvas")).toBeNull();
});
test("deletion failures retain the project", async () => {
    api.remove = async () => { throw new Error("删除失败"); };
    await expect(state().deleteProjects(["canvas"])).rejects.toThrow("删除失败");
    expect(state().projects).toHaveLength(1);
});
test("annotation commits retain edits made while saving", async () => {
    let finish;
    let started;
    const waiting = new Promise((resolve) => { started = resolve; });
    api.save = (...args) => new Promise((resolve, reject) => {
        finish = () => databaseSave(...args).then(resolve, reject);
        started();
    });
    const committing = state().commitProject("canvas", () => ({ nodes: [{ id: "annotation" }] }));
    await waiting;
    state().updateProject("canvas", { title: "同时改名" });
    api.save = databaseSave;
    await finish(); await committing;
    expect(remote[0].nodes[0].id).toBe("annotation");
    expect(remote[0].title).toBe("同时改名");
    expect(hasUnsavedCanvasProjects()).toBe(false);
});
test("a previous account response cannot populate a new session", async () => {
    let finish;
    api.list = () => new Promise((resolve) => { finish = resolve; });
    const reading = state().loadProjects(token);
    state().reset(); token = "other";
    finish([fixture()]); await reading;
    expect(state().projects).toHaveLength(0);
    expect(state().hydrated).toBe(false);
});

test("cleanup protects both database references and unsaved edits", async () => {
    remote[0].nodes = [{ id: "remote-image", metadata: { storageKey: "server:still-used" } }];
    state().updateProject("canvas", { nodes: [{ id: "new-image", metadata: { storageKey: "server:pending" } }] });
    const projects = await canvasProjectsForCleanup();
    expect(projects.flatMap((project) => project.nodes.map((node) => node.metadata.storageKey))).toEqual(["server:still-used", "server:pending"]);
    api.list = async () => { throw new Error("断网"); };
    await expect(canvasProjectsForCleanup()).rejects.toThrow("断网");
});

test("concurrent reloadProject does not make loadProjects drop a newly created MCP project", async () => {
    let finishList;
    api.list = () => new Promise((resolve) => { finishList = resolve; });
    remote = [
        { ...fixture(), updatedAt: "v1", nodes: [{ id: "updated-node" }] },
        { ...fixture(), id: "mcp-new", title: "MCP 新画布", updatedAt: "v1" },
    ];
    const listSnapshot = copy(remote);
    const loadingList = state().loadProjects(token);
    await state().reloadProject("canvas", true);
    expect(state().openProject("canvas").nodes).toEqual([{ id: "updated-node" }]);
    finishList(listSnapshot);
    await loadingList;
    expect(state().projects.map(({ id }) => id)).toContain("mcp-new");
    expect(state().openProject("mcp-new").title).toBe("MCP 新画布");
});

test("viewport-only save avoids 409 conflict lock and keeps local viewport while syncing MCP nodes", async () => {
    state().updateProject("canvas", { viewport: { x: 120, y: -40, k: 1.2 } });
    remote[0] = { ...fixture(), updatedAt: "mcp-v2", nodes: [{ id: "mcp-node" }] };
    await saveCanvasProjectsNow(token);
    expect(state().saveStatus.canvas).toBeUndefined();
    expect(state().openProject("canvas").nodes).toEqual([{ id: "mcp-node" }]);
    expect(state().openProject("canvas").viewport).toEqual({ x: 120, y: -40, k: 1.2 });
});

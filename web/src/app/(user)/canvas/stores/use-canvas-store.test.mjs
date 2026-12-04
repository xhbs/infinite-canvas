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
mock.module("@/services/api/canvas-tasks", () => ({ listCanvasProjects: (...args) => api.list(...args), saveCanvasProject: (...args) => api.save(...args), deleteCanvasProjects: (...args) => api.remove(...args) }));
mock.module("@/stores/use-user-store", () => ({ useUserStore: { getState: () => ({ token }) } }));
mock.module("@/services/image-storage", () => ({ deleteImagePreviews: async () => {} }));
mock.module("../agent/agent-session-storage", () => ({ deleteAgentSessions: async () => {}, saveAgentSessions: async () => {} }));
const { useCanvasStore, saveCanvasProjectsNow, hasUnsavedCanvasProjects, canvasProjectsForCleanup } = await import("./use-canvas-store");
const state = () => useCanvasStore.getState();

beforeEach(async () => {
    state().reset(); token = "owner"; writes = 0; revision = 0; remote = [fixture()];
    api.list = async () => copy(remote);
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

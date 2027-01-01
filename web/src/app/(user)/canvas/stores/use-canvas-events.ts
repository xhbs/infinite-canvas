"use client";

import { useEffect } from "react";
import { getCanvasVersions, readCanvasEvents } from "@/services/api/canvas-tasks";
import { useCanvasStore } from "./use-canvas-store";

const fallbackInterval = 3000;
// 服务端每 15 秒发一次心跳，连续漏掉两次时重建连接。
const streamTimeout = 30000;

function createScopedSignal(parent: AbortSignal, timeoutMs: number) {
    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    if (parent.aborted) {
        controller.abort();
        return { signal: controller.signal, cleanup: () => {} };
    }
    parent.addEventListener("abort", onParentAbort, { once: true });
    const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
    return {
        signal: controller.signal,
        cleanup: () => {
            window.clearTimeout(timeoutId);
            parent.removeEventListener("abort", onParentAbort);
        },
    };
}

export function useCanvasEvents(projectId?: string) {
    const token = useCanvasStore((state) => state.hydrated ? state.ownerToken : null);
    useEffect(() => {
        if (token === null) return;
        const lifetime = new AbortController();
        const pending = new Map<string, string | null>();
        // 冲突时只合入任务结果，本地保存基线不能前进，另记已经读取的远端版本。
        const conflictVersions = new Map<string, string | null>();
        let syncing = false;
        let checking = false;
        let queuedCheck = false;
        let needsCheck = false;
        let ready = false;
        let connecting = false;
        let immediateReconnect = false;
        let connection: AbortController | null = null;
        let reconnectTimer: number | undefined;
        let lastEvent = Date.now();
        let retryDelay = 1500;

        // 同一画布最多一个读取请求，读取期间的连续通知只保留最后一个版本。
        const sync = async () => {
            if (syncing || lifetime.signal.aborted) return;
            syncing = true;
            try {
                for (const [id, version] of pending) {
                    const state = useCanvasStore.getState();
                    const status = state.saveStatus[id]?.state;
                    if (status === "saving") continue;
                    pending.delete(id);
                    if ((state.openProject(id)?.updatedAt ?? null) === version) continue;
                    const unsaved = status === "conflict" || status === "error";
                    if (unsaved && conflictVersions.get(id) === version) continue;
                    const scoped = createScopedSignal(lifetime.signal, streamTimeout);
                    try {
                        await state.reloadProject(id, true, scoped.signal);
                        if (unsaved) conflictVersions.set(id, version);
                    } catch {
                        needsCheck = true;
                    } finally {
                        scoped.cleanup();
                    }
                }
            } finally {
                syncing = false;
            }
        };
        const unsubscribe = useCanvasStore.subscribe((state, previous) => {
            if (pending.size && state.saveStatus !== previous.saveStatus) void sync();
        });

        const checkVersions = async () => {
            if (lifetime.signal.aborted) return;
            if (checking) {
                queuedCheck = true;
                return;
            }
            checking = true;
            queuedCheck = false;
            needsCheck = false;
            const scoped = createScopedSignal(lifetime.signal, streamTimeout);
            try {
                const versions = await getCanvasVersions(token, projectId, scoped.signal);
                if (lifetime.signal.aborted) return;
                const remote = new Map(versions.map(({ id, updatedAt }) => [id, updatedAt]));
                for (const local of useCanvasStore.getState().projects) {
                    if (projectId && local.id !== projectId) continue;
                    const version = remote.get(local.id) ?? null;
                    if (version !== local.updatedAt) pending.set(local.id, version);
                    remote.delete(local.id);
                }
                for (const [id, version] of remote) pending.set(id, version);
                void sync();
            } catch {
                needsCheck = true;
            } finally {
                scoped.cleanup();
                checking = false;
                if (queuedCheck && !lifetime.signal.aborted && document.visibilityState !== "hidden") {
                    queuedCheck = false;
                    void checkVersions();
                }
            }
        };

        const connect = async () => {
            if (lifetime.signal.aborted || connecting) return;
            connecting = true;
            const current = new AbortController();
            connection = current;
            lastEvent = Date.now();
            try {
                for await (const event of readCanvasEvents(token, current.signal)) {
                    if (lifetime.signal.aborted) return;
                    lastEvent = Date.now();
                    if (event === "ready") {
                        ready = true;
                        retryDelay = 1500;
                        void checkVersions();
                    } else if (event !== "heartbeat" && (!projectId || projectId === event.projectId)) {
                        pending.set(event.projectId, event.updatedAt);
                        void sync();
                    }
                }
            } catch {
                // 连接失败和正常断流都走重连，期间由版本检查补齐改动。
            } finally {
                current.abort();
                if (connection === current) connection = null;
                connecting = false;
                ready = false;
                if (!lifetime.signal.aborted) {
                    const reconnectNow = immediateReconnect;
                    immediateReconnect = false;
                    if (reconnectNow) {
                        void connect();
                    } else {
                        reconnectTimer = window.setTimeout(connect, retryDelay);
                        retryDelay = Math.min(retryDelay * 2, streamTimeout);
                    }
                }
            }
        };

        const wake = () => {
            if (lifetime.signal.aborted || document.visibilityState === "hidden") return;
            retryDelay = 1500;
            void checkVersions();
            if (connecting) {
                if (!ready || Date.now() - lastEvent > 10000) {
                    immediateReconnect = true;
                    connection?.abort();
                }
            } else {
                window.clearTimeout(reconnectTimer);
                void connect();
            }
        };

        void checkVersions();
        void connect();
        document.addEventListener("visibilitychange", wake);
        window.addEventListener("pageshow", wake);
        window.addEventListener("focus", wake);
        window.addEventListener("online", wake);
        const timer = window.setInterval(() => {
            if (connecting && Date.now() - lastEvent > streamTimeout) connection?.abort();
            if (pending.size) void sync();
            if ((!ready || needsCheck) && document.visibilityState !== "hidden") void checkVersions();
        }, fallbackInterval);
        return () => {
            lifetime.abort();
            connection?.abort();
            unsubscribe();
            document.removeEventListener("visibilitychange", wake);
            window.removeEventListener("pageshow", wake);
            window.removeEventListener("focus", wake);
            window.removeEventListener("online", wake);
            pending.clear();
            window.clearTimeout(reconnectTimer);
            window.clearInterval(timer);
        };
    }, [token, projectId]);
}

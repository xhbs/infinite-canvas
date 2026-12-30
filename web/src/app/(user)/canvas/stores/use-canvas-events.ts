"use client";

import { useEffect } from "react";
import { useCanvasStore } from "./use-canvas-store";
import { useUserStore } from "@/stores/use-user-store";

type CanvasEvent = { projectId?: string; updatedAt?: string };

export function useCanvasEvents(projectId: string, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let controller: AbortController | undefined;
    let syncPending = false;
    let syncTimer: number | undefined;
    const scheduleSync = (delay = 0) => {
      if (stopped || syncTimer !== undefined) return;
      syncTimer = window.setTimeout(() => {
        syncTimer = undefined;
        const state = useCanvasStore.getState();
        const status = state.saveStatus[projectId]?.state;
        if (status === "saving") {
          scheduleSync(500);
          return;
        }
        if (status === "error" || status === "conflict") return;
        syncPending = false;
        void state.reloadProject(projectId).catch(() => {
          syncPending = true;
          scheduleSync(1000);
        });
      }, delay);
    };
    const unsubscribe = useCanvasStore.subscribe((state, previous) => {
      if (
        syncPending &&
        previous.saveStatus[projectId]?.state !==
          state.saveStatus[projectId]?.state
      ) {
        scheduleSync();
      }
    });
    const connect = async () => {
      while (!stopped) {
        if (!useUserStore.getState().user) return;
        const currentController = new AbortController();
        controller = currentController;
        try {
          const response = await fetch("/api/v1/canvas/events", {
            credentials: "same-origin",
            headers: { Accept: "text/event-stream" },
            cache: "no-store",
            signal: currentController.signal,
          });
          if (!response.ok || !response.body)
            throw new Error("画布事件连接失败");
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          while (!stopped) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder
              .decode(value, { stream: true })
              .replace(/\r\n/g, "\n");
            const messages = buffer.split("\n\n");
            buffer = messages.pop() || "";
            for (const message of messages) {
              const event = message.match(/^event:\s*(.+)$/m)?.[1];
              if (event === "ready") {
                syncPending = true;
                scheduleSync();
                continue;
              }
              if (event !== "change") continue;
              const data = message.match(/^data:\s*(.+)$/m)?.[1];
              if (!data) continue;
              let change: CanvasEvent;
              try {
                change = JSON.parse(data) as CanvasEvent;
              } catch {
                continue;
              }
              if (change.projectId !== projectId || !change.updatedAt) continue;
              const current = useCanvasStore.getState().openProject(projectId);
              if (!current || current.updatedAt === change.updatedAt) continue;
              syncPending = true;
              scheduleSync();
            }
          }
        } catch {
          if (stopped || currentController.signal.aborted) return;
        } finally {
          controller = undefined;
        }
        if (!stopped)
          await new Promise((resolve) => window.setTimeout(resolve, 1500));
      }
    };
    void connect();
    return () => {
      stopped = true;
      controller?.abort();
      unsubscribe();
      if (syncTimer !== undefined) window.clearTimeout(syncTimer);
    };
  }, [enabled, projectId]);
}

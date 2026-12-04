import { useEffect, useState } from "react";

import CanvasProjectsPage from "@/app/(user)/canvas/page";
import CanvasClientPage from "@/app/(user)/canvas/[id]/canvas-client-page";
import ImagePage from "@/app/(user)/image/page";
import { CanvasDesktopRouteProvider, type CanvasDesktopRoute } from "@/app/(user)/canvas/desktop-router";
import { flushCanvasPersistence, useCanvasStore } from "@/app/(user)/canvas/stores/use-canvas-store";
import { flushDesktopConfigPersistence, useConfigStore } from "@/stores/use-config-store";
import { DesktopProviders } from "./desktop-providers";
import { AppConfigModal } from "@/components/layout/app-config-modal";
import { DesktopUserStatusActions } from "@/components/layout/desktop-user-status-actions";
import { connectDesktopMcp } from "./mcp-client";

function currentRoute(): CanvasDesktopRoute {
    const path = window.location.hash.slice(1) || "/canvas";
    const projectMatch = path.match(/^\/canvas\/([^/]+)$/);
    return {
        page: path === "/image" ? "image" : "canvas",
        projectId: projectMatch ? decodeURIComponent(projectMatch[1]) : null,
        push: pushRoute,
        replace: replaceRoute,
    };
}

function pushRoute(path: string) {
    window.location.hash = path.startsWith("#") ? path.slice(1) : path;
}

function replaceRoute(path: string) {
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${path.replace(/^#?/, "")}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
}

export function DesktopApp() {
    const [route, setRoute] = useState(currentRoute);
    useEffect(connectDesktopMcp, []);

    useEffect(() => {
        if (!window.location.hash) window.location.hash = "/canvas";
        const onRouteChange = () => setRoute(currentRoute());
        window.addEventListener("hashchange", onRouteChange);
        return () => window.removeEventListener("hashchange", onRouteChange);
    }, []);

    useEffect(() => window.infiniteCanvas.lifecycle.onFlushRequested(() => {
        void Promise.all([flushCanvasPersistence(), flushDesktopConfigPersistence()])
            .then(() => window.infiniteCanvas.lifecycle.acknowledgeFlush(true))
            .catch(() => window.infiniteCanvas.lifecycle.acknowledgeFlush(false));
    }), []);

    return (
        <DesktopProviders>
            <div className="desktop-app-shell h-dvh w-full overflow-hidden">
                <div className="desktop-window-drag-region fixed left-0 top-0 z-[3000] h-8 w-[calc(100%-138px)]" />
                <CanvasDesktopRouteProvider value={route}>
                    {route.page === "image" ? <ImagePage /> : route.projectId ? <CanvasClientPage key={route.projectId} projectId={route.projectId} /> : <CanvasProjectsPage />}
                    <AppConfigModal />
                    {route.page === "canvas" && !route.projectId && <div className="fixed bottom-4 right-4"><DesktopUserStatusActions /></div>}
                    <DesktopPersistenceNotice />
                </CanvasDesktopRouteProvider>
            </div>
        </DesktopProviders>
    );
}

function DesktopPersistenceNotice() {
    const projectError = useCanvasStore((state) => state.persistenceError);
    const configError = useConfigStore((state) => state.persistenceError);
    const errors = [projectError, configError].filter((value): value is string => Boolean(value));
    if (!errors.length) return null;

    return (
        <div role="alert" aria-live="assertive" className="fixed bottom-4 left-1/2 z-[2200] max-w-[min(720px,calc(100vw-32px))] -translate-x-1/2 rounded-lg border border-red-500/40 bg-red-950/95 px-4 py-3 text-sm text-red-100 shadow-xl">
            {errors.map((error) => <p key={error}>本地保存失败：{error}</p>)}
        </div>
    );
}


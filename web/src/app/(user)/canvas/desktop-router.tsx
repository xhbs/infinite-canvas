"use client";

import { createContext, useContext, type ReactNode } from "react";

export type CanvasDesktopRoute = {
    page: "canvas" | "image";
    projectId: string | null;
    push: (path: string) => void;
    replace: (path: string) => void;
};

const CanvasDesktopRouteContext = createContext<CanvasDesktopRoute | null>(null);

export function CanvasDesktopRouteProvider({ value, children }: { value: CanvasDesktopRoute; children: ReactNode }) {
    return <CanvasDesktopRouteContext.Provider value={value}>{children}</CanvasDesktopRouteContext.Provider>;
}

export function useCanvasDesktopRouter() {
    const route = useContext(CanvasDesktopRouteContext);
    if (!route) throw new Error("画布路由必须位于桌面路由上下文中");
    return route;
}

export function useCanvasDesktopProjectId() {
    return useCanvasDesktopRouter().projectId || "";
}

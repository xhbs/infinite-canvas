"use client";

import { useEffect, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";

import { AppTopNav } from "@/components/layout/app-top-nav";
import { fetchUserConfig } from "@/services/api/user-config";
import { useUserStore } from "@/stores/use-user-store";
import { hasUnsavedCanvasProjects, useCanvasStore } from "./canvas/stores/use-canvas-store";
import { CanvasStorageStatus } from "./canvas/components/canvas-storage-status";

const protectedPrefixes = ["/asset-library", "/canvas"];

export default function UserLayout({ children }: { children: ReactNode }) {
    const pathname = usePathname();
    const router = useRouter();
    const user = useUserStore((state) => state.user);
    const token = useUserStore((state) => state.token);
    const isReady = useUserStore((state) => state.isReady);
    const canvasReady = useCanvasStore((state) => state.hydrated && state.ownerToken === token);
    const isProtectedPage = protectedPrefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

    useEffect(() => {
        if (!isReady || !isProtectedPage || user) return;
        router.replace(`/login?redirect=${encodeURIComponent(pathname)}`);
    }, [isProtectedPage, isReady, pathname, router, user]);

    useEffect(() => {
        if (!isReady) return;
        if (!token || !user) {
            useCanvasStore.getState().reset();
            return;
        }
        const refresh = () => {
            if (document.visibilityState !== "hidden") void useCanvasStore.getState().loadProjects(token).catch(() => undefined);
        };
        const beforeUnload = (event: BeforeUnloadEvent) => {
            if (!hasUnsavedCanvasProjects()) return;
            event.preventDefault();
            event.returnValue = "";
        };
        refresh();
        const timer = window.setInterval(refresh, 3000);
        window.addEventListener("focus", refresh);
        window.addEventListener("online", refresh);
        window.addEventListener("beforeunload", beforeUnload);
        document.addEventListener("visibilitychange", refresh);
        return () => {
            clearInterval(timer);
            window.removeEventListener("focus", refresh);
            window.removeEventListener("online", refresh);
            window.removeEventListener("beforeunload", beforeUnload);
            document.removeEventListener("visibilitychange", refresh);
        };
    }, [isReady, token, user?.id]);

    useEffect(() => {
        if (!isReady) return;
        if (!user) {
            void import("@/stores/use-asset-store").then(({ useAssetStore }) => {
                if (!useUserStore.getState().token) useAssetStore.getState().stopAccountAssetSync();
            });
            return;
        }
        if (!token) return;
        let canceled = false;
        fetchUserConfig(token).then(async (config) => {
            if (canceled || useUserStore.getState().token !== token) return;
            const { useAssetStore } = await import("@/stores/use-asset-store");
            if (canceled || useUserStore.getState().token !== token) return;
            await useAssetStore.getState().hydrateAccountAssets(token, config.syncCapabilities?.assets === true);
        }).catch(() => { });
        return () => { canceled = true; };
    }, [isReady, token, user?.id]);

    return (
        <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
            <AppTopNav />
            {user && pathname.startsWith("/canvas") ? <CanvasStorageStatus /> : null}
            <div className="min-h-0 flex-1 overflow-hidden">{isProtectedPage && (!isReady || !user) ? null : pathname.startsWith("/canvas") && !canvasReady ? <div className="p-6 text-sm text-muted-foreground">正在从电脑读取画布…</div> : children}</div>
        </div>
    );
}

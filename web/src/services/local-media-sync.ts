"use client";

import localforage from "localforage";
import { collectBrowserMedia, replaceMediaReferences, type MediaStorageReference, type StoredMediaReference } from "@/lib/media-storage-references";
import { localStorageFileExists, uploadLocalStorageFile } from "@/services/api/storage";
import { fetchUserConfig } from "@/services/api/user-config";
import { clearStorageConfigCache, getImageBlob, getProxyUrl, loadStorageConfig, resolveImageUrl } from "@/services/image-storage";
import { getMediaBlob, resolveMediaUrl } from "@/services/file-storage";
import { useUserStore } from "@/stores/use-user-store";

const receipts = localforage.createInstance({ name: "infinite-canvas", storeName: "local_media_sync" });
export type LocalMediaSyncProgress = { done: number; total: number };
export type LocalMediaSyncResult = { synced: number; failures: string[] };
let running: Promise<LocalMediaSyncResult> | null = null;

export function syncBrowserMedia(onProgress: (progress: LocalMediaSyncProgress) => void) {
    if (running) return running;
    running = sync(onProgress).finally(() => { running = null; });
    return running;
}

async function sync(onProgress: (progress: LocalMediaSyncProgress) => void): Promise<LocalMediaSyncResult> {
    const { token, user } = useUserStore.getState();
    if (!token || !user) throw new Error("请先登录，再同步本机素材；平板需登录同一账号");
    const assertAccount = () => {
        if (useUserStore.getState().token !== token || useUserStore.getState().user?.id !== user.id) throw new Error("登录状态已变化，请在原账号重新同步");
    };
    clearStorageConfigCache();
    const [config, account, canvasModule, assetModule] = await Promise.all([
        loadStorageConfig(), fetchUserConfig(token),
        import("@/app/(user)/canvas/stores/use-canvas-store"), import("@/stores/use-asset-store"),
    ]);
    if (config.mode !== "server_local") throw new Error("当前未启用本机素材存储，请先更新并重启后端服务");
    if (!account.syncCapabilities?.userData || !account.syncCapabilities?.assets) throw new Error("当前账号未启用画布和素材同步");
    const { useCanvasStore, saveCanvasProjectsNow } = canvasModule;
    const { useAssetStore, waitForAccountAssets } = assetModule;
    await Promise.all([
        useCanvasStore.getState().loadProjects(token),
        useAssetStore.persist.hasHydrated() ? Promise.resolve() : new Promise<void>((resolve) => {
            const unsubscribe = useAssetStore.persist.onFinishHydration(() => { unsubscribe(); resolve(); });
        }),
    ]);
    await useAssetStore.getState().hydrateAccountAssets(token, true);
    await waitForAccountAssets(token);
    assertAccount();
    const references = collectBrowserMedia([useCanvasStore.getState().projects, useAssetStore.getState().assets]);
    // Process keyed files before their cover URLs, so each file is uploaded once.
    const entries = [...references].sort((a, b) => Number(Boolean(b[1].storageKey)) - Number(Boolean(a[1].storageKey)));
    const replacements = new Map<string, StoredMediaReference>();
    const failures: string[] = [];
    let synced = 0;
    let done = 0;
    onProgress({ done: 0, total: entries.length });
    for (const [source, reference] of entries) {
        assertAccount();
        try {
            let uploaded = replacements.get(source) || (reference.url ? replacements.get(reference.url) : undefined);
            if (!uploaded) {
                const receiptKey = `${user.id}:${source}`;
                const receipt = await receipts.getItem<StoredMediaReference>(receiptKey);
                if (receipt && await localStorageFileExists(receipt.storageKey)) uploaded = receipt;
                if (!uploaded) {
                    const blob = await readBrowserMedia(reference);
                    assertAccount();
                    uploaded = await uploadLocalStorageFile(token, blob);
                    assertAccount();
                    // Retain upload receipts and original blobs so metadata failures are retryable.
                    await receipts.setItem(receiptKey, uploaded);
                }
                synced += 1;
            }
            replacements.set(source, uploaded);
            if (reference.url) replacements.set(reference.url, uploaded);
        } catch (error) {
            assertAccount();
            failures.push(`${reference.storageKey || "浏览器素材"}：${error instanceof Error ? error.message : "同步失败"}`);
        }
        onProgress({ done: ++done, total: entries.length });
    }
    assertAccount();
    for (const project of useCanvasStore.getState().projects) {
        if (replaceMediaReferences(project, replacements) === project) continue;
        await useCanvasStore.getState().commitProject(project.id, (latest) => {
            assertAccount();
            return replaceMediaReferences(latest, replacements);
        });
    }
    assertAccount();
    useAssetStore.setState((state) => ({ assets: state.assets.map((asset) => {
        const updated = replaceMediaReferences(asset, replacements);
        return updated === asset ? asset : { ...updated, updatedAt: new Date().toISOString() };
    }) }));
    // Wait for metadata persistence too; a successful file upload alone is not a completed sync.
    await Promise.all([saveCanvasProjectsNow(token), useAssetStore.getState().syncAccountAssets(token)]);
    assertAccount();
    return { synced, failures };
}

async function readBrowserMedia(reference: MediaStorageReference) {
    const { storageKey, url } = reference;
    if (storageKey) {
        const blob = await getImageBlob(storageKey) || await getMediaBlob(storageKey);
        if (blob) return blob;
    }
    const source = storageKey
        ? await (storageKey.startsWith("image:") ? resolveImageUrl(storageKey, url) : resolveMediaUrl(storageKey, url))
        : url;
    if (!source) throw new Error("找不到文件，请在原来能显示素材的浏览器和访问地址同步");
    const response = await fetch(getProxyUrl(source));
    if (!response.ok) throw new Error(`读取素材失败：${response.status}`);
    const blob = await response.blob();
    if (!blob.size || /^(text\/|application\/json)/i.test(blob.type)) throw new Error("未取得有效的素材文件");
    return blob;
}

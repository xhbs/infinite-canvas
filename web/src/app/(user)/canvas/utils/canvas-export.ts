import { saveAs } from "file-saver";

import { createZip } from "@/lib/zip";
import { getMediaBlob, resolveMediaUrl } from "@/services/file-storage";
import { getImageBlob, getProxyUrl, resolveImageUrl } from "@/services/image-storage";
import { assertCanvasImageAnnotationsReady } from "@/services/canvas-image-annotation-guard";
import { CanvasNodeType } from "../types";
import type { CanvasExportAsset, CanvasExportFile } from "../export-types";
import type { CanvasProject } from "../stores/use-canvas-store";

export async function exportCanvasProjects(projects: CanvasProject[], fileName = "无限画布") {
    const zipFiles: { name: string; data: BlobPart }[] = [];
    const exportedProjects = await Promise.all(
        projects.map(async (project) => {
            const imageNodes = project.nodes.filter((node) => node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Panorama || node.type === CanvasNodeType.Draft && node.metadata?.draft?.completed);
            assertCanvasImageAnnotationsReady(imageNodes.map((node) => ({ id: node.id, storageKey: node.metadata?.storageKey, dataUrl: node.metadata?.content, annotationStatus: node.metadata?.annotationStatus })));
            const imageStorageKeys = new Set(imageNodes.flatMap((node) => [node.metadata?.storageKey, node.metadata?.annotationDocument?.source.storageKey, ...(node.metadata?.annotationDocument?.batches.flatMap((batch) => batch.image?.storageKey ? [batch.image.storageKey] : []) || [])].filter((key): key is string => Boolean(key))));
            const files: CanvasExportAsset[] = [];
            await Promise.all(
                collectStorageKeys(project).map(async (storageKey) => {
                    let blob = storageKey.startsWith("image:") ? await getImageBlob(storageKey) : await getMediaBlob(storageKey);
                    if (!blob) {
                        const url = imageStorageKeys.has(storageKey) ? await resolveImageUrl(storageKey, "") : await resolveMediaUrl(storageKey, "");
                        if (url) {
                            const response = await fetch(getProxyUrl(url));
                            if (response.ok) blob = await response.blob();
                        }
                    }
                    if (!blob) throw new Error(`导出失败：找不到媒体文件 ${storageKey}`);
                    const path = `projects/${project.id}/files/${safeFileName(storageKey)}.${fileExtension(blob.type, storageKey)}`;
                    files.push({ storageKey, path, mimeType: blob.type || "application/octet-stream", bytes: blob.size });
                    zipFiles.push({ name: path, data: blob });
                }),
            );
            return { project, files };
        }),
    );

    const data: CanvasExportFile = { app: "infinite-canvas", version: 3, exportedAt: new Date().toISOString(), projects: exportedProjects };
    const zip = await createZip([{ name: "projects.json", data: JSON.stringify(data, null, 2) }, ...zipFiles]);
    saveAs(zip, `${safeFileName(fileName)}.zip`);
}

function collectStorageKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return [...keys];
    if ("storageKey" in value && typeof value.storageKey === "string" && value.storageKey.includes(":")) keys.add(value.storageKey);
    Object.values(value).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectStorageKeys(child, keys)) : collectStorageKeys(item, keys)));
    return [...keys];
}

function safeFileName(value: string) {
    return value.replace(/[\\/:*?"<>|]/g, "_");
}

function fileExtension(mimeType: string, storageKey: string) {
    if (mimeType.includes("png")) return "png";
    if (mimeType.includes("jpeg")) return "jpg";
    if (mimeType.includes("webp")) return "webp";
    if (mimeType.includes("gif")) return "gif";
    if (mimeType.includes("mp4")) return "mp4";
    if (mimeType.includes("webm")) return "webm";
    return storageKey.startsWith("image:") ? "png" : "bin";
}

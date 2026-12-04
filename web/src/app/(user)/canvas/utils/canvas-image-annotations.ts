import type { CanvasAnnotationDocument, CanvasAnnotationVersion, CanvasDraftElement, CanvasDraftLayer, CanvasNodeData } from "../types";
import { drawElement, renderDraft } from "./canvas-drawing";

export function annotationDocumentForNode(node: CanvasNodeData): CanvasAnnotationDocument {
    const existing = node.metadata?.annotationDocument;
    if (existing) return { ...existing, source: { ...existing.source, content: existing.source.storageKey || existing.source.content.startsWith("blob:") || existing.source.content.startsWith("data:") ? "" : existing.source.content } };
    const elements = node.metadata?.annotations || [];
    const batchId = "legacy-annotations";
    const versionId = elements.length ? "version-legacy" : "version-0";
    return {
        source: {
            content: node.metadata?.storageKey || node.metadata?.content?.startsWith("blob:") || node.metadata?.content?.startsWith("data:") ? "" : node.metadata?.content || "",
            storageKey: node.metadata?.storageKey,
            mimeType: node.metadata?.mimeType,
            width: node.metadata?.naturalWidth,
            height: node.metadata?.naturalHeight,
            bytes: node.metadata?.bytes,
        },
        batches: elements.length ? [{ id: batchId, createdAt: "", elements }] : [],
        versions: elements.length
            ? [{ id: "version-0", createdAt: "", activeBatchIds: [], summary: "原图" }, { id: versionId, createdAt: "", activeBatchIds: [batchId], summary: "已有标注" }]
            : [{ id: versionId, createdAt: "", activeBatchIds: [], summary: "原图" }],
        currentVersionId: versionId,
    };
}

export function currentAnnotationVersion(document: CanvasAnnotationDocument) {
    if (!Array.isArray(document.versions) || !document.versions.length) throw new Error("标注版本历史无效，无法恢复");
    const version = document.versions.find((item) => item.id === document.currentVersionId);
    if (!version) throw new Error("当前标注版本不存在，无法恢复");
    if (!Array.isArray(version.activeBatchIds) || !version.activeBatchIds.every((id) => typeof id === "string")) throw new Error("当前标注版本数据无效，无法恢复");
    return version;
}

export function annotationElements(document: CanvasAnnotationDocument, version: CanvasAnnotationVersion) {
    if (!Array.isArray(document.batches) || !Array.isArray(version.activeBatchIds)) throw new Error("标注批次数据无效，无法恢复");
    const batches = new Map(document.batches.map((batch) => [batch.id, batch]));
    return version.activeBatchIds.flatMap((id) => {
        const batch = batches.get(id);
        if (!batch) throw new Error(`标注版本引用了不存在的批次：${id}`);
        if (!Array.isArray(batch.elements)) throw new Error(`标注批次数据无效：${id}`);
        batch.elements.forEach(validateAnnotationElement);
        return batch.elements;
    });
}

function validateAnnotationElement(element: CanvasDraftElement) {
    const validTypes = new Set(["pencil", "marker", "eraser", "line", "arrow", "rectangle", "ellipse", "text"]);
    if (!element || !validTypes.has(element.type) || typeof element.id !== "string" || !element.id || !Number.isFinite(element.x) || !Number.isFinite(element.y) || !Number.isFinite(element.size) || element.size <= 0 || !Number.isFinite(element.opacity)) throw new Error("标注元素数据无效，无法恢复");
    if (element.points && (!Array.isArray(element.points) || element.points.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y)))) throw new Error("标注坐标无效，无法恢复");
    if ((element.endX !== undefined && !Number.isFinite(element.endX)) || (element.endY !== undefined && !Number.isFinite(element.endY))) throw new Error("标注坐标无效，无法恢复");
    if (element.type === "text" && typeof element.text !== "string") throw new Error("标注文字无效，无法恢复");
    if ([element.fontSize, element.textWidth].some((value) => value !== undefined && (!Number.isFinite(value) || value <= 0))) throw new Error("标注文字尺寸无效，无法恢复");
}

export function annotationCompositionPlan(document: CanvasAnnotationDocument, version: CanvasAnnotationVersion) {
    const elements = annotationElements(document, version);
    const layers = annotationLayers(document, version);
    return { elements, layers, useOriginal: !layers.some((layer) => layer.visible && (layer.elements.length || layer.image)) };
}

export function annotationLayers(document: CanvasAnnotationDocument, version: CanvasAnnotationVersion): CanvasDraftLayer[] {
    annotationElements(document, version);
    return version.activeBatchIds.map((id) => {
        const batch = document.batches.find((item) => item.id === id)!;
        return { id, name: batch.name || `标注 ${document.batches.indexOf(batch) + 1}`, visible: batch.visible !== false, locked: batch.locked || false, elements: batch.name ? batch.elements : batch.elements.map((element) => ({ ...element, opacity: element.opacity <= 1 ? element.opacity * 100 : element.opacity })), image: batch.image };
    });
}

// Changed layers get a new immutable snapshot so restoring an older version is exact.
export function createAnnotationLayerVersion(document: CanvasAnnotationDocument, layers: CanvasDraftLayer[], createId = () => globalThis.crypto.randomUUID()) {
    const previous = annotationLayers(document, currentAnnotationVersion(document));
    const effective = layers.filter((layer) => layer.elements.length || layer.image);
    const sameLayer = (a: CanvasDraftLayer, b: CanvasDraftLayer) => a.name === b.name && a.visible === b.visible && a.locked === b.locked && JSON.stringify(a.elements) === JSON.stringify(b.elements) && JSON.stringify(a.image) === JSON.stringify(b.image);
    if (effective.length === previous.length && effective.every((layer, index) => sameLayer(layer, previous[index]))) return null;
    const batches = [...document.batches];
    const createdAt = new Date().toISOString();
    const activeBatchIds = effective.map((layer) => {
        const old = previous.find((item) => item.id === layer.id);
        if (old && sameLayer(layer, old)) return old.id;
        const batch = { ...layer, id: createId(), createdAt };
        batches.push(batch);
        return batch.id;
    });
    const version = { id: createId(), createdAt, activeBatchIds, summary: `保存标注 · ${effective.filter((layer) => layer.visible).length} 个可见图层` };
    return { version, document: { ...document, batches, versions: [...document.versions, version], currentVersionId: version.id } };
}

export async function renderAnnotationLayers(source: string, width: number, height: number, layers: CanvasDraftLayer[]) {
    const { resolveImageUrl } = await import("@/services/image-storage");
    const sourceImage = await loadImage(source);
    width = sourceImage.naturalWidth;
    height = sourceImage.naturalHeight;
    const images: Record<string, HTMLImageElement> = {};
    await Promise.all(layers.filter((layer) => layer.visible && layer.image).map(async (layer) => {
        const key = layer.image!.storageKey;
        const url = await resolveImageUrl(key);
        if (!url) throw new Error("标注图片图层已丢失，请重新导入");
        images[key] = await loadImage(url);
    }));
    const canvas = window.document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法创建图片合成画布");
    renderDraft(context, { width, height, background: "transparent", completed: true, layers }, images, undefined, undefined, undefined, sourceImage);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error("图片合成失败")), "image/png"));
    return { blob, width, height };
}

export function createAnnotationVersion(
    document: CanvasAnnotationDocument,
    activeBatchIds: string[],
    addedElements: CanvasDraftElement[],
    restoredFrom?: string,
    createId: () => string = () => globalThis.crypto.randomUUID(),
) {
    const current = currentAnnotationVersion(document);
    const newBatch = addedElements.length ? { id: createId(), createdAt: new Date().toISOString(), elements: addedElements } : null;
    const nextActive = [...new Set([...activeBatchIds, ...(newBatch ? [newBatch.id] : [])])];
    if (!newBatch && current && nextActive.length === current.activeBatchIds.length && nextActive.every((id, index) => id === current.activeBatchIds[index])) return null;
    const version: CanvasAnnotationVersion = {
        id: createId(),
        createdAt: new Date().toISOString(),
        activeBatchIds: nextActive,
        summary: restoredFrom ? `恢复到版本 ${restoredFrom}` : newBatch ? `新增批次（${addedElements.length} 项）` : "调整生效批次",
        ...(restoredFrom ? { restoredFrom } : {}),
    };
    return {
        batch: newBatch,
        version,
        document: {
            ...document,
            batches: newBatch ? [...document.batches, newBatch] : document.batches,
            versions: [...document.versions, version],
            currentVersionId: version.id,
        } satisfies CanvasAnnotationDocument,
    };
}

export type AnnotationImage = CanvasImageSource & { naturalWidth: number; naturalHeight: number };
export type AnnotationCanvas = {
    width: number;
    height: number;
    getContext: (contextId: "2d") => CanvasRenderingContext2D | null;
    toBlob: (callback: BlobCallback, type?: string) => void;
};
export type AnnotationRenderRuntime = {
    loadImage: (sourceUrl: string) => Promise<AnnotationImage>;
    createCanvas: () => AnnotationCanvas;
};

export async function renderAnnotatedImage(sourceUrl: string, elements: CanvasDraftElement[], runtime: AnnotationRenderRuntime = browserAnnotationRenderRuntime) {
    const image = await runtime.loadImage(sourceUrl);
    const canvas = runtime.createCanvas();
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法创建图片合成画布");
    context.drawImage(image, 0, 0);
    elements.forEach((element) => drawAnnotation(context, element));
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error("图片合成失败")), "image/png"));
    return { blob, width: canvas.width, height: canvas.height };
}

const browserAnnotationRenderRuntime: AnnotationRenderRuntime = {
    loadImage: async (sourceUrl) => loadImage(sourceUrl),
    createCanvas: () => document.createElement("canvas"),
};

function loadImage(source: string) {
    return new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => image.naturalWidth && image.naturalHeight ? resolve(image) : reject(new Error("图片尺寸无效"));
        image.onerror = () => reject(new Error("原图读取失败"));
        image.src = source;
    });
}

export function drawAnnotation(context: CanvasRenderingContext2D, element: CanvasDraftElement) {
    drawElement(context, { ...element, opacity: element.opacity <= 1 ? element.opacity * 100 : element.opacity }, true);
}

import type { CanvasAnnotationDocument, CanvasAnnotationVersion, CanvasDraftElement, CanvasNodeData } from "../types";

export function annotationDocumentForNode(node: CanvasNodeData): CanvasAnnotationDocument {
    const existing = node.metadata?.annotationDocument;
    if (existing) return existing;
    const elements = node.metadata?.annotations || [];
    const batchId = "legacy-annotations";
    const versionId = "version-0";
    return {
        source: {
            content: node.metadata?.content?.startsWith("blob:") ? "" : node.metadata?.content || "",
            storageKey: node.metadata?.storageKey,
            mimeType: node.metadata?.mimeType,
            width: node.metadata?.naturalWidth,
            height: node.metadata?.naturalHeight,
            bytes: node.metadata?.bytes,
        },
        batches: elements.length ? [{ id: batchId, createdAt: "", elements }] : [],
        versions: [{ id: versionId, createdAt: "", activeBatchIds: elements.length ? [batchId] : [], summary: "原图" }],
        currentVersionId: versionId,
    };
}

export function currentAnnotationVersion(document: CanvasAnnotationDocument) {
    return document.versions.find((version) => version.id === document.currentVersionId) || document.versions[0];
}

export function annotationElements(document: CanvasAnnotationDocument, version: CanvasAnnotationVersion) {
    const batches = new Map(document.batches.map((batch) => [batch.id, batch]));
    return version.activeBatchIds.flatMap((id) => {
        const batch = batches.get(id);
        if (!batch) throw new Error(`标注版本引用了不存在的批次：${id}`);
        return batch.elements;
    });
}

export function annotationCompositionPlan(document: CanvasAnnotationDocument, version: CanvasAnnotationVersion) {
    const elements = annotationElements(document, version);
    return { elements, useOriginal: elements.length === 0 };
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
    context.save();
    context.globalAlpha = element.type === "eraser" ? 1 : Math.max(0, Math.min(1, element.opacity > 1 ? element.opacity / 100 : element.opacity));
    context.globalCompositeOperation = element.type === "eraser" ? "destination-out" : "source-over";
    context.strokeStyle = element.color;
    context.fillStyle = element.color;
    context.lineWidth = element.size;
    context.lineCap = "round";
    context.lineJoin = "round";
    if (element.type === "text") {
        context.font = `${element.size * 2}px sans-serif`;
        (element.text || "").split("\n").forEach((line, index) => context.fillText(line, element.x, element.y + index * element.size * 2.4));
    } else if (element.points?.length) {
        context.beginPath();
        context.moveTo(element.points[0].x, element.points[0].y);
        element.points.slice(1).forEach((point) => context.lineTo(point.x, point.y));
        if (element.points.length === 1) context.lineTo(element.points[0].x + 0.1, element.points[0].y + 0.1);
        context.stroke();
    } else if (element.endX !== undefined && element.endY !== undefined) {
        context.beginPath();
        if (element.type === "rectangle") context.rect(element.x, element.y, element.endX - element.x, element.endY - element.y);
        else if (element.type === "ellipse") context.ellipse((element.x + element.endX) / 2, (element.y + element.endY) / 2, Math.abs(element.endX - element.x) / 2, Math.abs(element.endY - element.y) / 2, 0, 0, Math.PI * 2);
        else {
            context.moveTo(element.x, element.y);
            context.lineTo(element.endX, element.endY);
            context.stroke();
            if (element.type === "arrow") {
                const angle = Math.atan2(element.endY - element.y, element.endX - element.x);
                const head = Math.max(12, element.size * 3);
                context.beginPath();
                context.moveTo(element.endX, element.endY);
                context.lineTo(element.endX - head * Math.cos(angle - Math.PI / 6), element.endY - head * Math.sin(angle - Math.PI / 6));
                context.moveTo(element.endX, element.endY);
                context.lineTo(element.endX - head * Math.cos(angle + Math.PI / 6), element.endY - head * Math.sin(angle + Math.PI / 6));
                context.stroke();
            }
            context.restore();
            return;
        }
        context.stroke();
    }
    context.restore();
}

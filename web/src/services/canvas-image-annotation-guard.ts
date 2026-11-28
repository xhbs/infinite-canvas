type AnnotationReadiness = "processing" | "error";

const readinessByReference = new Map<string, AnnotationReadiness>();

export function setCanvasImageAnnotationReadiness(nodeId: string, readiness: AnnotationReadiness | null) {
    if (!readiness) {
        readinessByReference.delete(nodeId);
        return;
    }
    readinessByReference.set(nodeId, readiness);
}

export function assertCanvasImageAnnotationReady(reference?: { id?: string; storageKey?: string; dataUrl?: string; url?: string }) {
    const annotationStatus = (reference as { annotationStatus?: AnnotationReadiness } | undefined)?.annotationStatus;
    if (annotationStatus === "processing") throw new Error("图片标注正在合成或保存，请完成后重试");
    if (annotationStatus === "error") throw new Error("图片标注保存失败，请重试或取消标注后再发送");
    for (const key of [reference?.id, reference?.storageKey, reference?.dataUrl, reference?.url]) {
        const readiness = key ? readinessByReference.get(key) : undefined;
        if (readiness === "processing") throw new Error("图片标注正在合成或保存，请完成后重试");
        if (readiness === "error") throw new Error("图片标注保存失败，请重试或取消标注后再发送");
    }
}

export function assertCanvasImageAnnotationsReady(references: Array<{ id?: string; storageKey?: string; dataUrl?: string; url?: string }>) {
    references.forEach(assertCanvasImageAnnotationReady);
}

export function canvasImageAnnotationStatus(reference?: { id?: string; storageKey?: string; dataUrl?: string; url?: string }): AnnotationReadiness | undefined {
    for (const key of [reference?.id, reference?.storageKey, reference?.dataUrl, reference?.url]) {
        const readiness = key ? readinessByReference.get(key) : undefined;
        if (readiness) return readiness;
    }
    return undefined;
}

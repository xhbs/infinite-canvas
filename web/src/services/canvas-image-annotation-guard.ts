export type CanvasImageAnnotationStatus = "ready" | "processing" | "error";
type AnnotationReadiness = Exclude<CanvasImageAnnotationStatus, "ready">;
export type CanvasImageAnnotationReference = { id?: string; storageKey?: string; dataUrl?: string; url?: string; annotationStatus?: CanvasImageAnnotationStatus };

export function canvasImageReferenceCandidates(reference: CanvasImageAnnotationReference, localUrl: string, resolvedUrl: string, serverUrl: string) {
    const candidates = reference.annotationStatus === "ready" && reference.storageKey
        ? [localUrl, resolvedUrl]
        : [reference.dataUrl && !reference.dataUrl.startsWith("blob:") ? reference.dataUrl : "", reference.url && !reference.url.startsWith("blob:") ? reference.url : "", localUrl, resolvedUrl, serverUrl];
    return candidates.filter((url, index, list): url is string => Boolean(url) && list.indexOf(url) === index);
}

const readinessByReference = new Map<string, AnnotationReadiness>();

export function setCanvasImageAnnotationReadiness(nodeId: string, readiness: AnnotationReadiness | null) {
    if (!readiness) {
        readinessByReference.delete(nodeId);
        return;
    }
    readinessByReference.set(nodeId, readiness);
}

export function assertCanvasImageAnnotationReady(reference?: CanvasImageAnnotationReference) {
    const annotationStatus = reference?.annotationStatus;
    if (annotationStatus === "processing") throw new Error("图片标注正在合成或保存，请完成后重试");
    if (annotationStatus === "error") throw new Error("图片标注保存失败，请重试或取消标注后再发送");
    for (const key of [reference?.id, reference?.storageKey, reference?.dataUrl, reference?.url]) {
        const readiness = key ? readinessByReference.get(key) : undefined;
        if (readiness === "processing") throw new Error("图片标注正在合成或保存，请完成后重试");
        if (readiness === "error") throw new Error("图片标注保存失败，请重试或取消标注后再发送");
    }
}

export function assertCanvasImageAnnotationsReady(references: CanvasImageAnnotationReference[]) {
    references.forEach(assertCanvasImageAnnotationReady);
}

export function canvasImageAnnotationStatus(reference?: CanvasImageAnnotationReference): AnnotationReadiness | undefined {
    for (const key of [reference?.id, reference?.storageKey, reference?.dataUrl, reference?.url]) {
        const readiness = key ? readinessByReference.get(key) : undefined;
        if (readiness) return readiness;
    }
    return undefined;
}

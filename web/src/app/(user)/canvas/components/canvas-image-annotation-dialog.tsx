"use client";

import { useEffect, useState } from "react";
import { App, Button, Modal } from "antd";
import { nanoid } from "nanoid";
import type { CanvasAnnotationDocument, CanvasDraftDocument } from "../types";
import { annotationCompositionPlan, annotationLayers, createAnnotationLayerVersion, currentAnnotationVersion } from "../utils/canvas-image-annotations";
import { CanvasDraftEditor } from "./canvas-draft-editor";

export function CanvasImageAnnotationDialog({ open, nodeId, source, document, onClose, onSave, onSaving, onSaveFailed, onReady }: {
    open: boolean;
    nodeId: string;
    source: string;
    document: CanvasAnnotationDocument;
    onClose: () => void;
    onSave: (blob: Blob | null, width: number, height: number, next: CanvasAnnotationDocument) => Promise<void>;
    onSaving: () => void;
    onSaveFailed: (error: string) => void;
    onReady: () => void;
}) {
    const { message } = App.useApp();
    const [loaded, setLoaded] = useState<{ image: HTMLImageElement; draft: CanvasDraftDocument } | null>(null);
    const [error, setError] = useState("");
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        if (!open) return;
        let alive = true;
        setLoaded(null);
        setError("");
        const image = new Image();
        image.onload = () => {
            if (!alive) return;
            try {
                if (!image.naturalWidth || !image.naturalHeight) throw new Error("原图尺寸无效");
                const layers = annotationLayers(document, currentAnnotationVersion(document));
                setLoaded({ image, draft: { width: image.naturalWidth, height: image.naturalHeight, background: "transparent", completed: false, layers: [...layers, { id: nanoid(), name: "新标注", visible: true, locked: false, elements: [] }] } });
            } catch (reason) { setError(reason instanceof Error ? reason.message : "标注历史读取失败"); }
        };
        image.onerror = () => { if (alive) setError("原图读取失败，请重试"); };
        image.src = source;
        return () => { alive = false; };
    }, [open, source, document, nodeId, retry]);
    const close = () => { onReady(); onClose(); };
    if (!open) return null;
    if (!loaded) return <Modal className="canvas-glass-modal" open title="图片标注" footer={null} onCancel={close}><div className="flex min-h-40 items-center justify-center gap-3">{error ? <><span role="alert">{error}</span><Button onClick={() => setRetry((value) => value + 1)}>重新读取</Button></> : "正在读取原图与标注…"}</div></Modal>;
    return <CanvasDraftEditor nodeId={nodeId} draft={loaded.draft} annotation={{ source: loaded.image, document }} onChange={() => {}} onClose={close} onSaving={onSaving} onSaveFailed={onSaveFailed} onFinish={async (draft, blob) => {
        const change = createAnnotationLayerVersion(document, draft.layers);
        if (!change) { onReady(); message.info("没有新的标注变更"); return; }
        const plan = annotationCompositionPlan(change.document, change.version);
        await onSave(plan.useOriginal ? null : blob, draft.width, draft.height, change.document);
        onReady();
        message.success("标注已保存");
    }} />;
}

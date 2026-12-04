"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { App, Button, Modal, Select } from "antd";
import { Brush, RotateCcw, Trash2 } from "lucide-react";
import { nanoid } from "nanoid";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasAnnotationDocument, CanvasDraftElement } from "../types";
import { annotationCompositionPlan, annotationElements, currentAnnotationVersion, createAnnotationVersion, drawAnnotation, renderAnnotatedImage } from "../utils/canvas-image-annotations";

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
    const { message, modal } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
    const [sourceImage, setSourceImage] = useState<HTMLImageElement | null>(null);
    const [sourceError, setSourceError] = useState("");
    const [sourceRetry, setSourceRetry] = useState(0);
    const [draft, setDraft] = useState<CanvasDraftElement[]>([]);
    const [redoDraft, setRedoDraft] = useState<CanvasDraftElement[]>([]);
    const [enabled, setEnabled] = useState<string[]>([]);
    const [removed, setRemoved] = useState<string[]>([]);
    const [targetVersionId, setTargetVersionId] = useState(document.currentVersionId);
    const [saving, setSaving] = useState(false);
    const [stroke, setStroke] = useState<CanvasDraftElement | null>(null);
    const [tool, setTool] = useState<"pencil" | "text">("pencil");
    const [color, setColor] = useState("#ff3b30");
    const [size, setSize] = useState(5);
    const activeVersion = document.versions.find((version) => version.id === targetVersionId) || document.versions[0] || { id: "invalid", createdAt: "", activeBatchIds: [], summary: "" };
    const documentErrorForView = useMemo(() => {
        try {
            const version = currentAnnotationVersion(document);
            annotationElements(document, version);
            return "";
        } catch (error) {
            return error instanceof Error ? error.message : "标注历史损坏，无法恢复";
        }
    }, [document]);
    const activeElements = useMemo(() => {
        if (documentErrorForView) return [];
        try { return annotationElements(document, activeVersion).filter((element) => !removed.some((id) => document.batches.find((batch) => batch.id === id)?.elements.includes(element))); }
        catch { return []; }
    }, [activeVersion, document, documentErrorForView, removed]);
    const viewElements = [...activeElements, ...draft, ...(stroke ? [stroke] : [])];
    const dirty = Boolean(draft.length || removed.length || targetVersionId !== document.currentVersionId);
    const fit = dimensions ? Math.min(1, 900 / dimensions.width, 600 / dimensions.height) : 1;

    useEffect(() => {
        if (!open) return;
        let alive = true;
        setDimensions(null);
        setSourceImage(null);
        setSourceError("");
        setDraft([]);
        setRedoDraft([]);
        setEnabled([]);
        setRemoved([]);
        setTargetVersionId(document.currentVersionId);
        const image = new Image();
        image.onload = () => {
            if (!alive) return;
            if (!image.naturalWidth || !image.naturalHeight) { setSourceError("原图尺寸无效，无法标注"); return; }
            setSourceImage(image);
            setDimensions({ width: image.naturalWidth, height: image.naturalHeight });
        };
        image.onerror = () => { if (alive) setSourceError("原图读取失败，无法标注"); };
        image.src = source;
        return () => { alive = false; };
    }, [document, message, open, source, nodeId, sourceRetry]);

    useEffect(() => {
        const canvas = canvasRef.current;
        const context = canvas?.getContext("2d");
        if (!canvas || !context || !dimensions || !sourceImage) return;
        canvas.width = dimensions.width;
        canvas.height = dimensions.height;
        context.clearRect(0, 0, dimensions.width, dimensions.height);
        context.drawImage(sourceImage, 0, 0);
        viewElements.forEach((element) => drawAnnotation(context, element));
    }, [dimensions, sourceImage, viewElements]);

    const pointerPosition = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        const rect = event.currentTarget.getBoundingClientRect();
        return { x: (event.clientX - rect.left) * (dimensions?.width || 1) / rect.width, y: (event.clientY - rect.top) * (dimensions?.height || 1) / rect.height };
    };
    const beginStroke = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        if (!dimensions || saving || !sourceImage || documentErrorForView) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const point = pointerPosition(event);
        if (tool === "text") {
            const text = window.prompt("输入标注文字");
            if (text?.trim()) setDraft((items) => [...items, { id: nanoid(), type: "text", ...point, text, color, size, opacity: 100 }]);
            return;
        }
        setStroke({ id: nanoid(), type: "pencil", ...point, points: [point], color, size, opacity: 100 });
    };
    const moveStroke = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        if (!stroke) return;
        const point = pointerPosition(event);
        setStroke((value) => value ? { ...value, points: [...(value.points || []), point] } : null);
    };
    const endStroke = () => {
        if (!stroke) return;
        setDraft((items) => [...items, stroke]);
        setRedoDraft([]);
        setStroke(null);
    };
    const removeBatches = () => {
        if (!enabled.length) return;
        setRemoved((items) => [...new Set([...items, ...enabled])]);
        setEnabled([]);
    };
    const saveCollection = async (activeIds: string[], added: CanvasDraftElement[], restoredFrom?: string) => {
        if (saving || !dimensions) return;
        if (documentErrorForView) { message.error(documentErrorForView); return; }
        setSaving(true);
        try {
            const change = createAnnotationVersion(document, activeIds, added, restoredFrom);
            if (!change) { message.info("没有新的标注变更"); return; }
            onSaving();
            const composition = annotationCompositionPlan(change.document, change.version);
            if (!composition.useOriginal) {
                const rendered = await renderAnnotatedImage(source, composition.elements);
                await onSave(rendered.blob, rendered.width, rendered.height, change.document);
            } else {
                await onSave(null, dimensions.width, dimensions.height, change.document);
            }
            setDraft([]);
            setEnabled([]);
            onReady();
            message.success("标注已保存");
            onClose();
        } catch (error) {
            const details = error instanceof Error ? error.message : "标注保存失败";
            onSaveFailed(details);
            message.error(`标注保存失败：${details}`);
        } finally {
            setSaving(false);
        }
    };
    const save = () => {
        const current = currentAnnotationVersion(document);
        const baseIds = targetVersionId === document.currentVersionId ? current.activeBatchIds : activeVersion.activeBatchIds;
        const withoutRemoved = baseIds.filter((id) => !removed.includes(id));
        void saveCollection(withoutRemoved, draft, targetVersionId === document.currentVersionId ? undefined : targetVersionId);
    };
    const cancel = () => {
        if (saving) return;
        const close = () => { onReady(); onClose(); };
        if (dirty) modal.confirm({ title: "放弃未保存的标注？", content: "本次新增、移除或历史预览将不会保存。", okText: "放弃更改", cancelText: "继续编辑", onOk: close });
        else close();
    };
    return <Modal className="canvas-glass-modal" title="图片标注" open={open} centered width={1080} footer={null} closable={!saving} maskClosable={!saving} keyboard={!saving} onCancel={cancel} destroyOnHidden>
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_290px]" style={{ color: theme.node.text }} onKeyDown={(event) => event.stopPropagation()}>
            <div className="flex min-h-[320px] items-center justify-center overflow-auto rounded-xl border p-3" style={{ background: theme.node.fill, borderColor: theme.node.stroke }}>
                {dimensions && sourceImage ? <canvas ref={canvasRef} className="max-h-[65vh] max-w-full touch-none object-contain" style={{ width: dimensions.width * fit, height: dimensions.height * fit, cursor: saving ? "wait" : "crosshair" }} onPointerDown={beginStroke} onPointerMove={moveStroke} onPointerUp={endStroke} onPointerCancel={endStroke} /> : sourceError ? <div role="alert" className="flex flex-col items-center gap-3 py-20 text-sm"><span>{sourceError}</span><Button disabled={saving} size="small" onClick={() => setSourceRetry((value) => value + 1)}>重新读取</Button></div> : <div className="py-20 text-sm opacity-60">正在读取原图…</div>}
            </div>
            <aside className="thin-scrollbar max-h-[65vh] space-y-4 overflow-auto pr-1">
                <div className="flex gap-2"><Button disabled={saving || Boolean(documentErrorForView)} type={tool === "pencil" ? "primary" : "default"} icon={<Brush className="size-4" />} onClick={() => setTool("pencil")}>画笔</Button><Button disabled={saving || Boolean(documentErrorForView)} type={tool === "text" ? "primary" : "default"} onClick={() => setTool("text")}>文字</Button></div>
                <div className="flex items-center gap-2"><input disabled={saving} aria-label="标注颜色" type="color" value={color} onChange={(event) => setColor(event.target.value)} /><input disabled={saving} aria-label="画笔大小" type="range" min={1} max={30} value={size} onChange={(event) => setSize(Number(event.target.value))} /></div>
                {documentErrorForView ? <div role="alert" className="rounded-lg border border-red-500/40 p-3 text-sm">{documentErrorForView}。原图仍保留，当前不能覆盖保存。</div> : null}
                <div><div className="mb-2 text-xs font-medium opacity-65">版本历史</div><Select disabled={saving || Boolean(documentErrorForView)} className="w-full" value={targetVersionId} onChange={(id) => { setTargetVersionId(id); setRemoved([]); setEnabled([]); }} options={document.versions.map((version, index) => ({ value: version.id, label: `${index ? `V${index}` : "原图"} · ${version.summary} · ${version.createdAt ? new Date(version.createdAt).toLocaleString() : "时间未知"}${version.id === document.currentVersionId ? "（当前）" : ""}` }))} /></div>
                <div><div className="mb-2 text-xs font-medium opacity-65">标注批次</div><div className="space-y-2">{document.batches.map((batch, index) => <label key={batch.id} className="flex items-center gap-2 text-sm"><input disabled={saving || Boolean(documentErrorForView)} type="checkbox" checked={enabled.includes(batch.id)} onChange={(event) => setEnabled((items) => event.target.checked ? [...items, batch.id] : items.filter((id) => id !== batch.id))} /><span className="min-w-0 flex-1 truncate">{batch.id === "legacy-annotations" ? "已有标注" : `批次 ${index + 1}`}（{batch.elements.length} 项，{batch.createdAt ? new Date(batch.createdAt).toLocaleString() : "时间未知"}）</span><span className="opacity-50">{removed.includes(batch.id) ? "待移除" : activeVersion.activeBatchIds.includes(batch.id) ? "生效" : "已移除"}</span></label>)}</div>
                    <Button className="mt-2" size="small" danger icon={<Trash2 className="size-3" />} disabled={!enabled.length || saving || Boolean(documentErrorForView)} onClick={removeBatches}>移除勾选批次</Button></div>
                <div className="flex gap-2"><Button size="small" icon={<RotateCcw className="size-3" />} disabled={!draft.length || saving} onClick={() => setDraft((items) => { const next = [...items]; const undone = next.pop(); if (undone) setRedoDraft((redo) => [...redo, undone]); return next; })}>撤销</Button><Button size="small" disabled={!redoDraft.length || saving} onClick={() => { const restored = redoDraft[redoDraft.length - 1]; setRedoDraft((items) => items.slice(0, -1)); setDraft((items) => [...items, restored]); }}>重做</Button><Button size="small" disabled={!draft.length || saving} onClick={() => { setDraft([]); setRedoDraft([]); }}>清空本次</Button></div>
                <div className="flex justify-end gap-2 border-t pt-3" style={{ borderColor: theme.node.stroke }}><Button disabled={saving} onClick={cancel}>取消</Button><Button type="primary" loading={saving} disabled={!dimensions || !sourceImage || Boolean(documentErrorForView)} onClick={save}>保存并合成</Button></div>
            </aside>
        </div>
    </Modal>;
}

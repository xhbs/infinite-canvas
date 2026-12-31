"use client";

import { App, Modal } from "antd";
import { nanoid } from "nanoid";
import { saveAs } from "file-saver";
import { MousePointer2, Bold, Italic, AlignLeft, AlignCenter, AlignRight, ArrowDown, ArrowUp, ArrowUpRight, Brush, Check, Circle, Download, Eraser, Eye, EyeOff, Highlighter, ImagePlus, Lock, LockOpen, Minus, Pencil, Plus, Redo2, Square, Trash2, Type, Undo2, UserRound, Video, X, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { canvasThemes } from "@/lib/canvas-theme";
import { resolveImageUrl, uploadImage } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasAnnotationDocument, CanvasDraftDocument, CanvasDraftElement, CanvasDraftLayer } from "../types";

import { isDrawingSubject, renderDraft, textFontSize } from "../utils/canvas-drawing";
import { annotationLayers } from "../utils/canvas-image-annotations";

import { useDrawingObjects } from "./use-drawing-objects";
import { CanvasDrawingSelection } from "./canvas-drawing-selection";

type DraftTool = Exclude<CanvasDraftElement["type"], "camera" | "character"> | "select";

type Props = {
    nodeId: string;
    draft?: CanvasDraftDocument;
    previewStorageKey?: string;
    onChange: (draft: CanvasDraftDocument) => void;
    onFinish: (draft: CanvasDraftDocument, image: Blob) => Promise<void>;
    onClose: () => void;
    annotation?: { source: HTMLImageElement; document: CanvasAnnotationDocument };
    onSaving?: () => void;
    onSaveFailed?: (error: string) => void;
};

const COLOR_SWATCHES = ["#263238", "#d32f2f", "#f57c00", "#fbc02d", "#388e3c", "#1976d2", "#7b1fa2", "#ffffff"];

const RATIOS = [
    { value: "1:1", width: 1024, height: 1024 },
    { value: "3:4", width: 768, height: 1024 },
    { value: "16:9", width: 1280, height: 720 },
    { value: "9:16", width: 720, height: 1280 },
] as const;

const TOOL_OPTIONS: Array<{ value: DraftTool; label: string; Icon: LucideIcon }> = [
    { value: "select", label: "选择", Icon: MousePointer2 },
    { value: "pencil", label: "铅笔", Icon: Pencil },
    { value: "marker", label: "马克笔", Icon: Highlighter },
    { value: "eraser", label: "橡皮", Icon: Eraser },
    { value: "line", label: "直线", Icon: Minus },
    { value: "arrow", label: "箭头", Icon: ArrowUpRight },
    { value: "rectangle", label: "矩形", Icon: Square },
    { value: "ellipse", label: "椭圆", Icon: Circle },
    { value: "text", label: "文字", Icon: Type },
];

function createLayer(name: string): CanvasDraftLayer {
    return { id: nanoid(), name, visible: true, locked: false, elements: [] };
}

function prepareDraft(draft?: CanvasDraftDocument, previewStorageKey?: string): CanvasDraftDocument {
    const source = draft || { width: 1024, height: 1024, background: "white" as const, completed: false, layers: [] };
    const layers = source.layers.map((layer) => ({ ...layer, elements: [...layer.elements], image: layer.image ? { ...layer.image } : undefined }));
    if (previewStorageKey && !layers.some((layer) => layer.image || layer.elements.length)) {
        layers.push({ ...createLayer("已保存画稿"), image: { storageKey: previewStorageKey, name: "已保存画稿.png", x: 0, y: 0, width: source.width, height: source.height, opacity: 100 } });
    }
    return { ...source, completed: false, layers: layers.length ? layers : [createLayer("图层 1")] };
}

function isPresetRatio(width: number, height: number) {
    return RATIOS.find((ratio) => ratio.width === width && ratio.height === height)?.value || "custom";
}

function scaleLayer(layer: CanvasDraftLayer, scale: number, dx: number, dy: number): CanvasDraftLayer {
    return {
        ...layer,
        image: layer.image ? { ...layer.image, x: layer.image.x * scale + dx, y: layer.image.y * scale + dy, width: layer.image.width * scale, height: layer.image.height * scale } : undefined,
        elements: layer.elements.map((element) => ({
            ...element,
            x: element.x * scale + dx,
            y: element.y * scale + dy,
            endX: element.endX === undefined ? undefined : element.endX * scale + dx,
            endY: element.endY === undefined ? undefined : element.endY * scale + dy,
            size: element.size * scale,
            fontSize: element.fontSize === undefined ? undefined : element.fontSize * scale,
            textWidth: element.textWidth === undefined ? undefined : element.textWidth * scale,
            subjectSize: element.subjectSize === undefined ? undefined : element.subjectSize * scale,
            points: element.points?.map((point) => ({ x: point.x * scale + dx, y: point.y * scale + dy })),
        })),
    };
}

function hasArtwork(draft: CanvasDraftDocument) {
    return draft.layers.some((layer) => layer.visible && ((layer.image && layer.image.opacity > 0) || layer.elements.some((element) => {
        if (element.type === "eraser") return false;
        if (isDrawingSubject(element)) return true;
        if (element.type === "text") return Boolean(element.text?.trim());
        if (element.points) return element.points.length > 0;
        return element.endX !== undefined && element.endY !== undefined && (element.endX !== element.x || element.endY !== element.y);
    })));
}

async function loadDraftImage(storageKey: string) {
    const src = await resolveImageUrl(storageKey);
    if (!src) throw new Error("图片图层已丢失，请重新导入");
    return new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("图片图层无法读取，请重新导入"));
        image.src = src;
    });
}

async function draftToBlob(draft: CanvasDraftDocument, imageElements: Record<string, HTMLImageElement>, sourceImage?: HTMLImageElement) {
    const resolvedImages = { ...imageElements };
    await Promise.all(draft.layers.flatMap((layer) => {
        const key = layer.image?.storageKey;
        if (!layer.visible || !key || resolvedImages[key]?.complete) return [];
        return [loadDraftImage(key).then((image) => { resolvedImages[key] = image; })];
    }));
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法创建画布");
    renderDraft(context, draft, resolvedImages, undefined, undefined, document.createElement("canvas"), sourceImage);
    return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("PNG 导出失败")), "image/png"));
}

export function CanvasDraftEditor({ nodeId, draft, previewStorageKey, onChange, onFinish, onClose, annotation, onSaving, onSaveFailed }: Props) {
    const { message, modal } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [history, setHistory] = useState(() => ({ entries: [{ document: prepareDraft(draft, previewStorageKey), label: "打开编辑器" }], index: 0 }));
    const documentState = history.entries[history.index].document;
    const [activeLayerId, setActiveLayerId] = useState("");
    const [tool, setTool] = useState<DraftTool>("select");
    const [color, setColor] = useState(annotation ? "#d32f2f" : "#263238");
    const [width, setWidth] = useState(4);
    const [opacity, setOpacity] = useState(100);
    const [activeStroke, setActiveStroke] = useState<CanvasDraftElement | null>(null);
    const [fontSize, setFontSize] = useState(28);
    const [fontWeight, setFontWeight] = useState<400 | 700>(400);
    const [italic, setItalic] = useState(false);
    const [textAlign, setTextAlign] = useState<"left" | "center" | "right">("left");
    const [imageElements, setImageElements] = useState<Record<string, HTMLImageElement>>({});
    const [finishing, setFinishing] = useState(false);
    const [area, setArea] = useState({ width: 680, height: 540 });
    const [customWidth, setCustomWidth] = useState(() => String(documentState.width));
    const [customHeight, setCustomHeight] = useState(() => String(documentState.height));
    const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
    const scratchRef = useRef<HTMLCanvasElement>(null);
    const [areaElement, setAreaElement] = useState<HTMLDivElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const finishingRef = useRef(false);
    const strokeRef = useRef<CanvasDraftElement | null>(null);
    const [panel, setPanel] = useState<"layers" | "history">("layers");
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [importing, setImporting] = useState(false);
    const [imageError, setImageError] = useState("");
    const [zoom, setZoom] = useState<number | null>(null);
    const selectedLayerId = documentState.layers.some((layer) => layer.id === activeLayerId) ? activeLayerId : documentState.layers.at(-1)?.id || "";
    const activeLayer = useMemo(() => documentState.layers.find((layer) => layer.id === selectedLayerId), [documentState.layers, selectedLayerId]);
    const [customSize, setCustomSize] = useState(false);
    const ratio = customSize ? "custom" : isPresetRatio(documentState.width, documentState.height);
    const fitScale = Math.max(0.01, Math.min((area.width - 64) / documentState.width, (area.height - 64) / documentState.height, 1));
    const canvasScale = zoom || fitScale;

    const commit = useCallback((next: CanvasDraftDocument, label = "调整图层") => {
        const updated = { ...next, completed: false };
        setHistory((state) => ({ entries: [...state.entries.slice(0, state.index + 1), { document: updated, label }], index: state.index + 1 }));
        onChange(updated);
    }, [onChange]);

    const objects = useDrawingObjects(documentState, canvas, canvasScale, Boolean(annotation), commit);
    const styledElement = objects.textEdit?.element || objects.selectedElement;
    const subjectMode = isDrawingSubject(styledElement);
    const textMode = styledElement?.type === "text" || !styledElement && tool === "text";
    const displayColor = styledElement?.color || color;
    const displayOpacity = styledElement?.opacity ?? opacity;
    const displaySize = styledElement ? textMode ? textFontSize(styledElement, Boolean(annotation)) : styledElement.size : textMode ? fontSize : width;

    const goToOperation = useCallback((index: number) => {
        if (finishingRef.current || index < 0 || index >= history.entries.length) return;
        objects.cancel();
        strokeRef.current = null;
        setActiveStroke(null);
        setHistory((state) => ({ ...state, index }));
        const restored = history.entries[index].document;
        setCustomWidth(String(restored.width));
        setCustomHeight(String(restored.height));
        onChange(restored);
    }, [history.entries, onChange]);
    const undo = useCallback(() => goToOperation(history.index - 1), [goToOperation, history.index]);
    const redo = useCallback(() => goToOperation(history.index + 1), [goToOperation, history.index]);

    useEffect(() => {
        const element = areaElement;
        if (!element) return;
        const observer = new ResizeObserver(([entry]) => setArea({ width: entry.contentRect.width, height: entry.contentRect.height }));
        observer.observe(element);
        return () => observer.disconnect();
    }, [areaElement]);

    useEffect(() => {
        scratchRef.current = document.createElement("canvas");
    }, []);

    useEffect(() => {
        let current = true;
        documentState.layers.forEach((layer) => {
            const key = layer.image?.storageKey;
            if (!key || imageElements[key]) return;
            void loadDraftImage(key).then((image) => {
                if (current) setImageElements((elements) => ({ ...elements, [key]: image }));
            }).catch((error) => { if (current) setImageError(error instanceof Error ? error.message : "图片图层读取失败"); });
        });
        return () => { current = false; };
    }, [documentState.layers, imageElements]);

    useEffect(() => {
        const context = canvas?.getContext("2d");
        if (context) {
            const shown = objects.textEdit ? { ...objects.shown, layers: objects.shown.layers.map((layer) => ({ ...layer, elements: layer.elements.filter((element) => element.id !== objects.textEdit!.element.id) })) } : objects.shown;
            renderDraft(context, shown, imageElements, selectedLayerId, activeStroke, scratchRef.current || undefined, annotation?.source);
        }
    }, [activeStroke, objects.shown, objects.textEdit, imageElements, selectedLayerId, canvas, annotation?.source]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            const target = event.target;
            const isTyping = target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target instanceof HTMLInputElement && !["range", "color"].includes(target.type) || target instanceof HTMLElement && target.isContentEditable;
            if (isTyping || objects.textEdit || finishingRef.current || importing) return;
            if (!(event.metaKey || event.ctrlKey)) {
                if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); objects.cancel(); objects.setSelection(null); setTool("select"); return; }
                if (["Delete", "Backspace"].includes(event.key) && objects.selectedElement) { event.preventDefault(); event.stopImmediatePropagation(); objects.remove(); return; }
                const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
                if (arrows[event.key] && objects.selectedElement) { event.preventDefault(); event.stopImmediatePropagation(); const [dx, dy] = arrows[event.key]; objects.nudge(dx * (event.shiftKey ? 10 : 1), dy * (event.shiftKey ? 10 : 1)); return; }
                const keys: Record<string, DraftTool> = { v: "select", b: "pencil", m: "marker", e: "eraser", l: "line", a: "arrow", r: "rectangle", o: "ellipse", t: "text" };
                const value = keys[event.key.toLowerCase()];
                if (value) { event.preventDefault(); event.stopImmediatePropagation(); objects.setSelection(null); setTool(value); }
                return;
            }
            if (["z", "y"].includes(event.key.toLowerCase())) event.stopImmediatePropagation();
            if (event.key.toLowerCase() === "z" && event.shiftKey) { event.preventDefault(); redo(); }
            else if (event.key.toLowerCase() === "z") { event.preventDefault(); undo(); }
            else if (event.key.toLowerCase() === "y") { event.preventDefault(); redo(); }
        };
        window.addEventListener("keydown", handleKeyDown, true);
        return () => window.removeEventListener("keydown", handleKeyDown, true);
    }, [redo, undo, objects, importing]);

    const resizeDocument = (newWidth: number, newHeight: number) => {
        const safeWidth = Math.max(64, Math.min(4096, Math.round(newWidth)));
        const safeHeight = Math.max(64, Math.min(4096, Math.round(newHeight)));
        setCustomWidth(String(safeWidth));
        setCustomHeight(String(safeHeight));
        if (safeWidth === documentState.width && safeHeight === documentState.height) return;
        const current = objects.finishText();
        const scale = Math.min(safeWidth / current.width, safeHeight / current.height);
        const dx = (safeWidth - current.width * scale) / 2;
        const dy = (safeHeight - current.height * scale) / 2;
        commit({ ...current, width: safeWidth, height: safeHeight, layers: current.layers.map((layer) => scaleLayer(layer, scale, dx, dy)) }, "调整画布尺寸");
    };

    const changeLayer = (layerId: string, update: (layer: CanvasDraftLayer) => CanvasDraftLayer, label = "调整图层") => {
        commit({ ...documentState, layers: documentState.layers.map((layer) => layer.id === layerId ? update(layer) : layer) }, label);
    };

    const addLayer = () => {
        const layer = createLayer(`图层 ${documentState.layers.length + 1}`);
        commit({ ...documentState, layers: [...documentState.layers, layer] }, "新建图层");
        setActiveLayerId(layer.id);
    };

    const addSubject = (type: "camera" | "character") => {
        const current = objects.finishText();
        const layer = current.layers.find((item) => item.id === selectedLayerId);
        if (!layer || layer.locked || !layer.visible) return;
        const subjects = current.layers.flatMap((item) => item.elements).filter(isDrawingSubject);
        const number = subjects.filter((item) => item.type === type).reduce((max, item) => Math.max(max, item.subjectNumber ?? 0), 0) + 1;
        const subjectSize = Math.min(current.width, current.height) / 16;
        const x = current.width * (0.25 + subjects.length % 3 * 0.25);
        const y = current.height * (0.4 + Math.floor(subjects.length / 3) % 2 * 0.2);
        const name = type === "camera" ? "镜头" : "角色";
        const element: CanvasDraftElement = { id: nanoid(), type, x, y, endX: x, endY: y - subjectSize * 2.5, subjectSize, subjectNumber: number, text: name + number, fontSize: subjectSize * 0.375, size: subjectSize / 16, color: type === "camera" ? COLOR_SWATCHES[0] : COLOR_SWATCHES[[6, 2, 5, 4][(number - 1) % 4]], opacity: 100 };
        commit({ ...current, layers: current.layers.map((item) => item.id === layer.id ? { ...item, elements: [...item.elements, element] } : item) }, "添加" + name);
        objects.setSelection({ layerId: layer.id, elementId: element.id });
        setTool("select");
    };

    const importImage = async (file?: File) => {
        if (!file) return;
        setImporting(true);
        try {
            const uploaded = await uploadImage(file);
            const scale = Math.min(documentState.width * 0.72 / uploaded.width, documentState.height * 0.72 / uploaded.height, 1);
            const imageWidth = uploaded.width * scale;
            const imageHeight = uploaded.height * scale;
            const layer: CanvasDraftLayer = {
                ...createLayer(file.name || `图片 ${documentState.layers.length + 1}`),
                image: { storageKey: uploaded.storageKey, name: file.name, x: (documentState.width - imageWidth) / 2, y: (documentState.height - imageHeight) / 2, width: imageWidth, height: imageHeight, opacity: 100 },
            };
            commit({ ...documentState, layers: [...documentState.layers, layer] }, "导入图片图层");
            setActiveLayerId(layer.id);
        } catch (error) {
            message.error(error instanceof Error ? `图片导入失败：${error.message}` : "图片导入失败");
        } finally {
            setImporting(false);
            if (fileInputRef.current) fileInputRef.current.value = "";
        }
    };

    const pointFromEvent = objects.pointFromEvent;
    const startDrawing = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        if (event.button !== 0 || finishingRef.current) return;
        if (objects.textEdit) { objects.finishText(); return; }
        const point = pointFromEvent(event);
        if (tool === "text") event.preventDefault();
        if (tool === "select" || tool === "text") {
            const hit = objects.hit(point);
            const layer = documentState.layers.find((item) => item.id === hit?.layerId);
            const element = layer?.elements.find((item) => item.id === hit?.elementId);
            if (hit && element && (tool === "select" || element.type === "text")) {
                setActiveLayerId(hit.layerId);
                if (tool === "text") objects.beginText(hit, element);
                else objects.beginDrag(event, "move", hit);
                return;
            }
            objects.setSelection(null);
            if (tool === "select") return;
        }
        if (!activeLayer || activeLayer.locked || !activeLayer.visible) return;
        if (tool === "text") {
            objects.newText(activeLayer.id, point, { color, opacity, fontSize, fontWeight, italic, textAlign });
            return;
        }
        objects.setSelection(null);
        event.currentTarget.setPointerCapture(event.pointerId);
        const freehand = tool === "pencil" || tool === "marker" || tool === "eraser";
        strokeRef.current = { id: nanoid(), type: tool, ...point, endX: point.x, endY: point.y, ...(freehand ? { points: [point] } : {}), color, size: tool === "marker" ? Math.max(width, 8) : width, opacity: tool === "marker" ? Math.min(opacity, 40) : opacity };
        setActiveStroke(strokeRef.current);
    };

    const moveDrawing = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        if (objects.move(event)) return;
        const stroke = strokeRef.current;
        if (!stroke) return;
        const point = pointFromEvent(event);
        strokeRef.current = stroke.points ? { ...stroke, points: [...stroke.points, point] } : { ...stroke, endX: point.x, endY: point.y };
        setActiveStroke(strokeRef.current);
    };

    const finishDrawing = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        if (objects.end(event)) return;
        const activeStroke = strokeRef.current;
        if (!activeStroke || !activeLayer) return;
        const point = pointFromEvent(event);
        const element = activeStroke.points
            ? { ...activeStroke, points: [...activeStroke.points, point] }
            : { ...activeStroke, endX: point.x, endY: point.y };
        setActiveStroke(null);
        strokeRef.current = null;
        changeLayer(activeLayer.id, (layer) => ({ ...layer, elements: [...layer.elements, element] }), TOOL_OPTIONS.find((item) => item.value === element.type)!.label);
        if (!["pencil", "marker", "eraser"].includes(element.type)) { objects.setSelection({ layerId: activeLayer.id, elementId: element.id }); setTool("select"); }
    };

    const downloadPng = async () => {
        try {
            saveAs(await draftToBlob(objects.finishText(), imageElements, annotation?.source), `${annotation ? "标注" : "草稿"}-${documentState.width}x${documentState.height}.png`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "PNG 导出失败");
        }
    };

    const finishDraft = async () => {
        if (finishingRef.current) return;
        finishingRef.current = true;
        setFinishing(true);
        try {
            onSaving?.();
            const current = objects.finishText();
            const finished = { ...current, completed: hasArtwork(current) };
            await onFinish(finished, await draftToBlob(current, imageElements, annotation?.source));
            onClose();
        } catch (error) {
            const details = error instanceof Error ? error.message : "保存失败";
            onSaveFailed?.(details);
            message.error(details);
        } finally {
            finishingRef.current = false;
            setFinishing(false);
        }
    };

    const busy = finishing || importing;
    const close = () => {
        if (finishingRef.current || importing) return;
        if (annotation && (history.index > 0 || objects.textEdit?.element.text)) {
            modal.confirm({ title: "放弃未保存的修改？", content: "已保存的标注和版本历史会保留。", okText: "放弃修改", cancelText: "继续编辑", onOk: onClose });
            return;
        }
        if (!annotation) objects.finishText();
        onClose();
    };
    const removeLayers = (ids: string[]) => {
        const layers = documentState.layers.filter((layer) => !ids.includes(layer.id));
        commit({ ...documentState, layers: layers.length ? layers : [createLayer("新标注")] }, ids.length > 1 ? "批量移除图层" : "移除图层");
        setSelectedIds([]);
    };
    const moveLayer = (id: string, offset: number) => {
        const layers = [...documentState.layers];
        const index = layers.findIndex((layer) => layer.id === id);
        [layers[index], layers[index + offset]] = [layers[index + offset], layers[index]];
        commit({ ...documentState, layers }, offset > 0 ? "上移图层" : "下移图层");
    };
    const buttonClass = "flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs transition-colors hover:bg-[var(--editor-hover)] disabled:pointer-events-none disabled:opacity-30";
    const fieldClass = "h-7 min-w-0 rounded border bg-transparent px-2 text-xs outline-none focus:border-[var(--brand-accent)]";
    const border = { borderColor: theme.toolbar.border };
    const iconButton = (label: string, Icon: LucideIcon, action: () => void, disabled = false) => <button type="button" title={label} aria-label={label} disabled={disabled || busy} onClick={action} className={buttonClass}><Icon className="size-4" /></button>;
    const currentTool = TOOL_OPTIONS.find((item) => item.value === tool)!;
    const toolKeys = ["V", "B", "M", "E", "L", "A", "R", "O", "T"];

    return <>
        <Modal className="canvas-glass-modal" open width={1320} footer={null} closable={false} keyboard={!busy && !objects.textEdit && !objects.selectedElement} mask={{ closable: false }} onCancel={close} styles={{ container: { padding: 0, overflow: "hidden" }, body: { padding: 0 } }} style={{ top: 20, maxWidth: "calc(100vw - 32px)", paddingBottom: 0 }}>
            <div data-canvas-draft-editor data-annotation-editor={annotation ? true : undefined} className="flex flex-col overflow-hidden rounded-xl" style={{ height: "calc(100dvh - 40px)", maxHeight: 920, background: theme.node.panel, color: theme.node.text, "--editor-hover": theme.toolbar.itemHover } as React.CSSProperties} onKeyDown={(event) => event.stopPropagation()}>
                <header className="flex h-16 shrink-0 items-center gap-3 border-b px-5" style={border}>
                    <Brush className="size-5" style={{ color: theme.toolbar.activeText }} />
                    <div className="mr-auto"><h2 className="m-0 text-sm font-semibold">{annotation ? "图片标注" : "画布草稿"}</h2><p className="m-0 mt-0.5 text-[11px]" style={{ color: theme.node.muted }}>{documentState.width} × {documentState.height} · {annotation ? "原图保留，保存后应用所有可见图层" : "分层绘制，自由构思"}</p></div>
                    <button type="button" title="撤销 Ctrl+Z" aria-label="撤销" disabled={busy || history.index === 0} onClick={undo} className={buttonClass}><Undo2 className="size-4" /><span className="hidden sm:inline">撤销</span></button>
                    <button type="button" title="重做 Ctrl+Shift+Z / Ctrl+Y" aria-label="重做" disabled={busy || history.index === history.entries.length - 1} onClick={redo} className={buttonClass}><Redo2 className="size-4" /><span className="hidden sm:inline">重做</span></button>
                    <span className="mx-1 h-5 border-l" style={border} />
                    <button type="button" disabled={busy} onClick={() => void downloadPng()} className={buttonClass}><Download className="size-4" /><span className="hidden md:inline">下载 PNG</span></button>
                    <button type="button" disabled={busy || Boolean(activeStroke)} onClick={() => void finishDraft()} className="flex h-9 items-center gap-2 rounded-lg px-4 text-xs font-semibold disabled:opacity-40" style={{ background: theme.node.activeStroke, color: theme.node.panel }}><Check className="size-4" />{finishing ? "正在保存…" : annotation ? "保存标注" : "完成草稿"}</button>
                    {iconButton("关闭编辑器", X, close)}
                </header>
                <fieldset disabled={busy} className="m-0 flex min-h-0 flex-1 border-0 p-0">
                    <aside aria-label="绘制工具" className="flex w-[68px] shrink-0 flex-col items-center overflow-y-auto gap-1 border-r py-3" style={border}>
                        {TOOL_OPTIONS.map(({ value, label, Icon }, index) => <button key={value} type="button" title={label + " (" + toolKeys[index] + ")"} aria-label={label} aria-pressed={tool === value} onClick={() => { objects.finishText(); objects.setSelection(null); setTool(value); }} className="flex h-[54px] w-[52px] flex-col items-center justify-center gap-1 rounded-lg transition-colors hover:bg-[var(--editor-hover)]" style={{ background: tool === value ? theme.toolbar.activeBg : undefined, color: tool === value ? theme.toolbar.activeText : theme.toolbar.item }}><Icon className="size-[18px]" /><span className="text-[10px]">{label}</span></button>)}
                        <div className="my-2 w-7 border-t" style={border} />
                        <button type="button" title="导入图片图层" aria-label="导入图片图层" onClick={() => fileInputRef.current?.click()} className="flex h-[54px] w-[52px] flex-col items-center justify-center gap-1 rounded-lg hover:bg-[var(--editor-hover)]"><ImagePlus className="size-[18px]" /><span className="text-[10px]">导入</span></button>
                        <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={(event) => void importImage(event.target.files?.[0])} />
                    </aside>
                    <section className="flex min-w-0 flex-1 flex-col">
                        <div data-object-properties className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-b px-4 py-2" style={border}>
                            <span className="text-xs font-medium">{subjectMode ? styledElement?.type === "camera" ? "镜头" : "角色" : styledElement ? styledElement.type === "text" ? "文字" : "选中对象" : currentTool.label}</span>
                            {subjectMode && styledElement ? <label className="flex items-center gap-2 text-[11px]">名称<input key={styledElement.id} aria-label="主体名称" maxLength={32} value={styledElement.text || ""} onChange={(event) => objects.patch({ text: event.target.value }, "重命名主体", true)} onBlur={() => objects.patch({ text: styledElement.text?.trim() || (styledElement.type === "camera" ? "镜头" : "角色") + styledElement.subjectNumber }, "重命名主体")} onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur(); }} className={fieldClass + " w-28"} style={border} /></label> : null}
                            {tool !== "eraser" ? <div className="flex items-center gap-1.5">{COLOR_SWATCHES.map((swatch) => <button key={swatch} type="button" aria-label={"选择颜色 " + swatch} onClick={() => { setColor(swatch); objects.patch({ color: swatch }); }} className="size-4 rounded-full" style={{ background: swatch, outline: displayColor === swatch ? "2px solid " + theme.toolbar.activeText : "1px solid " + theme.node.stroke, outlineOffset: displayColor === swatch ? 2 : 0 }} />)}<input aria-label="自定义颜色" type="color" value={displayColor} onChange={(event) => { setColor(event.target.value); objects.patch({ color: event.target.value }, "修改颜色", true); }} onBlur={objects.finishProperty} className="ml-1 size-6 cursor-pointer border-0 bg-transparent p-0" /></div> : null}
                            <label className="flex items-center gap-2 text-[11px]">{textMode ? "字号" : "粗细"}<input aria-label={textMode ? "文字字号" : "笔触粗细"} type="number" min={1} max={textMode ? 512 : 200} value={Math.round(displaySize)} onChange={(event) => { const value = Math.max(1, Math.min(textMode ? 512 : 200, Number(event.target.value) || 1)); if (textMode) setFontSize(value); else setWidth(value); objects.patch(textMode ? { fontSize: value } : { size: value }, "修改大小", true); }} onBlur={objects.finishProperty} onKeyUp={(event) => { if (event.key === "Enter") objects.finishProperty(); }} className={fieldClass + " w-16"} style={border} /><span>px</span></label>
                            {textMode ? <div className="flex items-center gap-1">
                                <button type="button" aria-label="文字加粗" aria-pressed={(styledElement?.fontWeight ?? fontWeight) === 700} className={buttonClass} style={{ background: (styledElement?.fontWeight ?? fontWeight) === 700 ? theme.toolbar.activeBg : undefined }} onClick={() => { const value = (styledElement?.fontWeight ?? fontWeight) === 700 ? 400 : 700; setFontWeight(value); objects.patch({ fontWeight: value }); }}><Bold className="size-4" /></button>
                                <button type="button" aria-label="文字斜体" aria-pressed={styledElement?.italic ?? italic} className={buttonClass} style={{ background: (styledElement?.italic ?? italic) ? theme.toolbar.activeBg : undefined }} onClick={() => { const value = !(styledElement?.italic ?? italic); setItalic(value); objects.patch({ italic: value }); }}><Italic className="size-4" /></button>
                                {([{ value: "left", label: "左对齐", Icon: AlignLeft }, { value: "center", label: "居中对齐", Icon: AlignCenter }, { value: "right", label: "右对齐", Icon: AlignRight }] as const).map(({ value, label, Icon }) => <button key={value} type="button" aria-label={label} aria-pressed={(styledElement?.textAlign ?? textAlign) === value} className={buttonClass} onClick={() => { setTextAlign(value); objects.patch({ textAlign: value }); }}><Icon className="size-4" /></button>)}
                            </div> : null}
                            {tool !== "eraser" ? <label className="flex items-center gap-2 text-[11px]">不透明度<input aria-label="笔触不透明度" type="range" min={1} max={100} value={displayOpacity} onChange={(event) => { const value = Number(event.target.value); setOpacity(value); objects.patch({ opacity: value }, "修改透明度", true); }} onPointerUp={objects.finishProperty} onKeyUp={objects.finishProperty} onBlur={objects.finishProperty} className="w-16" style={{ accentColor: theme.toolbar.activeText }} /><span className="w-8 tabular-nums">{displayOpacity}%</span></label> : <span className="text-[11px]" style={{ color: theme.node.muted }}>仅擦除当前图层，原图不受影响</span>}
                            {objects.selectedElement && !objects.textEdit ? <>{objects.selectedElement.type === "text" ? <button type="button" className={buttonClass} onClick={() => objects.beginText(objects.selection!, objects.selectedElement!)}>编辑文字</button> : null}{iconButton("删除对象", Trash2, objects.remove)}</> : null}
                        </div>
                        {!annotation ? <div className="flex flex-wrap items-center gap-3 border-b px-4 py-2 text-xs" style={border}>
                            <div className="flex items-center gap-1" aria-label="方位预设"><span className="mr-1 text-[11px]" style={{ color: theme.node.muted }}>方位预设</span><button type="button" aria-label="添加镜头" disabled={!activeLayer || activeLayer.locked || !activeLayer.visible} onClick={() => addSubject("camera")} className={buttonClass}><Video className="size-4" />镜头</button><button type="button" aria-label="添加角色" disabled={!activeLayer || activeLayer.locked || !activeLayer.visible} onClick={() => addSubject("character")} className={buttonClass}><UserRound className="size-4" />角色</button></div>
                            <label className="flex items-center gap-2">画布比例<select aria-label="画布比例" value={ratio} onChange={(event) => { const preset = RATIOS.find((item) => item.value === event.target.value); setCustomSize(!preset); if (preset) resizeDocument(preset.width, preset.height); }} className={fieldClass} style={border}>{RATIOS.map((item) => <option key={item.value}>{item.value}</option>)}<option value="custom">自定义</option></select></label>
                            {ratio === "custom" ? <><input aria-label="画布宽度" type="number" value={customWidth} onChange={(event) => setCustomWidth(event.target.value)} onBlur={() => resizeDocument(Number(customWidth) || 64, documentState.height)} className={fieldClass + " w-20"} style={border} />×<input aria-label="画布高度" type="number" value={customHeight} onChange={(event) => setCustomHeight(event.target.value)} onBlur={() => resizeDocument(documentState.width, Number(customHeight) || 64)} className={fieldClass + " w-20"} style={border} /></> : null}
                            <button type="button" className={buttonClass} onClick={() => commit({ ...documentState, background: documentState.background === "white" ? "transparent" : "white" }, "切换背景")}>{documentState.background === "white" ? "白色背景" : "透明背景"}</button>
                        </div> : null}
                        <div ref={setAreaElement} className="relative min-h-0 flex-1 overflow-auto" style={{ backgroundColor: theme.canvas.background, backgroundImage: "radial-gradient(" + theme.canvas.dot + " 1px, transparent 1px)", backgroundSize: "20px 20px" }}>
                            <div className="flex min-h-full min-w-full items-center justify-center p-8" style={{ width: documentState.width * canvasScale + 64, height: documentState.height * canvasScale + 64 }}>
                                <div className="relative shrink-0" style={{ width: documentState.width * canvasScale, height: documentState.height * canvasScale }}>
                                <canvas ref={setCanvas} tabIndex={0} aria-label={annotation ? "标注绘图区" : "草稿绘图区"} className="block shrink-0 touch-none outline-none" style={{ width: documentState.width * canvasScale, height: documentState.height * canvasScale, boxShadow: "0 8px 36px #00000018", cursor: tool === "select" ? "default" : activeLayer?.locked || !activeLayer?.visible ? "not-allowed" : tool === "text" ? "text" : "crosshair" }} onPointerDown={(event) => { event.currentTarget.focus({ preventScroll: true }); startDrawing(event); }} onPointerMove={moveDrawing} onPointerUp={finishDrawing} onPointerCancel={() => { strokeRef.current = null; setActiveStroke(null); objects.cancel(); }} onDoubleClick={(event) => { const hit = objects.hit(pointFromEvent(event)); const element = documentState.layers.find((layer) => layer.id === hit?.layerId)?.elements.find((item) => item.id === hit?.elementId); if (hit && element?.type === "text") { setTool("select"); objects.beginText(hit, element); } }} />
                                <CanvasDrawingSelection objects={objects} scale={canvasScale} theme={theme} canvas={canvas} onFinishText={() => { objects.finishText(); setTool("select"); }} />
                                </div>
                            </div>
                        </div>
                        <footer className="flex h-10 shrink-0 items-center justify-between gap-2 border-t px-4 text-[11px]" style={{ ...border, color: theme.node.muted }}><span className="truncate">{importing ? "正在导入图片…" : activeLayer?.locked ? "当前图层已锁定，请先解锁" : !activeLayer?.visible ? "当前图层已隐藏" : objects.textEdit ? "Enter 完成 · Shift+Enter 换行 · Esc 取消" : subjectMode ? "拖动主体移动 · 拖箭头圆点调整朝向和长度 · 上方修改名称" : tool === "select" ? "拖动对象移动 · 拖手柄拉伸 · 双击文字编辑 · Delete 删除" : tool === "text" ? "点击位置输入文字 · 点击已有文字继续编辑" : "拖动绘制 · V 选择编辑 · Ctrl+Z 撤销"}</span><div className="flex shrink-0 items-center gap-1">{iconButton("缩小", Minus, () => setZoom(Math.max(0.1, canvasScale / 1.25)))}<button type="button" title="适应窗口" onClick={() => setZoom(null)} className={buttonClass}>{Math.round(canvasScale * 100)}% · 适应</button>{iconButton("放大", Plus, () => setZoom(Math.min(4, canvasScale * 1.25)))}</div></footer>
                    </section>
                    <aside className="flex w-[248px] shrink-0 flex-col border-l xl:w-[272px]" style={border}>
                        <div className="flex h-14 shrink-0 items-center gap-5 border-b px-4" style={border}>{(["layers", "history"] as const).map((value) => <button type="button" key={value} onClick={() => setPanel(value)} className="relative h-full text-xs font-medium" style={{ color: panel === value ? theme.node.text : theme.node.muted, borderBottom: panel === value ? "2px solid " + theme.toolbar.activeText : "2px solid transparent" }}>{value === "layers" ? "图层" : "历史与回滚"}</button>)}<span className="ml-auto text-[10px]" style={{ color: theme.node.muted }}>{documentState.layers.length} 层</span></div>
                        {panel === "layers" ? <>
                            <div className="flex items-center justify-between px-3 py-2"><span className="text-[10px]" style={{ color: theme.node.muted }}>上层内容显示在前</span><button type="button" onClick={addLayer} className={buttonClass}><Plus className="size-3.5" />新建图层</button></div>
                            <div className="thin-scrollbar min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3">
                                {[...documentState.layers].reverse().map((layer) => { const index = documentState.layers.indexOf(layer); return <div key={layer.id} data-layer-id={layer.id} className="group rounded-lg px-2 py-2" style={{ background: selectedLayerId === layer.id ? theme.toolbar.activeBg : undefined }} onClick={() => setActiveLayerId(layer.id)}>
                                    <div className="flex items-center gap-2"><input type="checkbox" aria-label={"选择图层 " + layer.name} checked={selectedIds.includes(layer.id)} onClick={(event) => event.stopPropagation()} onChange={(event) => setSelectedIds((ids) => event.target.checked ? [...ids, layer.id] : ids.filter((id) => id !== layer.id))} style={{ accentColor: theme.toolbar.activeText }} /><span className="grid size-8 shrink-0 place-items-center rounded-md border" style={{ ...border, color: selectedLayerId === layer.id ? theme.toolbar.activeText : theme.node.muted }}>{layer.image ? <ImagePlus className="size-4" /> : <Pencil className="size-4" />}</span><input key={layer.name} aria-label="图层名称" defaultValue={layer.name} onBlur={(event) => { const name = event.target.value.trim(); if (name && name !== layer.name) changeLayer(layer.id, (item) => ({ ...item, name }), "重命名图层"); }} className="min-w-0 flex-1 bg-transparent text-xs outline-none" /><span className="text-[10px] tabular-nums" style={{ color: theme.node.muted }}>{layer.elements.length}</span></div>
                                    <div className="mt-1 flex items-center justify-end" onClick={(event) => event.stopPropagation()}>{iconButton(layer.visible ? "隐藏图层" : "显示图层", layer.visible ? Eye : EyeOff, () => changeLayer(layer.id, (item) => ({ ...item, visible: !item.visible }), layer.visible ? "隐藏图层" : "显示图层"))}{iconButton(layer.locked ? "解锁图层" : "锁定图层", layer.locked ? Lock : LockOpen, () => changeLayer(layer.id, (item) => ({ ...item, locked: !item.locked }), layer.locked ? "解锁图层" : "锁定图层"))}{iconButton("上移图层", ArrowUp, () => moveLayer(layer.id, 1), index === documentState.layers.length - 1)}{iconButton("下移图层", ArrowDown, () => moveLayer(layer.id, -1), index === 0)}{iconButton("移除图层", Trash2, () => removeLayers([layer.id]))}</div>
                                </div>; })}
                                {annotation ? <div className="mt-2 flex items-center gap-3 border-t px-3 py-3 text-xs" style={{ ...border, color: theme.node.muted }}><Lock className="size-4" /><span>原始图片</span><span className="ml-auto text-[10px]">始终保留</span></div> : null}
                            </div>
                            {activeLayer?.image ? <div className="space-y-2 border-t px-3 py-3" style={border}><span className="text-[11px] font-medium">图片位置与尺寸</span><div className="grid grid-cols-2 gap-2">{(["x", "y", "width", "height", "opacity"] as const).map((key) => <label key={activeLayer.id + key + activeLayer.image![key]} className="flex items-center gap-1 text-[10px]">{{ x: "X", y: "Y", width: "宽", height: "高", opacity: "透明度" }[key]}<input type="number" disabled={activeLayer.locked} aria-label={"图片" + key} defaultValue={Math.round(activeLayer.image![key])} onBlur={(event) => { const value = Number(event.target.value); if (Number.isFinite(value) && value !== activeLayer.image![key]) changeLayer(activeLayer.id, (layer) => ({ ...layer, image: { ...layer.image!, [key]: key === "opacity" ? Math.min(100, Math.max(0, value)) : key === "width" || key === "height" ? Math.max(1, value) : value } }), "调整图片图层"); }} className={fieldClass + " w-full"} style={border} /></label>)}</div></div> : null}
                            <div className="flex items-center justify-between border-t px-3 py-2" style={border}><span className="text-[10px]" style={{ color: theme.node.muted }}>已选 {selectedIds.length} 层</span><button type="button" disabled={!selectedIds.length} onClick={() => removeLayers(selectedIds)} className={buttonClass}><Trash2 className="size-3.5" />移除所选</button></div>
                        </> : <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto px-3 py-3">
                            <div className="mb-3 text-[10px]" style={{ color: theme.node.muted }}>点击操作回到当时状态，仍可重做</div>
                            {[...history.entries].map((entry, index) => <button key={index} type="button" onClick={() => goToOperation(index)} className="mb-1 flex w-full items-center gap-2 rounded-md px-2 py-2.5 text-left text-xs" style={{ background: history.index === index ? theme.toolbar.activeBg : undefined, opacity: index > history.index ? 0.45 : 1 }}><span className="w-5 text-[10px] tabular-nums" style={{ color: theme.node.muted }}>{String(index).padStart(2, "0")}</span><span className="flex-1">{entry.label}</span>{index === history.index ? <Check className="size-3.5" style={{ color: theme.toolbar.activeText }} /> : null}</button>)}
                            {annotation ? <div className="mt-5 border-t pt-4" style={border}><div className="mb-3 text-[11px] font-semibold">已保存版本</div>{[...annotation.document.versions].reverse().map((version) => { const index = annotation.document.versions.indexOf(version); return <div key={version.id} className="mb-2 rounded-lg border p-3" style={border}><div className="flex items-center justify-between text-xs"><span>{index === 0 ? "原图" : "版本 " + index}</span><span className="text-[10px]" style={{ color: theme.toolbar.activeText }}>{version.id === annotation.document.currentVersionId ? "当前版本" : ""}</span></div><div className="my-2 text-[10px]" style={{ color: theme.node.muted }}>{version.createdAt ? new Date(version.createdAt).toLocaleString() : "初始版本"} · {version.activeBatchIds.length} 层</div><button type="button" className={buttonClass + " w-full"} style={{ background: theme.toolbar.itemHover }} onClick={() => { const layers = annotationLayers(annotation.document, version); commit({ ...documentState, layers: [...layers, createLayer("新标注")] }, "恢复" + (index === 0 ? "原图" : "版本 " + index)); setActiveLayerId(""); }}>恢复此版本</button></div>; })}</div> : null}
                        </div>}
                    </aside>
                </fieldset>
                {imageError ? <div role="alert" className="border-t px-4 py-2 text-xs" style={border}>{imageError}，保存时会重新读取。</div> : null}
            </div>
        </Modal>

    </>;
}

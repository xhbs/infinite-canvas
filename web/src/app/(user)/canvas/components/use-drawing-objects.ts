import { useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { nanoid } from "nanoid";
import type { CanvasDraftDocument, CanvasDraftElement, CanvasDraftPoint } from "../types";
import { elementBounds, hitDrawingElement, replaceDrawingElement, transformDrawingElement, type DrawingBounds, type DrawingHandle, type DrawingSelection } from "../utils/canvas-drawing-objects";
import { isDrawingSubject, textFontSize } from "../utils/canvas-drawing";

export function useDrawingObjects(document: CanvasDraftDocument, canvas: HTMLCanvasElement | null, scale: number, annotation: boolean, commit: (document: CanvasDraftDocument, label: string) => void) {
    const [selection, setSelection] = useState<DrawingSelection | null>(null);
    const [preview, setPreview] = useState<CanvasDraftDocument | null>(null);
    const [textEdit, setTextEdit] = useState<{ selected: DrawingSelection; element: CanvasDraftElement } | null>(null);
    const textRef = useRef(textEdit);
    const previewRef = useRef(preview);
    const drag = useRef<{ selected: DrawingSelection; element: CanvasDraftElement; bounds: DrawingBounds; point: CanvasDraftPoint; handle: DrawingHandle; base: CanvasDraftDocument } | null>(null);
    const shown = preview || document;
    const selectedLayer = shown.layers.find((layer) => layer.id === selection?.layerId && layer.visible && !layer.locked);
    const selectedElement = selectedLayer?.elements.find((element) => element.id === selection?.elementId) || null;
    const context = canvas?.getContext("2d");
    const bounds = selectedElement && context ? elementBounds(selectedElement, context, annotation) : null;
    const showPreview = (next: CanvasDraftDocument | null) => { previewRef.current = next; setPreview(next); };
    const pointFromEvent = (event: { clientX: number; clientY: number }) => {
        const rect = canvas!.getBoundingClientRect();
        return { x: (event.clientX - rect.left) * document.width / rect.width, y: (event.clientY - rect.top) * document.height / rect.height };
    };
    const hit = (point: CanvasDraftPoint) => context ? hitDrawingElement(document, point, context, 6 / scale, annotation) : null;
    const finishText = () => {
        const edit = textRef.current;
        if (!edit) return previewRef.current || document;
        const next = replaceDrawingElement(document, edit.selected, edit.element.text?.trim() ? edit.element : null);
        const original = document.layers.find((layer) => layer.id === edit.selected.layerId)?.elements.find((element) => element.id === edit.selected.elementId);
        if (JSON.stringify(original) !== JSON.stringify(edit.element.text?.trim() ? edit.element : undefined)) commit(next, original ? "编辑文字" : "添加文字");
        textRef.current = null; setTextEdit(null); showPreview(null);
        setSelection(edit.element.text?.trim() ? edit.selected : null);
        return next;
    };
    const cancel = () => { textRef.current = null; setTextEdit(null); drag.current = null; showPreview(null); };
    const beginText = (selected: DrawingSelection, element: CanvasDraftElement) => {
        const box = context ? elementBounds(element, context, annotation) : element;
        const edit = { selected, element: { ...element, x: box.x, y: box.y, fontSize: textFontSize(element, annotation) } };
        textRef.current = edit; setTextEdit(edit); setSelection(selected);
    };
    const newText = (layerId: string, point: CanvasDraftPoint, style: Pick<CanvasDraftElement, "color" | "opacity"> & { fontSize: number; fontWeight: 400 | 700; italic: boolean; textAlign: "left" | "center" | "right" }) => {
        const element: CanvasDraftElement = { id: nanoid(), type: "text", ...point, ...style, size: style.fontSize, text: "" };
        beginText({ layerId, elementId: element.id }, element);
    };
    const changeText = (text: string) => {
        const edit = textRef.current;
        if (!edit) return;
        const next = { ...edit, element: { ...edit.element, text } };
        textRef.current = next; setTextEdit(next);
    };
    const patch = (change: Partial<CanvasDraftElement>, label = "修改对象样式", transient = false) => {
        const edit = textRef.current;
        if (edit) {
            const next = { ...edit, element: { ...edit.element, ...change } };
            textRef.current = next; setTextEdit(next);
        } else if (selection && selectedElement) {
            const next = replaceDrawingElement(document, selection, { ...selectedElement, ...change });
            if (transient) showPreview(next);
            else { showPreview(null); commit(next, label); }
        }
    };
    const finishProperty = () => {
        if (previewRef.current && !drag.current) { commit(previewRef.current, "修改对象样式"); showPreview(null); }
    };
    const beginDrag = (event: ReactPointerEvent<HTMLElement>, handle: DrawingHandle, selected = selection) => {
        if (!selected || !context) return;
        const layer = document.layers.find((item) => item.id === selected.layerId && item.visible && !item.locked);
        const element = layer?.elements.find((item) => item.id === selected.elementId);
        if (!element) return;
        event.preventDefault(); event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        setSelection(selected);
        drag.current = { selected, element, bounds: elementBounds(element, context, annotation), point: pointFromEvent(event), handle, base: document };
    };
    const move = (event: ReactPointerEvent<HTMLElement>) => {
        const current = drag.current;
        if (!current) return false;
        const point = pointFromEvent(event);
        const dx = point.x - current.point.x, dy = point.y - current.point.y;
        if (Math.hypot(dx, dy) < 0.5 / scale && !previewRef.current) return true;
        showPreview(replaceDrawingElement(current.base, current.selected, transformDrawingElement(current.element, current.bounds, current.handle, dx, dy, annotation, event.shiftKey)));
        return true;
    };
    const end = (event: ReactPointerEvent<HTMLElement>) => {
        if (!drag.current) return false;
        move(event);
        if (previewRef.current) commit(previewRef.current, drag.current.handle === "move" ? "移动对象" : isDrawingSubject(drag.current.element) ? "调整主体朝向" : "调整对象大小");
        drag.current = null; showPreview(null);
        return true;
    };
    const remove = () => {
        if (selection && selectedElement) { commit(replaceDrawingElement(document, selection, null), "删除对象"); setSelection(null); }
    };
    const nudge = (dx: number, dy: number) => {
        if (selection && selectedElement && bounds) commit(replaceDrawingElement(document, selection, transformDrawingElement(selectedElement, bounds, "move", dx, dy, annotation)), "移动对象");
    };
    return { selection, setSelection, selectedElement, bounds, shown, textEdit, beginText, newText, changeText, finishText, finishProperty, patch, cancel, hit, pointFromEvent, beginDrag, move, end, remove, nudge, dragging: Boolean(drag.current) };
}

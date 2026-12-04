import { useEffect, useRef } from "react";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasDraftElement } from "../types";
import type { DrawingHandle } from "../utils/canvas-drawing-objects";
import { isDrawingSubject, textFont, textLayout } from "../utils/canvas-drawing";
import type { useDrawingObjects } from "./use-drawing-objects";

export function CanvasDrawingSelection({ objects, scale, theme, canvas, onFinishText }: { objects: ReturnType<typeof useDrawingObjects>; scale: number; theme: CanvasTheme; canvas: HTMLCanvasElement | null; onFinishText: () => void }) {
    const { bounds, selectedElement, textEdit } = objects;
    if (textEdit) return <InlineText key={textEdit.element.id} element={textEdit.element} scale={scale} theme={theme} canvas={canvas} onChange={objects.changeText} onFinish={onFinishText} onCancel={objects.cancel} />;
    if (!bounds || !selectedElement) return null;
    const subject = isDrawingSubject(selectedElement);
    const line = selectedElement.type === "line" || selectedElement.type === "arrow";
    const handles: Array<{ handle: DrawingHandle; x: number; y: number; cursor: string }> = subject ? [
        { handle: "end", x: selectedElement.endX!, y: selectedElement.endY!, cursor: "crosshair" },
    ] : line ? [
        { handle: "start", x: selectedElement.x, y: selectedElement.y, cursor: "move" },
        { handle: "end", x: selectedElement.endX!, y: selectedElement.endY!, cursor: "move" },
    ] : [
        { handle: "nw", x: bounds.x, y: bounds.y, cursor: "nwse-resize" },
        { handle: "n", x: bounds.x + bounds.width / 2, y: bounds.y, cursor: "ns-resize" },
        { handle: "ne", x: bounds.x + bounds.width, y: bounds.y, cursor: "nesw-resize" },
        { handle: "e", x: bounds.x + bounds.width, y: bounds.y + bounds.height / 2, cursor: "ew-resize" },
        { handle: "se", x: bounds.x + bounds.width, y: bounds.y + bounds.height, cursor: "nwse-resize" },
        { handle: "s", x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height, cursor: "ns-resize" },
        { handle: "sw", x: bounds.x, y: bounds.y + bounds.height, cursor: "nesw-resize" },
        { handle: "w", x: bounds.x, y: bounds.y + bounds.height / 2, cursor: "ew-resize" },
    ];
    return <div className="pointer-events-none absolute inset-0" aria-label="对象选择框">
        <div className="absolute border" style={{ left: bounds.x * scale - 2, top: bounds.y * scale - 2, width: bounds.width * scale + 4, height: bounds.height * scale + 4, borderColor: theme.toolbar.activeText }} />
        {handles.map(({ handle, x, y, cursor }) => <button key={handle} type="button" aria-label={subject ? "调整主体朝向和箭头长度" : "调整对象 " + handle} title={subject ? "拖动调整朝向和长度" : undefined} className={subject ? "pointer-events-auto absolute grid size-11 touch-none place-items-center rounded-full" : "pointer-events-auto absolute size-3 touch-none rounded-sm border"} style={{ left: x * scale - (subject ? 22 : 6), top: y * scale - (subject ? 22 : 6), background: subject ? undefined : theme.node.panel, borderColor: theme.toolbar.activeText, cursor, touchAction: "none" }} onPointerDown={(event) => objects.beginDrag(event, handle)} onPointerMove={objects.move} onPointerUp={objects.end} onPointerCancel={objects.cancel}>{subject ? <span className="size-3 rounded-full border-2" style={{ background: theme.node.panel, borderColor: theme.toolbar.activeText }} /> : null}</button>)}
    </div>;
}

function InlineText({ element, scale, theme, canvas, onChange, onFinish, onCancel }: { element: CanvasDraftElement; scale: number; theme: CanvasTheme; canvas: HTMLCanvasElement | null; onChange: (text: string) => void; onFinish: () => void; onCancel: () => void }) {
    const input = useRef<HTMLTextAreaElement>(null);
    const composing = useRef(false);
    useEffect(() => { input.current?.focus({ preventScroll: true }); input.current?.setSelectionRange(element.text?.length || 0, element.text?.length || 0); }, []);
    const context = canvas?.getContext("2d");
    const layout = context ? textLayout(context, element) : { width: 200, height: 40, fontSize: element.fontSize || 24 };
    return <textarea ref={input} data-drawing-text-editor aria-label="画布文字编辑" value={element.text || ""} placeholder="输入文字" rows={1} spellCheck={false} maxLength={2000} className="absolute resize-none overflow-hidden border-0 bg-transparent p-0 outline-none" style={{ left: element.x * scale, top: element.y * scale, width: (element.textWidth || (element.text ? layout.width + 2 : 160 / scale)) * scale, height: Math.max(layout.height, layout.fontSize * 1.2) * scale + 6, color: element.color, font: textFont({ ...element, fontSize: layout.fontSize * scale }), lineHeight: "1.2", textAlign: element.textAlign || "left", opacity: element.opacity / 100, whiteSpace: "pre-wrap", wordBreak: "break-all", overflowWrap: "anywhere", outline: "1px solid " + theme.toolbar.activeText, outlineOffset: 4 }} onChange={(event) => onChange(event.target.value)} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} onKeyDown={(event) => {
        event.stopPropagation();
        if (composing.current || event.nativeEvent.isComposing) return;
        if (event.key === "Escape") { event.preventDefault(); onCancel(); }
        if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); onFinish(); }
    }} onBlur={(event) => { if (event.relatedTarget instanceof Element && event.relatedTarget.closest("[data-object-properties]")) return; onFinish(); }} />;
}

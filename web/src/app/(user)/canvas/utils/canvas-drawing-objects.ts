import type { CanvasDraftDocument, CanvasDraftElement, CanvasDraftPoint } from "../types";
import { isDrawingSubject, subjectLayout, textFontSize, textLayout } from "./canvas-drawing";

export type DrawingSelection = { layerId: string; elementId: string };
export type DrawingBounds = { x: number; y: number; width: number; height: number };
export type DrawingHandle = "move" | "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "start" | "end";

export function elementBounds(element: CanvasDraftElement, context: CanvasRenderingContext2D, annotation = false): DrawingBounds {
    if (isDrawingSubject(element)) {
        const { icon, labelBounds } = subjectLayout(context, element);
        const x = Math.min(icon.x, labelBounds.x, element.endX ?? element.x);
        const y = Math.min(icon.y, labelBounds.y, element.endY ?? element.y);
        return { x, y, width: Math.max(icon.x + icon.width, labelBounds.x + labelBounds.width, element.endX ?? element.x) - x, height: Math.max(icon.y + icon.height, labelBounds.y + labelBounds.height, element.endY ?? element.y) - y };
    }
    if (element.type === "text") {
        const layout = textLayout(context, element, annotation);
        return { x: element.x, y: element.y - (!annotation && element.fontSize === undefined ? layout.fontSize * 0.8 : 0), width: layout.width, height: layout.height };
    }
    const points = element.points?.length ? element.points : [{ x: element.x, y: element.y }, { x: element.endX ?? element.x, y: element.endY ?? element.y }];
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const point of points) { left = Math.min(left, point.x); top = Math.min(top, point.y); right = Math.max(right, point.x); bottom = Math.max(bottom, point.y); }
    return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

function distanceToSegment(point: CanvasDraftPoint, start: CanvasDraftPoint, end: CanvasDraftPoint) {
    const dx = end.x - start.x, dy = end.y - start.y;
    const fraction = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(point.x - start.x - fraction * dx, point.y - start.y - fraction * dy);
}

export function hitDrawingElement(document: CanvasDraftDocument, point: CanvasDraftPoint, context: CanvasRenderingContext2D, tolerance: number, annotation = false): DrawingSelection | null {
    for (const layer of [...document.layers].reverse()) {
        if (!layer.visible || layer.locked) continue;
        for (const element of [...layer.elements].reverse()) {
            if (element.type === "eraser") continue;
            const bounds = elementBounds(element, context, annotation);
            const margin = tolerance + element.size / 2;
            if (point.x < bounds.x - margin || point.x > bounds.x + bounds.width + margin || point.y < bounds.y - margin || point.y > bounds.y + bounds.height + margin) continue;
            if (isDrawingSubject(element)) {
                const { icon, labelBounds, arrow, hasArrow } = subjectLayout(context, element);
                const contains = (box: DrawingBounds) => point.x >= box.x - margin && point.x <= box.x + box.width + margin && point.y >= box.y - margin && point.y <= box.y + box.height + margin;
                if (!contains(icon) && !contains(labelBounds) && !(hasArrow && distanceToSegment(point, arrow, { x: element.endX!, y: element.endY! }) <= margin)) continue;
            } else if (element.points?.length) {
                if (!element.points.some((end, index) => distanceToSegment(point, element.points![Math.max(0, index - 1)], end) <= margin)) continue;
            } else if (element.type === "line" || element.type === "arrow") {
                if (distanceToSegment(point, element, { x: element.endX!, y: element.endY! }) > margin) continue;
            } else if (element.type === "ellipse") {
                if (((point.x - bounds.x - bounds.width / 2) / (bounds.width / 2 + margin)) ** 2 + ((point.y - bounds.y - bounds.height / 2) / (bounds.height / 2 + margin)) ** 2 > 1) continue;
            }
            return { layerId: layer.id, elementId: element.id };
        }
    }
    return null;
}

export function replaceDrawingElement(document: CanvasDraftDocument, selected: DrawingSelection, element: CanvasDraftElement | null) {
    return { ...document, layers: document.layers.map((layer) => layer.id !== selected.layerId ? layer : { ...layer, elements: element ? layer.elements.some((item) => item.id === selected.elementId) ? layer.elements.map((item) => item.id === selected.elementId ? element : item) : [...layer.elements, element] : layer.elements.filter((item) => item.id !== selected.elementId) }) };
}

export function transformDrawingElement(element: CanvasDraftElement, bounds: DrawingBounds, handle: DrawingHandle, dx: number, dy: number, annotation = false, keepRatio = false): CanvasDraftElement {
    if (handle === "move") return { ...element, x: element.x + dx, y: element.y + dy, endX: element.endX === undefined ? undefined : element.endX + dx, endY: element.endY === undefined ? undefined : element.endY + dy, points: element.points?.map((point) => ({ x: point.x + dx, y: point.y + dy })) };
    if (handle === "start") return { ...element, x: element.x + dx, y: element.y + dy };
    if (handle === "end") return { ...element, endX: (element.endX ?? element.x) + dx, endY: (element.endY ?? element.y) + dy };
    let width = Math.max(2, bounds.width + (handle.includes("e") ? dx : handle.includes("w") ? -dx : 0));
    let height = Math.max(2, bounds.height + (handle.includes("s") ? dy : handle.includes("n") ? -dy : 0));
    if (keepRatio || element.type === "text" && handle.length === 2) {
        const scale = Math.abs(width / bounds.width - 1) >= Math.abs(height / bounds.height - 1) ? width / bounds.width : height / bounds.height;
        width = bounds.width * scale; height = bounds.height * scale;
    }
    const x = bounds.x + (handle.includes("w") ? bounds.width - width : 0);
    const y = bounds.y + (handle.includes("n") ? bounds.height - height : 0);
    const sx = width / bounds.width, sy = height / bounds.height;
    const point = (px: number, py: number) => ({ x: x + (px - bounds.x) * sx, y: y + (py - bounds.y) * sy });
    if (element.type === "text") return { ...element, x, y, textWidth: width, fontSize: Math.max(6, textFontSize(element, annotation) * (handle === "w" || handle === "e" ? 1 : sy)) };
    const start = point(element.x, element.y), end = point(element.endX ?? element.x, element.endY ?? element.y);
    return { ...element, ...start, endX: end.x, endY: end.y, points: element.points?.map((item) => point(item.x, item.y)) };
}

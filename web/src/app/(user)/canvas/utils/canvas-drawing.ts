import type { CanvasDraftDocument, CanvasDraftElement } from "../types";

export function isDrawingSubject(element?: CanvasDraftElement | null) {
    return element?.type === "camera" || element?.type === "character";
}

export function textFontSize(element: CanvasDraftElement, annotation = false) {
    return element.fontSize ?? element.size * (annotation ? 1 : 2);
}

export function textFont(element: CanvasDraftElement, annotation = false) {
    return `${element.italic ? "italic " : ""}${element.fontWeight === 700 ? "bold " : ""}${textFontSize(element, annotation)}px sans-serif`;
}

export function textLayout(context: CanvasRenderingContext2D, element: CanvasDraftElement, annotation = false) {
    context.save();
    context.font = textFont(element, annotation);
    const fontSize = textFontSize(element, annotation);
    const lines = (element.text || "").split("\n").flatMap((paragraph) => {
        if (!element.textWidth) return [paragraph];
        const wrapped: string[] = [];
        let line = "";
        for (const character of paragraph) {
            if (line && context.measureText(line + character).width > element.textWidth) { wrapped.push(line); line = ""; }
            line += character;
        }
        return [...wrapped, line];
    });
    const width = element.textWidth || Math.max(fontSize, ...lines.map((line) => context.measureText(line).width));
    context.restore();
    return { lines, width, height: Math.max(1, lines.length) * fontSize * 1.2, fontSize };
}

export function subjectLayout(context: CanvasRenderingContext2D, element: CanvasDraftElement) {
    const size = element.subjectSize ?? 64;
    const icon = { x: element.x - size / 2, y: element.y - size / 2, width: size, height: size };
    const label: CanvasDraftElement = { ...element, type: "text", fontSize: element.fontSize ?? 24, textAlign: "center" };
    label.textWidth = Math.min(size * 3, textLayout(context, label).width);
    const layout = textLayout(context, label);
    label.x = element.x - layout.width / 2;
    // Keep the upright name on the side opposite the arrow so downward arrows do not cross it.
    label.y = (element.endY ?? element.y) > element.y ? icon.y - size / 8 - layout.height : icon.y + size + size / 8;
    const dx = (element.endX ?? element.x) - element.x, dy = (element.endY ?? element.y) - element.y;
    const length = Math.hypot(dx, dy);
    const inset = Math.min(length, size * 0.65);
    const arrow: CanvasDraftElement = { ...element, type: "arrow", x: element.x + dx / (length || 1) * inset, y: element.y + dy / (length || 1) * inset };
    return { icon, label, labelBounds: { x: label.x, y: label.y, width: layout.width, height: layout.height }, arrow, hasArrow: length > inset };
}

function drawSubject(context: CanvasRenderingContext2D, element: CanvasDraftElement) {
    const { icon, label, arrow, hasArrow } = subjectLayout(context, element);
    if (hasArrow) drawElement(context, arrow);
    drawElement(context, label);
    context.save();
    context.translate(icon.x, icon.y);
    context.scale(icon.width / 24, icon.height / 24);
    context.lineWidth = element.size * 24 / icon.width;
    context.beginPath();
    // Match the Lucide Video / UserRound symbols used by the preset buttons.
    if (element.type === "camera") {
        context.roundRect(2, 6, 14, 12, 2);
        context.moveTo(16, 10.5);
        context.lineTo(22, 7);
        context.lineTo(22, 17);
        context.lineTo(16, 13);
    } else {
        context.arc(12, 8, 5, 0, Math.PI * 2);
        context.moveTo(20, 21);
        context.arc(12, 21, 8, 0, Math.PI, true);
    }
    context.stroke();
    context.restore();
}

export function drawElement(context: CanvasRenderingContext2D, element: CanvasDraftElement, annotation = false) {
    context.save();
    context.globalAlpha = element.type === "eraser" ? 1 : element.opacity / 100;
    context.globalCompositeOperation = element.type === "eraser" ? "destination-out" : "source-over";
    context.strokeStyle = element.color;
    context.fillStyle = element.color;
    context.lineWidth = element.size;
    context.lineCap = "round";
    context.lineJoin = "round";

    if (isDrawingSubject(element)) {
        drawSubject(context, element);
    } else if (element.type === "text") {
        const layout = textLayout(context, element, annotation);
        context.font = textFont(element, annotation);
        context.textBaseline = annotation || element.fontSize !== undefined ? "top" : "alphabetic";
        context.textAlign = element.textAlign || "left";
        const offset = element.textAlign === "center" ? layout.width / 2 : element.textAlign === "right" ? layout.width : 0;
        layout.lines.forEach((line, index) => context.fillText(line, element.x + offset, element.y + index * layout.fontSize * 1.2));
    } else if (element.points?.length) {
        context.beginPath();
        context.moveTo(element.points[0].x, element.points[0].y);
        element.points.slice(1).forEach((point) => context.lineTo(point.x, point.y));
        if (element.points.length === 1) context.lineTo(element.points[0].x + 0.1, element.points[0].y + 0.1);
        context.stroke();
    } else if (element.endX !== undefined && element.endY !== undefined) {
        const width = element.endX - element.x;
        const height = element.endY - element.y;
        context.beginPath();
        if (element.type === "rectangle") context.rect(element.x, element.y, width, height);
        else if (element.type === "ellipse") context.ellipse(element.x + width / 2, element.y + height / 2, Math.abs(width / 2), Math.abs(height / 2), 0, 0, Math.PI * 2);
        else {
            context.moveTo(element.x, element.y);
            context.lineTo(element.endX, element.endY);
            context.stroke();
            if (element.type === "arrow") {
                const angle = Math.atan2(height, width);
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

export function renderDraft(context: CanvasRenderingContext2D, draft: CanvasDraftDocument, imageElements: Record<string, HTMLImageElement>, activeLayerId?: string, activeStroke?: CanvasDraftElement | null, scratch?: HTMLCanvasElement, sourceImage?: CanvasImageSource) {
    context.canvas.width = draft.width;
    context.canvas.height = draft.height;
    context.clearRect(0, 0, draft.width, draft.height);
    if (draft.background === "white") {
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, draft.width, draft.height);
    }
    if (sourceImage) context.drawImage(sourceImage, 0, 0, draft.width, draft.height);
    const layerCanvas = scratch || document.createElement("canvas");
    layerCanvas.width = draft.width;
    layerCanvas.height = draft.height;
    const layerContext = layerCanvas.getContext("2d");
    if (!layerContext) return;

    draft.layers.forEach((layer) => {
        if (!layer.visible) return;
        layerContext.clearRect(0, 0, draft.width, draft.height);
        if (layer.image) {
            const image = imageElements[layer.image.storageKey];
            if (image?.complete && image.naturalWidth) {
                layerContext.globalAlpha = layer.image.opacity / 100;
                layerContext.drawImage(image, layer.image.x, layer.image.y, layer.image.width, layer.image.height);
                layerContext.globalAlpha = 1;
            }
        }
        layer.elements.forEach((element) => drawElement(layerContext, element, Boolean(sourceImage)));
        if (activeStroke && activeLayerId === layer.id) drawElement(layerContext, activeStroke, Boolean(sourceImage));
        context.drawImage(layerCanvas, 0, 0);
    });
}


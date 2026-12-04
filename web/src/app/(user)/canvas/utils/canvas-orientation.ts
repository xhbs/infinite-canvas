import { nanoid } from "nanoid";

import type { CanvasDraftDocument, CanvasDraftElement, CanvasDraftLayer, CanvasOrientationObjectInput, CanvasOrientationObjectType, CanvasDraftPoint } from "../types";

export type CanvasOrientationHandle = "move" | "heading" | "gaze" | "motion";

const DEFAULT_COLORS: Record<CanvasOrientationObjectType, string[]> = {
    character: ["#7b1fa2", "#f57c00", "#1976d2", "#388e3c"],
    camera: ["#263238"],
    object: ["#546e7a"],
    segment: ["#546e7a"],
};

function normalizeDegrees(angle: number) {
    return (angle % 360 + 360) % 360;
}

export function isCanvasOrientationObject(element: CanvasDraftElement): element is CanvasDraftElement & { type: CanvasOrientationObjectType } {
    return element.type === "character" || element.type === "camera" || element.type === "object" || element.type === "segment";
}

export function createCanvasOrientationElement(input: CanvasOrientationObjectInput, width: number, height: number, index: number): CanvasDraftElement {
    const defaults = input.type === "character" ? { width: 5.5, height: 7 } : input.type === "camera" ? { width: 5, height: 4.5 } : input.type === "object" ? { width: 18, height: 9 } : { width: 30, height: 1.2 };
    return {
        id: nanoid(),
        type: input.type,
        x: width * Math.max(0, Math.min(100, input.x)) / 100,
        y: height * Math.max(0, Math.min(100, input.y)) / 100,
        text: input.name,
        color: input.color || DEFAULT_COLORS[input.type][index % DEFAULT_COLORS[input.type].length],
        size: input.type === "segment" ? 9 : 4,
        opacity: 100,
        angleDegrees: normalizeDegrees(input.angleDegrees ?? 0),
        gazeAngleDegrees: input.gazeAngleDegrees === undefined ? undefined : normalizeDegrees(input.gazeAngleDegrees),
        viewAngleDegrees: input.viewAngleDegrees ?? (input.type === "camera" ? 60 : undefined),
        motionAngleDegrees: input.motionAngleDegrees === undefined ? undefined : normalizeDegrees(input.motionAngleDegrees),
        motionDistance: input.motionDistance === undefined ? undefined : height * input.motionDistance / 100,
        objectWidth: width * (input.width ?? defaults.width) / 100,
        objectHeight: height * (input.height ?? defaults.height) / 100,
    };
}

export function createOrientationDiagramDraft(objects: CanvasOrientationObjectInput[]): CanvasDraftDocument {
    const width = 1024;
    const height = 1024;
    const layer: CanvasDraftLayer = {
        id: nanoid(),
        name: "方位图",
        visible: true,
        locked: false,
        elements: objects.map((object, index) => createCanvasOrientationElement(object, width, height, index)),
    };
    return { width, height, background: "white", completed: false, kind: "orientation-diagram", layers: [layer] };
}

function angleRadians(angleDegrees: number) {
    return (angleDegrees - 90) * Math.PI / 180;
}

export function canvasOrientationPoint(element: CanvasDraftElement, angleDegrees: number, distance: number): CanvasDraftPoint {
    const radians = angleRadians(angleDegrees);
    return { x: element.x + Math.cos(radians) * distance, y: element.y + Math.sin(radians) * distance };
}

export function canvasOrientationAngle(center: CanvasDraftPoint, point: CanvasDraftPoint) {
    return normalizeDegrees(Math.atan2(point.y - center.y, point.x - center.x) * 180 / Math.PI + 90);
}

export function canvasOrientationHandle(element: CanvasDraftElement, handle: Exclude<CanvasOrientationHandle, "move">): CanvasDraftPoint | null {
    if (!isCanvasOrientationObject(element)) return null;
    if (handle === "gaze") return element.gazeAngleDegrees === undefined ? null : canvasOrientationPoint(element, element.gazeAngleDegrees, 102);
    if (handle === "motion") return element.motionAngleDegrees === undefined || !element.motionDistance ? null : canvasOrientationPoint(element, element.motionAngleDegrees, element.motionDistance);
    const distance = element.type === "segment" ? (element.objectWidth ?? 300) / 2 : element.type === "object" ? (element.objectWidth ?? 180) / 2 + 58 : 76;
    return canvasOrientationPoint(element, element.angleDegrees ?? 0, distance);
}

function distanceBetween(point: CanvasDraftPoint, other: CanvasDraftPoint) {
    return Math.hypot(point.x - other.x, point.y - other.y);
}

function distanceToSegment(point: CanvasDraftPoint, start: CanvasDraftPoint, end: CanvasDraftPoint) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const fraction = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(point.x - start.x - fraction * dx, point.y - start.y - fraction * dy);
}

export function hitCanvasOrientationHandle(element: CanvasDraftElement, point: CanvasDraftPoint, tolerance: number): CanvasOrientationHandle | null {
    if (!isCanvasOrientationObject(element)) return null;
    for (const handle of ["motion", "gaze", "heading"] as const) {
        const position = canvasOrientationHandle(element, handle);
        if (position && distanceBetween(position, point) <= tolerance) return handle;
    }
    return null;
}

export function hitCanvasOrientationObject(element: CanvasDraftElement, point: CanvasDraftPoint, tolerance: number) {
    if (!isCanvasOrientationObject(element)) return false;
    if (element.type === "segment") {
        const halfLength = (element.objectWidth ?? 300) / 2;
        return distanceToSegment(point, canvasOrientationPoint(element, element.angleDegrees ?? 0, -halfLength), canvasOrientationPoint(element, element.angleDegrees ?? 0, halfLength)) <= Math.max(tolerance + element.size / 2, 32);
    }
    const center = { x: element.x, y: element.y };
    const heading = canvasOrientationHandle(element, "heading");
    if (heading && distanceToSegment(point, center, heading) <= tolerance + 8) return true;
    const gaze = canvasOrientationHandle(element, "gaze");
    if (gaze && distanceToSegment(point, center, gaze) <= tolerance + 8) return true;
    const motion = canvasOrientationHandle(element, "motion");
    if (motion && distanceToSegment(point, center, motion) <= tolerance + 8) return true;
    const dx = point.x - element.x;
    const dy = point.y - element.y;
    const radians = -(element.angleDegrees ?? 0) * Math.PI / 180;
    const localX = dx * Math.cos(radians) - dy * Math.sin(radians);
    const localY = dx * Math.sin(radians) + dy * Math.cos(radians);
    const halfWidth = (element.objectWidth ?? 64) / 2;
    const halfHeight = (element.objectHeight ?? 64) / 2;
    if (element.type === "object") return Math.abs(localX) <= halfWidth + tolerance && Math.abs(localY) <= halfHeight + tolerance;
    return Math.hypot(dx, dy) <= Math.max(halfWidth, halfHeight, 26) + tolerance + 44;
}

function drawArrow(context: CanvasRenderingContext2D, start: CanvasDraftPoint, end: CanvasDraftPoint, color: string, width: number, dashed = false) {
    const radians = Math.atan2(end.y - start.y, end.x - start.x);
    const headSize = Math.max(12, width * 3.5);
    context.save();
    context.strokeStyle = color;
    context.lineWidth = width;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.setLineDash(dashed ? [10, 8] : []);
    context.beginPath();
    context.moveTo(start.x, start.y);
    context.lineTo(end.x, end.y);
    context.stroke();
    context.setLineDash([]);
    context.beginPath();
    context.moveTo(end.x, end.y);
    context.lineTo(end.x - headSize * Math.cos(radians - Math.PI / 6), end.y - headSize * Math.sin(radians - Math.PI / 6));
    context.moveTo(end.x, end.y);
    context.lineTo(end.x - headSize * Math.cos(radians + Math.PI / 6), end.y - headSize * Math.sin(radians + Math.PI / 6));
    context.stroke();
    context.restore();
}

function drawOrientationIcon(context: CanvasRenderingContext2D, element: CanvasDraftElement) {
    const angle = (element.angleDegrees ?? 0) * Math.PI / 180;
    context.save();
    context.translate(element.x, element.y);
    context.rotate(angle);
    context.strokeStyle = element.color;
    context.fillStyle = "#ffffff";
    context.lineWidth = element.size;
    context.lineCap = "round";
    context.lineJoin = "round";
    if (element.type === "character") {
        context.beginPath();
        context.arc(0, -14, 8, 0, Math.PI * 2);
        context.moveTo(-17, 22);
        context.quadraticCurveTo(-17, 1, 0, 0);
        context.quadraticCurveTo(17, 1, 17, 22);
        context.stroke();
    } else if (element.type === "camera") {
        context.beginPath();
        context.rect(-16, -9, 25, 20);
        context.moveTo(-8, -9);
        context.lineTo(0, -20);
        context.lineTo(8, -9);
        context.moveTo(9, -4);
        context.lineTo(19, -10);
        context.lineTo(19, 10);
        context.lineTo(9, 4);
        context.stroke();
    }
    context.restore();
}

function drawOrientationLabel(context: CanvasRenderingContext2D, element: CanvasDraftElement) {
    if (!element.text?.trim()) return;
    context.save();
    context.fillStyle = element.color;
    context.font = "22px sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";
    if (element.type === "object") context.fillText(element.text, element.x, element.y);
    else if (element.type === "segment") context.fillText(element.text, element.x, element.y - 22);
    else {
        const point = canvasOrientationPoint(element, (element.angleDegrees ?? 0) + 180, 48);
        context.fillText(element.text, point.x, point.y);
    }
    context.restore();
}

export function drawCanvasOrientationObject(context: CanvasRenderingContext2D, element: CanvasDraftElement) {
    if (!isCanvasOrientationObject(element)) return;
    const angleDegrees = element.angleDegrees ?? 0;
    if (element.type === "camera") {
        const radius = 230;
        const viewRadians = angleRadians(angleDegrees);
        const halfView = (element.viewAngleDegrees ?? 60) * Math.PI / 360;
        context.save();
        context.globalAlpha = 0.16;
        context.fillStyle = element.color;
        context.beginPath();
        context.moveTo(element.x, element.y);
        context.arc(element.x, element.y, radius, viewRadians - halfView, viewRadians + halfView);
        context.closePath();
        context.fill();
        context.restore();
    }
    if (element.type === "object") {
        context.save();
        context.translate(element.x, element.y);
        context.rotate(angleDegrees * Math.PI / 180);
        context.fillStyle = "#ffffff";
        context.strokeStyle = element.color;
        context.lineWidth = Math.max(4, element.size);
        context.beginPath();
        context.rect(-(element.objectWidth ?? 180) / 2, -(element.objectHeight ?? 90) / 2, element.objectWidth ?? 180, element.objectHeight ?? 90);
        context.fill();
        context.stroke();
        context.restore();
        drawArrow(context, canvasOrientationPoint(element, angleDegrees, (element.objectWidth ?? 180) / 2 + 4), canvasOrientationPoint(element, angleDegrees, (element.objectWidth ?? 180) / 2 + 58), element.color, Math.max(4, element.size));
    } else if (element.type === "segment") {
        const halfLength = (element.objectWidth ?? 300) / 2;
        context.save();
        context.strokeStyle = element.color;
        context.lineWidth = Math.max(7, element.objectHeight ?? element.size);
        context.lineCap = "round";
        const start = canvasOrientationPoint(element, angleDegrees, -halfLength);
        const end = canvasOrientationPoint(element, angleDegrees, halfLength);
        context.beginPath();
        context.moveTo(start.x, start.y);
        context.lineTo(end.x, end.y);
        context.stroke();
        context.restore();
    } else {
        drawOrientationIcon(context, element);
        const arrowStart = canvasOrientationPoint(element, angleDegrees, element.type === "camera" ? 24 : 28);
        const arrowEnd = canvasOrientationPoint(element, angleDegrees, 76);
        drawArrow(context, arrowStart, arrowEnd, element.color, Math.max(4, element.size));
    }
    if (element.type === "character" && element.gazeAngleDegrees !== undefined && Math.abs(((element.gazeAngleDegrees - angleDegrees + 540) % 360) - 180) > 3) {
        const gazeStart = canvasOrientationPoint(element, element.gazeAngleDegrees, 30);
        const gazeEnd = canvasOrientationPoint(element, element.gazeAngleDegrees, 102);
        drawArrow(context, gazeStart, gazeEnd, "#1976d2", 3, true);
    }
    if (element.motionAngleDegrees !== undefined && element.motionDistance) {
        const motionStart = { x: element.x, y: element.y };
        const motionEnd = canvasOrientationPoint(element, element.motionAngleDegrees, element.motionDistance);
        drawArrow(context, motionStart, motionEnd, "#f57c00", 5, true);
    }
    drawOrientationLabel(context, element);
}

export function drawCanvasOrientationLegend(context: CanvasRenderingContext2D) {
    const compact = context.canvas.width < 900;
    const height = compact ? 60 : 38;
    const top = context.canvas.height - height - 12;
    context.save();
    context.fillStyle = "rgba(255,255,255,0.94)";
    context.fillRect(14, top, context.canvas.width - 28, height);
    context.fillStyle = "#263238";
    context.font = compact ? "14px sans-serif" : "16px sans-serif";
    context.textBaseline = "middle";
    if (compact) {
        context.fillText("实箭头：朝向 / 拍摄方向", 26, top + 16);
        context.fillText("蓝虚线：人物视线", 390, top + 16);
        context.fillText("扇形：摄影机视野", 26, top + 44);
        context.fillText("橙虚线：移动路径", 390, top + 44);
    } else {
        const y = top + height / 2;
        context.fillText("实箭头：朝向 / 拍摄方向", 26, y);
        context.fillText("蓝虚线：人物视线", 276, y);
        context.fillText("扇形：摄影机视野", 496, y);
        context.fillText("橙虚线：移动路径", 700, y);
    }
    context.restore();
}

export function drawCanvasOrientationSelection(context: CanvasRenderingContext2D, element: CanvasDraftElement, scale: number) {
    if (!isCanvasOrientationObject(element)) return;
    context.save();
    context.strokeStyle = "#1976d2";
    context.lineWidth = Math.max(2, 2 / scale);
    context.setLineDash([5 / scale, 4 / scale]);
    if (element.type === "segment") {
        const halfLength = (element.objectWidth ?? 300) / 2;
        const start = canvasOrientationPoint(element, element.angleDegrees ?? 0, -halfLength);
        const end = canvasOrientationPoint(element, element.angleDegrees ?? 0, halfLength);
        context.beginPath();
        context.moveTo(start.x, start.y);
        context.lineTo(end.x, end.y);
        context.stroke();
    } else {
        const radius = element.type === "object" ? Math.max(element.objectWidth ?? 180, element.objectHeight ?? 90) / 2 + 8 / scale : 38 / scale;
        context.beginPath();
        context.arc(element.x, element.y, radius, 0, Math.PI * 2);
        context.stroke();
    }
    context.setLineDash([]);
    const handles = ["heading", ...(element.type === "character" && element.gazeAngleDegrees !== undefined ? ["gaze"] : []), ...(element.motionAngleDegrees !== undefined ? ["motion"] : [])] as Array<"heading" | "gaze" | "motion">;
    for (const handle of handles) {
        const point = canvasOrientationHandle(element, handle);
        if (!point) continue;
        if (handle !== "motion") {
            const start = element.type === "segment" ? canvasOrientationPoint(element, element.angleDegrees ?? 0, -(element.objectWidth ?? 300) / 2) : { x: element.x, y: element.y };
            context.strokeStyle = handle === "gaze" ? "#1976d2" : element.color;
            context.lineWidth = Math.max(2, 2 / scale);
            context.setLineDash(handle === "gaze" ? [5 / scale, 4 / scale] : []);
            context.beginPath();
            context.moveTo(start.x, start.y);
            context.lineTo(point.x, point.y);
            context.stroke();
            context.setLineDash([]);
        }
        context.fillStyle = handle === "motion" ? "#f57c00" : handle === "gaze" ? "#1976d2" : "#ffffff";
        context.strokeStyle = handle === "motion" ? "#f57c00" : handle === "gaze" ? "#1976d2" : element.color;
        context.lineWidth = Math.max(3, 3 / scale);
        context.beginPath();
        context.arc(point.x, point.y, 10 / scale, 0, Math.PI * 2);
        context.fill();
        context.stroke();
    }
    context.restore();
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { elementBounds, hitDrawingElement, replaceDrawingElement, transformDrawingElement } from "./canvas-drawing-objects";
import { subjectLayout, textLayout } from "./canvas-drawing";
import type { CanvasDraftDocument, CanvasDraftElement } from "../types";

const rectangle: CanvasDraftElement = { id: "rectangle", type: "rectangle", x: 100, y: 80, endX: 200, endY: 140, color: "#d32f2f", size: 4, opacity: 100 };
const context = { save() {}, restore() {}, measureText: (text: string) => ({ width: Array.from(text).length * 20 }), font: "" } as CanvasRenderingContext2D;
const doc = (elements: CanvasDraftElement[]): CanvasDraftDocument => ({ width: 800, height: 600, background: "white", completed: false, layers: [{ id: "layer", name: "图层", visible: true, locked: false, elements }] });

test("move and resize preserve immutable originals and support reverse-drawn shapes", () => {
    const bounds = elementBounds(rectangle, context);
    const moved = transformDrawingElement(rectangle, bounds, "move", 30, 20);
    assert.deepEqual([moved.x, moved.y, moved.endX, moved.endY], [130, 100, 230, 160]);
    const reversed = { ...rectangle, x: 200, y: 140, endX: 100, endY: 80 };
    const resized = transformDrawingElement(reversed, elementBounds(reversed, context), "se", 100, 60);
    assert.deepEqual([resized.x, resized.y, resized.endX, resized.endY], [300, 200, 100, 80]);
    assert.equal(rectangle.x, 100);
});

test("horizontal line endpoints and single-point strokes never produce invalid coordinates", () => {
    const line = { ...rectangle, type: "line" as const, endY: 80 };
    const changed = transformDrawingElement(line, elementBounds(line, context), "end", -50, 90);
    assert.deepEqual([changed.x, changed.y, changed.endX, changed.endY], [100, 80, 150, 170]);
    const stroke = { ...rectangle, type: "pencil" as const, points: [{ x: 10, y: 10 }] };
    const resized = transformDrawingElement(stroke, elementBounds(stroke, context), "nw", 50, 50);
    assert.ok(resized.points!.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)));
});

test("text wraps in its resized box and corner resizing changes font size", () => {
    const text: CanvasDraftElement = { ...rectangle, type: "text", text: "文字重新编辑", fontSize: 20, textWidth: 60 };
    const layout = textLayout(context, text);
    assert.deepEqual(layout.lines, ["文字重", "新编辑"]);
    const wider = transformDrawingElement(text, elementBounds(text, context), "e", 60, 0);
    assert.equal(wider.fontSize, 20);
    assert.equal(textLayout(context, wider).lines.length, 1);
    const bigger = transformDrawingElement(text, elementBounds(text, context), "se", 60, 48);
    assert.equal(bigger.fontSize, 40);
});

test("hit testing chooses the top unlocked visible object and ignores blank areas near lines", () => {
    const data = doc([rectangle]);
    data.layers.push({ ...data.layers[0], id: "top", elements: [{ ...rectangle, id: "topRect" }], locked: true });
    assert.deepEqual(hitDrawingElement(data, { x: 150, y: 100 }, context, 6), { layerId: "layer", elementId: "rectangle" });
    data.layers[1].locked = false;
    assert.equal(hitDrawingElement(data, { x: 150, y: 100 }, context, 6)?.elementId, "topRect");
    assert.equal(hitDrawingElement(doc([{ ...rectangle, type: "line", endX: 400, endY: 400 }]), { x: 150, y: 300 }, context, 6), null);
});

test("updating or deleting one object leaves sibling objects and earlier history intact", () => {
    const initial = doc([rectangle, { ...rectangle, id: "second" }]);
    const selected = { layerId: "layer", elementId: "rectangle" };
    const updated = replaceDrawingElement(initial, selected, { ...rectangle, color: "#1976d2" });
    assert.equal(initial.layers[0].elements[0].color, "#d32f2f");
    assert.equal(updated.layers[0].elements[1], initial.layers[0].elements[1]);
    assert.equal(replaceDrawingElement(updated, selected, null).layers[0].elements[0].id, "second");
});

test("direction subjects select by icon, name and arrow without capturing surrounding blank space", () => {
    const subject: CanvasDraftElement = { ...rectangle, type: "character", x: 100, y: 200, endX: 300, endY: 60, text: "糖糖", subjectSize: 64, subjectNumber: 1, fontSize: 24 };
    const data = doc([subject]);
    for (const point of [{ x: 100, y: 200 }, { x: 100, y: 250 }, { x: 240, y: 102 }]) {
        assert.equal(hitDrawingElement(data, point, context, 6)?.elementId, subject.id);
    }
    assert.equal(hitDrawingElement(data, { x: 260, y: 220 }, context, 6), null);
    const downward = { ...subject, endY: 400 };
    const { icon, labelBounds } = subjectLayout(context, downward);
    assert.ok(labelBounds.y + labelBounds.height < icon.y, "the name stays clear of a downward arrow");
});

test("moving a subject carries its arrow while aiming changes only its endpoint", () => {
    const subject: CanvasDraftElement = { ...rectangle, type: "camera", text: "镜头1", subjectSize: 64, subjectNumber: 1, fontSize: 24 };
    const moved = transformDrawingElement(subject, elementBounds(subject, context), "move", 70, -30);
    assert.deepEqual([moved.x, moved.y, moved.endX, moved.endY], [170, 50, 270, 110]);
    const aimed = transformDrawingElement(moved, elementBounds(moved, context), "end", -100, -60);
    assert.deepEqual([aimed.x, aimed.y, aimed.endX, aimed.endY], [170, 50, 170, 50]);
    assert.deepEqual([aimed.text, aimed.subjectSize, aimed.fontSize, aimed.subjectNumber], ["镜头1", 64, 24, 1]);
    assert.equal(hitDrawingElement(doc([aimed]), { x: 170, y: 50 }, context, 6)?.elementId, aimed.id);
    assert.deepEqual([subject.x, subject.y, subject.endX, subject.endY], [100, 80, 200, 140]);
});

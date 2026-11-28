import assert from "node:assert/strict";
import test from "node:test";

import type { CanvasAnnotationDocument, CanvasDraftElement, CanvasNodeData } from "../types";
import { annotationCompositionPlan, annotationDocumentForNode, annotationElements, createAnnotationVersion, drawAnnotation } from "./canvas-image-annotations.ts";
import { assertCanvasImageAnnotationReady, setCanvasImageAnnotationReadiness } from "../../../../services/canvas-image-annotation-guard.ts";

function element(id: string): CanvasDraftElement {
    return { id, type: "pencil", x: 5, y: 8, points: [{ x: 5, y: 8 }, { x: 12, y: 18 }], color: "#ff0000", size: 4, opacity: 100 };
}

function documentFixture(): CanvasAnnotationDocument {
    return {
        source: { content: "", storageKey: "image:original", mimeType: "image/jpeg", width: 80, height: 40, bytes: 120 },
        batches: [],
        versions: [{ id: "v0", createdAt: "", activeBatchIds: [], summary: "原图" }],
        currentVersionId: "v0",
    };
}

test("saving additions creates ordered independent batches and versions", () => {
    const initial = documentFixture();
    const first = createAnnotationVersion(initial, [], [element("a1")], undefined, () => "batch-a");
    assert.ok(first);
    const second = createAnnotationVersion(first.document, first.version.activeBatchIds, [element("b1")], undefined, () => "batch-b");
    assert.ok(second);
    assert.deepEqual(second.document.versions.map((version) => version.activeBatchIds), [[], ["batch-a"], ["batch-a", "batch-b"]]);
    assert.deepEqual(annotationElements(second.document, second.version).map((item) => item.id), ["a1", "b1"]);
    assert.equal(second.document.batches.length, 2);
});

test("removal, rollback and restoration append history without deleting later versions", () => {
    const first = createAnnotationVersion(documentFixture(), [], [element("a")], undefined, () => "a");
    assert.ok(first);
    const second = createAnnotationVersion(first.document, ["a"], [element("b")], undefined, () => "b");
    assert.ok(second);
    const removed = createAnnotationVersion(second.document, ["b"], [], undefined, () => "v3");
    assert.ok(removed);
    assert.deepEqual(annotationElements(removed.document, removed.version).map((item) => item.id), ["b"]);
    const restoredA = createAnnotationVersion(removed.document, first.version.activeBatchIds, [], first.version.id, () => "v4");
    assert.ok(restoredA);
    const restoredBoth = createAnnotationVersion(restoredA.document, second.version.activeBatchIds, [], second.version.id, () => "v5");
    assert.ok(restoredBoth);
    assert.deepEqual(restoredBoth.document.versions.map((version) => version.activeBatchIds), [[], ["a"], ["a", "b"], ["b"], ["a"], ["a", "b"]]);
    assert.deepEqual(annotationElements(restoredBoth.document, restoredBoth.version).map((item) => item.id), ["a", "b"]);
    assert.equal(restoredBoth.document.batches.length, 2);
});

test("empty effective set reuses the original image and unchanged saves create no history", () => {
    const initial = documentFixture();
    assert.equal(createAnnotationVersion(initial, [], []), null);
    const first = createAnnotationVersion(initial, [], [element("a")], undefined, () => "a");
    assert.ok(first);
    const removed = createAnnotationVersion(first.document, [], [], undefined, () => "v2");
    assert.ok(removed);
    const plan = annotationCompositionPlan(removed.document, removed.version);
    assert.deepEqual(plan.elements, []);
    assert.equal(plan.useOriginal, true);
    assert.deepEqual(removed.document.source, initial.source);
});

test("legacy blob URLs are not persisted as original-image references", () => {
    const node = {
        id: "image-node",
        type: "image",
        title: "图片",
        position: { x: 0, y: 0 },
        width: 80,
        height: 40,
        metadata: { content: "blob:runtime-only", storageKey: "image:persisted-original", mimeType: "image/jpeg", naturalWidth: 80, naturalHeight: 40 },
    } satisfies CanvasNodeData;
    assert.deepEqual(annotationDocumentForNode(node).source, {
        content: "",
        storageKey: "image:persisted-original",
        mimeType: "image/jpeg",
        width: 80,
        height: 40,
        bytes: undefined,
    });
});

test("active vector elements draw in batch order with their original pixel coordinates", () => {
    const first = createAnnotationVersion(documentFixture(), [], [element("a")], undefined, () => "a");
    assert.ok(first);
    const second = createAnnotationVersion(first.document, ["a"], [element("b")], undefined, () => "b");
    assert.ok(second);
    const calls: unknown[][] = [];
    const context = {
        save: () => calls.push(["save"]),
        restore: () => calls.push(["restore"]),
        beginPath: () => calls.push(["beginPath"]),
        moveTo: (x: number, y: number) => calls.push(["moveTo", x, y]),
        lineTo: (x: number, y: number) => calls.push(["lineTo", x, y]),
        stroke: () => calls.push(["stroke"]),
        set globalAlpha(value: number) { calls.push(["alpha", value]); },
        set globalCompositeOperation(value: GlobalCompositeOperation) { calls.push(["composite", value]); },
        set strokeStyle(value: string) { calls.push(["strokeStyle", value]); },
        set fillStyle(value: string) { calls.push(["fillStyle", value]); },
        set lineWidth(value: number) { calls.push(["lineWidth", value]); },
        set lineCap(value: CanvasLineCap) { calls.push(["lineCap", value]); },
        set lineJoin(value: CanvasLineJoin) { calls.push(["lineJoin", value]); },
    };
    annotationElements(second.document, second.version).forEach((item) => drawAnnotation(context as unknown as CanvasRenderingContext2D, item));
    assert.deepEqual(calls.filter(([name]) => name === "moveTo"), [["moveTo", 5, 8], ["moveTo", 5, 8]]);
    assert.deepEqual(calls.filter(([name]) => name === "lineTo"), [["lineTo", 12, 18], ["lineTo", 12, 18]]);
});

test("malformed active batch and in-flight or failed references fail closed", () => {
    const bad = documentFixture();
    assert.throws(() => annotationElements(bad, { id: "v1", createdAt: "", activeBatchIds: ["missing"], summary: "" }), /不存在的批次/);
    setCanvasImageAnnotationReadiness("node-1", "processing");
    assert.throws(() => assertCanvasImageAnnotationReady({ id: "node-1" }), /正在合成/);
    setCanvasImageAnnotationReadiness("node-1", "error");
    assert.throws(() => assertCanvasImageAnnotationReady({ id: "node-1" }), /保存失败/);
    setCanvasImageAnnotationReadiness("node-1", null);
    assert.doesNotThrow(() => assertCanvasImageAnnotationReady({ id: "node-1" }));
});

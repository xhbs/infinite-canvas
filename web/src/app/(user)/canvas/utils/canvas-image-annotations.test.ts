import assert from "node:assert/strict";
import test from "node:test";
import { deflateSync, inflateSync } from "node:zlib";

import { CanvasNodeType, type CanvasAnnotationDocument, type CanvasDraftElement, type CanvasNodeData } from "../types";
import { annotationCompositionPlan, annotationDocumentForNode, annotationElements, createAnnotationVersion, currentAnnotationVersion, drawAnnotation, renderAnnotatedImage, type AnnotationCanvas, type AnnotationRenderRuntime } from "./canvas-image-annotations";
import { assertCanvasImageAnnotationReady, assertCanvasImageAnnotationsReady, canvasImageReferenceCandidates, setCanvasImageAnnotationReadiness } from "../../../../services/canvas-image-annotation-guard";
import { annotationLayers, createAnnotationLayerVersion } from "./canvas-image-annotations";

test("editing saved layers preserves old snapshots and hidden/reordered layers restore exactly", () => {
    let id = 0;
    const nextId = () => `snapshot-${++id}`;
    const initial = documentFixture();
    const layers = ["first", "second"].map((name) => ({ id: name, name, visible: true, locked: false, elements: [element(name)] }));
    const first = createAnnotationLayerVersion(initial, layers, nextId)!;
    const saved = annotationLayers(first.document, first.version);
    assert.equal(createAnnotationLayerVersion(first.document, saved), null);
    const edited = [{ ...saved[1], visible: false }, { ...saved[0], elements: [...saved[0].elements, { ...element("erase"), type: "eraser" as const }] }];
    const second = createAnnotationLayerVersion(first.document, edited, nextId)!;
    assert.deepEqual(annotationLayers(second.document, first.version), saved);
    const restored = annotationLayers(second.document, second.version);
    assert.equal(restored[0].name, "second");
    assert.equal(restored[0].visible, false);
    assert.equal(restored[1].elements.at(-1)?.type, "eraser");
    const third = createAnnotationLayerVersion(second.document, saved, nextId)!;
    assert.deepEqual(annotationLayers(third.document, third.version).map((layer) => layer.elements), saved.map((layer) => layer.elements));
});

test("image-only layers produce an output and hiding every layer reuses the original", () => {
    const layer = { id: "image", name: "导入图", visible: true, locked: false, elements: [], image: { storageKey: "image:overlay", name: "overlay.png", x: 0, y: 0, width: 20, height: 20, opacity: 100 } };
    const first = createAnnotationLayerVersion(documentFixture(), [layer])!;
    assert.equal(annotationCompositionPlan(first.document, first.version).useOriginal, false);
    const second = createAnnotationLayerVersion(first.document, [{ ...annotationLayers(first.document, first.version)[0], visible: false }])!;
    assert.equal(annotationCompositionPlan(second.document, second.version).useOriginal, true);
    assert.equal(annotationCompositionPlan(second.document, first.version).useOriginal, false);
});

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

test("serialized project data restores the active annotation version after reload", () => {
    const first = createAnnotationVersion(documentFixture(), [], [element("persisted")], undefined, () => "batch-persisted");
    assert.ok(first);
    const reloaded = JSON.parse(JSON.stringify(first.document)) as CanvasAnnotationDocument;
    assert.equal(reloaded.currentVersionId, first.version.id);
    assert.deepEqual(annotationElements(reloaded, reloaded.versions.find((version) => version.id === reloaded.currentVersionId)!), [element("persisted")]);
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
        type: CanvasNodeType.Image,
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

test("legacy annotations keep their old text scale and become an effective historical version", () => {
    const node = {
        id: "legacy-image",
        type: CanvasNodeType.Image,
        title: "图片",
        position: { x: 0, y: 0 },
        width: 80,
        height: 40,
        metadata: { content: "https://fixture/original.png", storageKey: "image:original", mimeType: "image/png", naturalWidth: 80, naturalHeight: 40, annotations: [{ ...element("legacy"), type: "text" as const, text: "旧文字", size: 24 }] },
    } satisfies CanvasNodeData;
    const document = annotationDocumentForNode(node);
    assert.equal(document.currentVersionId, "version-legacy");
    assert.deepEqual(annotationElements(document, currentAnnotationVersion(document))[0], { ...element("legacy"), type: "text", text: "旧文字", size: 24 });
    const calls: unknown[][] = [];
    const context = {
        save: () => calls.push(["save"]), restore: () => calls.push(["restore"]), fillText: (...args: unknown[]) => calls.push(["fillText", ...args]), measureText: (text: string) => ({ width: text.length * 24 }),
        set font(value: string) { calls.push(["font", value]); }, set textBaseline(value: CanvasTextBaseline) { calls.push(["baseline", value]); },
        globalAlpha: 1, globalCompositeOperation: "source-over" as GlobalCompositeOperation, strokeStyle: "#000", fillStyle: "#000", lineWidth: 1, lineCap: "round" as CanvasLineCap, lineJoin: "round" as CanvasLineJoin,
    };
    drawAnnotation(context as unknown as CanvasRenderingContext2D, annotationElements(document, currentAnnotationVersion(document))[0]);
    assert.ok(calls.filter(([name]) => name === "font").every(([, value]) => value === "24px sans-serif"));
    assert.deepEqual(calls.filter(([name]) => name === "baseline"), [["baseline", "top"]]);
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

test("ready annotated references treat the version storage key as authoritative", () => {
    const candidates = canvasImageReferenceCandidates({ id: "img", storageKey: "image:effective-v2", dataUrl: "https://fixture/original.png", annotationStatus: "ready" }, "", "blob:effective-cache", "/api/files/original/content");
    assert.deepEqual(candidates, ["blob:effective-cache"]);
    assert.deepEqual(canvasImageReferenceCandidates({ storageKey: "image:missing", dataUrl: "https://fixture/original.png", annotationStatus: "ready" }, "", "", ""), []);
});

test("production image renderer composites source and active marks into the same persisted pixel payload", async () => {
    const pixels = new Uint8ClampedArray(12 * 10 * 4);
    let currentX = 0;
    let currentY = 0;
    const context = {
        globalAlpha: 1,
        globalCompositeOperation: "source-over" as GlobalCompositeOperation,
        strokeStyle: "#000000",
        fillStyle: "#000000",
        lineWidth: 1,
        lineCap: "round" as CanvasLineCap,
        lineJoin: "round" as CanvasLineJoin,
        save() {}, restore() {}, beginPath() {}, moveTo(x: number, y: number) { currentX = x; currentY = y; }, lineTo(x: number, y: number) { currentX = x; currentY = y; }, fillText() {}, rect() {}, ellipse() {},
        drawImage(loadedImage: { pixels: Uint8ClampedArray }) { pixels.set(loadedImage.pixels); },
        stroke() {
            const offset = (Math.round(currentY) * 12 + Math.round(currentX)) * 4;
            pixels.set([255, 0, 0, 255], offset);
        },
    };
    const canvas: AnnotationCanvas = {
        width: 0,
        height: 0,
        getContext: () => context as unknown as CanvasRenderingContext2D,
        toBlob: (callback) => callback(new Blob([encodePng(12, 10, pixels)], { type: "image/png" })),
    };
    const sourcePixels = new Uint8ClampedArray(12 * 10 * 4);
    for (let offset = 0; offset < sourcePixels.length; offset += 4) sourcePixels.set([24, 48, 72, 255], offset);
    const image = { naturalWidth: 12, naturalHeight: 10, pixels: sourcePixels } as unknown as CanvasImageSource & { naturalWidth: number; naturalHeight: number; pixels: Uint8ClampedArray };
    const runtime: AnnotationRenderRuntime = { loadImage: async () => image, createCanvas: () => canvas };
    const element = { ...elementFixture("mark"), points: [{ x: 4, y: 5 }, { x: 4, y: 5 }] };
    const rendered = await renderAnnotatedImage("local:source", [element], runtime);
    const stored = new Map<string, Blob>();
    stored.set("image:effective", rendered.blob);
    const reopenedBlob = stored.get("image:effective");
    assert.ok(reopenedBlob);
    const reopenedPixels = decodePng(new Uint8Array(await reopenedBlob.arrayBuffer()));
    assert.equal(rendered.width, 12);
    assert.equal(rendered.height, 10);
    assert.deepEqual(Array.from(reopenedPixels.slice(0, 4)), [24, 48, 72, 255]);
    assert.deepEqual(Array.from(reopenedPixels.slice((5 * 12 + 4) * 4, (5 * 12 + 4) * 4 + 4)), [255, 0, 0, 255]);
});

function encodePng(width: number, height: number, rgba: Uint8ClampedArray) {
    const scanlines = new Uint8Array(height * (width * 4 + 1));
    for (let row = 0; row < height; row++) scanlines.set(rgba.slice(row * width * 4, (row + 1) * width * 4), row * (width * 4 + 1) + 1);
    const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const chunk = (type: string, data: Uint8Array) => {
        const typeBytes = new TextEncoder().encode(type);
        const bytes = new Uint8Array(12 + data.length);
        new DataView(bytes.buffer).setUint32(0, data.length);
        bytes.set(typeBytes, 4); bytes.set(data, 8);
        new DataView(bytes.buffer).setUint32(bytes.length - 4, crc32(bytes.slice(4, bytes.length - 4)));
        return bytes;
    };
    const header = new Uint8Array(13); const view = new DataView(header.buffer); view.setUint32(0, width); view.setUint32(4, height); header.set([8, 6, 0, 0, 0], 8);
    const compressed = new Uint8Array(deflateSync(scanlines));
    const output = new Uint8Array(signature.length + chunk("IHDR", header).length + chunk("IDAT", compressed).length + chunk("IEND", new Uint8Array()).length);
    let offset = 0; for (const part of [signature, chunk("IHDR", header), chunk("IDAT", compressed), chunk("IEND", new Uint8Array())]) { output.set(part, offset); offset += part.length; }
    return output;
}

function decodePng(bytes: Uint8Array) {
    let offset = 8; let compressed = new Uint8Array(); let width = 0; let height = 0;
    while (offset < bytes.length) {
        const view = new DataView(bytes.buffer, bytes.byteOffset + offset); const length = view.getUint32(0); const type = new TextDecoder().decode(bytes.slice(offset + 4, offset + 8)); const data = bytes.slice(offset + 8, offset + 8 + length);
        if (type === "IHDR") { width = view.getUint32(8); height = view.getUint32(12); }
        if (type === "IDAT") { const next = new Uint8Array(compressed.length + data.length); next.set(compressed); next.set(data, compressed.length); compressed = next; }
        offset += length + 12;
    }
    const raw = new Uint8Array(inflateSync(compressed)); const rgba = new Uint8Array(width * height * 4); for (let row = 0; row < height; row++) rgba.set(raw.slice(row * (width * 4 + 1) + 1, row * (width * 4 + 1) + 1 + width * 4), row * width * 4); return rgba;
}

function crc32(bytes: Uint8Array) { let crc = 0xffffffff; for (const value of bytes) { crc ^= value; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); } return (crc ^ 0xffffffff) >>> 0; }

test("reference request gates block image, video-frame, workflow and assistant submissions while saving", async () => {
    let submissions = 0;
    const submit = (references: Array<{ id?: string }>) => {
        assertCanvasImageAnnotationsReady(references);
        submissions += 1;
    };
    setCanvasImageAnnotationReadiness("frame-first", "processing");
    assert.throws(() => submit([{ id: "frame-first" }]), /正在合成/);
    setCanvasImageAnnotationReadiness("workflow-reference", "error");
    assert.throws(() => submit([{ id: "workflow-reference" }]), /保存失败/);
    setCanvasImageAnnotationReadiness("assistant-reference", "processing");
    assert.throws(() => submit([{ id: "assistant-reference" }]), /正在合成/);
    assert.equal(submissions, 0);
    setCanvasImageAnnotationReadiness("frame-first", null);
    setCanvasImageAnnotationReadiness("workflow-reference", null);
    setCanvasImageAnnotationReadiness("assistant-reference", null);
    submit([{ id: "ready-image" }, { id: "ready-last-frame" }]);
    assert.equal(submissions, 1);
});

function elementFixture(id: string): CanvasDraftElement {
    return { id, type: "pencil", x: 4, y: 5, points: [{ x: 4, y: 5 }, { x: 4, y: 5 }], color: "#ff0000", size: 1, opacity: 100 };
}

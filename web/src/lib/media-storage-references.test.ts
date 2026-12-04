import assert from "node:assert/strict";
import test from "node:test";
import { collectBrowserMedia, replaceMediaReferences } from "./media-storage-references.ts";

test("collects annotation originals, nested layers, drafts, audio and cover files once", () => {
    const input = {
        nodes: [{ metadata: { storageKey: "image:preview", content: "blob:preview", annotationDocument: {
            source: { storageKey: "image:original", content: "" }, batches: [{ image: { storageKey: "image:layer" } }],
        }, draft: { layers: [{ image: { storageKey: "image:layer" } }] } } }, { metadata: { storageKey: "audio:track", content: "blob:track" } }],
        assets: [{ coverUrl: "blob:preview", data: { storageKey: "image:preview", dataUrl: "blob:preview" } }],
        remote: { storageKey: "server:ready", content: "/api/files/ready/content" },
    };
    assert.deepEqual([...collectBrowserMedia(input).keys()], ["image:preview", "image:original", "image:layer", "audio:track", "blob:preview"]);
});

test("updates successful references and shared covers while preserving failed files and text", () => {
    const failed = { storageKey: "image:missing", content: "blob:missing" };
    const input = { title: "image:ok", metadata: { storageKey: "image:ok", content: "blob:ok", annotationDocument: { source: failed } }, coverUrl: "blob:ok" };
    const stored = { storageKey: "server:new", url: "/api/files/new/content" };
    const result = replaceMediaReferences(input, new Map([["image:ok", stored], ["blob:ok", stored]]));
    assert.equal(result.metadata.storageKey, "server:new");
    assert.equal(result.metadata.content, stored.url);
    assert.equal(result.coverUrl, stored.url);
    assert.equal(result.title, input.title);
    assert.equal(result.metadata.annotationDocument.source, failed);
    assert.equal(input.metadata.content, "blob:ok");
    assert.equal(replaceMediaReferences(result, new Map([["image:ok", stored]])), result);
});

test("applies to current data without restoring deleted nodes or discarding concurrent edits", () => {
    const latest = [{ id: "kept", title: "changed during upload", metadata: { storageKey: "image:ok", content: "blob:ok" } }];
    const result = replaceMediaReferences(latest, new Map([["image:ok", { storageKey: "server:new", url: "/api/files/new/content" }]]));
    assert.equal(result.length, 1);
    assert.equal(result[0].title, "changed during upload");
    assert.equal(result[0].metadata.storageKey, "server:new");
    const keyless = replaceMediaReferences({ content: "data:image/png;base64,abc" }, new Map([["data:image/png;base64,abc", { storageKey: "server:embedded", url: "/api/files/embedded/content" }]]));
    assert.deepEqual(keyless, { content: "/api/files/embedded/content", storageKey: "server:embedded" });
});

test("copies remote media without treating text-node links as files", () => {
    const records = [
        { type: "video", metadata: { content: "https://example.com/movie.mp4" } },
        { kind: "image", data: { dataUrl: "https://example.com/image.png" } },
        { type: "text", metadata: { content: "https://example.com/article" } },
    ];
    assert.deepEqual([...collectBrowserMedia(records).keys()], ["https://example.com/movie.mp4", "https://example.com/image.png"]);
});

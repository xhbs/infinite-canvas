import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test, type TestContext } from "node:test";
import { DesktopNetwork } from "../../../desktop/main/network";
import { DESKTOP_UPYUN_API_ORIGIN, DESKTOP_UPYUN_CREDENTIAL_ID } from "../../../desktop/shared/desktop-api";
import { defaultConfig } from "@/stores/use-config-store";
import { useChannelTranslationStore } from "@/stores/use-channel-translation-store";
import { loadUpyunReferenceStorage, saveUpyunReferenceStorage, uploadUpyunReferenceFile } from "@/services/upyun-reference-storage";
import { cleanupUpyunReferences, createVideoGenerationTask, pollVideoGenerationTaskStatus } from "./video";

const storageKey = "infinite-canvas:upyun-reference-storage";
const upyunConfig = { enabled: true, operator: "test-operator", password: "test-password", bucket: "test-bucket", publicBaseUrl: "https://cdn.invalid" };
const videoConfig = { ...defaultConfig, baseUrl: "https://model.invalid", apiKey: "test-key", model: "seedance-2-0", videoModel: "seedance-2-0" };
const image = (id: string) => ({ id, name: `${id}.png`, type: "image/png", dataUrl: "", storageKey: `image:${id}` });

function setup(context: TestContext) {
    const values = new Map<string, string>();
    const secrets = new Map<string, string>();
    const uploads: string[] = [];
    const deletions: string[] = [];
    const modelBodies: BodyInit[] = [];
    const nativeFetch = globalThis.fetch;
    const network = new DesktopNetwork({} as ConstructorParameters<typeof DesktopNetwork>[0], {
        resolveForOrigin: (id: string, origin: string) => {
            assert.equal(id, DESKTOP_UPYUN_CREDENTIAL_ID);
            assert.equal(origin, DESKTOP_UPYUN_API_ORIGIN);
            const secret = secrets.get(id);
            if (!secret) throw new Error("missing credential");
            return secret;
        },
    } as ConstructorParameters<typeof DesktopNetwork>[1]);
    const bridge = {
        credentials: {
            set: async (id: string, secret: string, origins: string[]) => {
                assert.deepEqual(origins, [DESKTOP_UPYUN_API_ORIGIN]);
                secrets.set(id, secret);
            },
            has: async (id: string) => secrets.has(id),
            remove: async (id: string) => { secrets.delete(id); },
        },
        upyun: {
            upload: network.uploadUpyunReference.bind(network),
            delete: network.deleteUpyunReference.bind(network),
        },
        network: { abort: async (requestId: string) => network.abort(requestId) },
        media: { read: async (key: string) => ({ data: new Uint8Array([1, 2, 3]), mimeType: key.startsWith("video:") ? "video/mp4" : "image/png" }) },
    };
    for (const [name, value] of Object.entries({
        window: { infiniteCanvas: bridge, location: { origin: "http://localhost" } },
        localStorage: { getItem: (key: string) => values.get(key) || null, setItem: (key: string, value: string) => values.set(key, value) },
    })) {
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
        Object.defineProperty(globalThis, name, { configurable: true, value });
        context.after(() => {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else Reflect.deleteProperty(globalThis, name);
        });
    }
    useChannelTranslationStore.setState({ accounts: { guest: {} } });
    const handlers = {
        upload: async (_init: RequestInit) => new Response(null, { status: 201 }),
        delete: async () => new Response(null, { status: 204 }),
        model: async () => Response.json({ id: "task-test", status: "processing" }),
    };
    context.after(() => { globalThis.fetch = nativeFetch; });
    globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (["blob:", "data:"].includes(url.protocol)) return nativeFetch(input, init);
        if (url.origin === DESKTOP_UPYUN_API_ORIGIN) {
            const headers = new Headers(init.headers);
            const date = headers.get("date")!;
            assert.ok(Number.isFinite(Date.parse(date)));
            const digest = createHash("md5").update(upyunConfig.password).digest("hex");
            const signature = createHmac("sha1", digest).update(`${init.method}&${url.pathname}&${date}`).digest("base64");
            assert.equal(headers.get("authorization"), `UPYUN ${upyunConfig.operator}:${signature}`);
            assert.equal(init.redirect, "manual");
            assert.ok(url.pathname.startsWith("/test-bucket/canvas-reference/desktop/"));
            const key = url.pathname.slice("/test-bucket/".length);
            if (init.method === "PUT") {
                uploads.push(key);
                assert.deepEqual(new Uint8Array(init.body as ArrayBuffer), new Uint8Array([1, 2, 3]));
                return handlers.upload(init);
            }
            assert.equal(init.method, "DELETE");
            deletions.push(key);
            return handlers.delete();
        }
        assert.equal(url.origin, "https://model.invalid", "测试禁止访问真实模型、OSS 或账号服务");
        if (init.body) modelBodies.push(init.body);
        return handlers.model();
    }) as typeof fetch;
    return { values, secrets, uploads, deletions, modelBodies, handlers, bridge };
}

test("桌面又拍云配置保存、留空保留密码及凭据失败", async (context) => {
    const state = setup(context);
    await saveUpyunReferenceStorage(upyunConfig);
    const reloaded = loadUpyunReferenceStorage();
    assert.deepEqual(reloaded, { ...upyunConfig, password: "", passwordConfigured: true });
    assert.equal(state.values.get(storageKey)?.includes(upyunConfig.password), false);
    assert.equal(state.secrets.get(DESKTOP_UPYUN_CREDENTIAL_ID), upyunConfig.password);
    await saveUpyunReferenceStorage(reloaded);
    assert.equal(loadUpyunReferenceStorage().passwordConfigured, true);
    state.secrets.clear();
    await assert.rejects(saveUpyunReferenceStorage(reloaded), /密码未保存/);
    await assert.rejects(saveUpyunReferenceStorage({ ...upyunConfig, publicBaseUrl: "http://cdn.invalid" }), /HTTPS/);
    state.bridge.credentials.set = async () => { throw new Error("vault unavailable"); };
    await assert.rejects(saveUpyunReferenceStorage(upyunConfig), /vault unavailable/);
});

test("本地参考图、首尾帧和视频转成 HTTPS，公网地址复用，终态才清理", async (context) => {
    const state = setup(context);
    await saveUpyunReferenceStorage(upyunConfig);
    const created = await createVideoGenerationTask(videoConfig, "test", {
        references: [image("reference"), { ...image("public"), storageKey: undefined, url: "https://public.invalid/image.png" }],
        firstFrame: image("first"), lastFrame: image("last"),
        videoReferences: [{ id: "video", name: "video.mp4", type: "video/mp4", url: "", storageKey: "video:reference" }],
    });
    assert.equal(state.uploads.length, 4);
    assert.deepEqual(created.task.upyunReferenceKeys, state.uploads);
    assert.deepEqual(state.deletions, []);
    const body = state.modelBodies[0] as FormData;
    assert.ok(body instanceof FormData);
    const [localImage, publicImage] = body.getAll("input_reference[]");
    assert.equal(publicImage, "https://public.invalid/image.png");
    for (const value of [localImage, body.get("first_frame_url"), body.get("last_frame_url"), body.get("video_reference[]")]) {
        assert.equal(typeof value, "string");
        assert.ok((value as string).startsWith("https://cdn.invalid/canvas-reference/desktop/"));
    }
    const pending = await pollVideoGenerationTaskStatus(videoConfig, created.task);
    assert.deepEqual(pending.upyunReferenceKeys, state.uploads);
    assert.deepEqual(state.deletions, []);
    state.handlers.model = async () => { throw new Error("temporary polling failure"); };
    await assert.rejects(pollVideoGenerationTaskStatus(videoConfig, pending), /temporary polling failure/);
    assert.deepEqual(state.deletions, []);
    state.handlers.model = async () => Response.json({ request_id: "request-error", error: { message: "poll rejected" } });
    await assert.rejects(pollVideoGenerationTaskStatus(videoConfig, pending), /poll rejected/);
    assert.deepEqual(state.deletions, []);
    state.handlers.model = async () => Response.json({ id: "task-test", status: "completed", storageKey: "video:result", video_url: "https://result.invalid/result.mp4" });
    const completed = await pollVideoGenerationTaskStatus(videoConfig, pending);
    assert.deepEqual(completed.upyunReferenceKeys, []);
    assert.deepEqual(state.deletions, state.uploads);
});

test("提交失败和任务失败均删除上传的临时对象", async (context) => {
    const state = setup(context);
    await saveUpyunReferenceStorage(upyunConfig);
    state.handlers.model = async () => Response.json({ error: { message: "request rejected" } }, { status: 400 });
    await assert.rejects(createVideoGenerationTask(videoConfig, "test", [image("submit-failed")]), /request rejected/);
    assert.deepEqual(state.deletions, state.uploads);
    state.handlers.model = async () => Response.json({ id: "task-test", status: "processing" });
    const created = await createVideoGenerationTask(videoConfig, "test", [image("task-failed")]);
    state.handlers.model = async () => Response.json({ id: "task-test", status: "failed", error: { message: "generation failed" } });
    const failed = await pollVideoGenerationTaskStatus(videoConfig, created.task);
    assert.equal(failed.status, "failed");
    assert.deepEqual(failed.upyunReferenceKeys, []);
    assert.deepEqual(state.deletions, state.uploads);
});

test("并行上传中一个失败时，等待较慢的成功上传后再清理", async (context) => {
    const state = setup(context);
    await saveUpyunReferenceStorage(upyunConfig);
    let finishSlowUpload!: (response: Response) => void;
    let markUploadsStarted!: () => void;
    const slowUpload = new Promise<Response>((resolve) => { finishSlowUpload = resolve; });
    const uploadsStarted = new Promise<void>((resolve) => { markUploadsStarted = resolve; });
    state.handlers.upload = async () => {
        if (state.uploads.length === 1) return new Response("upload rejected", { status: 403 });
        markUploadsStarted();
        return slowUpload;
    };
    const task = createVideoGenerationTask(videoConfig, "test", [image("fast-failure"), image("slow-success")]);
    const rejected = assert.rejects(task, /上传.*HTTP 403/);
    await uploadsStarted;
    assert.equal(state.uploads.length, 2);
    assert.deepEqual(state.deletions, []);
    finishSlowUpload(new Response(null, { status: 201 }));
    await rejected;
    assert.deepEqual(state.deletions, [state.uploads[1]]);
    assert.equal(state.modelBodies.length, 0);
});

test("停止时可清理，禁用上传不阻止清理，删除失败保留 key，404 视为已删除", async (context) => {
    const state = setup(context);
    await saveUpyunReferenceStorage(upyunConfig);
    const created = await createVideoGenerationTask(videoConfig, "test", [image("stopped")]);
    await saveUpyunReferenceStorage({ ...loadUpyunReferenceStorage(), enabled: false });
    state.handlers.delete = async () => new Response("delete denied", { status: 403 });
    assert.deepEqual(await cleanupUpyunReferences(created.task.upyunReferenceKeys!), state.uploads);
    state.handlers.delete = async () => new Response(null, { status: 404 });
    assert.deepEqual(await cleanupUpyunReferences(created.task.upyunReferenceKeys!), []);
});

test("取消、素材大小和错误配置在提交前拦截", async (context) => {
    const state = setup(context);
    await saveUpyunReferenceStorage(upyunConfig);
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    await assert.rejects(uploadUpyunReferenceFile(blob, "test.png", AbortSignal.abort()), { name: "AbortError" });
    for (const [mimeType, maxMB] of [["image/png", 50], ["video/mp4", 200]] as const) {
        const oversized = new Blob([], { type: mimeType });
        Object.defineProperty(oversized, "size", { value: maxMB * 1024 * 1024 + 1 });
        await assert.rejects(uploadUpyunReferenceFile(oversized, "test"), new RegExp(`${maxMB} MB`));
    }
    state.values.set(storageKey, JSON.stringify({ ...loadUpyunReferenceStorage(), bucket: "" }));
    await assert.rejects(createVideoGenerationTask(videoConfig, "test", [image("invalid-config")]), /配置不完整/);
    assert.equal(state.uploads.length, 0);
    assert.equal(state.modelBodies.length, 0);
});

test("进行中的上传取消会中断主进程请求", async (context) => {
    const state = setup(context);
    await saveUpyunReferenceStorage(upyunConfig);
    const controller = new AbortController();
    state.handlers.upload = (init) => new Promise((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        controller.abort();
    });
    await assert.rejects(uploadUpyunReferenceFile(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }), "test.png", controller.signal), { name: "AbortError" });
    assert.equal(state.uploads.length, 1);
    assert.equal(state.modelBodies.length, 0);
});

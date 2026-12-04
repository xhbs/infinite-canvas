import { readFileAsDataUrl } from "@/lib/image-utils";
import { loggedAIFetch } from "./ai-logs";
import { apiPost } from "@/services/api/request";
import { resolveMediaUrl, uploadRemoteMediaToServer } from "@/services/file-storage";
import { resolveImageUrl } from "@/services/image-storage";
import { getStorageObjectInfo } from "@/services/api/storage";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { buildApiUrl, localChannelForActiveModel, type AiConfig, type DirectAIProvider } from "@/stores/use-config-store";
import { directProtocolAdapters } from "./protocols/direct-registry";
import { isPlainRecord, readPath, readString } from "./protocols/shared";
import { tokenDanceRecoveryMessage, tokenDanceTaskID } from "./protocols/tokendance";
import { isDesktopApp } from "@/services/desktop-media-storage";
import type { DirectProtocolAdapter, DirectVideoResponse } from "./protocols/types";

type DirectRequestBody = Record<string, unknown> | FormData;
type DirectReferenceKind = "image" | "video" | "audio";
type DirectReference = { marker: string; file: File; kind: DirectReferenceKind };
type DirectUploadSpec = { url: string; fileField: string; fileNameField?: string; extraFields?: Record<string, string>; responsePaths: string[] };
type DirectRequestPlan = { provider: DirectAIProvider; url: string; contentType: string; body: unknown; uploads?: Partial<Record<DirectReferenceKind, DirectUploadSpec>> };
type TokenDanceDirectRequestPlan = { protocol?: string; formData?: boolean };
type DirectImageResponse = { created?: number; data: Array<{ url?: string; b64_json?: string }> };
type SerializedDirectBody = { body: unknown; references: DirectReference[] };

const DIRECT_REFERENCE_HOST = "direct-reference.invalid";
const DIRECT_IMAGE_POLL_INTERVAL_MS = 2000;

export async function autoDLReferenceURL(reference: ReferenceImage | ReferenceVideo | ReferenceAudio, providerName = "AutoDL") {
    for (const value of [reference.url, "dataUrl" in reference ? reference.dataUrl : ""]) {
        const url = publicReferenceURL(value);
        if (url) return url;
    }
    const storedUrl = await storedReferenceURL(reference.storageKey);
    if (storedUrl) return storedUrl;
    if (reference.storageKey?.startsWith("server:")) throw new Error(`${providerName} 参考素材需要云存储提供可公开访问的地址`);
    const source = "dataUrl" in reference
        ? await resolveImageUrl(reference.storageKey, reference.dataUrl || reference.url || "")
        : await resolveMediaUrl(reference.storageKey, reference.url);
    if (!source) throw new Error("参考素材不可用");
    const uploaded = await uploadRemoteMediaToServer(source, reference.name || "reference");
    const url = publicReferenceURL(uploaded.url) || await storedReferenceURL(uploaded.storageKey);
    if (!url) throw new Error(`${providerName} 参考素材需要云存储提供可公开访问的地址`);
    return url;
}

async function storedReferenceURL(storageKey?: string) {
    if (!storageKey?.startsWith("server:") || storageKey.startsWith("server:webdav:")) return "";
    const info = await getStorageObjectInfo(storageKey.slice("server:".length));
    return publicReferenceURL(info.publicUrl);
}

function publicReferenceURL(value?: string) {
    if (!value || !/^https?:\/\//i.test(value)) return "";
    try {
        const url = new URL(value);
        return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ? "" : url.href;
    } catch {
        return "";
    }
}

export async function requestDirectImages(config: AiConfig, provider: DirectAIProvider, endpoint: "/images/generations" | "/images/edits", body: DirectRequestBody, timeoutSeconds: number, signal?: AbortSignal): Promise<DirectImageResponse> {
    const startedAt = Date.now();
    const { plan, requestBody, apiKey, protocol } = await prepareDirectRequest(config, provider, endpoint, body);
    const created = await requestDirectJSON(config, protocol, plan.url, apiKey, plan.contentType, requestBody, remainingTimeoutMs(startedAt, timeoutSeconds), signal);
    const directUrls = protocol.readCreatedImageURLs?.(created) || [];
    if (directUrls.length) return directImageResponse(directUrls);
    const rawTaskId = protocol.readTaskId(created);
    if (!rawTaskId) throw new Error(protocol.readError(created) || "图片接口没有返回结果或任务 ID");
    const taskId = provider === "tokendance" ? tokenDanceTaskID(plan.protocol, rawTaskId) : rawTaskId;

    for (;;) {
        const waitMs = Math.min(DIRECT_IMAGE_POLL_INTERVAL_MS, remainingTimeoutMs(startedAt, timeoutSeconds));
        await delay(waitMs, signal);
        const payload = await requestDirectJSON({ ...config, aiLogContext: { ...config.aiLogContext, taskId: config.aiLogContext?.taskId || taskId } }, protocol, directPollURL(config, protocol, taskId), apiKey, "", undefined, remainingTimeoutMs(startedAt, timeoutSeconds), signal);
        const result = protocol.readImagePoll(payload);
        if (result.error) throw new Error(result.error);
        if (result.urls.length) return directImageResponse(result.urls);
        if (result.done) throw new Error("图片任务已完成但没有返回图片地址");
    }
}

export async function createDirectVideoTask(config: AiConfig, provider: DirectAIProvider, body: DirectRequestBody, signal?: AbortSignal): Promise<DirectVideoResponse> {
    const { plan, requestBody, apiKey, protocol } = await prepareDirectRequest(config, provider, "/videos", body);
    const requestProtocol = plan.protocol === "happyhorse:video-synthesis"
        ? { ...protocol, headers: { ...protocol.headers, "X-DashScope-Async": "enable" } }
        : protocol;
    const payload = await requestDirectJSON(config, requestProtocol, plan.url, apiKey, plan.contentType, requestBody, undefined, signal);
    const rawTaskId = protocol.readTaskId(payload);
    if (!rawTaskId) throw new Error(protocol.readError(payload) || "视频接口没有返回任务 ID");
    const taskId = provider === "tokendance" ? tokenDanceTaskID(plan.protocol, rawTaskId) : rawTaskId;
    return {
        id: taskId,
        task_id: taskId,
        status: protocol.readCreatedVideoStatus(payload),
        model: config.model || config.videoModel,
    };
}

export async function pollDirectVideoTask(config: AiConfig, provider: DirectAIProvider, pollId: string, signal?: AbortSignal): Promise<DirectVideoResponse> {
    const channel = requireDirectChannel(config);
    const protocol = directProtocolAdapters[provider];
    const payload = await requestDirectJSON({ ...config, aiLogContext: { ...config.aiLogContext, taskId: config.aiLogContext?.taskId || pollId } }, protocol, directPollURL(config, protocol, pollId), channel.apiKey, "", undefined, undefined, signal);
    return protocol.readVideoPoll(payload, pollId, config.model || config.videoModel);
}

export async function requestDirectAudioURL(config: AiConfig, provider: DirectAIProvider, body: DirectRequestBody, signal?: AbortSignal) {
    const startedAt = Date.now();
    const timeoutSeconds = Number(config.timeout) || 600;
    const { plan, requestBody, apiKey, protocol } = await prepareDirectRequest(config, provider, "/audio/speech", body);
    if (!protocol.readAudioPoll) throw new Error("当前协议不支持异步音频");
    const created = await requestDirectJSON(config, protocol, plan.url, apiKey, plan.contentType, requestBody, remainingTimeoutMs(startedAt, timeoutSeconds), signal);
    const id = protocol.readTaskId(created);
    if (!id) throw new Error(protocol.readError(created) || "音频接口没有返回任务 ID");
    for (;;) {
        await delay(Math.min(DIRECT_IMAGE_POLL_INTERVAL_MS, remainingTimeoutMs(startedAt, timeoutSeconds)), signal);
        const payload = await requestDirectJSON({ ...config, aiLogContext: { ...config.aiLogContext, taskId: config.aiLogContext?.taskId || id } }, protocol, directPollURL(config, protocol, id), apiKey, "", undefined, remainingTimeoutMs(startedAt, timeoutSeconds), signal);
        const result = protocol.readAudioPoll(payload);
        if (result.error) throw new Error(result.error);
        if (result.done && result.url) return { id, url: result.url };
    }
}

async function prepareDirectRequest(config: AiConfig, provider: DirectAIProvider, endpoint: "/images/generations" | "/images/edits" | "/videos" | "/audio/speech", body: DirectRequestBody) {
    const channel = requireDirectChannel(config);
    const serialized = await serializeDirectBody(body);
    assertSafeDirectBody(serialized.body);
    const plan = isDesktopApp()
        ? prepareDesktopImageRequest(config, provider, endpoint, serialized.body)
        : await apiPost<DirectRequestPlan & TokenDanceDirectRequestPlan>("/api/ai/direct-request", {
            channel: { protocol: channel.protocol, baseUrl: channel.baseUrl },
            model: config.model || config.videoModel,
            endpoint,
            body: serialized.body,
        });
    if (plan.provider !== provider) throw new Error("前后端渠道识别结果不一致");
    const protocol = directProtocolAdapters[provider];
    const replaced = await uploadAndReplaceReferences(config, protocol, plan, serialized.references, channel.apiKey);
    const requestBody = plan.formData ? restoreDirectFormData(replaced) : replaced;
    return { plan, requestBody, apiKey: channel.apiKey, protocol };
}

function prepareDesktopImageRequest(config: AiConfig, provider: DirectAIProvider, endpoint: "/images/generations" | "/images/edits" | "/videos" | "/audio/speech", value: unknown): DirectRequestPlan & TokenDanceDirectRequestPlan {
    if (endpoint !== "/images/generations" && endpoint !== "/images/edits") throw new Error("桌面生图工作台仅支持图片生成和编辑请求");
    const channel = requireDirectChannel(config);
    const baseUrl = channel.baseUrl.trim();
    const parsedBaseUrl = new URL(baseUrl);
    if (!/^https?:$/.test(parsedBaseUrl.protocol) || parsedBaseUrl.username || parsedBaseUrl.password) throw new Error("渠道地址格式错误");
    const model = config.model || config.imageModel;
    const payload = directPayloadRecord(value);

    if (provider === "tokendance") {
        const protocol = "openai:image-generations";
        return {
            provider,
            url: buildApiUrl(baseUrl, endpoint),
            contentType: "application/json",
            body: value,
            protocol,
            formData: endpoint === "/images/edits",
        };
    }

    if (provider === "ark") {
        return {
            provider,
            url: buildApiUrl(baseUrl, endpoint),
            contentType: "application/json",
            body: value,
            formData: endpoint === "/images/edits",
        };
    }

    if (provider === "apimart") {
        const imageReferences = directImageReferences(payload);
        const requestBody = { ...payload, model, ...(imageReferences.length ? { image_urls: imageReferences } : {}) };
        ["image", "images", "image_url", "input_url", "input_urls", "input_reference", "input_reference[]", "image_input", "reference_image", "reference_images"].forEach((key) => delete requestBody[key]);
        normalizeDesktopAPIMartImageBody(requestBody, model);
        const grokEdit = model.toLowerCase().includes("grok-imagine") && model.toLowerCase().includes("edit");
        const requestPath = endpoint === "/images/edits" && grokEdit ? "/images/edits" : "/images/generations";
        return {
            provider,
            url: buildApiUrl(baseUrl, requestPath),
            contentType: "application/json",
            body: requestBody,
            uploads: imageReferences.length ? {
                image: {
                    url: buildApiUrl(baseUrl, "/uploads/images"),
                    fileField: "file",
                    responsePaths: ["url"],
                },
            } : undefined,
        };
    }

    if (provider === "kie") {
        const input = { ...payload, model: undefined };
        delete input.model;
        ["actual_image_count", "response_format", "stream", "partial_images", "output_compression"].forEach((key) => delete input[key]);
        const imageReferences = directImageReferences(payload);
        let referenceField = "";
        if (imageReferences.length) {
            const modelName = model.toLowerCase();
            referenceField = modelName.includes("flux-2") || modelName.includes("gpt-image-2")
                ? "input_urls"
                : modelName.includes("nano-banana")
                    ? "image_input"
                    : modelName.includes("seedream")
                        ? "image_urls"
                        : "image_url";
            input[referenceField] = referenceField === "image_url" ? imageReferences[0] : imageReferences;
        }
        ["image", "images", "image_url", "image_urls", "input_url", "input_urls", "input_reference", "input_reference[]", "image_input", "reference_image", "reference_images"].forEach((key) => {
            if (key !== referenceField) delete input[key];
        });
        const modelName = model.toLowerCase();
        const seedream = modelName.includes("seedream");
        const seedreamV4 = seedream && modelName.includes("v4");
        const namedSeedream = modelName === "bytedance/seedream";
        if (payload.size) {
            const ratio = normalizeImageAspectRatio(String(payload.size));
            if (seedreamV4 || namedSeedream) input.image_size = kieImageSize(ratio);
            else if (ratio) input.aspect_ratio = ratio;
            delete input.size;
        }
        if (seedreamV4) {
            const pixelSize = String(payload.size || "").match(/^(\d+)x(\d+)$/i);
            const maxDimension = pixelSize ? Math.max(Number(pixelSize[1]), Number(pixelSize[2])) : 0;
            input.image_resolution = maxDimension >= 3500 ? "4K" : maxDimension >= 1700 ? "2K" : maxDimension >= 900 ? "1K" : kieImageResolution(String(payload.quality || ""));
            delete input.quality;
            if (payload.n) input.max_images = payload.n;
            delete input.n;
        } else {
            delete input.n;
        }
        const qualityResolutionModel = modelName.includes("flux-2") || modelName.includes("gpt-image-2") || modelName.includes("nano-banana") && !modelName.includes("lite");
        if (qualityResolutionModel) {
            const pixelSize = String(payload.size || "").match(/^(\d+)x(\d+)$/i);
            const maxDimension = pixelSize ? Math.max(Number(pixelSize[1]), Number(pixelSize[2])) : 0;
            input.resolution = maxDimension >= 3500 ? "4K" : maxDimension >= 1700 ? "2K" : maxDimension >= 900 ? "1K" : kieImageResolution(String(payload.quality || ""));
            delete input.quality;
        }
        const requestBody = { model, input };
        return {
            provider,
            url: buildApiUrl(baseUrl, "/jobs/createTask"),
            contentType: "application/json",
            body: requestBody,
            uploads: imageReferences.length ? {
                image: {
                    url: "https://kieai.redpandaai.co/api/file-stream-upload",
                    fileField: "file",
                    fileNameField: "fileName",
                    extraFields: { uploadPath: "images/user-uploads" },
                    responsePaths: ["data.downloadUrl", "data.fileUrl", "data.url"],
                },
            } : undefined,
        };
    }

    throw new Error(`${channel.name || provider} 的图片协议尚未接入 Electron 桌面版`);
}

function directPayloadRecord(value: unknown): Record<string, unknown> {
    if (value instanceof FormData) {
        const result: Record<string, unknown> = {};
        for (const [key, item] of value.entries()) {
            const current = result[key];
            result[key] = current === undefined ? item : Array.isArray(current) ? [...current, item] : [current, item];
        }
        return result;
    }
    return isPlainRecord(value) ? { ...value } : {};
}

function directImageReferences(payload: Record<string, unknown>) {
    return ["image", "images", "image_url", "image_urls", "input_url", "input_urls", "input_reference", "input_reference[]", "image_input", "reference_image", "reference_images"]
        .flatMap((key) => {
            const value = payload[key];
            return Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
        })
        .filter((value): value is string => typeof value === "string" && Boolean(value.trim()));
}

function normalizeImageAspectRatio(value: string) {
    const normalized = value.trim().toLowerCase().replaceAll("×", "x");
    const match = normalized.match(/^(\d+(?:\.\d+)?)[x:*](\d+(?:\.\d+)?)$/);
    if (!match || Number(match[2]) === 0) return normalized === "auto" ? "auto" : "";
    const width = Number(match[1]);
    const height = Number(match[2]);
    const divisor = (a: number, b: number): number => b ? divisor(b, a % b) : a;
    const common = divisor(width, height);
    return `${width / common}:${height / common}`;
}

function kieImageSize(ratio: string) {
    return ({ "1:1": "square_hd", "16:9": "landscape_16_9", "9:16": "portrait_16_9", "4:3": "landscape_4_3", "3:4": "portrait_4_3" } as Record<string, string>)[ratio] || ratio || "square_hd";
}

function kieImageResolution(value: string) {
    const normalized = value.trim().toLowerCase();
    if (["low", "standard", "1k", "1"].includes(normalized)) return "1K";
    if (["medium", "hd", "2k", "2"].includes(normalized)) return "2K";
    if (["high", "4k", "4"].includes(normalized)) return "4K";
    return "2K";
}

function normalizeDesktopAPIMartImageBody(body: Record<string, unknown>, model: string) {
    const modelName = model.trim().toLowerCase();
    const size = String(body.size || body.aspect_ratio || body.image_size || "");
    const ratio = normalizeImageAspectRatio(size);
    if (ratio) body.size = ratio;
    delete body.aspect_ratio;
    delete body.image_size;
    const hasResolution = !modelName.includes("gpt-4o-image") && !modelName.includes("gpt-image-1") && !modelName.includes("imagen") && !modelName.includes("z-image") && !modelName.includes("grok-imagine");
    if (hasResolution) {
        const explicitResolution = String(body.resolution || body.resolution_name || body.image_resolution || "").trim();
        const sizeMatch = size.match(/^(\d+)\s*x\s*(\d+)$/i);
        const maxDimension = sizeMatch ? Math.max(Number(sizeMatch[1]), Number(sizeMatch[2])) : 0;
        const quality = String(body.quality || "").toLowerCase();
        const resolution = explicitResolution || (maxDimension >= 3500 ? "4K" : maxDimension >= 1700 ? "2K" : maxDimension >= 900 ? "1K" : quality === "high" ? "4K" : quality === "medium" ? "2K" : quality === "low" ? "1K" : "");
        const normalizedResolution = resolution.toLowerCase();
        if (resolution) {
            body.resolution = ["low", "standard", "1k", "1024", "1024p"].includes(normalizedResolution)
                ? "1k"
                : ["medium", "hd", "2k", "2048", "2048p"].includes(normalizedResolution)
                    ? "2k"
                    : ["high", "uhd", "4k", "4096", "4096p"].includes(normalizedResolution)
                        ? "4k"
                        : normalizedResolution;
        }
    } else {
        delete body.resolution;
    }
    delete body.resolution_name;
    delete body.image_resolution;
    const noCount = modelName.includes("gemini-3-1") || modelName.includes("gemini-31") || modelName.includes("nano-banana") || modelName.includes("seedream-5-0-pro") || modelName.includes("z-image") || modelName.includes("imagen") || modelName.includes("flux-2");
    if (noCount) delete body.n;
    else if (body.n !== undefined) body.n = Number(body.n) || 1;
    if (modelName.includes("gpt-image-1") || modelName.includes("gpt-image-2") && modelName.includes("official")) {
        const quality = String(body.quality || "").trim();
        if (quality) body.quality = quality.toLowerCase();
        const outputFormat = String(body.output_format || body.format || "").trim().toLowerCase();
        if (outputFormat) body.output_format = outputFormat === "jpg" ? "jpeg" : outputFormat;
    } else {
        delete body.quality;
        delete body.output_format;
    }
    delete body.format;
}

function requireDirectChannel(config: AiConfig) {
    const channel = localChannelForActiveModel(config);
    if (!channel?.baseUrl.trim() || !channel.apiKey.trim()) throw new Error("本地渠道地址或 API Key 不能为空");
    return channel;
}

async function serializeDirectBody(body: DirectRequestBody): Promise<SerializedDirectBody> {
    const references: DirectReference[] = [];
    const runId = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const serialize = async (value: unknown, key = ""): Promise<unknown> => {
        if (isFile(value)) return registerDirectReference(value, key, runId, references);
        if (isBlob(value)) return registerDirectReference(new File([value], directReferenceFilename(referenceKind(value.type, key), value.type), { type: value.type || "application/octet-stream" }), key, runId, references);
        if (typeof value === "string" && (isMediaDataURL(value) || value.startsWith("blob:"))) {
            const file = await directReferenceFileFromURL(value, key);
            return registerDirectReference(file, key, runId, references);
        }
        if (Array.isArray(value)) return Promise.all(value.map((item) => serialize(item, key)));
        if (isPlainRecord(value)) {
            const entries = await Promise.all(Object.entries(value).map(async ([entryKey, item]) => [entryKey, await serialize(item, entryKey)] as const));
            return Object.fromEntries(entries);
        }
        return value;
    };

    if (!(body instanceof FormData)) return { body: await serialize(body), references };
    const result: Record<string, unknown> = {};
    const counts = new Map<string, number>();
    for (const [key, value] of body.entries()) {
        let serializedValue: unknown = value;
        if (typeof value === "string") {
            const parsed = parseJSONString(value);
            serializedValue = await serialize(parsed, key);
        } else {
            serializedValue = await serialize(value, key);
        }
        appendDirectFormValue(result, counts, key, serializedValue);
    }
    return { body: result, references };
}

function registerDirectReference(file: File, key: string, runId: string, references: DirectReference[]) {
    const kind = referenceKind(file.type, key);
    const marker = `https://${DIRECT_REFERENCE_HOST}/${runId}/${kind}/${references.length}`;
    references.push({ marker, file, kind });
    return marker;
}

function appendDirectFormValue(result: Record<string, unknown>, counts: Map<string, number>, key: string, value: unknown) {
    const count = counts.get(key) || 0;
    counts.set(key, count + 1);
    if (count === 0) {
        result[key] = value;
        return;
    }
    if (count === 1) {
        result[key] = [result[key], value];
        return;
    }
    (result[key] as unknown[]).push(value);
}

async function directReferenceFileFromURL(value: string, key: string) {
    const response = await fetch(value);
    if (!response.ok) throw new Error(`参考素材读取失败：${response.status}`);
    const blob = await response.blob();
    const type = blob.type || mediaTypeFromDataURL(value) || "application/octet-stream";
    return new File([blob], directReferenceFilename(referenceKind(type, key), type), { type });
}

function directReferenceFilename(kind: DirectReferenceKind, type: string) {
    const extension = type.split("/")[1]?.split(/[;+]/)[0]?.replace("jpeg", "jpg") || (kind === "image" ? "png" : kind === "video" ? "mp4" : "mp3");
    return `reference.${extension}`;
}

function referenceKind(type: string, key: string): DirectReferenceKind {
    const normalizedType = type.toLowerCase();
    const normalizedKey = key.toLowerCase();
    if (normalizedType.startsWith("video/") || normalizedKey.includes("video")) return "video";
    if (normalizedType.startsWith("audio/") || normalizedKey.includes("audio") || normalizedKey.includes("voice")) return "audio";
    return "image";
}

function isFile(value: unknown): value is File {
    return typeof File !== "undefined" && value instanceof File;
}

function isBlob(value: unknown): value is Blob {
    return typeof Blob !== "undefined" && value instanceof Blob;
}

function isMediaDataURL(value: string) {
    return /^data:(image|video|audio)\//i.test(value);
}

function mediaTypeFromDataURL(value: string) {
    return value.match(/^data:([^;,]+)/i)?.[1] || "";
}

function parseJSONString(value: string): unknown {
    const text = value.trim();
    if (!text) return value;
    try {
        return JSON.parse(text);
    } catch {
        return value;
    }
}

function assertSafeDirectBody(value: unknown) {
    if (isFile(value) || isBlob(value)) throw new Error("参考文件不能传给参数转译接口");
    if (typeof value === "string") {
        if (isMediaDataURL(value) || value.startsWith("blob:")) throw new Error("参考文件不能传给参数转译接口");
        return;
    }
    if (Array.isArray(value)) {
        value.forEach(assertSafeDirectBody);
        return;
    }
    if (isPlainRecord(value)) Object.values(value).forEach(assertSafeDirectBody);
}

async function uploadAndReplaceReferences(config: AiConfig, protocol: DirectProtocolAdapter, plan: DirectRequestPlan & TokenDanceDirectRequestPlan, references: DirectReference[], apiKey: string) {
    const retained = references.filter((reference) => containsDirectMarker(plan.body, reference.marker));
    const uploaded = new Map<string, unknown>();
    await Promise.all(retained.map(async (reference) => {
        const spec = plan.uploads?.[reference.kind];
        if (!spec && plan.provider === "ark" && reference.kind === "image") {
            uploaded.set(reference.marker, await readFileAsDataUrl(reference.file));
            return;
        }
        if (!spec && plan.provider === "tokendance" && reference.kind === "image") {
            uploaded.set(reference.marker, plan.formData ? reference.file : await readFileAsDataUrl(reference.file));
            return;
        }
        if (!spec) throw new Error(`${plan.provider} 不支持上传本地${directReferenceKindName(reference.kind)}`);
        uploaded.set(reference.marker, await uploadDirectReference(config, protocol, spec, reference.file, apiKey));
    }));
    const replaced = replaceDirectMarkers(plan.body, uploaded);
    if (containsAnyDirectMarker(replaced)) throw new Error("参考素材地址替换失败");
    return replaced;
}

async function uploadDirectReference(config: AiConfig, protocol: DirectProtocolAdapter, spec: DirectUploadSpec, file: File, apiKey: string) {
    const formData = new FormData();
    formData.append(spec.fileField, file, file.name);
    if (spec.fileNameField) formData.append(spec.fileNameField, file.name);
    Object.entries(spec.extraFields || {}).forEach(([key, value]) => formData.append(key, value));
    const response = await loggedAIFetch(config, spec.url, { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: formData }, "upload");
    const payload = await readDirectResponse(response);
    if (!response.ok) throw new Error(protocol.readError(payload) || `参考素材上传失败：${response.status}`);
    const error = protocol.readError(payload);
    if (error) throw new Error(error);
    for (const path of spec.responsePaths) {
        const value = readString(readPath(payload, path));
        if (value) return value;
    }
    throw new Error("参考素材上传成功但没有返回文件地址");
}

function containsDirectMarker(value: unknown, marker: string): boolean {
    if (value === marker) return true;
    if (Array.isArray(value)) return value.some((item) => containsDirectMarker(item, marker));
    if (isPlainRecord(value)) return Object.values(value).some((item) => containsDirectMarker(item, marker));
    return false;
}

function containsAnyDirectMarker(value: unknown): boolean {
    if (typeof value === "string") {
        try {
            return new URL(value).hostname === DIRECT_REFERENCE_HOST;
        } catch {
            return false;
        }
    }
    if (Array.isArray(value)) return value.some(containsAnyDirectMarker);
    if (isPlainRecord(value)) return Object.values(value).some(containsAnyDirectMarker);
    return false;
}

function replaceDirectMarkers(value: unknown, uploaded: Map<string, unknown>): unknown {
    if (typeof value === "string") return uploaded.get(value) || value;
    if (Array.isArray(value)) return value.map((item) => replaceDirectMarkers(item, uploaded));
    if (isPlainRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceDirectMarkers(item, uploaded)]));
    return value;
}

function restoreDirectFormData(value: unknown) {
    if (!isPlainRecord(value)) throw new Error("TokenDance multipart 转译结果格式错误");
    const formData = new FormData();
    const append = (key: string, item: unknown) => {
        if (item instanceof File) formData.append(key, item, item.name);
        else if (item instanceof Blob) formData.append(key, item);
        else if (typeof item === "string") formData.append(key, item);
        else if (item !== undefined && item !== null) formData.append(key, typeof item === "object" ? JSON.stringify(item) : String(item));
    };
    Object.entries(value).forEach(([key, item]) => Array.isArray(item) ? item.forEach((entry) => append(key, entry)) : append(key, item));
    return formData;
}

async function requestDirectJSON(config: AiConfig, protocol: DirectProtocolAdapter, url: string, apiKey: string, contentType: string, body?: unknown, timeoutMs?: number, signal?: AbortSignal) {
    const controller = new AbortController();
    const timeout = timeoutMs ? window.setTimeout(() => controller.abort(), timeoutMs) : 0;
    try {
        const formData = body instanceof FormData;
        const response = await loggedAIFetch(config, url, {
            method: body === undefined ? "GET" : "POST",
            headers: {
                Authorization: protocol.rawAuthorization ? apiKey : `Bearer ${apiKey}`,
                ...protocol.headers,
                ...(body === undefined || formData ? {} : { "Content-Type": contentType || "application/json" }),
            },
            ...(body === undefined ? {} : { body: formData ? body : JSON.stringify(body) }),
            signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
        }, body === undefined ? "poll" : "create");
        const payload = await readDirectResponse(response);
        const recoveryMessage = protocol.headers?.["X-App-URL"] ? tokenDanceRecoveryMessage(response.headers.get("TokenDance-Recovery-Action")) : "";
        if (!response.ok) throw new Error(recoveryMessage || protocol.readError(payload) || `上游请求失败：${response.status}`);
        const error = protocol.readError(payload);
        if (error) throw new Error(error);
        return payload;
    } finally {
        if (timeout) window.clearTimeout(timeout);
    }
}

async function readDirectResponse(response: Response): Promise<unknown> {
    const text = await response.text();
    if (!text) return {};
    try {
        return JSON.parse(text);
    } catch {
        return { message: text };
    }
}

function directPollURL(config: AiConfig, protocol: DirectProtocolAdapter, taskId: string) {
    const channel = requireDirectChannel(config);
    if (protocol.pollURL) return protocol.pollURL(channel.baseUrl, taskId);
    return buildApiUrl(channel.baseUrl, protocol.pollPath(taskId));
}

function directImageResponse(urls: string[]): DirectImageResponse {
    return { created: Math.floor(Date.now() / 1000), data: urls.map((url) => ({ url })) };
}

function directReferenceKindName(kind: DirectReferenceKind) {
    if (kind === "video") return "视频";
    if (kind === "audio") return "音频";
    return "图片";
}

function remainingTimeoutMs(startedAt: number, timeoutSeconds: number) {
    const remaining = timeoutSeconds * 1000 - (Date.now() - startedAt);
    if (remaining <= 0) throw new Error(`请求超时（${timeoutSeconds} 秒）`);
    return remaining;
}

function delay(ms: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
        const abort = () => {
            window.clearTimeout(timer);
            reject(signal?.reason);
        };
        const timer = window.setTimeout(() => {
            signal?.removeEventListener("abort", abort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", abort, { once: true });
    });
}

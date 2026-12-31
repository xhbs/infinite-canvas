import axios from "axios";
import { aiHeaders, refreshRemoteUser, taskHeaders } from "./model-request";
import { findParameterTranslation, translationBody, translationMediaAddress, type TranslationInput } from "./channel-parameter-translation";

import { audioMimeType, isGlmTtsModel, normalizeAudioFormatValue, normalizeAudioSpeedValue, normalizeAudioVoiceValue, normalizeGlmTtsFormat, normalizeGlmTtsSpeed, normalizeGlmTtsVoice } from "@/lib/audio-generation";
import { isAutoDLConfig } from "@/lib/autodl";
import { isGrok2APITtsConfig, normalizeGrokTtsFormat, normalizeGrokTtsLanguage, normalizeGrokTtsSpeed, type GrokTtsVoice } from "@/lib/grok-tts";
import { isMimoPresetTtsModel, isMimoTtsModel, isMimoVoiceCloneModel, isMimoVoiceDesignModel, normalizeMimoTtsFormat, normalizeMimoTtsVoice } from "@/lib/mimo-tts";
import { isGeminiConfig, isGeminiTtsModel } from "@/lib/gemini";
import { normalizeGeminiTtsVoice } from "@/lib/gemini-tts";
import { isMiniMaxTtsConfig, normalizeMiniMaxTtsFormat, normalizeMiniMaxTtsSpeed, normalizeMiniMaxTtsVoice, type MiniMaxTtsVoice } from "@/lib/minimax-tts";
import { resolveMediaUrl, uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import type { AiConfig } from "@/stores/use-config-store";
import type { ReferenceAudio } from "@/types/media";
import { serverCanvasHeaders } from "@/services/api/canvas-context";

export type CanvasAudioTask = {
    id: string;
    status: "queued" | "processing" | "completed" | "failed" | string;
    progress?: number;
    url?: string;
    audio_url?: string;
    storageKey?: string;
    mimeType?: string;
    bytes?: number;
    started_at?: string;
    startedAt?: string;
    created_at?: string;
    createdAt?: string;
    completed_at?: string;
    error?: { message?: string };
    error_detail?: string;
};
export type CanvasAudioTaskOptions = { nodeId?: string; sourceId?: string; clientTaskId?: string; previousTaskId?: string; signal?: AbortSignal; onServerTask?: () => void };
type MiniMaxVoicesResponse = { code?: number; msg?: string; system_voice?: MiniMaxTtsVoice[]; base_resp?: { status_code?: number; status_msg?: string } };

export async function fetchGrokTtsVoices(config: AiConfig, model: string) {
    const headers = aiHeaders({ ...config, model, audioModel: model });
    const { data } = await axios.get<{ voices?: GrokTtsVoice[]; code?: number; msg?: string }>("/api/v1/tts/voices", { headers, params: { model } });
    if (data.code) throw new Error(data.msg || "Grok 音色读取失败");
    return (data.voices || []).filter((voice) => Boolean(voice.voice_id));
}

export async function fetchMiniMaxTtsVoices(config: AiConfig, model: string) {
    const headers = aiHeaders({ ...config, model, audioModel: model });
    const { data } = await axios.get<MiniMaxVoicesResponse>("/api/v1/tts/voices", { headers, params: { model } });
    if (data.code) throw new Error(data.msg || "MiniMax 音色读取失败");
    if (data.base_resp?.status_code) throw new Error(data.base_resp.status_msg || "MiniMax 音色读取失败");
    return (data.system_voice || []).filter((voice) => Boolean(voice.voice_id?.trim()));
}

export async function requestAudioGeneration(config: AiConfig, prompt: string, referenceAudio?: ReferenceAudio, signal?: AbortSignal): Promise<Blob> {
    const model = (config.model || config.audioModel).trim();
    const task = await createCanvasAudioTask({ ...config, model }, prompt, { signal }, referenceAudio);
    let current = task;
    while (!["completed", "failed", "cancelled", "canceled"].includes(current.status.toLowerCase())) {
        await waitForTaskPoll(signal);
        current = await pollCanvasAudioTaskStatus(current.id, signal);
    }
    if (current.status.toLowerCase() !== "completed") throw new Error(current.error?.message || "音频生成失败");
    const url = current.audio_url || current.url;
    if (!url) throw new Error("音频任务已完成但没有返回地址");
    const response = await fetch(await resolveMediaUrl(current.storageKey, url), { signal });
    if (!response.ok) throw new Error("读取生成音频失败");
    return response.blob();
}

function waitForTaskPoll(signal?: AbortSignal) {
    signal?.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
            signal?.removeEventListener("abort", abort);
            resolve();
        }, 1500);
        const abort = () => {
            window.clearTimeout(timer);
            reject(signal?.reason);
        };
        signal?.addEventListener("abort", abort, { once: true });
    });
}

export async function storeGeneratedAudio(blob: Blob, format = "mp3"): Promise<UploadedFile> {
    const audio = blob.type.startsWith("audio/") ? blob : new Blob([blob], { type: audioMimeType(format) });
    return uploadMediaFile(audio, "audio");
}

export async function createCanvasAudioTask(config: AiConfig, prompt: string, options: CanvasAudioTaskOptions = {}, referenceAudio?: ReferenceAudio): Promise<CanvasAudioTask> {
    const model = (config.model || config.audioModel).trim();
    if (!model) throw new Error("请先配置音频模型");
    config = { ...config, model };
    const nodeId = options.nodeId || config.aiLogContext?.nodeId;
    const headers = { ...aiHeaders(config, "application/json"), "X-Canvas-Previous-Task-Id": options.previousTaskId || "", ...serverCanvasHeaders(nodeId, options.sourceId) };
    const translation = await findParameterTranslation(config);
    const request: RequestInit = {
        method: "POST",
        headers,
        body: JSON.stringify({
            endpoint: "/audio/speech",
            source: nodeId ? "canvas" : undefined,
            nodeId: nodeId || "",
            sourceId: options.sourceId || "",
            clientTaskId: options.clientTaskId || "",
            prompt,
            request: translation
                ? translationBody(config, await audioTranslationInput(config, model, prompt, referenceAudio))
                : await buildAudioSpeechRequest(config, model, prompt, referenceAudio),
        }),
    };
    options.signal?.throwIfAborted();
    options.onServerTask?.();
    const response = await fetch("/api/v1/canvas/audio-tasks", request);
    if (!response.ok) throw new Error(await readFetchError(response, "音频任务创建失败"));
    const payload = (await response.json()) as { code?: number; msg?: string; data?: CanvasAudioTask };
    if (payload.code !== 0 || !payload.data) throw new Error(payload.msg || "音频任务创建失败");
    refreshRemoteUser(config);
    return payload.data;
}

async function audioTranslationInput(config: AiConfig, model: string, prompt: string, referenceAudio?: ReferenceAudio): Promise<TranslationInput> {
    const miniMax = isMiniMaxTtsConfig(config, model);
    const voice =
        isGeminiTtsModel(model) && isGeminiConfig(config, model)
            ? config.geminiTtsVoice
            : isGlmTtsModel(model)
              ? config.glmTtsVoice
              : miniMax
                ? config.miniMaxTtsVoice
                : isMimoTtsModel(model)
                  ? config.mimoTtsVoice
                  : isGrok2APITtsConfig(config, model)
                    ? config.grokTtsVoice
                    : config.audioVoice;
    const speed = isGlmTtsModel(model) ? config.glmTtsSpeed : miniMax ? config.miniMaxTtsSpeed : isGrok2APITtsConfig(config, model) ? config.grokTtsSpeed : config.audioSpeed;
    return {
        kind: "audio",
        variables: {
            model,
            prompt,
            voice,
            audioFormat: audioResponseFormat(config, model),
            speed: Number(speed),
            instructions: config.audioInstructions,
            audios: referenceAudio ? [await translationMediaAddress(await resolveMediaUrl(referenceAudio.storageKey, referenceAudio.url))] : [],
        },
    };
}

export async function pollCanvasAudioTaskStatus(taskId: string, signal?: AbortSignal): Promise<CanvasAudioTask> {
    const response = await fetch(`/api/v1/canvas/audio-tasks/${encodeURIComponent(taskId)}`, {
        signal,
        headers: taskHeaders(),
    });
    if (!response.ok) throw new Error(await readFetchError(response, "读取音频任务失败"));
    const payload = (await response.json()) as { code?: number; msg?: string; data?: CanvasAudioTask };
    if (payload.code !== 0 || !payload.data) throw new Error(payload.msg || "读取音频任务失败");
    return payload.data;
}

async function buildAudioSpeechRequest(config: AiConfig, model: string, prompt: string, referenceAudio?: ReferenceAudio) {
    if (isAutoDLConfig(config, model)) {
        if (!referenceAudio) throw new Error("请连接并选择参考音频节点");
        const { autoDLReferenceURL } = await import("./direct-ai");
        return { model, input: prompt, reference_audio: await autoDLReferenceURL(referenceAudio) };
    }
    if (isGeminiTtsModel(model) && isGeminiConfig(config, model)) {
        if (referenceAudio) throw new Error("Gemini TTS 不支持参考音频");
        return { model, ...buildGeminiTtsRequest(config, prompt) };
    }
    if (isMiniMaxTtsConfig(config, model)) {
        if (referenceAudio) throw new Error("MiniMax TTS 不支持参考音频");
        return {
            model,
            input: prompt,
            voice: normalizeMiniMaxTtsVoice(config.miniMaxTtsVoice),
            response_format: normalizeMiniMaxTtsFormat(config.miniMaxTtsFormat),
            speed: Number(normalizeMiniMaxTtsSpeed(config.miniMaxTtsSpeed)),
        };
    }
    if (isGlmTtsModel(model)) {
        if (prompt.length > 1024) throw new Error("GLM-TTS 文本不能超过 1024 个字符");
        return {
            model,
            input: prompt,
            voice: normalizeGlmTtsVoice(config.glmTtsVoice),
            response_format: normalizeGlmTtsFormat(config.glmTtsFormat),
            speed: Number(normalizeGlmTtsSpeed(config.glmTtsSpeed)),
        };
    }
    if (isMimoTtsModel(model)) {
        const instructions = config.audioInstructions.trim();
        return {
            model,
            input: prompt,
            ...(isMimoPresetTtsModel(model) ? { voice: normalizeMimoTtsVoice(config.mimoTtsVoice) } : {}),
            ...(isMimoVoiceDesignModel(model) ? { mimo_voice_design_prompt: config.mimoVoiceDesignPrompt.trim() } : {}),
            ...(isMimoVoiceCloneModel(model) ? { mimo_voice_clone_audio: await referenceAudioDataUrl(referenceAudio) } : {}),
            ...((isMimoPresetTtsModel(model) || isMimoVoiceCloneModel(model)) && instructions ? { instructions } : {}),
            response_format: normalizeMimoTtsFormat(config.mimoTtsFormat),
        };
    }
    if (isGrok2APITtsConfig(config, model)) {
        return {
            model,
            input: prompt,
            voice_id: config.grokTtsVoice || "eve",
            language: normalizeGrokTtsLanguage(config.grokTtsLanguage),
            output_format: { codec: normalizeGrokTtsFormat(config.grokTtsFormat) },
            speed: Number(normalizeGrokTtsSpeed(config.grokTtsSpeed)),
        };
    }

    const instructions = config.audioInstructions.trim();
    return {
        model,
        input: prompt,
        voice: normalizeAudioVoiceValue(config.audioVoice),
        response_format: normalizeAudioFormatValue(config.audioFormat),
        speed: Number(normalizeAudioSpeedValue(config.audioSpeed)),
        ...(instructions ? { instructions } : {}),
    };
}

function audioResponseFormat(config: AiConfig, model: string) {
    if (isGeminiTtsModel(model) && isGeminiConfig(config, model)) return "wav";
    if (isMiniMaxTtsConfig(config, model)) return normalizeMiniMaxTtsFormat(config.miniMaxTtsFormat);
    if (isGlmTtsModel(model)) return normalizeGlmTtsFormat(config.glmTtsFormat);
    if (isMimoTtsModel(model)) return normalizeMimoTtsFormat(config.mimoTtsFormat);
    if (isGrok2APITtsConfig(config, model)) return normalizeGrokTtsFormat(config.grokTtsFormat);
    return normalizeAudioFormatValue(config.audioFormat);
}

function buildGeminiTtsRequest(config: AiConfig, prompt: string) {
    return {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: normalizeGeminiTtsVoice(config.geminiTtsVoice) } } },
        },
    };
}

async function referenceAudioDataUrl(referenceAudio?: ReferenceAudio) {
    if (!referenceAudio) throw new Error("请连接并选择参考音频节点");
    const url = await resolveMediaUrl(referenceAudio.storageKey, referenceAudio.url);
    if (!url) throw new Error("参考音频不可用");
    const response = await fetch(url);
    if (!response.ok) throw new Error(`读取参考音频失败（${response.status}）`);
    const blob = await response.blob();
    const mimeType = normalizeCloneMimeType(blob.type) || normalizeCloneMimeType(referenceAudio.type);
    if (!mimeType) throw new Error("参考音频仅支持 MP3 或 WAV");
    const base64 = await blobToBase64(blob);
    if (base64.length > 10 * 1024 * 1024) throw new Error("参考音频 Base64 编码后不能超过 10MB");
    return `data:${mimeType};base64,${base64}`;
}

function normalizeCloneMimeType(value: string) {
    const type = value.trim().toLowerCase().split(";")[0];
    if (type === "audio/mpeg" || type === "audio/mp3") return "audio/mpeg";
    if (type === "audio/wav" || type === "audio/x-wav" || type === "audio/wave") return "audio/wav";
    return "";
}

function blobToBase64(blob: Blob) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("读取参考音频失败"));
        reader.onload = () => {
            const value = typeof reader.result === "string" ? reader.result : "";
            const separator = value.indexOf(",");
            resolve(separator >= 0 ? value.slice(separator + 1) : value);
        };
        reader.readAsDataURL(blob);
    });
}

async function readFetchError(response: Response, fallback: string) {
    try {
        const payload = (await response.json()) as { msg?: string; error?: { message?: string } };
        return payload.msg || payload.error?.message || statusMessage(response.status, fallback);
    } catch {
        return statusMessage(response.status, fallback);
    }
}

function statusMessage(status: number | undefined, fallback: string) {
    if (status === 401 || status === 403) return "鉴权失败，请检查 API Key、套餐权限或模型权限";
    if (status === 429) return "请求被限流或额度不足，请稍后重试";
    return status ? `${fallback}（${status}）` : fallback;
}

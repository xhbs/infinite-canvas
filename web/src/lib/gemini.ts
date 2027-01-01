import { channelProtocolForConfig, type AiConfig } from "@/stores/use-config-store";

export const GEMINI_PROTOCOL = "gemini" as const;

export function isGeminiConfig(config: AiConfig, model = config.model) {
    return channelProtocolForConfig({ ...config, model }) === GEMINI_PROTOCOL;
}

export function isGeminiVideoModel(model: string) {
    return /^models\/veo-|^veo-/i.test(model.trim());
}

export function isGeminiTtsModel(model: string) {
    return model.trim().toLowerCase().includes("tts");
}

export function dataUrlToGeminiInlineData(dataUrl: string) {
    if (dataUrl.startsWith("/api/files/") || dataUrl.startsWith("server:")) {
        return { inlineData: { mimeType: "image/png", data: dataUrl } };
    }
    const match = dataUrl.match(/^data:([^;,]+);base64,([\s\S]+)$/);
    if (!match) throw new Error("Gemini 素材必须是 Base64 图片数据");
    return { inlineData: { mimeType: match[1], data: match[2] } };
}

export function geminiErrorMessage(payload: unknown, fallback: string) {
    const root = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
    const error = root.error && typeof root.error === "object" ? root.error as Record<string, unknown> : {};
    const feedback = root.promptFeedback && typeof root.promptFeedback === "object" ? root.promptFeedback as Record<string, unknown> : {};
    const candidates = Array.isArray(root.candidates) ? root.candidates as Array<Record<string, unknown>> : [];
    return firstText(error.message, feedback.blockReason, ...candidates.map((item) => item.finishReason), fallback);
}

function firstText(...values: unknown[]) {
    return values.find((value): value is string => typeof value === "string" && Boolean(value.trim()))?.trim() || "";
}

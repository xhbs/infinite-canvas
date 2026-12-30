import { readFileAsDataUrl } from "@/lib/image-utils";
import { type TranslationVariables } from "@/lib/channel-parameter-translation";
import { channelForActiveModel, type AiConfig } from "@/stores/use-config-store";
export type TranslationInput = { kind: "image" | "video" | "audio"; variables: TranslationVariables };
export type MatchedTranslation = { channelId: string; source: string; timeout: number; accountProxy: boolean };
export type TranslationResult = { status: string; progress: number; taskIds?: string[]; urls: string[]; storageKey?: string; responseBody?: unknown };
const TRANSLATION_ASPECT_RATIOS = [
    ["1:1", 1],
    ["3:2", 3 / 2],
    ["2:3", 2 / 3],
    ["4:3", 4 / 3],
    ["3:4", 3 / 4],
    ["16:9", 16 / 9],
    ["9:16", 9 / 16],
    ["21:9", 21 / 9],
] as const;

export function normalizeTranslationAspectRatio(value: string) {
    const normalized = value.trim().toLowerCase();
    if (!normalized || normalized === "auto" || normalized === "adaptive" || /^[1-9]\d*:[1-9]\d*$/.test(normalized)) return normalized;
    const match = normalized.match(/^([1-9]\d*)x([1-9]\d*)$/);
    if (!match) return value;
    const ratio = Number(match[1]) / Number(match[2]);
    return TRANSLATION_ASPECT_RATIOS.reduce((best, current) =>
        Math.abs(current[1] - ratio) < Math.abs(best[1] - ratio) ? current : best,
    )[0];
}

export async function findParameterTranslation(config: AiConfig): Promise<MatchedTranslation | null> {
    const channel = channelForActiveModel(config);
    return channel?.id && channel.parameterTranslationModels?.includes(config.model)
        ? { channelId: channel.id, source: "", timeout: channel.timeout || 600, accountProxy: true }
        : null;
}

export function translationBody(config: AiConfig, input: TranslationInput) {
    return { model: config.model, n: input.variables.count || 1, ...(input.kind === "video" ? { seconds: input.variables.seconds } : {}), _parameterTranslation: input };
}

export async function translationMediaAddress(url: string): Promise<string> {
    if (!url) throw new Error("参考素材不可用");
    if (url.startsWith("data:")) return url;
    if (/^https?:\/\//i.test(url) && new URL(url).origin !== location.origin && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname)) return url;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`读取参考素材失败（${response.status}）`);
    const blob = await response.blob();
    return readFileAsDataUrl(new File([blob], "reference", { type: blob.type }));
}

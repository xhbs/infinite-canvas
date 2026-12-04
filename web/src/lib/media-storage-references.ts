export type MediaStorageReference = { storageKey?: string; url?: string };
export type StoredMediaReference = { storageKey: string; url: string };

const mediaFields = new Set(["content", "url", "dataUrl", "coverUrl"]);
const mediaTypes = new Set(["image", "gif", "panorama", "video", "audio", "draft"]);
const isBrowserMedia = (value: unknown): value is string => typeof value === "string" && /^(blob:|data:(image|video|audio)\/)/i.test(value);

// Include nested draft layers, annotation sources and snapshots, not just node previews.
export function collectBrowserMedia(value: unknown, references = new Map<string, MediaStorageReference>(), mediaContext = false) {
    if (!value || typeof value !== "object") return references;
    if (Array.isArray(value)) {
        value.forEach((item) => collectBrowserMedia(item, references));
        return references;
    }
    const record = value as Record<string, unknown>;
    const isMedia = mediaContext || mediaTypes.has(String(record.kind || record.type)) || /^(image|video|audio)\//.test(String(record.mimeType || record.type));
    const storageKey = typeof record.storageKey === "string" ? record.storageKey : "";
    if (storageKey && !storageKey.startsWith("server:")) {
        const url = [record.content, record.dataUrl, record.url].find((item) => typeof item === "string" && item) as string | undefined;
        const previous = references.get(storageKey);
        references.set(storageKey, { storageKey, url: previous?.url || url });
    }
    for (const [field, item] of Object.entries(record)) {
        if (!storageKey && mediaFields.has(field) && (isBrowserMedia(item) || ((isMedia || field === "coverUrl") && typeof item === "string" && /^https?:\/\//i.test(item)))) references.set(item as string, { url: item as string });
        if (item && typeof item === "object") collectBrowserMedia(item, references, isMedia && (field === "metadata" || field === "data"));
    }
    return references;
}

// Structural sharing lets callers apply successful uploads to the latest state,
// preserving edits and deletions made while files were uploading.
export function replaceMediaReferences<T>(value: T, replacements: ReadonlyMap<string, StoredMediaReference>): T {
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) {
        const items = value.map((item) => replaceMediaReferences(item, replacements));
        return (items.some((item, index) => item !== value[index]) ? items : value) as T;
    }
    const record = value as Record<string, unknown>;
    const stored = typeof record.storageKey === "string" ? replacements.get(record.storageKey) : undefined;
    let result = record;
    const assign = (field: string, item: unknown) => {
        if (result[field] === item) return;
        if (result === record) result = { ...record };
        result[field] = item;
    };
    if (stored) assign("storageKey", stored.storageKey);
    for (const [field, item] of Object.entries(record)) {
        if (mediaFields.has(field) && typeof item === "string") {
            const replacement = (field !== "coverUrl" ? stored : undefined) || replacements.get(item);
            if (replacement) {
                assign(field, replacement.url);
                if (!record.storageKey && field !== "coverUrl") assign("storageKey", replacement.storageKey);
            }
        } else if (item && typeof item === "object") {
            assign(field, replaceMediaReferences(item, replacements));
        }
    }
    return result as T;
}

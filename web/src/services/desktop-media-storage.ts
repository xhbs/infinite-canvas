export function isDesktopApp() {
    return typeof window !== "undefined" && typeof window.infiniteCanvas !== "undefined";
}

export async function getDesktopMedia(storageKey: string) {
    if (!isDesktopApp()) return null;
    const media = await window.infiniteCanvas.media.read(storageKey);
    return media ? { blob: new Blob([Uint8Array.from(media.data).buffer], { type: media.mimeType }), mimeType: media.mimeType } : null;
}

export async function setDesktopMedia(storageKey: string, blob: Blob) {
    if (!isDesktopApp()) return false;
    await window.infiniteCanvas.media.write(storageKey, new Uint8Array(await blob.arrayBuffer()), blob.type || "application/octet-stream");
    return true;
}

export async function removeDesktopMedia(storageKeys: string[]) {
    if (!isDesktopApp()) return false;
    await window.infiniteCanvas.media.remove(storageKeys);
    return true;
}

export async function listDesktopMediaKeys(prefix: string) {
    if (!isDesktopApp()) return null;
    return (await window.infiniteCanvas.media.keys()).filter((key) => key.startsWith(prefix));
}

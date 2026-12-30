export function serverCanvasHeaders(nodeId?: string, projectId?: string): Record<string, string> {
    if (!projectId && typeof window !== "undefined") {
        const match = window.location.pathname.match(/^\/canvas\/([^/]+)/);
        if (match) projectId = decodeURIComponent(match[1]);
    }
    if (!projectId) return {};
    return {
        "X-Canvas-Project-Id": projectId,
        ...(nodeId ? { "X-Canvas-Node-Id": nodeId } : {}),
    };
}

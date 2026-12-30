import { channelIdForActiveModel, localChannelForActiveModel, type AiConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { serverCanvasHeaders } from "./canvas-context";
import { authHeaders } from "./request";

export function accountToken() {
    const { token, user } = useUserStore.getState();
    if (!token && !user) throw new Error("请先登录");
    return token;
}

export function aiHeaders(config: AiConfig, contentType?: string): Record<string, string> {
    const token = accountToken();
    const system = config.channelMode === "remote";
    const channelId = system ? channelIdForActiveModel(config) : localChannelForActiveModel(config)?.id;
    if (!system && !channelId) throw new Error("请先配置模型渠道");
    return {
        ...authHeaders(token),
        ...(channelId ? { [system ? "X-Model-Channel-ID" : "X-User-Model-Channel-ID"]: channelId } : {}),
        ...(contentType ? { "Content-Type": contentType } : {}),
    };
}

export function taskHeaders(nodeId?: string) {
    return { ...authHeaders(accountToken()), ...serverCanvasHeaders(nodeId) };
}

export function refreshRemoteUser(_config: AiConfig) {
    void useUserStore.getState().hydrateUser();
}

import type { AdminModelChannel, AdminPublicSettings } from "@/services/api/admin";
import { apiDelete, apiGet, apiPost } from "@/services/api/request";

export type AccountChannels = {
    channels: AdminModelChannel[];
    modelChannel: AdminPublicSettings["modelChannel"];
};

const path = "/api/v1/channels";

export function fetchAccountChannels(token: string) {
    return apiGet<AccountChannels>(path, undefined, token);
}

export function saveAccountChannel(token: string, channel: AdminModelChannel) {
    return apiPost<AccountChannels>(path, { channel }, token);
}

export function deleteAccountChannel(token: string, id: string) {
    return apiDelete<AccountChannels>(path + "/" + encodeURIComponent(id), token);
}

export function fetchAccountChannelModels(token: string, channel: AdminModelChannel) {
    return apiPost<string[]>(path + "/models", { channel }, token);
}

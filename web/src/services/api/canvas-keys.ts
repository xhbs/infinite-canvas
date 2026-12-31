import { apiDelete, apiGet, apiPost } from "@/services/api/request";

export type CanvasAPIKey = {
    id: string;
    name: string;
    createdAt: string;
};

export type IssuedCanvasKey = { key: CanvasAPIKey; token: string };

const path = "/api/v1/api-keys";

export function listCanvasKeys(token: string) {
    return apiGet<CanvasAPIKey[]>(path, undefined, token);
}

export function createCanvasKey(token: string, name: string) {
    return apiPost<IssuedCanvasKey>(path, { name }, token);
}

export function revokeCanvasKey(token: string, id: string) {
    return apiDelete<null>(path + "/" + encodeURIComponent(id), token);
}

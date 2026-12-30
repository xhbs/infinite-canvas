import { apiPost } from "@/services/api/request";
import { accountToken } from "./model-request";

export type AutoDLInputRule = {
    type: string;
    required?: boolean;
    default?: string | number;
    min?: number;
    max?: number;
};

export type AutoDLWorkflow = {
    uuid: string;
    name: string;
    kind: "video" | "audio" | "unsupported";
    input_rules?: Record<string, AutoDLInputRule>;
};

export function fetchAutoDLWorkflows(channelId: string) {
    return apiPost<AutoDLWorkflow[]>("/api/ai/autodl/workflows", { channelId }, accountToken());
}

export function fetchAutoDLWorkflow(channelId: string, workflowId: string) {
    return apiPost<AutoDLWorkflow>("/api/ai/autodl/workflows", { channelId, workflowId }, accountToken());
}

export function fetchAdminAutoDLWorkflows(token: string, baseUrl: string) {
    return apiPost<AutoDLWorkflow[]>("/api/admin/settings/autodl/workflows", { baseUrl }, token);
}

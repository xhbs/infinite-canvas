import { apiGet, apiPost } from "@/services/api/request";

export type UpyunConfig = {
    enabled: boolean;
    operator: string;
    password: string;
    hasPassword?: boolean;
    bucket: string;
    publicBaseUrl: string;
};

export type DeliveryConfig = {
    revision: string;
    upyun: UpyunConfig;
    serverSMTP?: boolean;
    email: {
        enabled: boolean;
        recipient: string;
        useServer: boolean;
        host: string;
        port: string;
        username: string;
        password: string;
        hasPassword?: boolean;
        from: string;
        tlsMode: "ssl" | "starttls";
    };
};

const path = "/api/v1/user-config/delivery";

export function getDeliveryConfig(token: string) {
    return apiGet<DeliveryConfig>(path, undefined, token);
}

export function saveDeliveryConfig(token: string, config: DeliveryConfig) {
    return apiPost<DeliveryConfig>(path, config, token);
}

export type VideoEmail = {
    id: string;
    model: string;
    completedAt: string;
    attemptedAt: string;
    attempts: number;
    status: "pending" | "sending" | "paused" | "sent" | "failed" | "unknown";
    nextAt: string;
    error: string;
};

export function getVideoEmails(token: string) {
    return apiGet<VideoEmail[]>(path + "/emails", undefined, token);
}

export function retryVideoEmail(token: string, item: VideoEmail) {
    return apiPost<VideoEmail[]>(path + "/emails/retry", { id: item.id, attemptedAt: item.attemptedAt }, token);
}

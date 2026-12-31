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

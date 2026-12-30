"use client";

import { useQueries, useQuery } from "@tanstack/react-query";
import { isAutoDLConfig } from "@/lib/autodl";
import { fetchAdminAutoDLWorkflows, fetchAutoDLWorkflow, fetchAutoDLWorkflows } from "@/services/api/autodl";
import { channelIdForActiveModel, type AiConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";

export function useAutoDLWorkflow(config: AiConfig, model = config.model) {
    const channelId = channelIdForActiveModel({ ...config, model });
    const accountId = useUserStore((state) => state.user?.id);
    return useQuery({
        queryKey: ["autodl", accountId, channelId, model],
        queryFn: () => fetchAutoDLWorkflow(channelId, model),
        enabled: Boolean(accountId) && Boolean(channelId) && isAutoDLConfig(config, model),
        staleTime: 300_000,
    });
}

type AutoDLChannel = { protocol?: string; channelId?: string; baseUrl?: string };

export function useAutoDLWorkflowNames(channels: AutoDLChannel[], adminToken?: string) {
    const accountId = useUserStore((state) => state.user?.id);
    const admin = adminToken !== undefined;
    const channelKey = (channel: AutoDLChannel) => admin ? (channel.baseUrl || "https://autodl.art").trim().replace(/\/+$/, "") : channel.channelId || "";
    const keys = [...new Set(channels.filter((channel) => channel.protocol === "autodl").map(channelKey).filter(Boolean))];
    const queries = useQueries({ queries: keys.map((key) => ({
        queryKey: admin ? ["admin-autodl", accountId, key] : ["autodl", accountId, key, "workflows"],
        queryFn: () => admin ? fetchAdminAutoDLWorkflows(adminToken, key) : fetchAutoDLWorkflows(key),
        enabled: admin ? Boolean(adminToken) : Boolean(accountId),
        staleTime: 300_000,
    })) });
    return (model: string, channel?: AutoDLChannel | null) => {
        if (channel?.protocol !== "autodl") return model;
        return queries[keys.indexOf(channelKey(channel))]?.data?.find((workflow) => workflow.uuid === model)?.name || model;
    };
}

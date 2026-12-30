import { create } from "zustand";

import type { ChannelTranslation } from "@/lib/channel-parameter-translation";

type TranslationStore = {
    accounts: Record<string, Record<string, string>>;
    revisions: Record<string, number>;
    load: (accountId: string) => Promise<Record<string, string>>;
    list: (accountId: string, channelIds: string[]) => Promise<ChannelTranslation[]>;
    save: (accountId: string, channelId: string, source: string) => Promise<void>;
    replace: (accountId: string, records: ChannelTranslation[], expectedRevision?: number) => Promise<void>;
};

export const useChannelTranslationStore = create<TranslationStore>((set, get) => ({
    accounts: {},
    revisions: {},
    load: async (accountId) => get().accounts[accountId] || {},
    list: async (accountId, channelIds) => {
        const records = await get().load(accountId);
        return channelIds.filter((id) => records[id]).map((channelId) => ({ channelId, parameterTranslation: records[channelId] }));
    },
    save: async (accountId, channelId, source) => {
        if (!channelId) throw new Error("缺少渠道 ID");
        const records = { ...get().accounts[accountId] };
        if (source.trim()) records[channelId] = source.trim();
        else delete records[channelId];
        set((state) => ({
            accounts: { ...state.accounts, [accountId]: records },
            revisions: { ...state.revisions, [accountId]: (state.revisions[accountId] || 0) + 1 },
        }));
    },
    replace: async (accountId, records, expectedRevision) => {
        if (expectedRevision !== undefined && expectedRevision !== (get().revisions[accountId] || 0)) return;
        const values = Object.fromEntries(records.filter((item) => item.parameterTranslation.trim()).map((item) => [item.channelId, item.parameterTranslation]));
        set((state) => ({ accounts: { ...state.accounts, [accountId]: values } }));
    },
}));

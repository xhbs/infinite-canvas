"use client";

import { App, Button, Form, Input, InputNumber, Modal, Popconfirm, Select, Switch, Tag } from "antd";
import dynamic from "next/dynamic";
import { useState } from "react";

import { ChannelModelSelectorModal } from "@/components/channel-model-selector-modal";
import { isWorkflowProtocol, modelChannelApiKeyUrls, modelChannelDefaultBaseUrls, modelChannelProtocolOptions } from "@/lib/model-channel";
import type { AdminModelChannel } from "@/services/api/admin";
import { deleteAccountChannel, fetchAccountChannelModels, saveAccountChannel } from "@/services/api/channels";
import { useConfigStore } from "@/stores/use-config-store";

const WorkflowChannelPane = dynamic(() => import("@/components/workflow/workflow-channel-pane").then((module) => module.WorkflowChannelPane), { ssr: false });
const emptyChannel: AdminModelChannel = {
    id: "", name: "", protocol: "openai", baseUrl: modelChannelDefaultBaseUrls.openai, apiKey: "",
    models: [], disabledModels: [], weight: 1, timeout: 600, enabled: true, remark: "",
};

export function AccountChannels({ token }: { token: string }) {
    const { message } = App.useApp();
    const catalog = useConfigStore((state) => state.accountChannels);
    const loading = useConfigStore((state) => state.loadingChannels);
    const saving = useConfigStore((state) => state.savingChannel);
    const refresh = useConfigStore((state) => state.refreshChannels);
    const change = useConfigStore((state) => state.changeChannel);
    const [draft, setDraft] = useState<AdminModelChannel | null>(null);
    const [workflowBusy, setWorkflowBusy] = useState(false);
    const [selecting, setSelecting] = useState(false);
    const channels = catalog?.channels || [];
    const busy = loading || saving;
    const keyUrl = draft && modelChannelApiKeyUrls[draft.protocol];

    function patch(values: Partial<AdminModelChannel>) {
        setDraft((current) => current && { ...current, ...values });
    }

    function reload() {
        void refresh().catch(() => message.error("刷新账号渠道失败"));
    }

    async function remove(id: string) {
        try {
            if (await change(token, () => deleteAccountChannel(token, id))) message.success("渠道已删除");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "删除渠道失败");
        }
    }

    async function save() {
        if (!draft) return;
        const channel = { ...draft, name: draft.name.trim(), baseUrl: (draft.baseUrl || "").trim(), apiKey: (draft.apiKey || "").trim(), uploadApiKey: draft.uploadApiKey?.trim() };
        if (!channel.name) return message.warning("请填写渠道名称");
        if (channel.protocol !== "comfyui") {
            if (!channel.baseUrl) return message.warning("请填写接口地址");
            if (!channel.id && !channel.apiKey) return message.warning("请填写 API Key");
        }
        try {
            if (await change(token, () => saveAccountChannel(token, channel))) {
                setDraft(null);
                message.success("渠道已保存");
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存渠道失败");
        }
    }

    return (
        <section className="mb-5 space-y-2 border-b border-[var(--ant-color-border-secondary)] pb-4">
            <div className="flex flex-wrap items-center gap-2">
                <h3 className="mr-auto font-medium">渠道管理</h3>
                <Button size="small" loading={loading} disabled={saving} onClick={reload}>刷新</Button>
                <Button size="small" type="primary" disabled={busy || !catalog} onClick={() => setDraft(emptyChannel)}>新增渠道</Button>
            </div>
            {!channels.length && <div className="py-2 text-sm">{loading ? "正在读取渠道" : catalog ? "尚未添加渠道" : "读取渠道失败，请刷新"}</div>}
            {channels.map((channel) => (
                <div key={channel.id} className="flex flex-wrap items-center gap-2 py-1">
                    <span className="min-w-32 flex-1 truncate" title={channel.name}>{channel.name}</span>
                    <Tag>{modelChannelProtocolOptions.find((option) => option.value === channel.protocol)?.label}</Tag>
                    {!channel.enabled && <Tag>已停用</Tag>}
                    <span className="text-xs text-[var(--ant-color-text-secondary)]">
                        {isWorkflowProtocol(channel.protocol) ? (channel.workflows?.length || 0) + " 条工作流" : (channel.models?.length || 0) + " 个模型"}
                    </span>
                    <Button size="small" disabled={busy} onClick={() => setDraft(channel)}>编辑</Button>
                    <Popconfirm title="确认删除渠道？" description={channel.name} okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => remove(channel.id)}>
                        <Button size="small" danger disabled={busy}>删除</Button>
                    </Popconfirm>
                </div>
            ))}
            {draft && <Modal open centered width={isWorkflowProtocol(draft.protocol) ? "80vw" : 660}
                title={draft.id ? "编辑渠道" : "新增渠道"} okText="保存渠道" cancelText="取消" confirmLoading={saving} okButtonProps={{ disabled: workflowBusy }}
                styles={{ body: { maxHeight: "72vh", overflowY: "auto", paddingRight: 12 } }}
                onCancel={() => { if (!saving && !selecting) { setWorkflowBusy(false); setDraft(null); } }} onOk={() => void save()}>
                <Form layout="vertical" disabled={saving} component={false}>
                    <div className="grid gap-x-4 md:grid-cols-2">
                        <Form.Item label="渠道名称"><Input aria-label="渠道名称" value={draft.name} onChange={(event) => patch({ name: event.target.value })} /></Form.Item>
                        <Form.Item label="协议">
                            <Select disabled={saving || workflowBusy} value={draft.protocol} options={modelChannelProtocolOptions} onChange={(protocol: AdminModelChannel["protocol"]) => {
                                if (protocol === draft.protocol) return;
                                setDraft({ ...emptyChannel, id: draft.id, name: draft.name, enabled: draft.enabled, remark: draft.remark, protocol, baseUrl: modelChannelDefaultBaseUrls[protocol] });
                            }} />
                        </Form.Item>
                    </div>
                    {isWorkflowProtocol(draft.protocol) ? (
                        <WorkflowChannelPane key={draft.protocol} token={token} channel={{ ...draft, protocol: draft.protocol }} workflows={draft.workflows || []}
                            onBusyChange={setWorkflowBusy} onChannelChange={patch} onWorkflowsChange={(workflows) => patch({ workflows })}
                            onBridgeDeleted={() => { patch({ bridgeId: "" }); reload(); }}
                            onBeforeTest={async () => {
                                if (!draft.id || JSON.stringify(draft) !== JSON.stringify(channels.find((item) => item.id === draft.id))) throw new Error("请先保存渠道，再打开测试");
                                return draft.id;
                            }} />
                    ) : <>
                        <Form.Item label="接口地址"><Input aria-label="接口地址" value={draft.baseUrl} onChange={(event) => patch({ baseUrl: event.target.value })} /></Form.Item>
                        <Form.Item label="API Key" extra={keyUrl && <a href={keyUrl} target="_blank" rel="noreferrer">获取 API Key</a>}>
                            <Input.Password aria-label="API Key" autoComplete="new-password" value={draft.apiKey} placeholder={draft.id ? "留空沿用，修改地址或协议后需重新填写" : "请输入 API Key"} onChange={(event) => patch({ apiKey: event.target.value })} />
                        </Form.Item>
                        <Form.Item label="渠道模型">
                            <Button onClick={() => setSelecting(true)}>拉取或选择模型</Button>
                            <span className="ml-2 text-xs">已选 {draft.models?.length || 0} 个，可手动添加、分类和配置参数转译</span>
                        </Form.Item>
                    </>}
                    <div className="mt-3 grid grid-cols-3 gap-3">
                        <Form.Item label="权重"><InputNumber min={1} precision={0} value={draft.weight} onChange={(weight) => patch({ weight: weight ?? 1 })} /></Form.Item>
                        <Form.Item label="请求超时（秒）"><InputNumber min={1} precision={0} value={draft.timeout} onChange={(timeout) => patch({ timeout: timeout ?? 600 })} /></Form.Item>
                        <Form.Item label="启用"><Switch checked={draft.enabled} onChange={(enabled) => patch({ enabled })} /></Form.Item>
                    </div>
                    <Form.Item label="备注"><Input aria-label="备注" value={draft.remark} onChange={(event) => patch({ remark: event.target.value })} /></Form.Item>
                </Form>
                {selecting && <ChannelModelSelectorModal channel={draft} models={draft.models || []} disabledModels={draft.disabledModels || []}
                    parameterTranslation={draft.parameterTranslation}
                    onCancel={() => setSelecting(false)}
                    onFetchModels={async () => {
                        if (!(draft.baseUrl || "").trim()) throw new Error("请先填写接口地址");
                        if (!draft.id && !(draft.apiKey || "").trim()) throw new Error("请先填写 API Key");
                        return fetchAccountChannelModels(token, { ...draft, baseUrl: draft.baseUrl.trim(), apiKey: (draft.apiKey || "").trim() });
                    }}
                    onConfirm={(models, modelCapabilities, parameterTranslation, disabledModels) => {
                        patch({ models, modelCapabilities, parameterTranslation, disabledModels });
                        setSelecting(false);
                    }} />}
            </Modal>}
        </section>
    );
}

"use client";

import { App, Button, Form, Input, Modal, Select, Switch } from "antd";
import { useEffect, useState } from "react";

import { getDeliveryConfig, saveDeliveryConfig, type DeliveryConfig } from "@/services/api/delivery";
import { forgetLegacyUpyun, readLegacyUpyun } from "@/services/upyun-reference-storage";

export function AccountDelivery({ token }: { token: string }) {
    const { message } = App.useApp();
    const [config, setConfig] = useState<DeliveryConfig>();
    const [draft, setDraft] = useState<DeliveryConfig>();
    const [failed, setFailed] = useState(false);
    const [saving, setSaving] = useState(false);
    const [legacy, setLegacy] = useState(readLegacyUpyun);
    const [imported, setImported] = useState(false);

    useEffect(() => {
        let active = true;
        setFailed(false);
        setConfig(undefined);
        setDraft(undefined);
        getDeliveryConfig(token)
            .then((data) => { if (active) setConfig(data); })
            .catch(() => { if (active) setFailed(true); });
        return () => { active = false; };
    }, [token]);

    async function save() {
        if (!draft || saving) return;
        setSaving(true);
        try {
            const saved = await saveDeliveryConfig(token, draft);
            setConfig(saved);
            setDraft(undefined);
            if (imported && legacy && saved.upyun.hasPassword && draft.upyun.password === legacy.password && draft.upyun.operator === legacy.operator && draft.upyun.bucket === legacy.bucket) {
                forgetLegacyUpyun(legacy);
                setLegacy(undefined);
            }
            message.success("已保存到当前账号");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存配置失败");
        } finally {
            setSaving(false);
        }
    }

    function updateUpyun(patch: Partial<DeliveryConfig["upyun"]>) {
        if (draft) setDraft({ ...draft, upyun: { ...draft.upyun, ...patch } });
    }
    function updateEmail(patch: Partial<DeliveryConfig["email"]>) {
        if (draft) setDraft({ ...draft, email: { ...draft.email, ...patch } });
    }
    const upyun = draft?.upyun;
    const email = draft?.email;
    return (
        <section className="mb-5 flex items-center justify-between gap-3 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-surface-subtle)] p-3.5">
            <div>
                <div className="text-sm font-medium">又拍云与视频邮件通知</div>
                <div className="mt-1 text-xs text-[var(--muted-foreground)]">
                    {failed ? "读取失败，请重新打开配置" : config ? [config.upyun.enabled ? "又拍云已启用" : "又拍云已关闭", config.email.enabled ? "邮件通知已启用" : "邮件通知已关闭"].join("，") : "正在读取…"}
                </div>
            </div>
            <Button disabled={!config} onClick={() => { setImported(false); setDraft(config); }}>配置</Button>
            <Modal title="又拍云与视频邮件通知" open={!!draft} onCancel={() => { if (!saving) setDraft(undefined); }} onOk={save} confirmLoading={saving} okText="保存到当前账号" cancelText="取消" centered styles={{ body: { maxHeight: "65vh", overflowY: "auto", paddingRight: 8 } }}>
                {draft && upyun && email && <Form layout="vertical" disabled={saving} component={false}>
                    <div className="my-3 flex items-center justify-between font-medium">又拍云临时上传<Switch checked={upyun.enabled} onChange={(enabled) => updateUpyun({ enabled })} /></div>
                    <p className="mb-3 text-xs text-[var(--muted-foreground)]">服务器会将参考图和参考视频临时上传到又拍云，任务结束后清理。操作员需有上传和删除权限。</p>
                    {legacy && !imported && <Button className="mb-3" onClick={() => { updateUpyun({ ...legacy, enabled: true }); setImported(true); }}>导入本浏览器的又拍云配置</Button>}
                    {upyun.enabled && <div className="grid gap-x-3 sm:grid-cols-2">
                        <Form.Item label="操作员"><Input value={upyun.operator} onChange={(e) => updateUpyun({ operator: e.target.value })} /></Form.Item>
                        <Form.Item label="操作员密码"><Input.Password autoComplete="new-password" value={upyun.password} placeholder={upyun.hasPassword ? "留空沿用已保存的密码" : "操作员密码"} onChange={(e) => updateUpyun({ password: e.target.value })} /></Form.Item>
                        <Form.Item label="服务名"><Input value={upyun.bucket} onChange={(e) => updateUpyun({ bucket: e.target.value })} /></Form.Item>
                        <Form.Item label="公开 HTTPS 域名"><Input value={upyun.publicBaseUrl} placeholder="https://img.example.com" onChange={(e) => updateUpyun({ publicBaseUrl: e.target.value })} /></Form.Item>
                    </div>}
                    <div className="my-3 flex items-center justify-between font-medium">视频生成成功或失败时发送邮件<Switch checked={email.enabled} onChange={(enabled) => updateEmail({ enabled })} /></div>
                    {email.enabled && <>
                        <Form.Item label="收件邮箱"><Input type="email" value={email.recipient} onChange={(e) => updateEmail({ recipient: e.target.value })} /></Form.Item>
                        {(draft.serverSMTP || email.useServer) && <Form.Item label="使用服务器发件邮箱"><Switch checked={email.useServer} onChange={(useServer) => updateEmail({ useServer })} /></Form.Item>}
                        {!email.useServer && <div className="grid gap-x-3 sm:grid-cols-2">
                            <Form.Item label="SMTP 主机"><Input placeholder="smtp.example.com" value={email.host} onChange={(e) => updateEmail({ host: e.target.value })} /></Form.Item>
                            <Form.Item label="发件邮箱"><Input type="email" placeholder="默认使用 SMTP 用户名" value={email.from} onChange={(e) => updateEmail({ from: e.target.value })} /></Form.Item>
                            <Form.Item label="加密方式"><Select value={email.tlsMode} options={[{ value: "ssl", label: "SSL/TLS" }, { value: "starttls", label: "STARTTLS" }]} onChange={(tlsMode) => updateEmail({ tlsMode, port: tlsMode === "ssl" ? "465" : "587" })} /></Form.Item>
                            <Form.Item label="端口"><Input inputMode="numeric" value={email.port} onChange={(e) => updateEmail({ port: e.target.value })} /></Form.Item>
                            <Form.Item label="SMTP 用户名"><Input value={email.username} onChange={(e) => updateEmail({ username: e.target.value })} /></Form.Item>
                            <Form.Item label="SMTP 授权码"><Input.Password autoComplete="new-password" value={email.password} placeholder={email.hasPassword ? "留空沿用已保存的授权码" : "授权码或密码"} onChange={(e) => updateEmail({ password: e.target.value })} /></Form.Item>
                        </div>}
                    </>}
                </Form>}
            </Modal>
        </section>
    );
}

"use client";

import { App, Button, Input, Modal, Popconfirm } from "antd";
import { Copy, KeyRound } from "lucide-react";
import { useEffect, useState } from "react";

import { useCopyText } from "@/hooks/use-copy-text";
import { createCanvasKey, listCanvasKeys, revokeCanvasKey, type CanvasAPIKey, type IssuedCanvasKey } from "@/services/api/canvas-keys";

export function CanvasAPIKeys({ token }: { token: string }) {
    const { message } = App.useApp();
    const copy = useCopyText();
    const [keys, setKeys] = useState<CanvasAPIKey[]>([]);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    const [reload, setReload] = useState(0);
    const [busy, setBusy] = useState(false);
    const [open, setOpen] = useState(false);
    const [name, setName] = useState("");
    const [issued, setIssued] = useState<IssuedCanvasKey | null>(null);
    const endpoint = typeof window === "undefined" ? "" : window.location.origin + "/mcp";

    useEffect(() => {
        let active = true;
        setLoading(true);
        setFailed(false);
        listCanvasKeys(token)
            .then((items) => { if (active) setKeys(items); })
            .catch(() => { if (active) setFailed(true); })
            .finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [token, reload]);

    async function create() {
        if (busy || !name.trim() || issued) return;
        setBusy(true);
        try {
            const result = await createCanvasKey(token, name.trim());
            setKeys((items) => [result.key, ...items]);
            setIssued(result);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "密钥创建失败");
        } finally {
            setBusy(false);
        }
    }

    async function revoke(id: string) {
        setBusy(true);
        try {
            await revokeCanvasKey(token, id);
            setKeys((items) => items.filter((item) => item.id !== id));
            message.success("密钥已撤销");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "密钥撤销失败");
        } finally {
            setBusy(false);
        }
    }

    function close() {
        if (busy) return;
        setOpen(false);
        setIssued(null);
        setName("");
    }

    return (
        <section className="mb-5 space-y-2 border-b border-[var(--ant-color-border-secondary)] pb-4">
            <div className="flex flex-wrap items-center gap-2">
                <h3 className="mr-auto font-medium">个人 API 密钥</h3>
                <Button size="small" loading={loading} disabled={busy} onClick={() => setReload((n) => n + 1)}>刷新</Button>
                <Button size="small" icon={<KeyRound size={14} />} disabled={busy || loading || failed} onClick={() => setOpen(true)}>创建密钥</Button>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm">
                <span>MCP 地址</span>
                <code className="break-all">{endpoint}</code>
                <Button type="text" size="small" aria-label="复制 MCP 地址" icon={<Copy size={14} />} onClick={() => copy(endpoint, "MCP 地址已复制")} />
            </div>
            {failed ? <p role="alert">读取密钥失败，请刷新</p> : !loading && !keys.length && (
                <p className="text-sm text-[var(--muted-foreground)]">创建密钥后，Kettu 可在网页关闭时操作你的画布和提交生成任务。</p>
            )}
            {keys.map((item) => (
                <div key={item.id} className="flex flex-wrap items-center gap-3 py-1 text-sm">
                    <span className="min-w-24 flex-1 truncate" title={item.name}>{item.name}</span>
                    <time className="text-xs text-[var(--muted-foreground)]" dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
                    <Popconfirm title="确认撤销密钥？" description={item.name + " 将立即失效"} okText="撤销" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => revoke(item.id)}>
                        <Button size="small" danger disabled={busy || loading}>撤销</Button>
                    </Popconfirm>
                </div>
            ))}
            <Modal open={open} title={issued ? "密钥已创建" : "创建个人 API 密钥"} centered destroyOnHidden
                closable={!busy && !issued} maskClosable={false} keyboard={!busy && !issued} onCancel={close}
                onOk={() => issued ? close() : void create()} confirmLoading={busy}
                okText={issued ? "已保存，关闭" : "创建"} okButtonProps={{ disabled: !issued && !name.trim() }}
                cancelText="取消" cancelButtonProps={{ disabled: busy, hidden: Boolean(issued) }}>
                {issued ? <div className="space-y-3 py-2">
                    <p>密钥仅显示一次。请将它保存到 Kettu 的 MCP 配置中。</p>
                    <Input.Password aria-label="个人 API 密钥" readOnly autoComplete="off" value={issued.token} />
                    <div className="flex flex-wrap gap-2">
                        <Button onClick={() => copy(issued.token, "密钥已复制")}>复制密钥</Button>
                        <Button onClick={() => copy("Bearer " + issued.token, "Authorization 值已复制")}>复制 Authorization 值</Button>
                    </div>
                    <p className="text-sm">传输方式选 Streamable HTTP，请求头名称填 Authorization。</p>
                    <Button type="link" className="!px-0" onClick={() => copy(endpoint, "MCP 地址已复制")}>复制 MCP 地址</Button>
                </div> : <div className="space-y-2 py-2">
                    <label htmlFor="canvas-key-name">密钥名称</label>
                    <Input id="canvas-key-name" autoFocus maxLength={80} value={name} placeholder="例如，家里的 Kettu" disabled={busy}
                        onChange={(event) => setName(event.target.value)} onPressEnter={() => void create()} />
                    <p className="text-sm">持有密钥的客户端可读写你的画布、读取素材并使用你的渠道提交生成任务。</p>
                </div>}
            </Modal>
        </section>
    );
}

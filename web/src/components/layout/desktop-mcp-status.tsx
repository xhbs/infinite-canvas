import { useEffect, useState } from "react";
import { Alert, Button, Input, Modal } from "antd";
import { PlugZap } from "lucide-react";
import { useCopyText } from "@/hooks/use-copy-text";
import type { DesktopMcpInfo } from "../../../desktop/shared/desktop-api";

export function DesktopMcpStatus() {
    const [open, setOpen] = useState(false);
    const [info, setInfo] = useState<DesktopMcpInfo | null>(null);
    const copyText = useCopyText();
    useEffect(() => {
        let disposed = false;
        void window.infiniteCanvas.mcp.info().then(value => { if (!disposed) setInfo(value); }).catch(() => {
            if (!disposed) setInfo({ url: null, error: "无法读取 MCP 服务状态，请重启桌面画布。" });
        });
        return () => { disposed = true; };
    }, []);
    const configuration = info?.url ? JSON.stringify({ mcpServers: { "infinite-canvas-desktop": { url: info.url } } }, null, 2) : "";
    return (
        <>
            <Button type="text" danger={Boolean(info?.error)} aria-label="MCP 连接" title={info?.error || "MCP 连接"} icon={<PlugZap className="size-4" />} onClick={() => setOpen(true)} />
            <Modal title="连接桌面画布 MCP" open={open} onCancel={() => setOpen(false)} footer={null}>
                <div className="flex flex-col gap-4 py-2">
                    {info?.error ? <Alert type="error" showIcon title={info.error} /> : <>
                        <p>桌面软件运行时可连接。传输方式选择 Streamable HTTP。</p>
                        <div className="flex gap-2">
                            <Input aria-label="MCP 地址" readOnly value={info?.url || "正在读取…"} />
                            <Button disabled={!info?.url} onClick={() => copyText(info!.url!, "MCP 地址已复制")}>复制地址</Button>
                        </div>
                        <Input.TextArea aria-label="MCP 配置" readOnly value={configuration} autoSize={{ minRows: 7, maxRows: 10 }} className="font-mono" />
                        <Button disabled={!configuration} onClick={() => copyText(configuration, "MCP 配置已复制")}>复制 JSON 配置</Button>
                        <p>连接后可列出并打开画布、读写节点和素材。生成工具通过 submit 参数决定是否发起生成。</p>
                    </>}
                </div>
            </Modal>
        </>
    );
}

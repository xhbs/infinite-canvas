"use client";

import { useState } from "react";
import { App, Button } from "antd";
import { HardDriveUpload } from "lucide-react";
import { useUserStore } from "@/stores/use-user-store";

export function LocalStorageSyncButton() {
    const { message, modal } = App.useApp();
    const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
    const start = () => {
        if (!useUserStore.getState().token) {
            message.info("请先登录；同步后平板需登录同一账号");
            return;
        }
        modal.confirm({
            title: "同步本机素材",
            content: "补传当前账号画布和「我的素材」引用的浏览器文件，保存到运行无限画布的电脑。请在原来能显示素材的浏览器和访问地址操作；原文件会保留。画布节点已统一保存到数据库。",
            okText: "开始同步",
            cancelText: "取消",
            onOk: async () => {
                setProgress({ done: 0, total: 0 });
                try {
                    const { syncBrowserMedia } = await import("@/services/local-media-sync");
                    const result = await syncBrowserMedia(setProgress);
                    if (result.failures.length) {
                        modal.warning({
                            title: `已同步 ${result.synced} 份素材，${result.failures.length} 项未完成`,
                            content: <div className="max-h-64 overflow-auto whitespace-pre-wrap text-sm">{result.failures.join("\n")}<p className="mt-3">失败项的原文件和引用已保留，可以重新同步。</p></div>,
                        });
                    } else {
                        message.success("素材和画布已同步，平板登录同一账号后刷新即可查看");
                    }
                } catch (error) {
                    message.error(error instanceof Error ? error.message : "同步失败，原始素材已保留");
                } finally {
                    setProgress(null);
                }
            },
        });
    };
    return <Button icon={<HardDriveUpload className="size-4" />} loading={progress !== null} onClick={start}>{progress ? `同步中 ${progress.done}/${progress.total}` : "同步本机素材"}</Button>;
}

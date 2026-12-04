import { Button } from "antd";
import { Keyboard, Settings2 } from "lucide-react";

import { useConfigStore } from "@/stores/use-config-store";
import { DesktopMcpStatus } from "./desktop-mcp-status";

export function DesktopUserStatusActions({ onOpenShortcuts }: { onOpenShortcuts?: () => void }) {
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);

    return (
        <div className="inline-flex items-center gap-1">
            <DesktopMcpStatus />
            <Button type="text" aria-label="模型配置" title="模型配置" icon={<Settings2 className="size-4" />} onClick={() => openConfigDialog(false)} />
            {onOpenShortcuts ? <Button type="text" aria-label="快捷键" title="快捷键" icon={<Keyboard className="size-4" />} onClick={onOpenShortcuts} /> : null}
        </div>
    );
}

import type { ReactNode } from "react";
import { Compass, Focus, HelpCircle, X } from "lucide-react";
import { useState } from "react";
import { Button, Modal, Tooltip } from "antd";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

type CanvasZoomControlsProps = {
    scale: number;
    onScaleChange: (scale: number) => void;
    onReset: () => void;
    isMiniMapOpen: boolean;
    onToggleMiniMap: () => void;
    compactMobile?: boolean;
};

export function CanvasZoomControls({ scale, onScaleChange, onReset, isMiniMapOpen, onToggleMiniMap, compactMobile = false }: CanvasZoomControlsProps) {
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const dockStyle = { background: "var(--glass-surface)", borderColor: "var(--glass-border)", color: theme.toolbar.item, boxShadow: "var(--glass-shadow), inset 0 1px 0 var(--glass-highlight)" };
    const activeStyle = { background: "var(--brand-accent-soft)", color: "var(--brand-accent)" };
    const percent = `${Math.round(scale * 100)}%`;

    return (
        <div className="canvas-zoom-controls absolute bottom-5 left-5 z-50" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
            {compactMobile && !expanded ? (
                <button
                    type="button"
                    aria-label="展开缩放与视图控制"
                    className="canvas-glass-surface flex h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-medium tabular-nums"
                    style={dockStyle}
                    onClick={() => setExpanded(true)}
                >
                    <Focus className="size-3.5 opacity-75" />
                    <span>{percent}</span>
                </button>
            ) : (
            <div className={`canvas-glass-surface flex ${compactMobile ? "h-11" : "h-14"} items-center gap-1 rounded-xl border px-2`} style={dockStyle}>
                <Tooltip title={isMiniMapOpen ? "关闭小地图" : "打开小地图"}>
                    <Button
                        type="text"
                        className="!h-8 !w-8 !min-w-8 !rounded-lg !p-0 !transition-transform !duration-200 hover:!-translate-y-0.5 hover:!scale-110 active:!scale-95"
                        style={isMiniMapOpen ? activeStyle : { color: theme.toolbar.item }}
                        icon={<Compass className="size-4" />}
                        onClick={onToggleMiniMap}
                        aria-label={isMiniMapOpen ? "关闭小地图" : "打开小地图"}
                    />
                </Tooltip>
                <Tooltip title="重置视图">
                    <Button type="text" className="!h-8 !w-8 !min-w-8 !rounded-lg !p-0 !transition-transform !duration-200 hover:!-translate-y-0.5 hover:!scale-110 active:!scale-95" style={{ color: theme.toolbar.item }} icon={<Focus className="size-4" />} onClick={onReset} aria-label="重置视图" />
                </Tooltip>
                <Tooltip title="放大/缩小画布">
                    <input
                        type="range"
                        min="5"
                        max="500"
                        step="1"
                        value={Math.round(scale * 100)}
                        className={compactMobile ? "w-20" : "w-24"}
                        style={{ accentColor: "var(--brand-accent)" }}
                        onChange={(event) => onScaleChange(Number(event.target.value) / 100)}
                        aria-label="放大/缩小画布"
                    />
                </Tooltip>
                <span className="w-10 text-right text-xs tabular-nums" style={{ color: theme.node.muted }}>
                    {percent}
                </span>
                <Tooltip title="快捷键">
                    <Button type="text" className="!h-8 !w-8 !min-w-8 !rounded-lg !p-0 !transition-transform !duration-200 hover:!-translate-y-0.5 hover:!scale-110 active:!scale-95" style={shortcutsOpen ? activeStyle : { color: theme.toolbar.item }} icon={<HelpCircle className="size-4" />} onClick={() => setShortcutsOpen(true)} aria-label="快捷键" />
                </Tooltip>
                {compactMobile ? (
                    <Button type="text" className="!h-8 !w-8 !min-w-8 !rounded-lg !p-0" style={{ color: theme.toolbar.item }} icon={<X className="size-4" />} onClick={() => setExpanded(false)} aria-label="收起缩放控制" />
                ) : null}
            </div>
            )}
            <Modal className="canvas-glass-modal" title="快捷键" open={shortcutsOpen} onCancel={() => setShortcutsOpen(false)} footer={null} centered>
                <div className="space-y-3 border-t pt-4 text-sm" style={{ borderColor: theme.node.stroke }}>
                    <Shortcut label="单指拖动空白处" value="移动画布" />
                    <Shortcut label="双指捏合 / 拖动" value="缩放 / 移动画布" />
                    <Shortcut label="Space + 拖动" value="临时反转选择/移动工具" />
                    <Shortcut label="滚轮" value="缩放画布" />
                    <Shortcut label="拖动" value="使用当前工具操作画布" />
                    <Shortcut label="Shift / Ctrl / Cmd + 点击" value="追加选择节点" />
                    <Shortcut label="Ctrl / Cmd + G" value="创建组" />
                    <Shortcut label="Ctrl / Cmd + C / V" value="复制 / 粘贴节点" />
                    <Shortcut label="Delete / Backspace" value="删除选中" />
                </div>
            </Modal>
        </div>
    );
}

function Shortcut({ label, value }: { label: ReactNode; value: string }) {
    return (
        <div className="flex items-center justify-between gap-4">
            <span className="text-base font-medium">{label}</span>
            <span className="opacity-60">{value}</span>
        </div>
    );
}

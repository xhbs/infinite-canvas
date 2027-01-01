"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { App, Button, Modal, Popconfirm, Segmented, Tooltip } from "antd";
import { Download, Ellipsis, Eye, FolderPlus, Image as ImageIcon, Info, MessageSquare, Minus, Music2, Pencil, Plus, RefreshCw, Scissors, Settings2, TextWrap, Trash2, Upload, Video } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import dynamic from "next/dynamic";

import { canvasThemes } from "@/lib/canvas-theme";
import { formatBytes, getDataUrlByteSize } from "@/lib/image-utils";
import { useCopyText } from "@/hooks/use-copy-text";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, canvasVideoTaskStageLabel, type CanvasNodeData, type ViewportTransform } from "../types";
import { isCanvasImageNodeType, isPanoramaNodeType } from "../utils/canvas-panorama";
import { isCanvasImageReferenceNode } from "../utils/canvas-resource-references";
import { ImageToolSettingsModal, type ImageToolbarSettingsTool } from "./canvas-image-toolbar-settings-modal";
import { IMAGE_QUICK_TOOLS_STORAGE_KEY, PANORAMA_QUICK_TOOLS_STORAGE_KEY, buildImageToolbarTools, defaultImageQuickToolIds, defaultPanoramaQuickToolIds, readImageQuickToolsConfig, type ImageQuickToolId } from "./canvas-image-toolbar-tools";

const CanvasNodeLogs = dynamic(() => import("./canvas-node-logs").then((module) => module.CanvasNodeLogs), { ssr: false });

type CanvasNodeHoverToolbarProps = {
    node: CanvasNodeData | null;
    viewport: ViewportTransform;
    viewportSize: { width: number; height: number };
    onKeep: (nodeId: string) => void;
    onLeave: () => void;
    onInfo: (node: CanvasNodeData) => void;
    onRename: (nodeId: string) => void;
    onDecreaseFont: (node: CanvasNodeData) => void;
    onIncreaseFont: (node: CanvasNodeData) => void;
    onToggleDialog: (node: CanvasNodeData) => void;
    onGenerateImage: (node: CanvasNodeData) => void;
    onUpload: (node: CanvasNodeData) => void;
    onExtractAudio: (node: CanvasNodeData) => void;
    onTrimAudio: (node: CanvasNodeData) => void;
    onDownload: (node: CanvasNodeData) => void;
    onSaveAsset: (node: CanvasNodeData) => void;
    onUploadMediaToCloud: (node: CanvasNodeData) => void;
    onUploadImageToCloud: (node: CanvasNodeData) => void;
    onMaskEdit: (node: CanvasNodeData) => void;
    onCrop: (node: CanvasNodeData) => void;
    onSplit: (node: CanvasNodeData) => void;
    onUpscale: (node: CanvasNodeData) => void;
    onSuperResolve: (node: CanvasNodeData) => void;
    onAngle: (node: CanvasNodeData) => void;
    onViewImage: (node: CanvasNodeData) => void;
    onAnnotate: (node: CanvasNodeData) => void;
    onReversePrompt: (node: CanvasNodeData) => void;
    onRetry: (node: CanvasNodeData) => void;
    onToggleFreeResize: (node: CanvasNodeData) => void;
    onDelete: (node: CanvasNodeData) => void;
    compactMobile?: boolean;
};

type ToolbarTool = {
    id: string;
    title: string;
    label: string;
    icon: ReactNode;
    onClick: () => void;
    active?: boolean;
    danger?: boolean;
};

export function CanvasNodeHoverToolbar({
    node,
    viewport,
    viewportSize,
    onKeep,
    onLeave,
    onInfo,
    onRename,
    onDecreaseFont,
    onIncreaseFont,
    onToggleDialog,
    onGenerateImage,
    onUpload,
    onExtractAudio,
    onTrimAudio,
    onDownload,
    onSaveAsset,
    onUploadMediaToCloud,
    onUploadImageToCloud,
    onMaskEdit,
    onCrop,
    onSplit,
    onUpscale,
    onSuperResolve,
    onAngle,
    onViewImage,
    onAnnotate,
    onReversePrompt,
    onRetry,
    onToggleFreeResize,
    onDelete,
    compactMobile = false,
}: CanvasNodeHoverToolbarProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const toolbarRef = useRef<HTMLDivElement>(null);
    const toolbarPressedRef = useRef(false);
    const [toolbarSize, setToolbarSize] = useState({ width: 0, height: 0 });
    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [quickToolsConfigs, setQuickToolsConfigs] = useState(() => ({
        [IMAGE_QUICK_TOOLS_STORAGE_KEY]: { ids: defaultImageQuickToolIds, showLabels: true },
        [PANORAMA_QUICK_TOOLS_STORAGE_KEY]: { ids: defaultPanoramaQuickToolIds, showLabels: true },
    }));
    const [draftImageToolIds, setDraftImageToolIds] = useState<ImageQuickToolId[]>(defaultImageQuickToolIds);
    const [draftShowImageToolLabels, setDraftShowImageToolLabels] = useState(true);
    const [imageToolSettingsOpen, setImageToolSettingsOpen] = useState(false);
    const [textPreviewOpen, setTextPreviewOpen] = useState(false);
    const [textPreviewWrap, setTextPreviewWrap] = useState(true);
    const { message } = App.useApp();
    const copyText = useCopyText();
    const isPanorama = isPanoramaNodeType(node?.type);
    const quickToolsStorageKey = isPanorama ? PANORAMA_QUICK_TOOLS_STORAGE_KEY : IMAGE_QUICK_TOOLS_STORAGE_KEY;
    const { ids: quickImageToolIds, showLabels: showImageToolLabels } = quickToolsConfigs[quickToolsStorageKey];

    useEffect(() => {
        const readQuickToolsConfig = (storageKey: string, defaultIds: ImageQuickToolId[]) => {
            try {
                const stored = window.localStorage.getItem(storageKey);
                if (stored === null) return { ids: defaultIds, showLabels: true };
                const config = readImageQuickToolsConfig(JSON.parse(stored) as unknown);
                const annotationMigrationKey = `${IMAGE_QUICK_TOOLS_STORAGE_KEY}:annotation-v1`;
                if (storageKey === IMAGE_QUICK_TOOLS_STORAGE_KEY && window.localStorage.getItem(annotationMigrationKey) !== "done") {
                    if (!config.ids.includes("annotate")) config.ids.push("annotate");
                    window.localStorage.setItem(storageKey, JSON.stringify(config));
                    window.localStorage.setItem(annotationMigrationKey, "done");
                }
                return storageKey === PANORAMA_QUICK_TOOLS_STORAGE_KEY ? { ...config, ids: config.ids.filter((id) => id !== "replace") } : config;
            } catch {
                try {
                    window.localStorage.removeItem(storageKey);
                } catch {
                    // Ignore unavailable storage and use defaults.
                }
                return { ids: defaultIds, showLabels: true };
            }
        };

        setQuickToolsConfigs({
            [IMAGE_QUICK_TOOLS_STORAGE_KEY]: readQuickToolsConfig(IMAGE_QUICK_TOOLS_STORAGE_KEY, defaultImageQuickToolIds),
            [PANORAMA_QUICK_TOOLS_STORAGE_KEY]: readQuickToolsConfig(PANORAMA_QUICK_TOOLS_STORAGE_KEY, defaultPanoramaQuickToolIds),
        });
    }, []);

    useEffect(() => {
        toolbarPressedRef.current = false;
        setDeleteConfirmOpen(false);
        setImageToolSettingsOpen(false);
        setTextPreviewOpen(false);
    }, [node?.id]);

    useLayoutEffect(() => {
        const toolbar = toolbarRef.current;
        if (!toolbar) return;
        const measure = () => {
            const width = toolbar.offsetWidth;
            const height = toolbar.offsetHeight;
            setToolbarSize((current) => current.width === width && current.height === height ? current : { width, height });
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(toolbar);
        return () => observer.disconnect();
    }, [node?.id]);

    if (!node) return null;

    const anchorX = viewport.x + (node.position.x + node.width / 2) * viewport.k;
    const left = compactMobile
        ? viewportSize.width / 2
        : Math.max(16 + toolbarSize.width / 2, Math.min(anchorX, viewportSize.width - 16 - toolbarSize.width / 2));
    // 为 64px 顶栏及底部工具栏留出空间，缩放和平移时保持操作可见；手机端固定在顶栏下方单行展示，避免挡住节点本体。
    const top = compactMobile
        ? 68 + Math.max(toolbarSize.height, 40)
        : Math.max(72 + toolbarSize.height, Math.min(viewport.y + node.position.y * viewport.k - 14, viewportSize.height - 96));
    const isImage = isCanvasImageNodeType(node.type);
    const isVideo = node.type === CanvasNodeType.Video;
    const isAudio = node.type === CanvasNodeType.Audio;
    const hasImage = isImage && Boolean(node.metadata?.content);
    const hasDraftImage = node.type === CanvasNodeType.Draft && isCanvasImageReferenceNode(node);
    const hasImageResource = hasImage || hasDraftImage;
    const hasVideo = isVideo && Boolean(node.metadata?.content);
    const hasAudio = isAudio && Boolean(node.metadata?.content);
    const isText = node.type === CanvasNodeType.Text;
    const isConfig = node.type === CanvasNodeType.Config;
    const canOpenDialog = isText || hasImage || isVideo;
    const canRetry = node.metadata?.status === "error";
    const quickImageToolIdSet = new Set(quickImageToolIds);
    const copyImagePrompt = (target: CanvasNodeData) => {
        const prompt = (isPanoramaNodeType(target.type) ? target.metadata?.panoramaSourcePrompt : target.metadata?.prompt)?.trim();
        if (!prompt) {
            message.warning("暂无可复制的提示词");
            return;
        }
        copyText(prompt, "提示词已复制");
    };
    const imageTools = buildImageToolbarTools(node, { onUpload, onToggleFreeResize, onMaskEdit, onAnnotate, onCrop, onSplit, onUpscale, onSuperResolve, onAngle, onViewImage, onCopyPrompt: copyImagePrompt, onReversePrompt }).filter((tool) => !isPanorama || tool.id !== "replace" && tool.id !== "annotate");

    function openImageToolSettings() {
        onKeep(node!.id);
        setDraftImageToolIds(quickImageToolIds);
        setDraftShowImageToolLabels(showImageToolLabels);
        setImageToolSettingsOpen(true);
    }

    const acceptToolbarClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
        const isKeyboardClick = event.detail === 0;
        if (!isKeyboardClick && !toolbarPressedRef.current) {
            event.preventDefault();
            event.stopPropagation();
            return false;
        }
        toolbarPressedRef.current = false;
        return true;
    };

    const baseToolbarTools: ToolbarTool[] = [
        { id: "info", title: "查看节点信息", label: "信息", icon: <Info className="size-4" />, onClick: () => onInfo(node) },
        { id: "delete", title: "移除节点", label: "删除", icon: <Trash2 className="size-4" />, onClick: () => setDeleteConfirmOpen(true), danger: true },
    ];
    const nodeToolbarTools: ToolbarTool[] = [
        ...(canRetry ? [{ id: "retry", title: "重新生成", label: "重试", icon: <RefreshCw className="size-4" />, onClick: () => onRetry(node) }] : []),
        ...(hasImageResource || hasVideo || isText ? [{ id: "saveAsset", title: "加入我的素材", label: "存素材", icon: <FolderPlus className="size-4" />, onClick: () => onSaveAsset(node) }] : []),
        ...((hasVideo || hasAudio) && !node.metadata?.storageKey?.startsWith("server:") ? [{ id: "uploadMediaToCloud", title: "上传至云存储", label: "上传至云存储", icon: <Upload className="size-4" />, onClick: () => onUploadMediaToCloud(node) }] : []),
        ...(hasImageResource && !node.metadata?.storageKey?.startsWith("server:") ? [{ id: "uploadImageToCloud", title: "上传至云存储", label: "上传至云存储", icon: <Upload className="size-4" />, onClick: () => onUploadImageToCloud(node) }] : []),
        ...(hasVideo ? [{
            id: "extractAudio",
            title: "分离音频",
            label: "分离音频",
            icon: <Music2 className="size-4" />,
            onClick: () => onExtractAudio(node),
        }] : []),
        ...(hasAudio ? [{
            id: "trimAudio",
            title: "截取音频",
            label: "截取",
            icon: <Scissors className="size-4" />,
            onClick: () => onTrimAudio(node),
        }] : []),
        ...(hasImageResource || hasVideo || hasAudio ? [{ id: "download", title: hasAudio ? "下载音频" : hasVideo ? "下载视频" : "下载图片", label: "下载", icon: <Download className="size-4" />, onClick: () => onDownload(node) }] : []),
        ...(canOpenDialog ? [{ id: "edit", title: "编辑", label: "编辑", icon: <MessageSquare className="size-4" />, onClick: () => onToggleDialog(node) }] : []),
        ...(isText ? [{ id: "previewText", title: "预览文本", label: "预览", icon: <Eye className="size-4" />, onClick: () => setTextPreviewOpen(true) }] : []),
        ...(isText ? [{ id: "generateImage", title: "用文本生图", label: "生图", icon: <ImageIcon className="size-4" />, onClick: () => onGenerateImage(node) }] : []),
        ...(isConfig ? [{ id: "config", title: "生成配置", label: "生成配置", icon: <Settings2 className="size-4" />, onClick: () => onToggleDialog(node) }] : []),
        ...(isText ? [{ id: "decreaseFont", title: "减小字号", label: "缩小", icon: <Minus className="size-4" />, onClick: () => onDecreaseFont(node) }] : []),
        ...(isText ? [{ id: "increaseFont", title: "增大字号", label: "放大", icon: <Plus className="size-4" />, onClick: () => onIncreaseFont(node) }] : []),
        ...(isImage && !isPanorama && !hasImage ? [{ id: "uploadImage", title: "上传图片", label: "上传图片", icon: <Upload className="size-4" />, onClick: () => onUpload(node) }] : []),
        ...(isVideo ? [{ id: "uploadVideo", title: hasVideo ? "替换视频" : "上传视频", label: hasVideo ? "替换视频" : "上传视频", icon: <Video className="size-4" />, onClick: () => onUpload(node) }] : []),
        ...(isAudio ? [{ id: "uploadAudio", title: hasAudio ? "替换音频" : "上传音频", label: hasAudio ? "替换音频" : "上传音频", icon: <Music2 className="size-4" />, onClick: () => onUpload(node) }] : []),
        ...(hasImage ? imageTools.map((tool) => ({ id: tool.id, title: tool.title, label: tool.label, icon: tool.icon, active: tool.active, onClick: tool.onClick })) : []),
    ];
    const toolbarTools = hasImage ? [...baseToolbarTools, ...nodeToolbarTools].filter((tool) => tool.id === "uploadImageToCloud" || tool.id === "annotate" || quickImageToolIdSet.has(tool.id as ImageQuickToolId)) : [...baseToolbarTools, ...nodeToolbarTools];
    const selectableImageToolbarTools = [...baseToolbarTools, ...nodeToolbarTools].filter((tool) => tool.id !== "retry" && tool.id !== "uploadImageToCloud" && tool.id !== "annotate") as ImageToolbarSettingsTool[];

    const closeImageToolSettings = () => {
        setImageToolSettingsOpen(false);
        onLeave();
    };

    const setDraftImageToolVisible = (id: ImageQuickToolId, visible: boolean) => {
        setDraftImageToolIds((current) => {
            const selected = new Set(current);
            if (visible) selected.add(id);
            else selected.delete(id);
            return selectableImageToolbarTools.filter((tool) => selected.has(tool.id)).map((tool) => tool.id);
        });
    };

    const saveImageToolSettings = () => {
        const config = {
            ids: isPanorama ? draftImageToolIds.filter((id) => id !== "replace") : draftImageToolIds,
            showLabels: draftShowImageToolLabels,
        };
        try {
            window.localStorage.setItem(quickToolsStorageKey, JSON.stringify(config));
        } catch {
            message.error("快捷工具配置保存失败");
            return;
        }
        setQuickToolsConfigs((current) => ({ ...current, [quickToolsStorageKey]: config }));
        closeImageToolSettings();
    };

    return (
        <>
            <div
                ref={toolbarRef}
                className={
                    compactMobile
                        ? "canvas-glass-surface-strong canvas-node-surface canvas-node-toolbar fx-popover-in thin-scrollbar absolute z-[70] flex w-max flex-nowrap -translate-x-1/2 -translate-y-full items-center gap-x-1 overflow-x-auto rounded-xl border px-1.5 py-0 text-xs"
                        : "canvas-glass-surface-strong canvas-node-surface canvas-node-toolbar fx-popover-in thin-scrollbar absolute z-[70] flex w-max flex-wrap -translate-x-1/2 -translate-y-full items-center justify-center gap-x-1.5 overflow-auto rounded-xl border px-2 py-0.5 text-[13px]"
                }
                style={{ left, top, maxWidth: compactMobile ? "calc(100% - 16px)" : "min(800px, calc(100% - 32px))", maxHeight: compactMobile ? undefined : "calc(100% - 168px)", color: theme.node.text }}
                onMouseEnter={() => onKeep(node.id)}
                onMouseLeave={() => {
                    if (!imageToolSettingsOpen && !deleteConfirmOpen) onLeave();
                }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => {
                    event.stopPropagation();
                    toolbarPressedRef.current = true;
                }}
            >
                <span className="canvas-node-rim" aria-hidden="true" />
                <ToolbarAction id="rename" title="重命名节点" label="重命名" icon={<Pencil className={compactMobile ? "size-3.5" : "size-4"} />} onClick={() => onRename(node.id)} canAcceptClick={acceptToolbarClick} showLabel={showImageToolLabels} compact={compactMobile} />
                {toolbarTools.map((tool) => tool.id === "delete" ? (
                    <Popconfirm
                        key={tool.id}
                        open={deleteConfirmOpen}
                        onOpenChange={(open) => {
                            if (!open) setDeleteConfirmOpen(false);
                        }}
                        title="确认删除该节点？"
                        okText="删除"
                        cancelText="取消"
                        okButtonProps={{ danger: true }}
                        zIndex={120}
                        onConfirm={() => {
                            setDeleteConfirmOpen(false);
                            onDelete(node);
                        }}
                    >
                        <span className="inline-flex shrink-0">
                            <ToolbarAction {...tool} canAcceptClick={acceptToolbarClick} showLabel={showImageToolLabels} compact={compactMobile} />
                        </span>
                    </Popconfirm>
                ) : (
                    <ToolbarAction key={tool.id} {...tool} canAcceptClick={acceptToolbarClick} showLabel={showImageToolLabels} compact={compactMobile} />
                ))}
                {hasImage ? <ToolbarAction id="more" title="配置快捷工具" label="更多" icon={<Ellipsis className="size-4" />} active={imageToolSettingsOpen} onClick={openImageToolSettings} canAcceptClick={acceptToolbarClick} showLabel={showImageToolLabels} compact={compactMobile} /> : null}
            </div>
            {hasImage ? (
                <ImageToolSettingsModal
                    open={imageToolSettingsOpen}
                    tools={selectableImageToolbarTools}
                    selectedIds={draftImageToolIds}
                    showLabels={draftShowImageToolLabels}
                    onToggle={setDraftImageToolVisible}
                    onShowLabelsChange={setDraftShowImageToolLabels}
                    onCancel={closeImageToolSettings}
                    onSave={saveImageToolSettings}
                />
            ) : null}
            {isText ? (
                <Modal
                    className="canvas-glass-modal"
                    title={(
                        <div className="flex items-center justify-between gap-4 pr-10">
                            <span>文本预览</span>
                            <Tooltip title={textPreviewWrap ? "关闭自动换行" : "开启自动换行"}>
                                <Button
                                    type={textPreviewWrap ? "primary" : "text"}
                                    size="small"
                                    icon={<TextWrap className="size-4" />}
                                    aria-label={textPreviewWrap ? "关闭自动换行" : "开启自动换行"}
                                    aria-pressed={textPreviewWrap}
                                    onClick={() => setTextPreviewWrap((current) => !current)}
                                />
                            </Tooltip>
                        </div>
                    )}
                    open={textPreviewOpen}
                    centered
                    width={960}
                    footer={null}
                    onCancel={() => setTextPreviewOpen(false)}
                    destroyOnHidden
                >
                    <div
                        className={`thin-scrollbar min-h-[40vh] max-h-[72vh] overflow-auto rounded-2xl border p-6 sm:p-8 ${textPreviewWrap ? "whitespace-normal break-words [overflow-wrap:anywhere] [&_pre]:whitespace-pre-wrap [&_pre_code]:whitespace-pre-wrap [&_table]:w-full [&_table]:table-fixed [&_th]:break-words [&_td]:break-words" : "whitespace-nowrap [&_pre]:whitespace-pre [&_table]:w-max [&_th]:whitespace-nowrap [&_td]:whitespace-nowrap"} [&_p]:my-3 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_h1]:mb-3 [&_h1]:mt-5 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:leading-tight [&_h1:first-child]:mt-0 [&_h2]:mb-2 [&_h2]:mt-5 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:leading-tight [&_h2:first-child]:mt-0 [&_h3]:my-4 [&_h3]:text-lg [&_h3]:font-semibold [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-1.5 [&_blockquote]:my-4 [&_blockquote]:border-l-2 [&_blockquote]:border-[color:var(--markdown-border)] [&_blockquote]:pl-4 [&_blockquote]:opacity-80 [&_hr]:my-5 [&_hr]:border-0 [&_hr]:border-t [&_hr]:border-[color:var(--markdown-border)] [&_code]:rounded [&_code]:bg-[var(--markdown-surface)] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.9em] [&_pre]:my-3 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-[var(--markdown-surface)] [&_pre]:p-4 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:my-3 [&_table]:max-w-full [&_table]:border-collapse [&_th]:border-b [&_th]:border-[color:var(--markdown-border)] [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_td]:border-b [&_td]:border-[color:var(--markdown-border)] [&_td]:px-3 [&_td]:py-2 [&_a]:underline [&_a]:underline-offset-2 [&_img]:my-3 [&_img]:max-w-full [&_img]:rounded-lg`}
                        style={{ background: theme.node.fill, borderColor: theme.toolbar.border, color: theme.node.text, "--markdown-surface": theme.toolbar.itemHover, "--markdown-border": theme.node.stroke } as React.CSSProperties}
                    >
                        {node.metadata?.content || node.metadata?.prompt ? <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{node.metadata.content || node.metadata.prompt || ""}</ReactMarkdown> : <span style={{ color: theme.node.placeholder }}>暂无可预览内容</span>}
                    </div>
                </Modal>
            ) : null}
        </>
    );
}

export function CanvasNodeInfoModal({ node, open, onClose }: { node: CanvasNodeData | null; open: boolean; onClose: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [view, setView] = useState<"info" | "json" | "logs">("info");
    const imageBytes = isCanvasImageNodeType(node?.type) && node?.metadata?.content ? getDataUrlByteSize(node.metadata.content) : 0;
    const batchCount = isCanvasImageNodeType(node?.type) ? node?.metadata?.batchChildIds?.length || 0 : 0;
    const json = useMemo(() => {
        if (!node) return "";
        return JSON.stringify(
            node,
            (key, value) => {
                if (key === "panoramaFinalPrompt") return undefined;
                if (key === "content" && typeof value === "string" && value.startsWith("data:image/")) {
                    return "[base64 image]";
                }
                return value;
            },
            2,
        );
    }, [node]);

    useEffect(() => {
        if (open) setView("info");
    }, [node?.id, open]);

    const title = (
        <div className="flex items-center justify-between gap-4 pr-12">
            <span>节点信息</span>
            <Segmented
                size="small"
                value={view}
                onChange={(value) => setView(value as "info" | "json" | "logs")}
                options={[
                    { label: "信息", value: "info" },
                    { label: "JSON", value: "json" },
                    { label: "日志", value: "logs" },
                ]}
            />
        </div>
    );

    return (
        <Modal className="canvas-glass-modal canvas-node-info-modal" title={title} open={open && Boolean(node)} centered footer={null} onCancel={onClose}>
            {node ? (
                <div className="h-[56vh] min-h-[360px] text-sm">
                    {view === "info" ? (
                        <div className="thin-scrollbar h-full space-y-3 overflow-auto pr-1">
                            <InfoRow label="ID" value={node.id} />
                            <InfoRow label="名称" value={node.title || "未命名节点"} />
                            <InfoRow label="类型" value={node.type === CanvasNodeType.Text ? "文本" : node.type === CanvasNodeType.Image ? "图片" : node.type === CanvasNodeType.Gif ? "GIF" : node.type === CanvasNodeType.Panorama ? "全景图" : node.type === CanvasNodeType.Video ? "视频" : node.type === CanvasNodeType.Audio ? "音频" : node.type === CanvasNodeType.Director ? "导演台" : node.type === CanvasNodeType.Draft ? "草稿" : node.type === CanvasNodeType.Group ? "组" : "生成配置"} />
                            <InfoRow label="尺寸" value={`${Math.round(node.width)} x ${Math.round(node.height)}`} />
                            <InfoRow label="位置" value={`${Math.round(node.position.x)}, ${Math.round(node.position.y)}`} />
                            <InfoRow label="状态" value={node.type === CanvasNodeType.Video ? canvasVideoTaskStageLabel(node.metadata) : node.metadata?.status || "idle"} />
                            {batchCount > 1 ? <InfoRow label="图片组" value={`${batchCount} 张`} /> : null}
                            {(isPanoramaNodeType(node.type) ? node.metadata?.panoramaSourcePrompt : node.metadata?.prompt) ? <InfoRow label="提示词" value={isPanoramaNodeType(node.type) ? node.metadata?.panoramaSourcePrompt : node.metadata?.prompt} /> : null}
                            {imageBytes ? <InfoRow label="图片大小" value={formatBytes(imageBytes)} /> : null}
                            {node.metadata?.errorDetails ? (
                                <div className="rounded-lg border p-3 text-[var(--destructive)]" style={{ borderColor: theme.node.stroke }}>
                                    {node.metadata.errorDetails}
                                </div>
                            ) : null}
                        </div>
                    ) : view === "json" ? (
                        <pre className="thin-scrollbar h-full overflow-auto rounded-lg border p-3 text-xs leading-5" style={{ background: theme.node.fill, borderColor: theme.node.stroke, color: theme.node.text }}>
                            {json}
                        </pre>
                    ) : view === "logs" && open ? (
                        <CanvasNodeLogs key={node.id} nodeId={node.id} running={node.metadata?.status === "loading"} />
                    ) : null}
                </div>
            ) : null}
        </Modal>
    );
}

function ToolbarAction({ title, label, icon, onClick, canAcceptClick, showLabel, active = false, danger = false, compact = false }: ToolbarTool & { canAcceptClick: (event: ReactMouseEvent<HTMLButtonElement>) => boolean; showLabel: boolean; compact?: boolean }) {
    const hasText = showLabel && Boolean(label);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return (
        <Tooltip title={title} placement="top" mouseEnterDelay={0.2} color={theme.node.panel}>
            <button
                type="button"
                data-danger={danger || undefined}
                className={`group relative flex shrink-0 ${compact ? "h-10" : "h-12"} items-center whitespace-nowrap ${danger ? "text-[var(--destructive)]" : ""}`}
                onClick={(event) => {
                    if (!canAcceptClick(event)) return;
                    onClick();
                }}
                aria-label={title}
            >
                <span className={`canvas-glass-action flex ${compact ? "h-7.5" : "h-8"} items-center ${hasText ? (compact ? "gap-1.5 px-2" : "gap-2 px-2.5") : "justify-center px-2"} rounded-lg transition ${active ? "[background:var(--brand-accent-soft)] [color:var(--brand-accent)]" : ""}`}>
                    {icon}
                    {hasText ? <span>{label}</span> : null}
                </span>
            </button>
        </Tooltip>
    );
}

function InfoRow({ label, value }: { label: string; value: ReactNode }) {
    return (
        <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-3">
            <span className="opacity-50">{label}</span>
            <span className="min-w-0 whitespace-pre-wrap break-words">{value}</span>
        </div>
    );
}

"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import dynamic from "next/dynamic";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useParams } from "next/navigation";
import { Tooltip } from "antd";
import { Brush, ChevronRight, Image as ImageIcon, Maximize2, Music2, Pause, Play, RefreshCw, Star, Video } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { pickImageSource } from "@/lib/image-thumbnail";
import { formatBytes, formatDuration } from "@/lib/image-utils";
import { getImagePreviewRevision, previewUrlFor, subscribeImagePreviews } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasResourceMentionTextarea } from "./canvas-resource-mention-textarea";
import { CanvasNodeType, canvasVideoTaskStageLabel, type CanvasDraftElement, type CanvasNodeData, type Position } from "../types";
import { isCanvasImageNodeType } from "../utils/canvas-panorama";
import type { CanvasResourceReference } from "../utils/canvas-resource-references";

type ResizeCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
const selectionBlue = "var(--canvas-blue)";
const CanvasPanoramaViewer = dynamic(() => import("./canvas-panorama-viewer"), { ssr: false, loading: () => null });

type CanvasNodeProps = {
    data: CanvasNodeData;
    scale: number;
    isSelected: boolean;
    isRelated: boolean;
    isFocusRelated: boolean;
    isConnectionTarget: boolean;
    isConnecting: boolean;
    referenceSelectionState?: "target" | "disabled" | "available";
    showPanel: boolean;
    showImageInfo: boolean;
    mentionReferences?: CanvasResourceReference[];
    now?: number;
    renderPanel?: (node: CanvasNodeData) => ReactNode;
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    batchCount?: number;
    groupChildCount?: number;
    isGroupDropTarget?: boolean;
    batchExpanded?: boolean;
    batchClosing?: boolean;
    batchOpening?: boolean;
    batchRecovering?: boolean;
    batchMotion?: { x: number; y: number; index: number };
    onPointerDown: (event: React.PointerEvent, nodeId: string) => void;
    onHoverStart: (nodeId: string) => void;
    onHoverEnd: (nodeId: string) => void;
    onConnectStart: (event: React.PointerEvent, nodeId: string, handleType: "source" | "target") => void;
    onResize: (nodeId: string, width: number, height: number, position?: Position, loadedNode?: CanvasNodeData) => void;
    onContentChange: (nodeId: string, content: string) => void;
    onTitleChange: (nodeId: string, title: string) => void;
    isTitleEditing: boolean;
    onTitleEditingChange: (nodeId: string, editing: boolean) => void;
    onToggleBatch?: (nodeId: string) => void;
    onSetBatchPrimary?: (node: CanvasNodeData) => void;
    onRetry?: (node: CanvasNodeData) => void;
    onContinuePolling?: (node: CanvasNodeData) => void;
    onConvertDraft?: (node: CanvasNodeData) => Promise<void>;
    isConvertingDraft?: boolean;
    onReloadVideo?: (node: CanvasNodeData) => Promise<string | void> | string | void;
    onViewImage?: (node: CanvasNodeData) => void;
    onEditDraft?: (node: CanvasNodeData) => void;
    onSelectReference?: (nodeId: string) => void;
    onContextMenu: (event: React.MouseEvent, nodeId: string) => void;
};

type NodeContentRendererProps = {
    node: CanvasNodeData;
    scale: number;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    isSelected: boolean;
    isEditingContent: boolean;
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    isBatchRoot: boolean;
    batchCount: number;
    batchExpanded: boolean;
    batchOpening: boolean;
    batchRecovering: boolean;
    now?: number;
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    onResize: CanvasNodeProps["onResize"];
    onContentChange: (nodeId: string, content: string) => void;
    onStopEditing: () => void;
    mentionReferences: CanvasResourceReference[];
    onRetry?: (node: CanvasNodeData) => void;
    onContinuePolling?: (node: CanvasNodeData) => void;
    onConvertDraft?: (node: CanvasNodeData) => Promise<void>;
    isConvertingDraft?: boolean;
    onReloadVideo?: (node: CanvasNodeData) => Promise<string | void> | string | void;
    onViewImage?: (node: CanvasNodeData) => void;
    onEditDraft?: (node: CanvasNodeData) => void;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: () => void;
    onMoveStart?: (event: React.PointerEvent<HTMLButtonElement>) => void;
};

export const CanvasNode = React.memo(function CanvasNode({
    data,
    scale,
    isSelected,
    isRelated,
    isFocusRelated,
    isConnectionTarget,
    isConnecting,
    referenceSelectionState,
    showPanel,
    showImageInfo,
    mentionReferences = [],
    now,
    renderPanel,
    renderNodeContent,
    batchCount = 0,
    groupChildCount = 0,
    isGroupDropTarget = false,
    batchExpanded = false,
    batchClosing = false,
    batchOpening = false,
    batchRecovering = false,
    batchMotion,
    onPointerDown,
    onHoverStart,
    onHoverEnd,
    onConnectStart,
    onResize,
    onContentChange,
    onTitleChange,
    isTitleEditing,
    onTitleEditingChange,
    onToggleBatch,
    onSetBatchPrimary,
    onRetry,
    onContinuePolling,
    onConvertDraft,
    isConvertingDraft,
    onReloadVideo,
    onViewImage,
    onEditDraft,
    onSelectReference,
    onContextMenu,
}: CanvasNodeProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [hovered, setHovered] = useState(false);
    const [isEditingContent, setIsEditingContent] = useState(false);
    const [titleDraft, setTitleDraft] = useState(data.title || "");
    const isGroup = data.type === CanvasNodeType.Group;
    const hasImageContent = (isCanvasImageNodeType(data.type) || data.type === CanvasNodeType.Draft && data.metadata?.draft?.completed) && Boolean(data.metadata?.content);
    const hasVideoContent = data.type === CanvasNodeType.Video && Boolean(data.metadata?.content);
    const hasAudioContent = data.type === CanvasNodeType.Audio && Boolean(data.metadata?.content);
    const isBatchRoot = isCanvasImageNodeType(data.type) && Boolean(data.metadata?.isBatchRoot) && batchCount > 1;
    const isBatchChild = isCanvasImageNodeType(data.type) && Boolean(data.metadata?.batchRootId);
    const isActive = isConnectionTarget || isSelected || isFocusRelated;
    const imageBorderColor = isActive ? selectionBlue : isRelated && !isBatchChild ? theme.node.muted : "transparent";
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const titleInputRef = useRef<HTMLInputElement>(null);
    const resizeRef = useRef({
        isResizing: false,
        pointerId: -1,
        corner: "bottom-right" as ResizeCorner,
        startX: 0,
        startY: 0,
        startLeft: 0,
        startTop: 0,
        startWidth: 0,
        startHeight: 0,
        keepRatio: false,
        ratio: 1,
    });

    useLayoutEffect(() => {
        const { naturalWidth, naturalHeight, clientTaskId, isBatchRoot, batchRootId } = data.metadata || {};
        if (((data.type === CanvasNodeType.Image || data.type === CanvasNodeType.Gif || data.type === CanvasNodeType.Video) && clientTaskId && !isBatchRoot && !batchRootId || data.type === CanvasNodeType.Draft) && naturalWidth && naturalHeight) resizeRef.current.ratio = naturalWidth / naturalHeight;
    }, [data.type, data.metadata?.clientTaskId, data.metadata?.isBatchRoot, data.metadata?.batchRootId, data.metadata?.naturalWidth, data.metadata?.naturalHeight]);

    useEffect(() => {
        setTitleDraft(data.title || "");
    }, [data.title]);

    useEffect(() => {
        if (!isTitleEditing) return;
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
    }, [isTitleEditing]);

    const finishTitleEditing = useCallback(() => {
        const title = titleDraft.trim() || data.title || "未命名节点";
        setTitleDraft(title);
        onTitleEditingChange(data.id, false);
        onTitleChange(data.id, title);
    }, [data.id, data.title, onTitleChange, onTitleEditingChange, titleDraft]);

    useEffect(() => {
        if (!isTitleEditing) return;
        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Node && titleInputRef.current?.contains(target)) return;
            finishTitleEditing();
        };
        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [finishTitleEditing, isTitleEditing]);

    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        const handleWheel = (event: WheelEvent) => event.stopPropagation();
        textarea.addEventListener("wheel", handleWheel, { passive: false });
        return () => textarea.removeEventListener("wheel", handleWheel);
    }, [data.type, isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;
        const textarea = textareaRef.current;
        textarea?.focus();
        textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    }, [isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;

        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (isEditingContent && textareaRef.current?.contains(target)) return;

            setIsEditingContent(false);
        };

        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [isEditingContent]);

    const handleResizeMove = useCallback(
        (event: PointerEvent) => {
            if (!resizeRef.current.isResizing || event.pointerId !== resizeRef.current.pointerId) return;

            const dx = (event.clientX - resizeRef.current.startX) / scale;
            const dy = (event.clientY - resizeRef.current.startY) / scale;
            const minWidth = 220;
            const minHeight = 160;
            const startRight = resizeRef.current.startLeft + resizeRef.current.startWidth;
            const startBottom = resizeRef.current.startTop + resizeRef.current.startHeight;
            const fromLeft = resizeRef.current.corner.includes("left");
            const fromTop = resizeRef.current.corner.includes("top");
            const rawWidth = Math.max(minWidth, resizeRef.current.startWidth + (fromLeft ? -dx : dx));
            const rawHeight = Math.max(minHeight, resizeRef.current.startHeight + (fromTop ? -dy : dy));
            let width = rawWidth;
            let height = rawHeight;
            if (resizeRef.current.keepRatio) {
                const ratio = resizeRef.current.ratio;
                if (Math.abs(dx) >= Math.abs(dy)) {
                    height = width / ratio;
                } else {
                    width = height * ratio;
                }
                if (height < minHeight) {
                    height = minHeight;
                    width = height * ratio;
                }
                if (width < minWidth) {
                    width = minWidth;
                    height = width / ratio;
                }
            }

            onResize(data.id, width, height, {
                x: fromLeft ? startRight - width : resizeRef.current.startLeft,
                y: fromTop ? startBottom - height : resizeRef.current.startTop,
            });
        },
        [data.id, onResize, scale],
    );

    const handleResizeUp = useCallback((event?: Event) => {
        if (event instanceof PointerEvent && event.pointerId !== resizeRef.current.pointerId) return;
        resizeRef.current.isResizing = false;
        window.removeEventListener("pointermove", handleResizeMove);
        window.removeEventListener("pointerup", handleResizeUp);
        window.removeEventListener("pointercancel", handleResizeUp);
        window.removeEventListener("blur", handleResizeUp);
    }, [handleResizeMove]);

    const handleResizePointerDown = (event: React.PointerEvent, corner: ResizeCorner) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        resizeRef.current = {
            isResizing: true,
            pointerId: event.pointerId,
            corner,
            startX: event.clientX,
            startY: event.clientY,
            startLeft: data.position.x,
            startTop: data.position.y,
            startWidth: data.width,
            startHeight: data.height,
            keepRatio: ((isCanvasImageNodeType(data.type) || data.type === CanvasNodeType.Draft) && !data.metadata?.freeResize) || data.type === CanvasNodeType.Video,
            ratio: (data.metadata?.naturalWidth || data.width) / (data.metadata?.naturalHeight || data.height || 1),
        };
        window.addEventListener("pointermove", handleResizeMove);
        window.addEventListener("pointerup", handleResizeUp);
        window.addEventListener("pointercancel", handleResizeUp);
        window.addEventListener("blur", handleResizeUp);
    };

    useEffect(() => {
        return () => {
            window.removeEventListener("pointermove", handleResizeMove);
            window.removeEventListener("pointerup", handleResizeUp);
            window.removeEventListener("pointercancel", handleResizeUp);
            window.removeEventListener("blur", handleResizeUp);
        };
    }, [handleResizeMove, handleResizeUp]);

    return (
        <div
            data-node-id={data.id}
            className={`node-element absolute flex select-none flex-col transition-shadow duration-200 ${isGroup ? "z-[5]" : isSelected ? "z-50" : "z-10"} ${referenceSelectionState === "available" ? "cursor-pointer" : referenceSelectionState ? "cursor-not-allowed" : ""}`}
            style={{
                transform: `translate(${data.position.x}px, ${data.position.y}px)`,
                width: data.width,
                height: data.height,
                transition: "box-shadow 200ms ease",
                contain: "layout style",
            }}
            onMouseEnter={() => {
                setHovered(true);
                onHoverStart(data.id);
            }}
            onMouseLeave={() => {
                setHovered(false);
                onHoverEnd(data.id);
            }}
            onPointerDownCapture={(event) => {
                if (!referenceSelectionState) return;
                event.preventDefault();
                event.stopPropagation();
                if (event.button === 0 && referenceSelectionState === "available") onSelectReference?.(data.id);
            }}
            onLostPointerCapture={(event) => handleResizeUp(event.nativeEvent)}
            onContextMenu={(event) => {
                if (referenceSelectionState) event.preventDefault();
                else onContextMenu(event, data.id);
            }}
        >
            {!referenceSelectionState ? <div
                className="absolute left-3 top-[-28px] z-[65] max-w-[calc(100%-24px)]"
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                {isTitleEditing ? (
                    <input
                        ref={titleInputRef}
                        value={titleDraft}
                        maxLength={64}
                        className="h-6 max-w-full border-0 border-b border-dashed bg-transparent px-0 text-left text-xs font-medium outline-none"
                        style={{ borderColor: theme.node.muted, color: theme.node.text }}
                        onChange={(event) => setTitleDraft(event.target.value)}
                        onBlur={finishTitleEditing}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") {
                                event.stopPropagation();
                                finishTitleEditing();
                            }
                            if (event.key === "Escape") {
                                event.stopPropagation();
                                setTitleDraft(data.title || "");
                                onTitleEditingChange(data.id, false);
                            }
                        }}
                    />
                ) : (
                    <button
                        type="button"
                        className="block max-w-full truncate border-b border-dashed border-transparent px-0 py-0.5 text-left text-xs font-medium opacity-75 transition hover:border-current hover:opacity-100"
                        style={{ color: theme.node.text }}
                        title="双击或使用工具栏重命名"
                        onDoubleClick={(event) => {
                            event.stopPropagation();
                            onTitleEditingChange(data.id, true);
                        }}
                    >
                        {data.title || "未命名节点"}
                    </button>
                )}
            </div> : null}
            {isGroup && !referenceSelectionState ? (
                <div className="pointer-events-none absolute right-3 top-[-28px] z-[65] text-xs opacity-75" style={{ color: theme.node.text }}>
                    {groupChildCount} 个节点
                </div>
            ) : null}

            <div
                data-running={data.metadata?.status === "loading" || data.metadata?.status === "stopping" ? "true" : undefined}
                data-video={hasVideoContent || undefined}
                className={`canvas-node-frame ${isSelected ? "canvas-node-frame-selected" : ""} relative h-full w-full overflow-visible border ${isGroup ? "rounded-xl" : "rounded-3xl border-2"}`}
                style={{
                    background: isGroup ? theme.node.panel : hasImageContent || hasVideoContent ? "transparent" : theme.node.fill,
                    borderColor: isGroup ? isGroupDropTarget || isActive ? selectionBlue : theme.node.stroke : hasImageContent ? imageBorderColor : isActive ? selectionBlue : isRelated ? theme.node.muted : theme.node.stroke,
                    boxShadow: isGroupDropTarget ? `0 0 0 2px color-mix(in srgb, ${selectionBlue} 40%, transparent)` : isGroup && isSelected ? `0 0 0 1px color-mix(in srgb, ${selectionBlue} 34%, transparent)` : isActive ? `0 0 0 1px color-mix(in srgb, ${selectionBlue} 34%, transparent)` : isRelated && !isBatchChild ? `0 0 0 1px ${theme.node.muted}55, 0 18px 48px rgba(0,0,0,.14)` : undefined,
                }}
                onPointerDown={(event) => {
                    const target = event.target instanceof Element ? event.target : null;
                    if (target?.closest("button,a,input,textarea,select,label,[role='button'],[role='slider'],.ant-select,.ant-segmented,[contenteditable='true'],[data-canvas-no-zoom]")) return;
                    onPointerDown(event, data.id);
                }}
                onDoubleClick={(event) => {
                    if (referenceSelectionState) {
                        event.preventDefault();
                        event.stopPropagation();
                        return;
                    }
                    if (data.type === CanvasNodeType.Draft) {
                        event.stopPropagation();
                        onEditDraft?.(data);
                        return;
                    }
                    if (isBatchRoot) {
                        event.stopPropagation();
                        onToggleBatch?.(data.id);
                        return;
                    }
                    if ((isCanvasImageNodeType(data.type) && hasImageContent) || (data.type === CanvasNodeType.Video && hasVideoContent)) {
                        event.preventDefault();
                        event.stopPropagation();
                        if (data.type === CanvasNodeType.Video && event.target instanceof HTMLVideoElement) event.target.pause();
                        onViewImage?.(data);
                        return;
                    }
                    if (data.type !== CanvasNodeType.Text) return;
                    event.stopPropagation();
                    setIsEditingContent(true);
                }}
            >
                <span className="canvas-node-rim" aria-hidden="true" />
                <div
                    className={`relative flex h-full w-full items-center justify-center rounded-[inherit] ${isBatchRoot ? "overflow-visible" : "overflow-hidden"}`}
                    style={
                        {
                            background: isGroup ? "transparent" : hasImageContent || hasVideoContent ? "transparent" : theme.node.fill,
                            "--batch-from-x": `${batchMotion?.x || 0}px`,
                            "--batch-from-y": `${batchMotion?.y || 0}px`,
                            "--batch-from-rotate": `${6 + (batchMotion?.index || 0) * 4}deg`,
                            animation: data.metadata?.batchRootId ? (batchClosing ? "canvas-batch-child-out 260ms cubic-bezier(.4,0,.2,1) both" : "canvas-batch-child-in 340ms cubic-bezier(.2,.85,.18,1) both") : undefined,
                            animationDelay: data.metadata?.batchRootId ? `${batchClosing ? 0 : 45 + (batchMotion?.index || 0) * 24}ms` : undefined,
                        } as React.CSSProperties
                    }
                >
                    {!isGroup ? (
                        <NodeContent
                            node={data}
                            scale={scale}
                            theme={theme}
                            isSelected={isSelected}
                            now={now}
                            isEditingContent={isEditingContent}
                            textareaRef={textareaRef}
                            isBatchRoot={isBatchRoot}
                            batchCount={batchCount}
                            batchExpanded={batchExpanded}
                            batchOpening={batchOpening}
                            batchRecovering={batchRecovering}
                            renderNodeContent={renderNodeContent}
                            mentionReferences={mentionReferences}
                            onResize={onResize}
                            onContentChange={onContentChange}
                            onStopEditing={() => setIsEditingContent(false)}
                            onRetry={onRetry}
                            onContinuePolling={onContinuePolling}
                            onConvertDraft={referenceSelectionState ? undefined : onConvertDraft}
                            isConvertingDraft={isConvertingDraft}
                            onReloadVideo={onReloadVideo}
                            onViewImage={onViewImage}
                            onEditDraft={onEditDraft}
                            onToggleBatch={() => onToggleBatch?.(data.id)}
                            onSetBatchPrimary={() => onSetBatchPrimary?.(data)}
                            onMoveStart={(event) => onPointerDown(event, data.id)}
                        />
                    ) : null}
                </div>

                {showImageInfo && hasImageContent ? <ImageInfoBar node={data} /> : null}

                {!isGroup && !hasImageContent && !hasVideoContent && !hasAudioContent ? <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12" style={{ background: `linear-gradient(to top, ${theme.canvas.background}66, transparent)` }} /> : null}

                {referenceSelectionState && (referenceSelectionState !== "available" || hovered) ? (
                    <div className="pointer-events-none absolute inset-0 z-[60] grid place-items-center rounded-[inherit]" style={{ background: `color-mix(in srgb, ${theme.canvas.background} ${referenceSelectionState === "target" ? 78 : referenceSelectionState === "disabled" ? 60 : 34}%, transparent)`, boxShadow: referenceSelectionState === "available" ? `inset 0 0 0 2px ${selectionBlue}` : undefined }}>
                        {referenceSelectionState !== "disabled" ? <span className="rounded-lg px-3 py-2 text-sm font-medium shadow-sm" style={{ background: theme.toolbar.panel, color: theme.node.text }}>{referenceSelectionState === "target" ? "正在添加参考" : "选择"}</span> : null}
                    </div>
                ) : null}

                {!referenceSelectionState ? <ResizeHandle corner="top-left" onPointerDown={handleResizePointerDown} /> : null}
                {!referenceSelectionState ? <ResizeHandle corner="top-right" onPointerDown={handleResizePointerDown} /> : null}
                {!referenceSelectionState ? <ResizeHandle corner="bottom-left" onPointerDown={handleResizePointerDown} /> : null}
                {!referenceSelectionState ? <ResizeHandle corner="bottom-right" onPointerDown={handleResizePointerDown} /> : null}
            </div>

            {!referenceSelectionState && !isGroup ? (
                <>
                    <ConnectionHandleDot side="left" visible={hovered || isSelected || isConnecting} onPointerDown={(event) => onConnectStart(event, data.id, "target")} />
                    <ConnectionHandleDot side="right" visible={data.type !== CanvasNodeType.Config && (hovered || isSelected || isConnecting)} onPointerDown={(event) => onConnectStart(event, data.id, "source")} />
                </>
            ) : null}

            {!referenceSelectionState && showPanel && !isGroup && renderPanel ? <div className={"absolute left-1/2 top-full z-[70] max-w-[calc(100vw-24px)] -translate-x-1/2 pt-4 " + (isCanvasImageNodeType(data.type) || data.type === CanvasNodeType.Video || data.type === CanvasNodeType.Audio ? "w-[682px]" : "w-[500px]")} style={{ transform: "scale(var(--canvas-inverse-scale))", transformOrigin: "top center" }}>{renderPanel(data)}</div> : null}
        </div>
    );
});

function NodeContent(props: NodeContentRendererProps) {
    if (props.node.type === CanvasNodeType.Group) return null;
    if ((props.node.type === CanvasNodeType.Config || props.node.type === CanvasNodeType.Director) && props.renderNodeContent) return props.renderNodeContent(props.node);
    if (props.isBatchRoot) return props.node.type === CanvasNodeType.Panorama ? <PanoramaNodeContent {...props} /> : <ImageNodeContent {...props} />;
    if (props.node.metadata?.status === "stopped") return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: props.theme.node.muted }}>
            <span className="text-sm">已停止</span>
            <button type="button" className="rounded-full border px-3 py-1.5 text-xs" style={{ color: props.theme.node.text, background: props.theme.toolbar.panel, borderColor: props.theme.toolbar.border }} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); props.onRetry?.(props.node); }}>重新生成</button>
        </div>
    );
    if ((props.node.metadata?.status === "loading" || props.node.metadata?.status === "stopping") && (props.node.type !== CanvasNodeType.Text || !props.node.metadata.content)) return <LoadingContent node={props.node} theme={props.theme} now={props.now} />;
    if (props.node.metadata?.status === "error") return <ErrorContent node={props.node} theme={props.theme} onRetry={props.onRetry} onContinuePolling={props.onContinuePolling} />;

    const Renderer = nodeContentRenderers[props.node.type];
    return Renderer ? <Renderer {...props} /> : <UnknownNodeContent theme={props.theme} />;
}

const nodeContentRenderers = {
    [CanvasNodeType.Text]: TextContent,
    [CanvasNodeType.Image]: ImageNodeContent,
    [CanvasNodeType.Gif]: ImageNodeContent,
    [CanvasNodeType.Panorama]: PanoramaNodeContent,
    [CanvasNodeType.Config]: EmptyImageContent,
    [CanvasNodeType.Video]: VideoNodeContent,
    [CanvasNodeType.Audio]: AudioNodeContent,
    [CanvasNodeType.Director]: EmptyImageContent,
    [CanvasNodeType.Draft]: DraftNodeContent,
} satisfies Partial<Record<CanvasNodeType, (props: NodeContentRendererProps) => ReactNode>>;

function DraftNodeContent({ node, theme }: NodeContentRendererProps) {
    const completedImage = node.metadata?.draft?.completed ? node.metadata.content : undefined;
    if (!completedImage) return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2" style={{ color: theme.node.muted }}>
            <Brush className="size-7 opacity-65" />
            <span className="text-sm font-medium">空白草稿</span>
            <span className="text-[10px] opacity-65">双击开始绘制</span>
        </div>
    );
    return (
        <div className="relative h-full w-full overflow-hidden rounded-[inherit]" style={{ backgroundImage: `repeating-conic-gradient(${theme.canvas.background} 0% 25%, ${theme.node.stroke} 0% 50%)`, backgroundSize: "16px 16px" }}>
            <img src={completedImage} alt={node.title || "画布草稿"} draggable={false} className="h-full w-full select-none object-contain" />
            <span className="absolute bottom-2 right-2 rounded-md px-2 py-1 text-[10px] opacity-70" style={{ background: theme.toolbar.panel, color: theme.node.text }}>双击编辑</span>
        </div>
    );
}

function LoadingContent({ node, theme, now }: Pick<NodeContentRendererProps, "node" | "theme" | "now">) {
    const startTimeRef = useRef(Date.now());
    const [localNow, setLocalNow] = useState(Date.now());
    useEffect(() => {
        if (now !== undefined) return;
        const timer = window.setInterval(() => setLocalNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [now]);
    const currentNow = now ?? localNow;
    const startedAt = typeof node.metadata?.startedAt === "number" ? node.metadata.startedAt : startTimeRef.current;
    const elapsedMs = Math.max(0, currentNow - startedAt);
    const progress = Math.max(0, Math.min(100, Math.round(node.metadata?.progress || 0)));
    const stopLabel = node.metadata?.status === "stopping" ? node.metadata.errorDetails ? "停止失败，请重试停止" : "正在停止" : "";

    if (node.type === CanvasNodeType.Video) {
        const label = canvasVideoTaskStageLabel(node.metadata);
        const generating = label === "正在创作";
        return (
            <div className="canvas-node-rim-glow relative flex h-full w-full flex-col justify-between overflow-hidden p-4" style={{ color: theme.node.text }}>
                <div className="canvas-running-stage absolute inset-0 flex min-h-0 flex-1 flex-col items-center justify-center gap-3">
                    <div className="canvas-running-orbit">
                        <div className="canvas-running-core" />
                    </div>
                    <div className="text-sm font-semibold" style={{ color: "var(--brand-accent)" }}>
                        {generating ? `${label} ${progress}%` : label}
                    </div>
                    <span className="rounded-full px-2 py-1 text-xs" style={{ background: theme.toolbar.panel, color: theme.node.text }}>
                        {formatDuration(elapsedMs)}
                    </span>
                    {node.metadata?.errorDetails ? <span className="max-w-full text-center text-[11px] text-[var(--destructive)]">{node.metadata.errorDetails}</span> : null}
                </div>
                {generating ? <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]" style={{ color: theme.node.muted }}>
                        <span>当前创作进度</span>
                        <span>{progress}%</span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full" style={{ background: theme.node.stroke }}>
                        <div className="h-full rounded-full transition-all" style={{ width: `${progress}%`, background: "var(--brand-accent)" }} />
                    </div>
                </div> : null}
            </div>
        );
    }

    return (
        <div className="canvas-node-rim-glow canvas-running-stage relative flex h-full w-full flex-col items-center justify-center gap-3 overflow-hidden" style={{ color: "var(--brand-accent)" }}>
            <div className="canvas-running-orbit">
                <div className="canvas-running-core" />
            </div>
            <span className="text-[10px] font-medium tracking-[0.1em]">{stopLabel || (progress > 0 ? `生成中 ${progress}%` : "生成中")}</span>
            <span className="rounded-full border px-2 py-1 text-xs tracking-normal" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
                {formatDuration(elapsedMs)}
            </span>
            {progress > 0 ? (
                <div className="h-1.5 w-28 overflow-hidden rounded-full" style={{ background: theme.node.stroke }}>
                    <div className="h-full rounded-full transition-all" style={{ width: `${progress}%`, background: "var(--brand-accent)" }} />
                </div>
            ) : null}
        </div>
    );
}

function ErrorContent({ node, theme, onRetry, onContinuePolling }: Pick<NodeContentRendererProps, "node" | "theme" | "onRetry" | "onContinuePolling">) {
    const hasRecoverableTaskId = Boolean(node.metadata?.videoTaskVideoId || node.metadata?.videoTaskId || node.metadata?.clientTaskId);
    const canContinuePolling = node.type === CanvasNodeType.Video && node.metadata?.videoTaskTerminal !== true && node.metadata?.videoPollingError !== false && hasRecoverableTaskId;
    return (
        <div className="flex max-w-[260px] flex-col items-center gap-3 px-5 text-center">
            <div className="text-xs leading-5 text-[var(--destructive)]">{node.metadata?.errorDetails || "生成失败"}</div>
            <div className="flex flex-wrap justify-center gap-2">
                {canContinuePolling ? (
                    <button type="button" className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition hover:opacity-80" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onClick={(event) => { event.stopPropagation(); onContinuePolling?.(node); }} onMouseDown={(event) => event.stopPropagation()}>
                        <RefreshCw className="size-3.5" />
                        继续查询
                    </button>
                ) : null}
                <button type="button" className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition hover:opacity-80" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onClick={(event) => { event.stopPropagation(); onRetry?.(node); }} onMouseDown={(event) => event.stopPropagation()}>
                    <RefreshCw className="size-3.5" />
                    重新生成
                </button>
            </div>
        </div>
    );
}

function UnknownNodeContent({ theme }: Pick<NodeContentRendererProps, "theme">) {
    return (
        <div className="flex h-full w-full items-center justify-center text-sm" style={{ color: theme.node.placeholder }}>
            未知节点
        </div>
    );
}

function TextContent({ node, theme, isEditingContent, textareaRef, mentionReferences, onContentChange, onStopEditing }: NodeContentRendererProps) {
    const fontSize = node.metadata?.fontSize || 14;
    const textStyle = { fontSize: `${fontSize}px`, lineHeight: `${Math.round(fontSize * 1.65)}px`, color: theme.node.text, boxSizing: "border-box" } as React.CSSProperties;

    return (
        <div className="flex h-full w-full touch-none flex-col overflow-hidden">
            {isEditingContent ? (
                <CanvasResourceMentionTextarea
                    ref={textareaRef}
                    data-canvas-no-zoom
                    className="thin-scrollbar block h-full w-full resize-none overflow-y-auto whitespace-pre-wrap break-words border-none bg-transparent p-4 m-0 font-mono outline-none select-text appearance-none"
                    style={{ ...textStyle, touchAction: "pan-y" }}
                    value={node.metadata?.content || ""}
                    references={mentionReferences}
                    highlightLabels={false}
                    onChange={(value) => onContentChange(node.id, value)}
                    onBlur={onStopEditing}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") onStopEditing();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                />
            ) : (
                <div
                    className="thin-scrollbar block h-full w-full min-w-0 overflow-y-auto break-words bg-transparent p-4 [&_p]:my-2 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_h1]:mb-2 [&_h1]:mt-4 [&_h1]:text-[1.5em] [&_h1]:font-semibold [&_h1]:leading-tight [&_h1:first-child]:mt-0 [&_h2]:mb-2 [&_h2]:mt-4 [&_h2]:text-[1.25em] [&_h2]:font-semibold [&_h2]:leading-tight [&_h2:first-child]:mt-0 [&_h3]:my-3 [&_h3]:text-[1.1em] [&_h3]:font-semibold [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-1 [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-[color:var(--markdown-border)] [&_blockquote]:pl-3 [&_blockquote]:opacity-80 [&_hr]:my-3 [&_hr]:border-0 [&_hr]:border-t [&_hr]:border-[color:var(--markdown-border)] [&_code]:rounded [&_code]:bg-[var(--markdown-surface)] [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.85em] [&_pre]:my-2 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-[var(--markdown-surface)] [&_pre]:p-2 [&_pre]:font-mono [&_pre]:text-[0.85em] [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:my-2 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_table]:border-collapse [&_th]:border-b [&_th]:border-[color:var(--markdown-border)] [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_td]:border-b [&_td]:border-[color:var(--markdown-border)] [&_td]:px-2 [&_td]:py-1.5 [&_a]:underline [&_a]:underline-offset-2 [&_img]:my-2 [&_img]:max-w-full [&_img]:rounded-md"
                    style={{ ...textStyle, touchAction: "none", fontFamily: "inherit", "--markdown-surface": theme.toolbar.itemHover, "--markdown-border": theme.node.stroke } as React.CSSProperties}
                    onWheelCapture={(event) => event.stopPropagation()}
                >
                    {node.metadata?.content ? (
                        <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{node.metadata.content}</ReactMarkdown>
                    ) : <span style={{ color: theme.node.placeholder }}>双击编辑文字</span>}
                </div>
            )}
        </div>
    );
}

function ImageNodeContent(props: NodeContentRendererProps) {
    if (!props.node.metadata?.content && props.isBatchRoot) {
        const content =
            props.node.metadata?.status === "loading" ? (
                <LoadingContent node={props.node} theme={props.theme} now={props.now} />
            ) : props.node.metadata?.status === "error" ? (
                <ErrorContent node={props.node} theme={props.theme} onRetry={props.onRetry} />
            ) : (
                <EmptyImageContent {...props} isBatchRoot={false} />
            );
        return (
            <BatchFrame batchCount={props.batchCount} batchExpanded={props.batchExpanded} batchOpening={props.batchOpening} batchRecovering={props.batchRecovering} onToggleBatch={props.onToggleBatch}>
                {content}
            </BatchFrame>
        );
    }
    if (!props.node.metadata?.content) return <EmptyImageContent {...props} />;

    return (
        <ImageContent
            node={props.node}
            scale={props.scale}
            isBatchRoot={props.isBatchRoot}
            batchCount={props.batchCount}
            batchExpanded={props.batchExpanded}
            batchOpening={props.batchOpening}
            batchRecovering={props.batchRecovering}
            onToggleBatch={props.onToggleBatch}
            onSetBatchPrimary={props.onSetBatchPrimary}
            onResize={props.onResize}
        />
    );
}

function PanoramaNodeContent(props: NodeContentRendererProps) {
    const src = props.node.metadata?.content;
    if (!src) return <ImageNodeContent {...props} />;
    const proxyGeneratedPanorama = Boolean(props.node.metadata?.imageTaskId || props.node.metadata?.imageTaskResultId) && !props.node.metadata?.storageKey;

    return (
        <ImageContent
            node={props.node}
            scale={props.scale}
            isBatchRoot={props.isBatchRoot}
            batchCount={props.batchCount}
            batchExpanded={props.batchExpanded}
            batchOpening={props.batchOpening}
            batchRecovering={props.batchRecovering}
            onToggleBatch={props.onToggleBatch}
            onSetBatchPrimary={props.onSetBatchPrimary}
            media={<CanvasPanoramaViewer src={src} alt={props.node.title} proxyGeneratedPanorama={proxyGeneratedPanorama} expandOnDoubleClick={!props.isBatchRoot} onMoveStart={props.onMoveStart} onOpen={props.onViewImage ? () => props.onViewImage?.(props.node) : undefined} />}
        />
    );
}

function EmptyImageContent({ node, theme, isBatchRoot, batchCount, batchExpanded, batchOpening, batchRecovering, onToggleBatch }: NodeContentRendererProps) {
    const content = (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.placeholder }}>
            <div className="flex size-14 items-center justify-center rounded-2xl" style={{ background: "var(--brand-accent-soft)", color: "var(--brand-accent)" }}>
                <ImageIcon className="size-6 opacity-30" />
            </div>
            <span className="text-[10px] tracking-[0.18em] opacity-50">{node.type === CanvasNodeType.Panorama ? "空全景图节点" : node.type === CanvasNodeType.Gif ? "空 GIF 节点" : "空图片节点"}</span>
        </div>
    );
    if (isBatchRoot)
        return (
            <BatchFrame batchCount={batchCount} batchExpanded={batchExpanded} batchOpening={batchOpening} batchRecovering={batchRecovering} onToggleBatch={onToggleBatch}>
                {content}
            </BatchFrame>
        );
    return content;
}

function VideoNodeContent({ node, theme, isSelected, onReloadVideo, onViewImage, onResize, onConvertDraft, isConvertingDraft = false }: NodeContentRendererProps) {
    const videoRef = useRef<HTMLVideoElement>(null);
    const progressRef = useRef<HTMLInputElement>(null);
    const [isReloading, setIsReloading] = useState(false);
    const [isPlaying, setIsPlaying] = useState(false);
    const [mediaDurationMs, setMediaDurationMs] = useState(0);
    const [submittingDraft, setSubmittingDraft] = useState(false);
    const convertingDraft = submittingDraft || isConvertingDraft;
    const videoDuration = mediaDurationMs / 1000;
    const updateProgress = (time: number, duration: number) => {
        const progress = progressRef.current;
        if (!progress) return;
        progress.value = String(time);
        progress.style.setProperty("--video-progress", `${duration > 0 ? Math.min(time / duration, 1) * 100 : 0}%`);
    };
    const togglePlayback = () => {
        const video = videoRef.current;
        if (!video) return;
        if (video.paused) void video.play();
        else video.pause();
    };
    useEffect(() => {
        if (!isSelected) videoRef.current?.pause();
        if (isSelected) videoRef.current?.focus({ preventScroll: true });
        else if (document.activeElement === videoRef.current) videoRef.current?.blur();
    }, [isSelected, node.metadata?.content]);
    if (!node.metadata?.content)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.placeholder }}>
                <Video className="size-7 opacity-35" />
                <span className="text-sm">空视频节点</span>
            </div>
        );
    const controlStyle = { background: theme.toolbar.panel, color: theme.toolbar.item };
    const controlClassName = "absolute bottom-2 z-20 flex size-7 items-center justify-center rounded-md opacity-70 transition-opacity hover:opacity-100";
    const keepVideoFocus = (event: React.MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();
        if (isSelected) videoRef.current?.focus({ preventScroll: true });
    };
    return (
        <div className="canvas-video-player relative h-full w-full overflow-hidden rounded-[18px] bg-black" data-playing={isPlaying}>
            <video
                ref={videoRef}
                src={node.metadata.content}
                preload="metadata"
                tabIndex={-1}
                playsInline
                className="h-full w-full object-contain outline-none"
                onLoadStart={() => { updateProgress(0, 0); setMediaDurationMs(0); setIsPlaying(false); }}
                onLoadedMetadata={(event) => { const video = event.currentTarget; setMediaDurationMs(Number.isFinite(video.duration) ? video.duration * 1000 : 0); if (video.currentSrc === video.src) onResize(node.id, video.videoWidth, video.videoHeight, undefined, node); }}
                onTimeUpdate={(event) => updateProgress(event.currentTarget.currentTime, event.currentTarget.duration)}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => setIsPlaying(false)}
                onKeyDown={(event) => { if (isSelected && event.code === "Space") { event.preventDefault(); event.stopPropagation(); togglePlayback(); } }}
            />
            <button type="button" title="重新获取视频并加载" aria-label="重新获取视频并加载" disabled={isReloading} className="absolute right-2 top-2 z-20 flex size-7 items-center justify-center rounded-md opacity-70 transition-opacity hover:opacity-100 disabled:cursor-wait" style={controlStyle} onClick={(event) => {
                event.stopPropagation();
                setIsReloading(true);
                void Promise.resolve(onReloadVideo?.(node)).then((url) => {
                    if (typeof url === "string" && videoRef.current) videoRef.current.src = url;
                    videoRef.current?.load();
                }).catch(() => undefined).finally(() => setIsReloading(false));
            }} onMouseDown={keepVideoFocus} onDoubleClick={(event) => event.stopPropagation()}>
                <RefreshCw className={`size-3.5${isReloading ? " animate-spin" : ""}`} />
            </button>
            {mediaDurationMs > 0 ? <span className="pointer-events-none absolute left-2 top-2 z-20 flex h-7 items-center justify-center rounded-md px-2 text-[11px] font-medium opacity-70" style={controlStyle}>{new Date(mediaDurationMs).toISOString().slice(mediaDurationMs >= 3_600_000 ? 11 : 14, 19)}</span> : null}
            {onConvertDraft ? (
                <Tooltip title="生成正片 1080P，样片具有时效性，逾期需重新生成" placement="bottom" mouseEnterDelay={0.2} color={theme.node.panel} styles={{ container: { color: theme.node.text } }}>
                    <button type="button" aria-label="生成正片（1080p）" disabled={convertingDraft} className="absolute right-11 top-2 z-20 flex h-7 cursor-pointer items-center justify-center rounded-md bg-foreground/70 px-2 text-[11px] font-medium transition-colors enabled:hover:bg-foreground disabled:cursor-wait" style={{ color: controlStyle.background }} onMouseDown={keepVideoFocus} onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()} onClick={async (event) => {
                        event.stopPropagation();
                        setSubmittingDraft(true);
                        try { await onConvertDraft(node); } finally { setSubmittingDraft(false); }
                    }}>
                        <span className="scale-95">{submittingDraft ? "提交中" : convertingDraft ? "生成中" : "生成正片"}</span>
                    </button>
                </Tooltip>
            ) : null}
            <button type="button" title={isPlaying ? "暂停" : "播放"} aria-label={isPlaying ? "暂停" : "播放"} className={`${controlClassName} left-2`} style={controlStyle} onClick={(event) => { event.stopPropagation(); togglePlayback(); }} onMouseDown={keepVideoFocus} onDoubleClick={(event) => event.stopPropagation()}>
                {isPlaying ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
            </button>
            <button type="button" title="放大预览" aria-label="放大预览" className={`${controlClassName} right-2`} style={controlStyle} onClick={(event) => { event.stopPropagation(); videoRef.current?.pause(); onViewImage?.(node); }} onMouseDown={keepVideoFocus} onDoubleClick={(event) => event.stopPropagation()}>
                <Maximize2 className="size-3.5" />
            </button>
            <div className="absolute bottom-2 left-11 right-11 z-20 flex h-7 items-center" onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
                <input
                    ref={progressRef}
                    type="range"
                    min={0}
                    max={videoDuration}
                    step="0.01"
                    defaultValue={0}
                    disabled={videoDuration <= 0}
                    aria-label="视频进度"
                    onChange={(event) => {
                        if (!videoRef.current) return;
                        const time = event.currentTarget.valueAsNumber;
                        videoRef.current.currentTime = time;
                        updateProgress(time, videoDuration);
                    }}
                    onPointerUp={() => videoRef.current?.focus({ preventScroll: true })}
                    className="pointer-events-auto block h-1 w-full cursor-pointer appearance-none rounded-full focus-visible:outline-none [&::-moz-range-thumb]:size-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-white [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
                    style={{ background: "linear-gradient(to right, var(--brand-accent) var(--video-progress, 0%), rgba(255,255,255,0.35) 0)" }}
                />
            </div>
        </div>
    );
}

function AudioNodeContent({ node, theme }: NodeContentRendererProps) {
    if (!node.metadata?.content)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2" style={{ color: theme.node.placeholder }}>
                <Music2 className="size-7 opacity-35" />
                <span className="text-sm">空音频节点</span>
            </div>
        );
    return (
        <div className="flex h-full w-full flex-col justify-center gap-3 px-4" style={{ background: theme.node.fill, color: theme.node.text }}>
            <div className="flex min-w-0 items-center gap-2 text-sm opacity-70">
                <Music2 className="size-4 shrink-0" />
                <span className="truncate">{node.title || "音频"}</span>
            </div>
            <audio src={node.metadata.content} controls className="w-full" data-canvas-no-zoom />
        </div>
    );
}

function ImageContent({
    node,
    scale,
    isBatchRoot,
    batchCount,
    batchExpanded,
    batchOpening,
    batchRecovering,
    onToggleBatch,
    onSetBatchPrimary,
    onResize,
    media,
}: {
    node: CanvasNodeData;
    scale: number;
    isBatchRoot: boolean;
    batchCount: number;
    batchExpanded: boolean;
    batchOpening: boolean;
    batchRecovering: boolean;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: () => void;
    onResize?: CanvasNodeProps["onResize"];
    media?: ReactNode;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const projectId = useParams<{ id: string }>().id;
    const isBatchChild = Boolean(node.metadata?.batchRootId);
    const content = node.metadata?.content || "";
    const storageKey = node.metadata?.storageKey;
    const previewKey = `canvas-node:${projectId}:${node.id}`;
    const previewSource = `${node.metadata?.primaryImageId || ""}:${node.metadata?.imageTaskResultId || ""}:${storageKey || content}`;
    const hasNaturalSize = Boolean(node.metadata?.naturalWidth && node.metadata?.naturalHeight);

    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision, getImagePreviewRevision);

    const imageSource = pickImageSource({
        previewUrl: hasNaturalSize ? previewUrlFor(previewKey, previewSource) : undefined,
        originalUrl: content,
        naturalWidth: node.metadata?.naturalWidth,
        naturalHeight: node.metadata?.naturalHeight,
        renderedWidth: node.width,
        renderedHeight: node.height,
        scale,
    });

    return (
        <BatchFrame batchCount={isBatchRoot ? batchCount : 0} batchExpanded={batchExpanded} batchOpening={batchOpening} batchRecovering={batchRecovering} onToggleBatch={onToggleBatch}>
            <div className="relative h-full w-full overflow-hidden rounded-3xl">
                {media ?? (
                    <img
                        src={imageSource}
                        alt={node.title}
                        draggable={false}
                        onLoad={(event) => {
                            const image = event.currentTarget;
                            if (imageSource === content && image.currentSrc === image.src) onResize?.(node.id, image.naturalWidth, image.naturalHeight, undefined, node);
                        }}
                        onDragStart={(event) => event.preventDefault()}
                        className={`pointer-events-none block h-full w-full select-none ${node.metadata?.freeResize ? "object-fill" : "object-contain"}`}
                    />
                )}
                {!media && !node.metadata?.annotationDocument && node.metadata?.annotations?.length ? (
                    <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${node.metadata.naturalWidth || node.width} ${node.metadata.naturalHeight || node.height}`} preserveAspectRatio={node.metadata.freeResize ? "none" : "xMidYMid meet"} aria-hidden="true">
                        {node.metadata.annotations.map((annotation) => renderImageAnnotation(annotation))}
                    </svg>
                ) : null}
            </div>
            {isBatchRoot ? (
                <button
                    type="button"
                    className="canvas-glass-control absolute right-2.5 top-2.5 z-30 flex h-8 items-center justify-center gap-1 rounded-full border px-2.5 text-xs font-semibold transition hover:scale-[1.02]"
                    style={{ background: `${theme.toolbar.panel}d9`, borderColor: `${theme.toolbar.border}cc`, color: theme.node.text }}
                    aria-label={batchExpanded ? "图片组已展开" : "图片组已收起"}
                    onClick={(event) => {
                        event.stopPropagation();
                        onToggleBatch?.();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <span className="leading-none text-[var(--brand-accent)]">{batchCount}</span>
                    <ChevronRight className={`size-3.5 opacity-55 transition-transform ${batchExpanded ? "rotate-90" : ""}`} />
                </button>
            ) : null}
            {isBatchChild ? (
                <button
                    type="button"
                    className="canvas-glass-control absolute right-3 top-3 z-30 flex h-9 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium opacity-0 transition group-hover/batch:opacity-100 hover:scale-[1.02]"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onClick={(event) => {
                        event.stopPropagation();
                        onSetBatchPrimary?.();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <Star className="size-3.5 text-[var(--brand-accent)]" />
                    设为主图
                </button>
            ) : null}
        </BatchFrame>
    );
}

function renderImageAnnotation(annotation: CanvasDraftElement) {
    if (annotation.type === "text" && annotation.text) return <text key={annotation.id} x={annotation.x} y={annotation.y} fill={annotation.color} fontSize={annotation.size} opacity={annotation.opacity} dominantBaseline="hanging">{annotation.text}</text>;
    const points = annotation.points || [];
    if (!points.length) return null;
    const path = points.map((point, index) => `${index ? "L" : "M"}${point.x} ${point.y}`).join(" ");
    return <path key={annotation.id} d={points.length === 1 ? `${path} l0.01 0` : path} fill="none" stroke={annotation.color} strokeWidth={annotation.size} strokeOpacity={annotation.opacity} strokeLinecap="round" strokeLinejoin="round" />;
}

function ImageInfoBar({ node }: { node: CanvasNodeData }) {
    const width = Math.round(node.metadata?.naturalWidth || node.width);
    const height = Math.round(node.metadata?.naturalHeight || node.height);
    const size = formatBytes(node.metadata?.bytes || 0);
    return (
        <div className="pointer-events-none absolute bottom-3 right-3 z-40 max-w-[calc(100%-24px)]">
            <span className="max-w-full truncate rounded-md bg-black/55 px-2 py-1 text-[11px] font-medium leading-none text-white backdrop-blur-sm">
                {width} x {height}
                {size ? ` · ${size}` : ""}
            </span>
        </div>
    );
}

function BatchFrame({ batchCount, batchExpanded, batchOpening, batchRecovering, onToggleBatch, children }: { batchCount: number; batchExpanded: boolean; batchOpening: boolean; batchRecovering: boolean; onToggleBatch?: () => void; children: ReactNode }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const isBatchRoot = batchCount > 1;
    return (
        <div
            className="group/batch relative h-full w-full overflow-visible"
            onDoubleClick={
                isBatchRoot
                    ? (event) => {
                        event.stopPropagation();
                        onToggleBatch?.();
                    }
                    : undefined
            }
        >
            {isBatchRoot ? (
                <div className="pointer-events-none absolute inset-0 overflow-visible">
                    {Array.from({ length: Math.min(batchCount - 1, 5) }).map((_, index) => (
                        <div
                            key={index}
                            className="absolute rounded-[inherit] border shadow-[0_14px_34px_rgba(68,64,60,.16)] transition-all duration-300 group-hover/batch:translate-x-2"
                            style={{
                                inset: 0,
                                background: `linear-gradient(135deg, ${theme.node.panel}, ${theme.node.fill})`,
                                borderColor: theme.node.stroke,
                                opacity: batchExpanded && !batchOpening ? 0.34 : 1,
                                transform:
                                    batchOpening || batchRecovering ? `translate(${54 + index * 22}px, ${20 + index * 12}px) rotate(${8 + index * 5}deg) scale(.98)` : `translate(${34 + index * 18}px, ${14 + index * 10}px) rotate(${6 + index * 4}deg)`,
                                zIndex: -index - 1,
                            }}
                        />
                    ))}
                </div>
            ) : null}
            {children}
        </div>
    );
}
function ResizeHandle({ corner, onPointerDown }: { corner: ResizeCorner; onPointerDown: (event: React.PointerEvent, corner: ResizeCorner) => void }) {
    const positionClass = {
        "top-left": "-left-[14px] -top-[14px] cursor-nwse-resize",
        "top-right": "-right-[14px] -top-[14px] cursor-nesw-resize",
        "bottom-left": "-bottom-[14px] -left-[14px] cursor-nesw-resize",
        "bottom-right": "-bottom-[14px] -right-[14px] cursor-nwse-resize",
    }[corner];

    return <div className={`absolute z-50 size-7 touch-none ${positionClass}`} onPointerDown={(event) => onPointerDown(event, corner)} />;
}

function ConnectionHandleDot({ side, visible, onPointerDown }: { side: "left" | "right"; visible: boolean; onPointerDown: (event: React.PointerEvent) => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <div
            className={`canvas-handle-group absolute top-1/2 z-30 flex size-12 -translate-y-1/2 cursor-crosshair items-center justify-center transition-opacity duration-150 ${side === "left" ? "-left-6" : "-right-6"
                } ${visible ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"}`}
            onPointerDown={onPointerDown}
        >
            <div className="canvas-handle-dot size-3 rounded-full border-2" style={{ background: theme.node.panel, borderColor: theme.node.muted }} />
        </div>
    );
}

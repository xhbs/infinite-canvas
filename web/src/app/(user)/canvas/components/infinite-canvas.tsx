"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { canvasThemes, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { ViewportTransform } from "../types";
import type { CanvasAlignmentGuides } from "../utils/canvas-alignment";

type InfiniteCanvasProps = {
    containerRef: React.RefObject<HTMLDivElement | null>;
    viewport: ViewportTransform;
    tool: "select" | "pan";
    backgroundMode?: CanvasBackgroundMode;
    alignmentGuides?: CanvasAlignmentGuides;
    onViewportChange: (viewport: ViewportTransform) => void;
    onCanvasPointerDown?: (event: React.PointerEvent<HTMLDivElement>) => void;
    onTouchGestureStart?: () => void;
    onCanvasDeselect?: () => void;
    onCanvasDoubleClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
    onContextMenu?: (event: React.MouseEvent) => void;
    onDrop?: (event: React.DragEvent<HTMLDivElement>) => void;
    children: React.ReactNode;
};

export function InfiniteCanvas({ containerRef, viewport, tool, backgroundMode = "lines", alignmentGuides = {}, onViewportChange, onCanvasPointerDown, onTouchGestureStart, onCanvasDeselect, onCanvasDoubleClick, onContextMenu, onDrop, children }: InfiniteCanvasProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const panState = useRef({
        isPanning: false,
        pointerId: -1,
        startX: 0,
        startY: 0,
        initialX: 0,
        initialY: 0,
        hasMoved: false,
        startedOnBackground: false,
    });
    const viewportRef = useRef(viewport);
    const callbacksRef = useRef({ onViewportChange, onCanvasDeselect });
    const touchesRef = useRef(new Map<number, { x: number; y: number }>());
    const pinchRef = useRef<{ distance: number; worldX: number; worldY: number; scale: number } | null>(null);
    const frameRef = useRef<number | null>(null);
    const nextViewportRef = useRef<ViewportTransform | null>(null);
    const [isSpacePressed, setIsSpacePressed] = useState(false);
    const [isPanning, setIsPanning] = useState(false);

    useLayoutEffect(() => {
        viewportRef.current = viewport;
    }, [viewport]);

    useLayoutEffect(() => {
        callbacksRef.current = { onViewportChange, onCanvasDeselect };
    }, [onViewportChange, onCanvasDeselect]);

    const flushViewport = useCallback(() => {
        if (frameRef.current) cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
        if (nextViewportRef.current) {
            callbacksRef.current.onViewportChange(nextViewportRef.current);
            nextViewportRef.current = null;
        }
    }, []);

    const queueViewport = useCallback((next: ViewportTransform) => {
        viewportRef.current = next;
        nextViewportRef.current = next;
        if (!frameRef.current) frameRef.current = requestAnimationFrame(flushViewport);
    }, [flushViewport]);

    const startPinch = useCallback(() => {
        const [first, second] = [...touchesRef.current.values()];
        const rect = containerRef.current?.getBoundingClientRect();
        if (!first || !second || !rect) return;
        const current = viewportRef.current;
        pinchRef.current = {
            distance: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)),
            worldX: ((first.x + second.x) / 2 - rect.left - current.x) / current.k,
            worldY: ((first.y + second.y) / 2 - rect.top - current.y) / current.k,
            scale: current.k,
        };
        panState.current.isPanning = false;
        setIsPanning(true);
    }, [containerRef]);

    useEffect(
        () => () => {
            if (frameRef.current) cancelAnimationFrame(frameRef.current);
        },
        [],
    );

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.code !== "Space") return;
            const target = event.target instanceof Element ? event.target : null;
            if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement || target?.closest("[contenteditable='true']")) return;
            event.preventDefault();
            setIsSpacePressed(true);
        };

        const handleKeyUp = (event: KeyboardEvent) => {
            if (event.code === "Space") {
                const target = event.target instanceof Element ? event.target : null;
                if (!(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement || target?.closest("[contenteditable='true']"))) event.preventDefault();
                setIsSpacePressed(false);
            }
        };

        const handleBlur = () => {
            setIsSpacePressed(false);
            panState.current.isPanning = false;
            touchesRef.current.clear();
            pinchRef.current = null;
            if (frameRef.current) cancelAnimationFrame(frameRef.current);
            frameRef.current = null;
            nextViewportRef.current = null;
            setIsPanning(false);
            document.body.style.cursor = "";
        };

        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);
        window.addEventListener("blur", handleBlur);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("keyup", handleKeyUp);
            window.removeEventListener("blur", handleBlur);
            document.body.style.cursor = "";
        };
    }, []);

    const handleWheel = (event: React.WheelEvent<HTMLDivElement> | WheelEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        if (event instanceof WheelEvent) {
            if (!event.ctrlKey || !containerRef.current?.contains(target)) return;
            event.preventDefault();
            event.stopPropagation();
        } else if (target?.closest("[data-canvas-no-zoom],.ant-modal,.ant-popover,.ant-dropdown,.ant-select-dropdown,.ant-picker-dropdown")) return;

        const delta = -event.deltaY;
        const factor = Math.pow(1.1, delta / 100);
        const newScale = Math.min(Math.max(viewport.k * factor, 0.05), 5);
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;

        const mouseX = event.clientX - rect.left;
        const mouseY = event.clientY - rect.top;
        const worldX = (mouseX - viewport.x) / viewport.k;
        const worldY = (mouseY - viewport.y) / viewport.k;

        onViewportChange({
            x: mouseX - worldX * newScale,
            y: mouseY - worldY * newScale,
            k: newScale,
        });
    };

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target || !event.currentTarget.contains(target)) return;
        if (!target.closest("[data-canvas-drag-handle]") && target.closest("[data-canvas-no-zoom],[data-connection-create-menu],input,textarea,select,label,[role='button'],[role='slider'],.ant-select,.ant-segmented,[contenteditable='true']")) return;
        if (target.closest("button,a") && !target.closest("[data-canvas-drag-handle]")) return;
        const temporaryTool = isSpacePressed;
        const activeTool = temporaryTool ? (tool === "select" ? "pan" : "select") : tool;
        const isBackgroundClick = !target?.closest("[data-node-id],[data-connection-id]");
        const isTouch = event.pointerType === "touch";
        if (isTouch) {
            touchesRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (touchesRef.current.size >= 2) {
                event.preventDefault();
                event.stopPropagation();
                if (touchesRef.current.size === 2) {
                    onTouchGestureStart?.();
                    flushViewport();
                    startPinch();
                }
                // Taking capture from a node ends its drag/resize before the pinch starts.
                for (const pointerId of touchesRef.current.keys()) event.currentTarget.setPointerCapture(pointerId);
                return;
            }
        }
        const shouldPan = event.button === 1 || (event.button === 0 && (activeTool === "pan" || isTouch && isBackgroundClick));
        if (event.button === 0 && isBackgroundClick && document.activeElement instanceof HTMLElement && (document.activeElement.isContentEditable || document.activeElement instanceof HTMLMediaElement)) document.activeElement.blur();

        if (shouldPan) {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.setPointerCapture(event.pointerId);
            panState.current = {
                isPanning: true,
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                initialX: viewportRef.current.x,
                initialY: viewportRef.current.y,
                hasMoved: false,
                startedOnBackground: isBackgroundClick,
            };
            setIsPanning(true);
            document.body.style.cursor = "grabbing";
            return;
        }

        if (event.button === 0 && isBackgroundClick) {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            onCanvasPointerDown?.(event);
        }
    };

    const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("[data-canvas-no-zoom],[data-node-id],[data-connection-id],[data-connection-create-menu]")) return;
        onCanvasDoubleClick?.(event);
    };

    const handlePointerEnd = useCallback((event: PointerEvent) => {
        const wasTouch = touchesRef.current.delete(event.pointerId);
        if (wasTouch && pinchRef.current) {
            flushViewport();
            if (event.type === "pointerup" && touchesRef.current.size >= 2) {
                startPinch();
                return;
            }
            pinchRef.current = null;
            const remaining = [...touchesRef.current.entries()][0];
            if (event.type === "pointerup" && remaining) {
                const [pointerId, point] = remaining;
                panState.current = { isPanning: true, pointerId, startX: point.x, startY: point.y, initialX: viewportRef.current.x, initialY: viewportRef.current.y, hasMoved: true, startedOnBackground: false };
                return;
            }
            touchesRef.current.clear();
        } else if (!panState.current.isPanning || panState.current.pointerId !== event.pointerId) return;

        flushViewport();
        if (event.type === "pointerup" && !panState.current.hasMoved && panState.current.startedOnBackground) callbacksRef.current.onCanvasDeselect?.();
        panState.current.isPanning = false;
        setIsPanning(false);
        document.body.style.cursor = "";
    }, [flushViewport, startPinch]);

    useEffect(() => {
        const handlePointerMove = (event: PointerEvent) => {
            if (touchesRef.current.has(event.pointerId)) {
                touchesRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
                const pinch = pinchRef.current;
                const [first, second] = [...touchesRef.current.values()];
                const rect = containerRef.current?.getBoundingClientRect();
                if (pinch && first && second && rect) {
                    const k = Math.min(5, Math.max(0.05, pinch.scale * Math.hypot(second.x - first.x, second.y - first.y) / pinch.distance));
                    queueViewport({ x: (first.x + second.x) / 2 - rect.left - pinch.worldX * k, y: (first.y + second.y) / 2 - rect.top - pinch.worldY * k, k });
                    return;
                }
            }
            if (!panState.current.isPanning || panState.current.pointerId !== event.pointerId) return;
            if (event.buttons === 0) {
                handlePointerEnd(event);
                return;
            }
            const dx = event.clientX - panState.current.startX;
            const dy = event.clientY - panState.current.startY;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                panState.current.hasMoved = true;
            }

            queueViewport({
                x: panState.current.initialX + dx,
                y: panState.current.initialY + dy,
                k: viewportRef.current.k,
            });
        };

        window.addEventListener("pointermove", handlePointerMove);
        window.addEventListener("pointerup", handlePointerEnd, true);
        window.addEventListener("pointercancel", handlePointerEnd, true);
        return () => {
            window.removeEventListener("pointermove", handlePointerMove);
            window.removeEventListener("pointerup", handlePointerEnd, true);
            window.removeEventListener("pointercancel", handlePointerEnd, true);
        };
    }, [containerRef, handlePointerEnd, queueViewport]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        const preventWheelScroll = (event: WheelEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("[data-canvas-no-zoom],.ant-modal,.ant-popover,.ant-dropdown,.ant-select-dropdown,.ant-picker-dropdown")) return;
            event.preventDefault();
        };
        container.addEventListener("wheel", preventWheelScroll, { passive: false });
        document.addEventListener("wheel", handleWheel, { capture: true, passive: false });
        return () => {
            container.removeEventListener("wheel", preventWheelScroll);
            document.removeEventListener("wheel", handleWheel, true);
        };
    }, [containerRef, handleWheel]);

    const temporaryTool = isSpacePressed;
    const activeTool = temporaryTool ? (tool === "select" ? "pan" : "select") : tool;
    const cursor = isPanning ? "grabbing" : activeTool === "pan" ? "grab" : undefined;

    return (
        <div
            ref={containerRef}
            className={`canvas-viewport relative h-full w-full touch-none select-none overflow-hidden ${activeTool === "pan" || isPanning ? "[&_*]:!cursor-[inherit]" : ""}`}
            style={{ background: theme.canvas.background, cursor }}
            onPointerDownCapture={handlePointerDown}
            onLostPointerCapture={(event) => { if (event.target === event.currentTarget) handlePointerEnd(event.nativeEvent); }}
            onDoubleClick={handleDoubleClick}
            onWheel={handleWheel}
            onContextMenu={onContextMenu}
            onDragOver={(event) => event.preventDefault()}
            onDrop={onDrop}
        >
            <div aria-hidden="true" className="canvas-ambient-glow pointer-events-none absolute inset-0" />
            <CanvasGrid viewport={viewport} mode={backgroundMode} />
            {typeof alignmentGuides.vertical === "number" ? (
                <div
                    className="pointer-events-none absolute inset-y-0 z-[90] w-px opacity-85"
                    style={{
                        left: viewport.x + alignmentGuides.vertical * viewport.k,
                        backgroundImage: "repeating-linear-gradient(to bottom, var(--brand-accent) 0 5px, transparent 5px 10px)",
                        boxShadow: "0 0 8px color-mix(in srgb, var(--brand-accent) 55%, transparent)",
                    }}
                />
            ) : null}
            {typeof alignmentGuides.horizontal === "number" ? (
                <div
                    className="pointer-events-none absolute inset-x-0 z-[90] h-px opacity-85"
                    style={{
                        top: viewport.y + alignmentGuides.horizontal * viewport.k,
                        backgroundImage: "repeating-linear-gradient(to right, var(--brand-accent) 0 5px, transparent 5px 10px)",
                        boxShadow: "0 0 8px color-mix(in srgb, var(--brand-accent) 55%, transparent)",
                    }}
                />
            ) : null}
            <div
                className="absolute origin-top-left"
                style={{ transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})`, "--canvas-inverse-scale": 1 / viewport.k } as React.CSSProperties}
            >
                {children}
            </div>
        </div>
    );
}

function CanvasGrid({ viewport, mode }: { viewport: ViewportTransform; mode: CanvasBackgroundMode }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    if (mode === "blank") return null;

    let step = 48;
    while (step * viewport.k < 20) step *= 4;
    const gridSize = step * viewport.k;
    const x = viewport.x % gridSize;
    const y = viewport.y % gridSize;
    const dotSize = viewport.k < 0.25 ? 1.25 : 1.35;
    const backgroundImage =
        mode === "dots" ? `radial-gradient(circle, ${theme.canvas.dot} ${dotSize}px, transparent ${dotSize + 0.2}px)` : `linear-gradient(${theme.canvas.line} 1px, transparent 1px), linear-gradient(90deg, ${theme.canvas.line} 1px, transparent 1px)`;

    return (
        <div
            className="pointer-events-none absolute inset-0 opacity-75 transition-opacity duration-300"
            style={{
                backgroundImage,
                backgroundSize: `${gridSize}px ${gridSize}px`,
                backgroundPosition: `${x}px ${y}px`,
            }}
        />
    );
}

export type CanvasColorTheme = "light" | "dark";
export type CanvasBackgroundMode = "dots" | "lines" | "blank";

export const canvasThemes = {
    light: {
        effects: { blue: "#55b9ed", ice: "#b7e8ff", glint: "#ffffff" },
        canvas: {
            background: "#f5f6f7",
            dot: "rgba(97,103,108,.16)",
            line: "rgba(97,103,108,.07)",
            selectionStroke: "#247eae",
            selectionFill: "rgba(36,126,174,.08)",
        },
        node: {
            label: "#6e777e",
            fill: "#eceff1",
            panel: "#fcfcfd",
            stroke: "#d9dde0",
            activeStroke: "#247eae",
            placeholder: "#8a9298",
            text: "#252a2e",
            muted: "#6e777e",
            faint: "#92999f",
        },
        toolbar: {
            panel: "rgba(252,252,253,.94)",
            border: "#d9dde0",
            item: "#3b4247",
            itemHover: "#eceff1",
            activeBg: "rgba(36,126,174,.12)",
            activeText: "#176f9a",
        },
    },
    dark: {
        effects: { blue: "#7dccf5", ice: "#c1edff", glint: "#f5fcff" },
        canvas: {
            background: "#15191d",
            dot: "rgba(224,230,234,.16)",
            line: "rgba(224,230,234,.07)",
            selectionStroke: "#c1edff",
            selectionFill: "rgba(100,184,232,.12)",
        },
        node: {
            label: "#c4cbd0",
            fill: "#20252a",
            panel: "#1b2024",
            stroke: "#363d43",
            activeStroke: "#c1edff",
            placeholder: "#90999f",
            text: "#e8ebee",
            muted: "#a8afb5",
            faint: "#777f85",
        },
        toolbar: {
            panel: "rgba(34,39,44,.94)",
            border: "#363d43",
            item: "#d6dadd",
            itemHover: "#252b30",
            activeBg: "rgba(100,184,232,.16)",
            activeText: "#8fd7ff",
        },
    },
} as const;

export type CanvasTheme = (typeof canvasThemes)[CanvasColorTheme];

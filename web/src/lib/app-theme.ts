import type { CSSProperties } from "react";
import type { ThemeConfig } from "antd";
import { theme as antdTheme } from "antd";

const neutral = {
    light: {
        primary: "#176f9a",
        primaryHover: "#125b80",
        primaryText: "#ffffff",
        menuBg: "#eceff1",
        menuText: "#176f9a",
        selectActiveBg: "#eceff1",
        selectSelectedBg: "rgba(36, 126, 174, 0.12)",
        selectText: "#176f9a",
        tableSelectedBg: "rgba(36, 126, 174, 0.09)",
        tableSelectedHoverBg: "rgba(36, 126, 174, 0.14)",
    },
    dark: {
        primary: "#64b8e8",
        primaryHover: "#9bdcff",
        primaryText: "#10202b",
        menuBg: "#252b30",
        menuText: "#c1edff",
        selectActiveBg: "#252b30",
        selectSelectedBg: "rgba(100, 184, 232, 0.16)",
        selectText: "#c1edff",
        tableSelectedBg: "rgba(100, 184, 232, 0.11)",
        tableSelectedHoverBg: "rgba(100, 184, 232, 0.16)",
    },
};

export const adminLayoutStyle = {
    siderWidth: 232,
    headerHeight: 56,
    brandHeight: 56,
    menu: { borderInlineEnd: 0, padding: "18px 12px", fontSize: 15 } satisfies CSSProperties,
    menuItem: { height: 44, lineHeight: "44px", marginBlock: 4, borderRadius: 8 } satisfies CSSProperties,
};

export function getAntThemeConfig(dark: boolean): ThemeConfig {
    const color = dark ? neutral.dark : neutral.light;

    return {
        algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        cssVar: { key: dark ? "infinite-canvas-dark" : "infinite-canvas-light" },
        token: {
            colorPrimary: color.primary,
            colorInfo: color.primary,
            colorLink: color.primary,
            colorLinkHover: color.primaryHover,
            colorLinkActive: color.primary,
            colorTextLightSolid: color.primaryText,
            borderRadius: 10,
            borderRadiusLG: 14,
            ...(dark
                ? {
                      colorBgLayout: "#15191d",
                      colorBgContainer: "#1e2328",
                      colorBgElevated: "#22272c",
                      colorBorder: "rgba(224, 230, 234, 0.1)",
                      colorBorderSecondary: "rgba(224, 230, 234, 0.07)",
                      colorText: "#e8ebee",
                      colorTextSecondary: "#a8afb5",
                      colorFillTertiary: "#252b30",
                      controlOutline: "rgba(100, 184, 232, 0.28)",
                  }
                : {
                      colorBgLayout: "#f5f6f7",
                      colorBgContainer: "#fcfcfd",
                      colorBgElevated: "#fcfcfd",
                      colorBorder: "rgba(52, 59, 65, 0.1)",
                      colorBorderSecondary: "rgba(52, 59, 65, 0.06)",
                      colorText: "#252a2e",
                      colorTextSecondary: "#6e777e",
                      colorFillTertiary: "#eceff1",
                      controlOutline: "rgba(36, 126, 174, 0.24)",
                  }),
        },
        components: {
            Button: {
                primaryShadow: "none",
            },
            Menu: {
                itemActiveBg: color.menuBg,
                itemHoverBg: color.menuBg,
                itemSelectedBg: color.menuBg,
                itemSelectedColor: color.menuText,
                darkItemHoverBg: neutral.dark.menuBg,
                darkItemSelectedBg: neutral.dark.menuBg,
                darkItemSelectedColor: neutral.dark.menuText,
            },
            Select: {
                optionActiveBg: color.selectActiveBg,
                optionSelectedBg: color.selectSelectedBg,
                optionSelectedColor: color.selectText,
            },
            Table: {
                rowSelectedBg: color.tableSelectedBg,
                rowSelectedHoverBg: color.tableSelectedHoverBg,
            },
        },
    };
}

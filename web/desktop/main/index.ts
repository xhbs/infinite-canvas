import { app, BrowserWindow, dialog, Menu, shell } from "electron";
import { appendFileSync, mkdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CredentialVault } from "./credential-vault";
import { registerIpcHandlers } from "./ipc";
import { DesktopNetwork } from "./network";
import { DesktopMcpServer } from "./mcp";
import type { CanvasDatabase as CanvasDatabaseInstance } from "./database";

const rendererUrl = process.env.ELECTRON_RENDERER_URL;
const rendererFile = path.resolve(__dirname, "../renderer/index.html");

app.setName("Infinite Canvas");
Menu.setApplicationMenu(null);
const startupLogPath = path.join(process.env.TEMP || process.env.TMP || process.cwd(), "infinite-canvas-desktop-startup.log");
const logStartupError = (error: unknown) => {
    const detail = error instanceof Error ? error.stack || error.message : String(error);
    console.error("Infinite Canvas desktop startup failed", detail);
    appendFileSync(startupLogPath, `${new Date().toISOString()}\n${detail}\n\n`, "utf8");
};
process.on("uncaughtException", logStartupError);
process.on("unhandledRejection", logStartupError);
const userDataDirectory = path.join(
    process.env.LOCALAPPDATA || path.resolve(app.getPath("appData"), "..", "Local"),
    "InfiniteCanvas",
);
mkdirSync(userDataDirectory, { recursive: true });
try {
    app.setPath("userData", userDataDirectory);
} catch (error) {
    logStartupError(error);
    throw error;
}

let mainWindow: BrowserWindow | null = null;
let database: CanvasDatabaseInstance | null = null;
let mcp: DesktopMcpServer | null = null;
let allowClose = false;
let resolveFlushAck: ((saved: boolean) => void) | null = null;

function isTrustedUrl(value: string) {
    if (rendererUrl) {
        try {
            return new URL(value).origin === new URL(rendererUrl).origin;
        } catch {
            return false;
        }
    }
    try {
        return path.resolve(fileURLToPath(value)) === rendererFile;
    } catch {
        return false;
    }
}

function flushBeforeClose(window: BrowserWindow, event: Electron.Event) {
    if (allowClose) return;
    event.preventDefault();
    let settled = false;
    const finish = (saved: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveFlushAck = null;
        if (saved) {
            allowClose = true;
            window.close();
            return;
        }
        void dialog.showMessageBox(window, {
            type: "warning",
            title: "画布保存失败",
            message: "关闭前保存未能确认。",
            detail: "继续退出可能丢失最近的画布修改。",
            buttons: ["留在应用", "仍然退出"],
            defaultId: 0,
            cancelId: 0,
        }).then(({ response }) => {
            if (response !== 1) return;
            allowClose = true;
            window.close();
        });
    };
    const timer = setTimeout(() => finish(false), 8_000);
    resolveFlushAck = finish;
    window.webContents.send("desktop:lifecycle:flush");
}

async function createWindow() {
    const userDataDirectory = app.getPath("userData");
    await mkdir(userDataDirectory, { recursive: true });
    const { CanvasDatabase } = await import("./database");
    database = new CanvasDatabase(userDataDirectory);
    await database.initialize();
    const credentials = new CredentialVault(path.join(userDataDirectory, "credentials.json"));
    await credentials.initialize();
    const network = new DesktopNetwork(database, credentials);

    mainWindow = new BrowserWindow({
        width: 1440,
        height: 920,
        minWidth: 1080,
        minHeight: 700,
        backgroundColor: "#101114",
        titleBarStyle: "hidden",
        titleBarOverlay: { color: "#101114", symbolColor: "#e5e7eb", height: 32 },
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.resolve(__dirname, "../preload/index.cjs"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            webviewTag: false,
        },
    });

    mcp = new DesktopMcpServer(mainWindow, app.getVersion());
    registerIpcHandlers(mainWindow, database, credentials, network, mcp, (saved) => resolveFlushAck?.(saved));
    await mcp.start();
    mainWindow.webContents.on("will-navigate", (event, url) => {
        if (!isTrustedUrl(url)) event.preventDefault();
    });
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith("https://")) void shell.openExternal(url);
        return { action: "deny" };
    });
    mainWindow.on("close", (event) => flushBeforeClose(mainWindow!, event));
    mainWindow.on("closed", () => {
        mainWindow = null;
    });

    if (rendererUrl) await mainWindow.loadURL(rendererUrl);
    else await mainWindow.loadFile(rendererFile);
}

if (!app.requestSingleInstanceLock()) app.quit();
else void app.whenReady().then(createWindow).catch((error: unknown) => {
    logStartupError(error);
    const message = error instanceof Error ? error.message : "桌面应用初始化失败";
    void dialog.showErrorBox("Infinite Canvas 启动失败", message);
    app.quit();
});

app.on("second-instance", () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.show();
    mainWindow?.focus();
});

app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
});

app.on("window-all-closed", () => {
    app.quit();
});

app.on("will-quit", () => {
    mcp?.stop();
    database?.close();
});

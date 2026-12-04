import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const stageDirectory = resolve(webRoot, ".desktop-package");
const outputDirectory = resolve(webRoot, "out");
const sqliteDirectory = resolve(webRoot, "node_modules/better-sqlite3");
const packageInfo = JSON.parse(readFileSync(resolve(webRoot, "package.json"), "utf8")) as {
    version: string;
};
const electronInfo = JSON.parse(readFileSync(resolve(webRoot, "node_modules/electron/package.json"), "utf8")) as {
    version: string;
};

rmSync(stageDirectory, { recursive: true, force: true });
mkdirSync(stageDirectory, { recursive: true });
cpSync(outputDirectory, resolve(stageDirectory, "out"), { recursive: true });

const stagedSqliteDirectory = resolve(stageDirectory, "node_modules/better-sqlite3");
mkdirSync(dirname(stagedSqliteDirectory), { recursive: true });
cpSync(resolve(sqliteDirectory, "lib"), resolve(stagedSqliteDirectory, "lib"), { recursive: true });
mkdirSync(resolve(stagedSqliteDirectory, "prebuilds"), { recursive: true });
copyFileSync(
    resolve(sqliteDirectory, "prebuilds/win32-x64.node"),
    resolve(stagedSqliteDirectory, "prebuilds/win32-x64.node"),
);
copyFileSync(resolve(sqliteDirectory, "package.json"), resolve(stagedSqliteDirectory, "package.json"));
copyFileSync(resolve(sqliteDirectory, "LICENSE"), resolve(stagedSqliteDirectory, "LICENSE"));

writeFileSync(
    resolve(stageDirectory, "package.json"),
    JSON.stringify(
        {
            name: "infinite-canvas-desktop",
            version: packageInfo.version,
            main: "out/main/index.js",
            build: {
                appId: "com.infinitecanvas.desktop",
                productName: "无限画布",
                electronVersion: electronInfo.version,
                electronLanguages: ["zh-CN", "en-US"],
                directories: { output: "../release" },
                asarUnpack: ["node_modules/better-sqlite3/prebuilds/win32-x64.node"],
                files: [
                    "out/**",
                    {
                        from: "node_modules/better-sqlite3",
                        to: "node_modules/better-sqlite3",
                        filter: ["package.json", "LICENSE", "lib/**", "prebuilds/**"],
                    },
                ],
                win: { target: [{ target: "nsis", arch: ["x64"] }] },
                nsis: {
                    oneClick: false,
                    allowToChangeInstallationDirectory: true,
                    perMachine: false,
                    deleteAppDataOnUninstall: false,
                    createDesktopShortcut: true,
                    createStartMenuShortcut: true,
                },
            },
        },
        null,
        4,
    ),
    "utf8",
);

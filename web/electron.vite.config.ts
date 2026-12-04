import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
    main: {
        plugins: [externalizeDepsPlugin({ exclude: ["@modelcontextprotocol/sdk", "nanoid", "zod"] })],
        build: {
            rolldownOptions: {
                input: resolve(webRoot, "desktop/main/index.ts"),
            },
        },
    },
    preload: {
        plugins: [externalizeDepsPlugin()],
        build: {
            rolldownOptions: {
                input: resolve(webRoot, "desktop/preload/index.ts"),
                output: {
                    format: "cjs",
                    entryFileNames: "index.cjs",
                },
            },
        },
    },
    renderer: {
        root: resolve(webRoot, "desktop/renderer"),
        resolve: {
            alias: {
                "@": resolve(webRoot, "src"),
            },
        },
        plugins: [react()],
        build: {
            rolldownOptions: {
                input: resolve(webRoot, "desktop/renderer/index.html"),
            },
        },
    },
});

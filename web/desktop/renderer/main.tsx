import React from "react";
import { createRoot } from "react-dom/client";
import "antd/dist/reset.css";
import "@/app/globals.css";
import { installDesktopFetchTransport } from "@/services/desktop-network";

import { DesktopApp } from "./desktop-app";

installDesktopFetchTransport();

const root = document.getElementById("root");
if (!root) throw new Error("桌面应用入口不存在");

createRoot(root).render(
    <React.StrictMode>
        <DesktopApp />
    </React.StrictMode>,
);

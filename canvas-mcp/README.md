# Infinite Canvas MCP

这是独立服务器版的可选 MCP 服务，不需要桌面窗口或第三方 npm 依赖。服务使用 MCP Streamable HTTP，监听 `3213/mcp`，客户端需配置 Bearer `CANVAS_MCP_TOKEN`。画布 API 使用 `CANVAS_API_TOKEN` 访问。

必需环境变量如下。`CANVAS_API_URL` 是不带 `/api` 的 Go 服务地址，`CANVAS_WEB_URL` 是网页根地址，`CANVAS_MCP_TOKEN` 是 MCP 客户端凭据，`CANVAS_API_TOKEN` 是 Go API Bearer 凭据。`CANVAS_IMPORT_ROOT` 可选，设置后 `import_image_path` 只读取该共享目录内的图片。

运行服务可执行 `node server.mjs`，或从本目录构建容器。标准 MCP 客户端连接地址为 `http://<host>:3213/mcp`，传输鉴权头为 `Authorization: Bearer <CANVAS_MCP_TOKEN>`。

`list_canvases`、`open_canvas` 和 `create_canvas` 通过项目 API 操作项目。其他画布工具提交到项目的 `operations` API。`import_image_path` 读取共享目录里的 PNG、JPEG、WebP、GIF 或 AVIF 文件，再以 `import_image_data` 操作提交。所有工具使用 `projectId` 选择目标画布。生成任务可先调用 `generate_image`、`edit_image`、`generate_video` 或 `generate_audio` 创建节点，再调用 `submit_generation` 显式提交。

验证命令为 `npm test`。测试会启动隔离的本地模拟 API 和 MCP 服务，并通过 HTTP 发送标准 JSON-RPC 初始化、工具发现与工具调用请求。

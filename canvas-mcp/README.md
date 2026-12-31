# Infinite Canvas MCP

服务器版的 MCP 服务通过画布后端操作当前账号的项目。关闭网页后，客户端仍可读写画布和提交生成任务。

## 客户端接入

1. 登录画布，打开「配置与用户偏好」中的「个人 API 密钥」，命名并创建密钥。每个客户端可以单独创建一把，便于撤销。
2. 在 Kettu 中选择 Streamable HTTP，地址填画布页面给出的 MCP 地址，例如 `https://<域名>/mcp`。在请求头 `Authorization` 中粘贴「复制 Authorization 值」得到的完整内容，已包含 `Bearer ` 前缀。
3. 密钥只在创建时显示一次。服务按密钥所属用户 ID 访问数据，账号改名后仍可使用，撤销后下一次请求即失效。旧版共享凭据需换成个人密钥。

## 从工作区上传素材

1. 调用 `create_upload_url`，传 `fileName`，如 `参考图.png`。每个文件单独申请一次。
2. 在文件所在机器上使用返回的 `uploadUrl` 和 `headers.Authorization` 的完整临时值，按下方示例上传文件原始字节。地址和凭据配套使用，5 分钟内有效一次。个人 API 密钥留在 MCP 配置里。
3. 收到 `code: 0` 后调用 `import_asset`，传目标 `projectId`、响应里的 `data.assetId` 和 `data.fileName`。返回的 `nodeId` 可用于后续连线。

```sh
curl --fail-with-body -sS -T "$FILE_PATH" -H "Authorization: $UPLOAD_AUTHORIZATION" "$UPLOAD_URL"
```

支持 PNG、JPEG、WebP、GIF、AVIF（每张最多 10 MiB），MP4、MOV、WebM、MP3 和 WAV（每个最多 128 MiB）。Kettu 与画布可以运行在不同主机。

上传回执丢失时，先用申请时预留的 `assetId` 导入，确认文件未入库再申请新地址。画布发生版本冲突时可复用已上传的素材和原操作 ID。同一画布中再次导入同一文件默认复用原操作，创建副本请指定新的 `operationId`。

## 部署与操作

配置 `CANVAS_API_URL` 为 Go 服务根地址（省略 `/api`），`CANVAS_WEB_URL` 为网页根地址。运行 `node server.mjs` 或按 [Docker 部署说明](../docs/overview/docker.md) 启用 MCP。HTTPS 代理将 `/mcp` 转给端口 3213 的同名路径，并转发请求头 `Authorization`。

使用 `list_canvases` 获取画布列表，`open_canvas` 按 `canvasId` 打开已有画布，`create_canvas` 创建画布。节点操作使用 `projectId`。可选的 `CANVAS_IMPORT_ROOT` 指向导入根目录，`import_image_path` 只读取其下当前用户 ID 子目录内的图片。

用 `get_generation_config` 读取账号的模型、渠道、工作流和视频时长要求。`generate_image`、`edit_image` 和 `generate_audio` 要求显式传入布尔参数 `submit`。传 `false` 保存节点，传 `true` 立即提交。已有图片或音频节点可用 `submit_generation` 提交。重试时沿用原 `operationId` 和参数，按节点查询任务结果。

视频用 `create_video_node` 创建，传入 `prompt` 和 `sourceNodeIds`，无来源时传空数组。生成由用户在网页发起。`read_node_image` 支持读取已完成的草稿和图片，返回 MCP 图片内容。

验证命令为 `npm test`。测试会启动隔离的本地模拟 API 和 MCP 服务，并通过 HTTP 发送标准 JSON-RPC 初始化、工具发现与工具调用请求。

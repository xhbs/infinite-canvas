# Infinite Canvas MCP

服务器版的 MCP 服务通过画布后端操作当前账号的项目。关闭网页后，客户端仍可读写画布和提交生成任务。

## 客户端接入

1. 登录画布，打开「配置与用户偏好」中的「个人 API 密钥」，命名并创建密钥。每个客户端可以单独创建一把，便于撤销。
2. 在 Kettu 中选择 Streamable HTTP，地址填画布页面给出的 MCP 地址，例如 `https://<域名>/mcp`。在请求头 `Authorization` 中粘贴「复制 Authorization 值」得到的完整内容，已包含 `Bearer ` 前缀。
3. 密钥只在创建时显示一次。服务按密钥所属用户 ID 访问数据，账号改名后仍可使用，撤销后下一次请求即失效。旧版共享凭据需换成个人密钥。

## 部署与操作

配置 `CANVAS_API_URL` 为 Go 服务根地址（省略 `/api`），`CANVAS_WEB_URL` 为网页根地址。运行 `node server.mjs` 或按 [Docker 部署说明](../docs/overview/docker.md) 启用 MCP。HTTPS 代理将 `/mcp` 转给端口 3213 的同名路径，并转发请求头 `Authorization`。

使用 `list_canvases` 获取画布列表，`open_canvas` 按 `canvasId` 打开已有画布，`create_canvas` 创建画布。节点操作使用 `projectId`。可选的 `CANVAS_IMPORT_ROOT` 指向导入根目录，`import_image_path` 只读取其下当前用户 ID 子目录内的图片。

用 `get_generation_config` 读取账号的模型偏好和可用目录。用 `generate_image`、`edit_image`、`generate_video` 或 `generate_audio` 创建节点，再显式调用 `submit_generation`，传入 `nodeId` 和唯一的 `operationId`，按需指定模型与渠道或工作流。重试时沿用同一操作 ID 和参数，按节点查询任务结果。

验证命令为 `npm test`。测试会启动隔离的本地模拟 API 和 MCP 服务，并通过 HTTP 发送标准 JSON-RPC 初始化、工具发现与工具调用请求。

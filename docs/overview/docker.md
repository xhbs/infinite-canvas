---
title: Docker 部署
description: 使用 Docker Compose 部署无限画布
---

# Docker 部署

如果你希望在自己的机器或服务器上运行独立画布，可以使用 Docker Compose。

## 使用发布镜像

```bash
git clone git@github.com:tigerowo/infinite-canvas.git
cd infinite-canvas
cp .env.example .env
docker compose up -d
```

启动前，在 .env 中将管理员密码与 JWT_SECRET 换成互相独立的长随机值。CANVAS_API_TOKEN 仅供旧版直接 API 集成使用。

启动后访问：

```text
http://localhost:3000
```

首次部署使用 .env 中配置的管理员账号。

```text
用户名：.env 中的 ADMIN_USERNAME
密码：.env 中的 ADMIN_PASSWORD
```

## Kettu 与程序接入

在 .env 中将 CANVAS_WEB_URL 设置为画布的公开根地址，再启用 MCP。

~~~bash
docker compose --profile mcp up -d
~~~

Docker 默认将 MCP 映射到服务器的 127.0.0.1:3213。将公开 HTTPS 地址的 /mcp 反向代理到 http://127.0.0.1:3213/mcp，并转发 Authorization 请求头。同一 Docker 网络中的客户端也可使用 http://canvas-mcp:3213/mcp。

每个用户在画布「配置与用户偏好」中创建个人 API 密钥，在 Kettu 选择 Streamable HTTP，填写 MCP 地址和完整的 Authorization 值。升级后将客户端的旧共享令牌替换为个人密钥，详见 [MCP 接入](../../canvas-mcp/README.md)。

Kettu 工作区文件通过 `create_upload_url`、二进制 PUT 和 `import_asset` 导入。反向代理需转发 `/api/v1/files/` 的 PUT 请求和 Authorization 请求头，接收完整视频时请求体上限需至少 128 MiB。默认磁盘目录为宿主机的 `data/storages/assets`。

MCP 路径导入只读取 data/mcp-import 下按当前用户 ID 命名的子目录，已有导入文件需按归属放入对应子目录。浏览器上传的图片和视频写入服务器持久化数据目录，其他设备通过有权访问的画布文件 URL 获取。HTTPS 反向代理需要转发事件流、媒体上传与视频 Range 请求。

## 数据备份

将整个 data 目录作为一组备份数据库和媒体。恢复时一并还原数据库、storages/assets、prompts 和 mcp-import，再启动相同版本并核对跨设备素材读取。

## 本地构建镜像

如果需要基于当前源码构建镜像：

```bash
cp .env.example .env
docker compose -f docker-compose.local.yml up -d --build
```

## 数据目录

`docker-compose.yml` 会把本地 `./data` 挂载到容器内 `/app/data`，用于保存 SQLite 数据库、提示词数据和上传素材。

Docker 部署时建议把 `.env` 中的 SQLite 路径设置为：

```text
DATABASE_DSN=/app/data/infinite-canvas.db
```

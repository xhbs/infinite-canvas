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

启动前，在 .env 中将管理员密码与 JWT_SECRET 换成互相独立的长随机值。如果 Kettu 或其他程序需要调用画布 API，另外为 CANVAS_API_TOKEN 设置独立的长随机值。API 令牌用于服务器调用用户 API，后台管理使用管理员账号登录。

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

先在 .env 设置 CANVAS_API_TOKEN、CANVAS_MCP_TOKEN 和 CANVAS_WEB_URL，再启用 MCP：

~~~bash
docker compose --profile mcp up -d
~~~

MCP 默认仅监听服务器的 127.0.0.1:3213，服务器上运行的 Kettu 连接 http://127.0.0.1:3213/mcp。MCP 客户端使用 CANVAS_MCP_TOKEN 作为 HTTP Bearer 令牌，MCP 服务使用 CANVAS_API_TOKEN 调用画布 API。Kettu 如运行于同一 Docker 网络中的另一个容器，可连接 http://canvas-mcp:3213/mcp。关闭 MCP 仍可通过网页和 API 使用画布。

MCP 路径导入只读取 data/mcp-import 目录。浏览器上传的图片和视频写入服务器持久化数据目录，其他设备通过有权访问的画布文件 URL 获取。HTTPS 反向代理需要转发事件流、媒体上传与视频 Range 请求。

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

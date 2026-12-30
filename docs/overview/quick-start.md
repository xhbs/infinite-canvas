---
title: 快速开始
description: 用最少步骤把无限画布跑起来
---

# 快速开始

如果你只是想先把项目跑起来，优先使用 Docker。

## Docker 启动

```bash
git clone git@github.com:tigerowo/infinite-canvas.git
cd infinite-canvas
cp .env.example .env
docker compose up -d
```

启动后访问：

```text
http://localhost:3000
```

默认管理员账号：

```text
用户名：admin
密码：.env 中的 ADMIN_PASSWORD
```

## 本地构建镜像启动

如果你需要基于当前源码本地构建镜像：

```bash
cp .env.example .env
docker compose -f docker-compose.local.yml up -d --build
```

## 首次使用建议

- 管理员登录后进入 `/admin/settings`，在渠道管理中配置模型或工作流渠道，填写上游地址和密钥，启用需要开放的模型或工作流并保存。
- 普通用户登录后可以直接选择已开放的模型和工作流，也可以在右上角配置弹窗中设置默认模型和生成偏好。
- 如果需要提示词仓库内容，可进入 `/admin/prompts` 拉取或同步。

## 说明

- 登录用户的画布项目保存在服务器中。使用同一账号从其他设备打开页面，可读取项目及已保存在服务器的素材。
- 渠道密钥由服务器保管。生成请求、上游轮询和结果保存由后端执行。

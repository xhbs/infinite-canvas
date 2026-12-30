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

- 登录后打开画布右上角的「配置」，在「渠道管理」选择「新增渠道」，填写名称、协议、接口地址和密钥。
- 点击「拉取或选择模型」，拉取上游列表或手动添加模型，确认选择后点击「保存渠道」。渠道按账号保存并立即生效，其他设备可用同一账号读取。
- 选择各类默认模型和其他偏好，点击「完成」。
- 如果需要提示词仓库内容，可进入 `/admin/prompts` 拉取或同步。

## 说明

- 登录用户的画布项目保存在服务器中。使用同一账号从其他设备打开页面，可读取项目及已保存在服务器的素材。
- 渠道密钥由服务器保管。生成请求、上游轮询和结果保存由后端执行。

---
title: Electron 桌面版
description: 无限画布 Windows 桌面版的运行、打包和本地数据说明
---

# Electron 桌面版

桌面版直接打开本机画布列表，不需要账号，也不启动或打包 Go 服务。模型渠道在本机配置。

## 范围

- 当前打包目标为 Windows x64 NSIS 安装包。
- 桌面入口提供画布项目列表、画布编辑和生图工作台，不包含画布 Agent、3D 导演台、视频工作台或其他 Web 工作台页面。
- 项目、设置和媒体保存在本机；不包含云端画布同步、浏览器数据迁移或性能评估。
- 图片和视频节点及生图工作台使用桌面主进程网络通道接入模型服务。生图历史和生成结果保存在本机，不使用云端历史/媒体同步；生图工作台不显示工作流、提示词库、风格库或云端素材库。
- 画布视频节点沿用 Web 版的又拍云参考素材处理：支持该上传路径的视频请求会将本地参考图、首尾帧和参考视频转成公网 HTTPS 地址，并在任务成功、失败或停止后清理临时对象。桌面上传和删除由主进程直连又拍云，不依赖登录或 Go 服务。
- 生图工作台支持 OpenAI 兼容、Ark、KIE、APIMart 和 TokenDance 图片请求；桌面不启动 Go 服务，AutoDL 图片协议转换不在本次桌面范围内。模型专属参数和真实服务响应仍需在实际使用时验收。

## 开发与打包

在仓库根目录执行：

```bash
cd web
bun install
bun run dev:desktop
```

构建 Windows x64 安装包：

```bash
cd web
bun run package:desktop
```

如需为当前 Electron 重新编译 `better-sqlite3` 原生模块：

```bash
cd web
bun run rebuild:desktop-native
```

安装包输出到 `web/release/`。安装程序目前未进行代码签名，Windows 可能显示 SmartScreen 警告；此版本使用 Electron 默认图标。

## 本地数据与安全

Windows 用户数据目录为 `%LOCALAPPDATA%\InfiniteCanvas\`，其中：

- `canvas.sqlite` 保存画布项目、桌面设置和已脱敏的节点 AI 请求日志。
- `media/` 保存画布图片、视频及其他媒体文件。
- `credentials.json` 保存由 Electron `safeStorage` 加密的模型凭据和又拍云操作员密码。

渲染进程启用上下文隔离、禁用 Node.js 集成；本机数据库、凭据和外部网络请求通过受限 IPC 交由主进程处理。画布列表与编辑页均可打开模型配置；读取和保存项目不依赖网络。生图工作台直接向已配置渠道请求，不依赖 Go API 服务；网络凭据由主进程解密后发送。

桌面版不会导入或读取浏览器已有的画布数据。卸载时默认保留本机用户数据；如需清理，退出应用后自行删除上述数据目录。

## 内置 MCP

桌面应用启动时会在本机启动 MCP 服务，不需要单独安装或运行 `canvas-bridge`。服务仅监听 `127.0.0.1:3213`，使用 Streamable HTTP，地址为 `http://127.0.0.1:3213/mcp`。在画布列表右下角打开“MCP 连接”，即可复制服务地址或客户端 JSON 配置；桌面应用关闭时服务也会退出。

MCP 客户端可以列出、创建和打开桌面画布，并通过当前桌面画布执行节点、连线、分组、图片导入/读取及其他画布操作。画布操作需携带目标 `projectId`，且必须先打开该画布。生成工具必须明确传 `submit`：`false` 仅配置生成节点，`true` 才会实际提交模型请求，可能产生费用；生成任务可通过 `get_media_task_status` 查询。该接口是外部 MCP 接入，不包含画布内 Agent 面板。

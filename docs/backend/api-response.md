---
title: 接口响应约定
description: 业务接口统一响应结构与前端处理约定
---

# 接口响应约定

后端业务接口统一返回 JSON：

```json
{
  "code": 0,
  "data": {},
  "msg": "ok"
}
```

- `code`: 业务状态码，`0` 表示成功，非 `0` 表示失败。
- `data`: 业务数据。失败时通常为 `null`。
- `msg`: 响应消息。成功默认为 `ok`，失败时放错误原因。

前端请求逻辑以 `code` 判断业务是否成功。当前后端业务失败也会返回 HTTP 200，前端不要只依赖 HTTP 状态码判断结果。

接口连接失败、服务不可达、返回体不是约定 JSON 时，前端按网络或接口异常处理。

## 画布数据库读写

- 画布需登录，`GET /api/v1/canvas/projects` 返回当前账号的数据库项目。浏览器仅缓存当前页面内存，不自动上传或合并旧浏览器项目。
- `POST /api/v1/canvas/projects` 接收 `{ data: CanvasProject, expectedUpdatedAt: string }`。新建传空字符串；更新传上次读取/保存成功返回的 `updatedAt`。后端生成新的 `updatedAt`，并原子校验旧版本后写入。
- 版本不符、记录已删除或旧客户端未提供版本时，返回 HTTP 409 和 `{ code: 1, data: null, msg }`，不会覆盖数据库。前端保留页面内尚未保存的修改，提示先导出或主动读取最新版本。
- 删除通过 `POST /api/v1/canvas/projects/delete`，界面等服务器成功后移除项目。原 `/api/v1/canvas/projects/sync` 批量合并入口已移除。
- 网页使用与画布读取相同的登录凭据订阅 `GET /api/v1/canvas/events`。SSE 连接建立后收到 `ready`，当前账号的画布变更通过 `change` 发送 `{ projectId, updatedAt }`，服务端每 15 秒发送一次心跳。
- `GET /api/v1/canvas/versions` 返回当前账号可见画布的 `{ id, updatedAt }[]`。可传 `projectId` 只查询一张画布，已删除或不可见的画布返回空列表。网页在连接建立和重连时核对版本，推送不可用时前台页面每 3 秒检查一次，只补读变更的项目。
- 页面打开和重新聚焦时读取项目列表。后台同步保留本页未保存的修改，关闭页面时对未完成的保存提示确认。

## 本机素材存储

- `GET /api/storage/config` 在没有有效管理员外部存储时返回 `mode: "server_local"`、`autoSyncAllAssets: true`；已有 S3/WebDAV 使用 `server_sqlite_s3` 及其自动同步配置。全局和用户自定义存储权限沿用原开关。
- 登录用户通过 `POST /api/v1/files` 的 multipart `file` 上传，未指定用户 provider 时使用管理员外部存储或内置本机目录。成功的 `data` 含 `storageKey: "server:<id>"`、`url`、`bytes`、`mimeType`；本机 `url` 为相对地址 `/api/files/<id>/content`，可在不同局域网访问地址使用。
- `/api/files/<id>` 返回文件元数据，索引不存在时返回 HTTP 404 及非零业务 `code`，补传可据此重传已失效的上传回执；网络或服务错误不会当作文件丢失。`GET /api/files/<id>/content` 返回文件二进制。本机内容使用标准 HTTP Range 与条件请求，支持音视频分段读取；它不是业务 JSON 响应。内容链接沿用公开读取规则，删除需要登录及文件归属权限。
- 画布项目和素材列表仍分别通过账号项目接口与 `/api/v1/user-data/assets` 保存。本机补传需等文件和这两类数据都保存成功；仅文件上传成功不代表跨设备同步完成。

## 节点请求日志

- 后端在服务器记录生成请求和后台轮询日志。登录账号通过 `GET /api/v1/ai-logs?nodeId=...&page=1&pageSize=20` 查询对应节点的日志。`POST /api/v1/ai-logs` 保留给旧客户端上报。
- 旧版匿名客户端上报与查询日志时使用匿名存储会话：先 `POST /api/anonymous/files/session` 建立 HttpOnly 会话，再通过 `/api/anonymous/files/ai-logs` 的 POST / GET 上报和查询，参数与登录接口一致。归属来自服务器验证的账号或匿名会话，不接受客户端伪造用户 ID。
- 查询返回 `{ code: 0, data: { items: [...], total: 0 }, msg: "ok" }`。每条记录包含 `nodeId`、`taskId`、`stage`、`endpoint`、`method`、`model`、`channelName`、`status`、`failed`、`startedAt`、`completedAt`、`failedAt`、`durationMs`、`requestBody`、`responseBody`、`error` 等字段，按记录时间倒序排列。
- 上报请求体上限为 2 MiB；解析或服务器写入失败返回非零业务 `code`。日志上报失败不改变生成结果。图片、视频生成和轮询日志不受“其他直连日志上报”开关控制。

## 个人 API 密钥与 MCP

- 使用网页登录会话调用 `GET /api/v1/api-keys`，返回当前账号的密钥列表，字段为 `id`、`name`、`createdAt`。向同一路径 POST `{ name }` 创建密钥，返回 `{ key, token }`，明文仅返回一次。`DELETE /api/v1/api-keys/:id` 撤销本账号的密钥。
- MCP 按请求使用 `Authorization: Bearer <个人密钥>` 调用 `GET /api/v1/canvas/identity` 获取 `{ userId }`。失效密钥返回 HTTP 401。密钥可读写所属账号的画布项目、调用节点操作、读取有权访问的素材。管理密钥和后台管理均需网页登录身份。
- 图片、编辑和音频操作使用布尔参数 `submit` 控制是否立即提交。`create_video_node` 保存视频参数和连线，视频生成由网页发起。
- 已有图片、音频节点通过画布操作 `submit_generation` 按 `nodeId` 提交。相同请求重试需复用 `operationId`，服务从画布最近 128 条操作回执中查重。查看 `submitted`、`status` 和 `taskId` 判断提交结果，任务进度与生成结果由服务器写回节点。

## 一次性素材上传

- 持个人 API 密钥调用 `POST /api/v1/files/upload-tickets`，提交 `{ fileName }`。返回 `uploadPath`、`method`、`headers`、`expiresAt`、`maxBytes`、`mimeType`、`fileName` 和预留的 `assetId`。MCP 工具 `create_upload_url` 将相对路径与 `CANVAS_WEB_URL` 拼成 `uploadUrl`。
- 5 分钟内向该地址发送一次 `PUT`，携带返回的临时 `Authorization` 请求头，请求体为原文件字节。服务验收凭据后立即消费，校验签发密钥、文件格式和大小，再由现有存储服务保存。成功返回 `{ assetId, fileName, bytes, mimeType }`。凭据无效、已消费、过期或原密钥已撤销时返回 HTTP 401，文件过大返回 413，内容无效返回 400。
- 在项目 `operations` 接口调用 `import_asset`，参数为 `{ assetId, fileName? }`。后端校验素材和画布的账号归属，通过文件索引创建图片、视频或音频节点，返回 `nodeId` 和 `storageKey`。重试导入时保持相同的 `operationId` 和参数。

## 画布任务与通知

- 图片和音频通过 `POST /api/v1/canvas/image-tasks` 和 `POST /api/v1/canvas/audio-tasks` 提交。覆盖或重试携带 `X-Canvas-Previous-Task-Id`，工作流请求体用 `previousTaskId`。后端按账号、项目、节点和上次任务校验后创建任务，进度、停止与结果写回项目。
- `POST /api/v1/canvas/tasks/recover-video` 接收 `{ projectId, nodeId }`，从当前账号已绑定的视频任务恢复节点状态。
- `GET /api/v1/user-config/delivery/emails` 返回当前账号最近十条视频通知。投递失败或结果未知的通知可用 `POST /api/v1/user-config/delivery/emails/retry` 提交 `{ id, attemptedAt }` 重发。

## 画布视频生成

- 网页通过 `POST /api/v1/videos` 提交，使用 `X-Canvas-Project-Id`、`X-Canvas-Node-Id`、`X-Video-Task-Source: canvas` 和 `X-Client-Video-Task-ID` 标识任务。JSON 的 `_canvasVideo` 对象或同名表单字段中的 JSON 字符串只供画布后端读取。工作流通过 `POST /api/v1/workflow-tasks` 的 `canvasVideo` 对象提交相同参数。
- `options` 携带生成参数。重试或覆盖时，`previousTaskId` 传节点最近一次的 `clientTaskId`。从已有节点生成子节点时，传 `parentId`、`title`、`position`、`width`、`height`。后端创建子节点及连线，维护任务进度和结果。
- 普通视频渠道遇到同一节点的进行中任务时返回已有任务。任务结束后，旧页面提交的上次任务 ID 与当前节点不一致时，后端拒绝提交。网页通过画布事件读取最新节点，普通画布保存只提交用户编辑，版本冲突仍返回 HTTP 409。

## 账号渠道

- 登录后调用 `GET /api/v1/channels`，返回当前账号可编辑的 `channels` 和可用目录 `modelChannel`。密钥留在服务器，客户端只收到空值。
- `POST /api/v1/channels` 提交 `{ channel }`，新增时 ID 留空，编辑时携带原 ID，同地址同协议下密钥留空表示沿用。调用 `DELETE /api/v1/channels/:id` 删除指定渠道。保存和删除成功都返回最新列表和可用目录。
- `POST /api/v1/channels/models` 使用相同的渠道参数，由服务器拉取模型。生成请求通过 `X-Model-Channel-ID` 指定所选渠道，工作流按所选条目的归属和 ID 提交。

## AutoDL 渠道

- 管理员通过 `POST /api/admin/settings/autodl/workflows` 使用 `{ baseUrl }` 拉取工作流列表。普通账号通过 `POST /api/ai/autodl/workflows` 使用 `{ channelId, workflowId? }` 查询可用渠道中的工作流。不带工作流 ID 返回列表，带 ID 返回详情。元数据包含 `uuid`、`name`、`kind` 和详情的 `input_rules`，不返回上游内部节点映射。
- AutoDL 视频继续使用现有 `/api/v1/videos` 创建、查询及任务响应结构。
- `/api/v1/audio/speech` 是 AI 协议代理入口。AutoDL 成功时返回 `{ provider: "autodl", audio_url, mime_type }`；MiniMax 和 TokenDance MiniMax 成功时解码上游 hex，并返回所选格式的音频二进制；失败仍使用现有 `Fail` 业务结构。其他语音协议的响应保持原样。
- 现有 `/api/v1/canvas/audio-tasks` 将 AutoDL 的音频结果转存至当前账号的存储并返回任务信息。

## 渠道自定传参转译

- 沿用 `/api/v1/images/generations`、`/api/v1/images/edits`、`/api/v1/audio/speech`、`/api/v1/videos` 及现有画布任务入口。命中自定义的账号请求携带 `{ model, n, _parameterTranslation: { kind, variables } }`；视频另携带面板 `seconds`，沿用现有按秒费用计算。`kind` 为 `image`、`video`、`audio`。
- `_parameterTranslation` 是系统内部负载。后端从选中的账号或系统渠道读取原文，转译后只向供应商发送配置里的方法、地址、请求头、查询参数和请求体。
- 图片 JSON 结果归一为 `{ data: [{ url }] }`；音频 URL 归一为 `{ provider: "parameter-translation", audio_url }`。配置直接返回文件时沿用二进制响应及 MIME。失败仍用现有 `Fail` 业务结构。
- 视频沿用现有任务响应，增加 `parameter_translation: true` 标记；私有查询快照和公共渠道脚本不随响应返回。创建、查询、完成和失败均进入现有任务管理，失败不重发默认请求。

## 账号临时上传与视频邮件通知

登录后通过 `GET /api/v1/user-config/delivery` 读取当前账号的 `revision`、`upyun`、`email` 和 `serverSMTP`。使用相同路径 POST 保存完整配置并携带读取时的修订号，冲突时返回业务错误。两个密码字段在响应中均为空，`hasPassword` 表示已有凭据。密码留空时沿用同一操作员和服务名、同一 SMTP 主机和用户名的凭据。MCP 按任务账号使用配置。

# Bot 对外分享隐私边界裁决结论（已批准：方案 B）

> **裁决状态**：已由项目裁决会话批准（`antigravity:02b37308-686e-4840-ae45-5a6c991bf899`，基于 `origin/main@354d58d4`），正式采纳 **方案 B（复用原 Bot 原生会话 + 显式知情确认 + 6 条硬门禁）**。

## 为什么选择方案 B

用户分享个人 Bot 的核心诉求是沿用该 Bot 既有的人格规则（`SOUL.md` / `AGENTS.md`）、长期记忆（`MEMORY.md`）与唯一活跃原生会话，而不是默认拆出一套割裂分身。如用户需要上下文硬隔离，可手动另建一个独立对外 Bot 再分享。

必须诚实告知的边界：模型在同一会话内可能直接或间接复述、改写或推断已经读取的记忆、规则与上下文；接口鉴权、关键词过滤或提示词约束均不构成语义级硬隔离。撤销分享只能阻断后续调用，不能追回已经送达或保存的回复。

## 6 条强制硬门禁

1. **显式知情确认入库**：签发分享凭证时前端必须勾选风险确认项，后端强制校验 `riskAccepted === true`，并在 `bot_shares` 中持久化 `risk_ack_at` 与 `risk_ack_version`；严禁将复用原会话表述为私有记忆硬隔离。
2. **`publicSharingBlocked` 阻断门禁**：签发与入站调用前均检查 `store.listPendingPrivateTasks()`；存在未恢复的私有隐私任务时 fail-closed 拒绝（HTTP `409` / `403`）。
3. **最小权限 `scope = "message"` 与零历史导出**：分享凭证仅授予发消息与查询本人当条投递状态的能力，绝不授予设备控制、本机文件/终端工具、`/api/ui/*`、`ws-ticket`、`/api/peers/*/ui/*` 或 WebRTC 信令；严禁提供拉取号主私有历史、`SOUL.md`、`MEMORY.md`、`AGENTS.md` 的接口，投递查询严格按 `shareId` 隔离。
4. **独立 `authKind = "bot-share"` 防越权提权**：采用独立令牌前缀 `lmcp_bs_<shareId>_<secret>`；MCP `ListTools` 与 `CallTool` 双层执行严格白名单，仅暴露 `shared_bot_chat` 与 `shared_bot_status`（对 `secret-key` / `local` / `oauth` 零字节描述增量，不触碰 `15800B` 门禁）；入站消息强制封装不可信外部来源信封，禁止触发 `bot_create`、改写规则/记忆文件或跨设备多跳转发（`CROSS_DEVICE_HOP_DENIED`）；执行必须核验 Bot 引擎原生权限，无法核验时拒绝派发。
5. **可管可撤与频控队列**：凭证在签发端仅保存 SHA-256 摘要（明文仅签发返回一次）；必填有效期（默认 7 天、上限 30 天，禁止无上限永久匿名开放）；支持单条立即撤销（同时取消该 `shareId` 下排队任务）；执行单 `shareId` 与单 IP 限流、输入长度与并发队列上限、重启后可恢复队列状态，审计日志不落盘敏感正文。
6. **最小披露预览**：`GET /api/bot-shares/:shareId/preview` 仅返回公开名片（名称、头像、简介、分享标签、状态、到期时间与 `scope`），严禁暴露内网 IP、本机路径、引擎目录、记忆/规则内容或 Token 摘要。

## 分期落地

- **Batch 1（本批次）**：裁决文档落盘、`bot_shares` 字段扩展与 `bot_share_deliveries` 队列持久化、签发/列表/撤销 API、`bot-share` 隔离鉴权与 2 个极简 MCP 工具、轻量 HTTPS 端点与限流、号主分享管理 UI 与时间线「外部来信 · 来源 → 我的 Bot」反显，以及越权/撤销/重启恢复/UI 回归测试。
- **Batch 2（后续批次）**：接收方独立外部 Bot 联系人模型（不复用 `peers` 设备表）、一键添加/预览/失效态与单聊工作台、群聊受限消息成员拉人与跨实例端到端测试。

<div align="center">

<a href="https://localmcp.net/zh/"><img src="https://localmcp.net/favicon.svg" width="56" height="56" alt="LocalMCP" /></a>

<h1>LocalMCP</h1>

<p><strong>零中心服务器 LocalMCP — 全端直连本机 AI 与工具。</strong></p>

<p>零官方账号、零收费墙、零后台遥测。让 ChatGPT / Gemini 网页端一键直连本机 21 项系统级 MCP 工具，在 PC、Mac、手机与无头服务器上统一掌控 67+ 原版 AI 引擎。</p>

<p>
  <a href="https://localmcp.net/zh/"><img src="https://img.shields.io/badge/Website-localmcp.net-dfb053?labelColor=151412" alt="localmcp.net" /></a>
  <a href="https://github.com/ssesweb/local-mcp/releases/latest"><img src="badges/version.svg" alt="version" /></a>
  <img src="badges/platform.svg" alt="platform" />
  <a href="https://www.npmjs.com/package/localmcp-cli"><img src="https://img.shields.io/npm/v/localmcp-cli?label=npx%20localmcp-cli&color=dfb053&labelColor=151412" alt="npx localmcp-cli" /></a>
  <a href="https://skillhub.cn/skills/localmcp"><img src="https://img.shields.io/badge/SkillHub-localmcp-151412?labelColor=dfb053" alt="SkillHub" /></a>
  <a href="https://clawhub.ai/skills/localmcp"><img src="https://img.shields.io/badge/ClawHub-localmcp-151412" alt="ClawHub" /></a>
  <a href="https://skills.sh/ssesweb/local-mcp/localmcp"><img src="https://img.shields.io/badge/skills.sh-localmcp-151412?labelColor=dfb053" alt="skills.sh" /></a>
  <a href="https://glama.ai/mcp/servers/ssesweb/local-mcp"><img src="https://glama.ai/mcp/servers/ssesweb/local-mcp/badges/score.svg" alt="LocalMCP MCP server" /></a>
  <a href="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml"><img src="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="../LICENSE"><img src="badges/license.svg" alt="Apache-2.0 License" /></a>
  <a href="https://github.com/ssesweb/local-mcp/stargazers"><img src="https://img.shields.io/github/stars/ssesweb/local-mcp?style=flat&color=dfb053&labelColor=151412" alt="GitHub Stars" /></a>
</p>

<p><a href="../README.md">English</a> · <strong>简体中文</strong> · <a href="README_ZH_HANT.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_ES.md">Español</a> · <a href="README_KO.md">한국어</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_PT.md">Português</a> · <a href="https://localmcp.net/zh/"><strong>localmcp.net</strong></a></p>

</div>

<p align="center">
  <a href="https://localmcp.net/zh/"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-zh-dark.webp?v=20261219v3" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-zh-light.webp?v=20261219v3" />
    <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-zh-dark.webp?v=20261219v3" width="900" alt="一套底座贯穿 PC · Mac · 手机 · 服务器" />
  </picture></a>
</p>
<p align="center"><sub><strong>一套底座贯穿 PC · Mac · 手机 · 服务器</strong> — 局域网与加密隧道直连自有硬件，零账号、零云端中转留存。</sub></p>

## 下载与安装

| 平台 | 形态 | 直接下载（始终最新） |
| :--- | :--- | :--- |
| **Windows x64** | Windows 安装版（MSI 静默安装与托盘常驻，推荐） | [LocalMCP-win-x64.msi](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64.msi) |
| **Windows x64** | Windows 绿色便携版（ZIP 解压即用） | [LocalMCP-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64-portable.zip) |
| **macOS** | macOS 原生桌面版（Apple Silicon DMG） | [LocalMCP-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-mac-arm64.dmg) |
| **Linux x64** | 桌面版（AppImage / deb，计划下个正式版提供） | [正式版](https://github.com/ssesweb/local-mcp/releases/latest) · [预览版](https://github.com/ssesweb/local-mcp/releases/tag/preview) |
| **Android** | Android 原生客户端预览版（纯 Kotlin APK） | [LocalMCP-android.apk](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-android.apk) |

- **AI 一键安装与配置（Win / macOS / Linux）**（[AGENT_SETUP.md](AGENT_SETUP.md)）— 一句话自动安装、锁死固定地址或排查故障：

```text
阅读 https://raw.githubusercontent.com/ssesweb/local-mcp/main/docs/AGENT_SETUP.md ，为当前设备自动安装、配置（含固定地址）并启动 LocalMCP
```

## 三步快速接入

<table>
  <tr>
    <td width="33.3%" valign="top">
      <strong>01 · 启动并复制地址</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step1-zh.webp?v=20261219v1" width="100%" alt="01 · 启动并复制地址" /><br>
      <sub>点中央圆环。连接就绪后点「复制连接地址」，复制 <code>/mcp</code> 地址。</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>02 · 接入云端 AI</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-gemini-zh.webp" width="100%" alt="02 · 接入云端 AI" /><br>
      <sub>在 Gemini 网页版（<code>自定义</code>）或 ChatGPT（<code>添加自定义 MCP</code>）粘贴地址即可完成关联。</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>03 · 对话中实时操控</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step3-live-zh.webp" width="100%" alt="03 · 对话中实时操控" /><br>
      <sub>在聊天框输入 <code>@LocalMCP</code> 即可读取本机状态、毫秒搜文件、改代码或跑命令。</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>手机连接与 Android 安装</strong></summary>

电脑连接后打开**工作台**，用手机相机扫局域网/公网二维码打开网页版，或在 Android 客户端点**扫码连接电脑**（**工作台 → 下载 Android 客户端**；iPhone 直接使用浏览器）。

<p align="center"><img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/mobile-zh.webp?v=20261219v3" width="720" alt="手机连接与 Android 安装演示" /></p>
</details>

<details id="lock-fixed-domain">
<summary><strong>固定地址（Cloudflare / Tailscale / FRP）</strong></summary>

- 已有域名 → **CF 账号授权**（Cloudflare）
- 没有域名 → **Tailscale Funnel**
- 自有服务器 → **自定义 FRP** · [查看通道设置](https://localmcp.net/web/doc/tunnel/#lock-fixed-domain)

<p align="center"><img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/domain-zh.webp?v=20261219v3" width="720" alt="固定地址怎么选" /></p>
</details>

<details>
<summary><strong>ChatGPT 接入演示 · 安全与托盘</strong></summary>

- **连接地址只给自己用**：带 `secret-key` 的地址等同授权目录钥匙，切勿外传；点「随机」换新密钥即可让旧链接立即作废。
- **关窗口不断连、更省内存**：连接后点右上角 `×` 自动收进系统托盘轻量常驻，释放界面渲染内存。
- **全局 `AGENTS.md` 与 10 个置顶技能**：云端 AI 每次连接自动优先读取预设规范与常用技能。

<p align="center"><img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-chatgpt-zh.webp" width="760" alt="ChatGPT Custom MCP Demo" /></p>
</details>

## 核心能力

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-light.webp" />
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" width="900" alt="把本机能力封装为标准对外 MCP" />
</picture></p>
<p align="center"><sub><code>↖ 云端 AI</code> · <code>↙ 本地工作站</code> · <code>↗ 多智能体协同</code> · <code>↘ 他人跨端互联</code> — <strong>把本机能力封装为标准对外 MCP</strong>，受目录白名单与密钥一键作废保护。</sub></p>

- **21 项本地 MCP 工具**：毫秒搜文件、白名单读写、严格模式终端、统一 `computer` 操控、免 SSH 端口透出、文件直传与 Bot 创建。
- **67+ 原版 AI 引擎**：统一纳管 `Antigravity`、`Claude Code`、`Codex`、`Gemini CLI` 等本机订阅与 50+ ACP CLI。
- **三端统一远程工作台**：桌面、Web（`/remote/chat`）与 Android 极简同步，LAN/WebRTC 直连并支持跨会话派活。
- **9 语规则与技能同步**：自动同步 `GUIDE.md`、本机技能及内置协作 / 日历 / Windows PowerShell 技能包。

<details>
<summary><strong>查看全部 21 项内置 MCP 工具与技能清单</strong></summary>

| 类别 | 工具 / 技能 | 说明 |
| :--- | :--- | :--- |
| 文件与检索 | `list_directory` | 按 1 到 3 层深度列出指定目录中的文件与子文件夹 |
| 文件与检索 | `read_file` | 按行号区间或字节偏移读取本地文件内容，避免一次性加载超大文件 |
| 文件与检索 | `write_file` | 创建、覆盖或追加写入 UTF-8 文本或 Base64 二进制文件 |
| 文件与检索 | `edit_file` | 对指定 UTF-8 文件执行精确文本替换、批量改动或按行段取代 |
| 文件与检索 | `apply_patch` | 将统一 Diff 或结构化补丁直接应用到目标文件 |
| 文件与检索 | `transfer_file` | 查看文件属性、分块读写、复制移动、永久删除或通过 HTTP 下载上传 |
| 文件与检索 | `search_files` | 调用 Windows Everything 或 macOS Spotlight 毫秒级检索本地文件路径 |
| 终端与端口 | `computer_status` | 查看主机系统信息、已授权根目录、权限能力、引导规则与技能列表 |
| 终端与端口 | `code_diagnostics` | 运行 TypeScript (tsc)、ESLint 或 Ruff 静态检查并返回代码错误 |
| 终端与端口 | `run_shell` / `run_command` | 在已授权工作区内运行严格模式 Shell（通过 `shell` 参数统一支持 PowerShell、Bash/Zsh 与 macOS AppleScript）或无壳 argv 命令；旧 `run_powershell` / `run_applescript` 保留隐藏别名 |
| 终端与端口 | `expose_port` | 复用现有公网隧道免 SSH 透出本机 localhost 端口或反向代理；单文件临时分享使用 `/f/<token>`（优先 LAN 直连 → 现有 WebRTC DataChannel 64KB 分片 → 隧道 HTTP Range 回退），在 **设置 → 临时文件** 中管理 TTL 与撤销 |
| 终端与端口 | `localmcp_info` | 查看版本、公网入口与工作台地址、调用统计、更新状态或原地热重载 |
| 无焦点操控 | `computer` | 统一 18 动作桌面操控工具，覆盖窗口与无障碍树读取、后台操作、截图、光标、打开链接/路径/应用、键鼠与批处理；旧 `desktop_inspect` / `desktop_act` / `take_screenshot` / `open_target` 保留隐藏别名 |
| 多智能体与 Bot | `agent_list` / `agent_project` / `agent_register` | 列出或全文检索本机已发现的 AI 引擎、项目、会话与任务 · 列出、新建或注册供多智能体协同使用的工作区项目 |
| 多智能体与 Bot | `agent_dispatch` / `agent_result` / `agent_notify` / `bot_create` | 派发子任务并返回预览链接 · 查询状态、读取历史（`session_read`）、回传或取消 · 创建外部 Bot（所有者权限） |
| 内置技能包 | `localmcp-mesh` | 多智能体跨会话协同技能包 |
| 内置技能包 | `localmcp-calendar` | 兼容 Windows 与 macOS：写入日程提醒、查询近期安排、生成标准 ICS 日历项 |
| 内置技能包 | `powershell-windows` | Windows 专属：PowerShell 安全调用（`-File`、`LiteralPath`、递归删除校验）与 coreutils 替代指南 |

</details>

## 社区与许可

- **X (Twitter)**: [@sses_alain](https://x.com/sses_alain) · **GitHub Issues**: [Issues](https://github.com/ssesweb/local-mcp/issues) · **LINUX DO**: [linux.do](https://linux.do)

<details>
<summary>微信交流群 · QQ 交流群（<code>801123215</code>）· 作者微信二维码</summary>
<table>
  <tr>
    <td align="center"><img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-group-qr.webp" width="156" alt="微信交流群（LocalMCP）" /><br /><sub>微信交流群（LocalMCP）</sub></td>
    <td align="center"><img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/qq-group-qr.webp" width="156" alt="QQ 交流群（801123215）" /><br /><sub>QQ 交流群（801123215）</sub></td>
    <td align="center"><img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-qr.webp" width="156" alt="作者微信（Quiet_Phoenix）" /><br /><sub>作者微信（Quiet_Phoenix）</sub></td>
  </tr>
</table>
</details>

<a href="https://www.star-history.com/#ssesweb/local-mcp&Date"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ssesweb/local-mcp&type=Date&theme=dark" />
  <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=ssesweb/local-mcp&type=Date" />
  <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=ssesweb/local-mcp&type=Date" />
</picture></a>

带 `secret-key` 的连接地址仅限本人可信客户端使用。<br>
本项目采用 [Apache License 2.0](../LICENSE) 开源（Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)）。<br>
分发或衍生作品须保留 [NOTICE](../NOTICE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) · [隐私政策](https://localmcp.net/privacy)。

由 **Tong Li（QuietPhoenix）** 独立设计与维护 — 欢迎技术交流、企业合作与 **AI / Agent 工程方向全职团队机会**。<br>
联系：X [@sses_alain](https://x.com/sses_alain) · 微信 `Quiet_Phoenix`（备注 `LocalMCP`）· 邮箱 `tongfeng5861#foxmail.com`（`#` → `@`）· [www.quietphoenix.top](https://www.quietphoenix.top)

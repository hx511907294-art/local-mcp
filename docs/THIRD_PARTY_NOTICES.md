# Third-Party Open-Source Notices (第三方开源组件速查清单)

**LocalMCP** 遵循 **Apache License 2.0（Apache-2.0）** 开源。

> 完整第三方版权声明与许可证全文（随桌面安装包与 `localmcp-cli` npm 包一并分发）以仓库根目录 [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) 与 [`NOTICE`](../NOTICE) 为准；本页作为各端组件与依赖速查清单。

---

## 1. 桌面与移动端内置原生二进制与 Go 侧车（Bundled Native Binaries & Go Sidecars）

以下原生二进制仅随桌面安装包（`resources/bin/` 与 Electron 运行时）或 Android 安装包（`jniLibs` `arm64-v8a`）分发，`localmcp-cli` npm 包不包含原生二进制文件：

| 组件名称 | 固定版本 | 许可证 | 用途说明 | 上游项目 |
| :--- | :--- | :--- | :--- | :--- |
| **Electron** | `45.6.0` | `MIT` | 跨平台桌面窗口、托盘与渲染运行时（随包附 `LICENSES.chromium.html`） | `electron/electron` |
| **Cua Driver (`cua-driver-rs`)** | `0.81.1` | `MIT` | 后台原生无障碍树读取与无焦点桌面操控（默认关闭遥测 `CUA_TELEMETRY_ENABLED=0`，不含任何 AGPL 插件） | `trycua/cua` |
| **Everything (`voidtools`)** | `1.4.1.1032` | `MIT` | Windows 桌面端内置毫秒级本地文件名与通配符索引检索（仅监听本机 `127.0.0.1` 回环元数据接口，禁用文件下载） | `voidtools.com` |
| **PCRE**（Everything 内嵌） | 随 Everything 捆绑 | `BSD-3-Clause` | Perl-Compatible Regular Expressions（`Copyright (c) 1997-2012 University of Cambridge`） | `voidtools.com` |
| **cloudflared** | `2026.11.2` | `Apache-2.0` | Cloudflare Quick 与自定义域名 HTTPS 隧道客户端 | `cloudflare/cloudflared` |
| **frpc (`frp`)** | `0.72.0` | `Apache-2.0` | 自定义 FRP 内网穿透客户端 | `fatedier/frp` |
| **Tailscale / `tsnet` (`localmcp-tsfunnel`)** | `tailscale.com v1.106.4` | `BSD-3-Clause` | Tailscale Funnel 公网入口侧车（含 `gvisor` Apache-2.0、`wireguard-go` MIT、`golang.org/x/*` BSD-3-Clause 等间接依赖，详见 `tools/tsfunnel/go.mod`） | `tailscale/tailscale` |
| **Android `mobile-node` Go 侧车** | `go 1.26.0` | `BSD-3-Clause` | Android 独立节点 MCP/隧道侧车（直接依赖 `golang.org/x/crypto v0.59.0`，间接依赖 `golang.org/x/sys v0.50.0`） | `tools/mobile-node/go.mod` |

---

## 2. 服务端、CLI 核心运行时与随前端产物分发组件

### 2.1 服务端与 CLI 核心运行时依赖（9 个精简 JS/WASM 包）

`src/` 与 `localmcp-cli` 生产环境仅保留以下 9 个纯 JS/WASM 依赖，无任何原生 C++ 二进制编译依赖：

| 包名 | 锁定版本 | 许可证 | 用途说明 | 上游项目 |
| :--- | :--- | :--- | :--- | :--- |
| **`@jsquash/jpeg`** | `1.6.0` | `Apache-2.0` | 纯 WASM MozJPEG 解码（支持 EXIF 方向校正） | `jamsinclair/jSquash` |
| **`@jsquash/png`** | `3.1.1` | `Apache-2.0` | 纯 WASM PNG 解码（完整保留 Alpha 透明通道） | `jamsinclair/jSquash` |
| **`@jsquash/resize`** | `2.1.1` | `Apache-2.0` | 纯 WASM Lanczos3 图像按需缩放 | `jamsinclair/jSquash` |
| **`@jsquash/webp`** | `1.5.0` | `Apache-2.0` | 纯 WASM WebP 编码（远程预览轻量压缩，含 `wasm-feature-detect` SIMD 检测） | `jamsinclair/jSquash` |
| **`@modelcontextprotocol/sdk`** | `1.32.3` | `MIT` | MCP Streamable HTTP 与协议核心实现 | `modelcontextprotocol/typescript-sdk` |
| **`ajv`** | `8.20.0` | `MIT` | 工具调用参数 JSON Schema 校验 | `ajv-validator/ajv` |
| **`dotenv`** | `16.6.1` | `BSD-2-Clause` | 本地 `.env` 环境变量加载 | `motdotla/dotenv` |
| **`uuid`** | `14.0.3` | `MIT` | 会话、任务与请求唯一标识符生成 | `uuidjs/uuid` |
| **`zod`** | `4.6.7` | `MIT` | 协议结构与配置类型校验 | `colinhacks/zod` |

### 2.2 内置字体与随静态产物分发的组件

以下字体与 JS 库被直接打包进 `src/ui/public/`、`desktop/renderer-dist/` 或 `mobile/assets/` 随客户端分发：

| 组件名称 | 版本 | 许可证 | 用途与分发位置 |
| :--- | :--- | :--- | :--- |
| **`Chakra Petch` 离线字体** | `500` / `600` / `700` | `OFL-1.1` | 桌面 / Web / Flutter 三端内置品牌字体（`desktop/renderer-src/assets/fonts/`、`src/ui/public/fonts/`、`mobile/assets/fonts/`） |
| **`lucide-react`** | `1.86.0` | `ISC` | 桌面端矢量界面图标集（编译进 `desktop/renderer-dist/`） |
| **`open-bot-avatar`** | `0.5.2` | `MIT` | Bot 可交互 3D/SVG 头像运行时（编译至 `src/ui/public/bot-avatar-runtime.js` 与 `bot-avatar-gallery.js`） |
| **`mdast-util-from-markdown` / `mdast-util-gfm` / `micromark-*`** | `2.1.0` / `3.1.0` / `2.x-3.x` | `MIT` | 远程工作台标准 CommonMark + GFM Markdown 解析器（编译至 `src/ui/public/markdown-parser.js`） |
| **`react` / `react-dom`** | `19.3.1` | `MIT` | 桌面端渲染层视图组件框架（编译进 `desktop/renderer-dist/`） |
| **`radix-ui`** | `1.8.1` | `MIT` | 无障碍基础交互原语组件（编译进 `desktop/renderer-dist/`） |
| **`clsx` / `tailwind-merge` / `class-variance-authority`** | `2.1.1` / `3.7.3` / `0.7.1` | `MIT` / `MIT` / `Apache-2.0` | 样式类名合并与变体管理（编译进 `desktop/renderer-dist/`） |
| **`tw-animate-css`** | `1.4.0` | `MIT` | CSS 动画辅助类（编译进 `desktop/renderer-dist/`） |

---

## 3. 桌面构建与测试工具依赖（Build & Test DevDependencies）

以下组件仅在构建打包或自动化测试阶段使用，不作为独立运行时库随包分发：

| 包名 | 锁定版本 | 许可证 | 用途说明 |
| :--- | :--- | :--- | :--- |
| **`tailwindcss` / `@tailwindcss/vite`** | `4.3.5` | `MIT` | 原子化样式构建工具链 |
| **`vite` / `@vitejs/plugin-react`** | `8.4.1` / `6.3.1` | `MIT` | 桌面与 Web 前端静态资源打包器 |
| **`electron-builder`** | `26.18.1` | `MIT` | Windows WiX MSI / 便携版、macOS DMG 与 Linux AppImage / deb 打包构建与签名工具 |
| **`rcedit`** | `5.0.2` | `MIT` | Windows 可执行文件图标与版本资源编辑工具 |
| **`playwright`** | `1.66.1` | `Apache-2.0` | 自动化界面验收与演示录制（仅开发与测试） |

---

## 4. Android 原生壳与 Flutter 移动端依赖

### 4.1 Android 原生壳（`android/app/build.gradle.kts`）

| 依赖 | 版本 | 许可证 | 用途与范围 |
| :--- | :--- | :--- | :--- |
| **`com.google.zxing:core`** | `3.5.3` | `Apache-2.0` | 二维码扫描与解码（implementation） |
| **`androidx.core:core-ktx`** | `1.13.1` | `Apache-2.0` | AndroidX 基础扩展（implementation） |
| **`androidx.activity:activity-ktx`** | `1.9.3` | `Apache-2.0` | Activity 组件支持（implementation） |
| **`androidx.webkit:webkit`** | `1.12.1` | `Apache-2.0` | WebView 增强接口（implementation） |
| **`junit:junit`** | `4.13.2` | `EPL-1.0` | 单元测试（testImplementation） |
| **`org.json:json`** | `20240303` | `JSON License` | 单元测试（testImplementation） |

### 4.2 Flutter 移动端（`mobile/pubspec.yaml` / `mobile/pubspec.lock`）

| 包名 | 锁定版本 | 许可证 | 范围 |
| :--- | :--- | :--- | :--- |
| **Flutter SDK (`flutter`、`flutter_localizations`)** | SDK（`Dart ^3.14.4`） | `BSD-3-Clause` | 运行时 |
| **`material_ui`** | `1.14.0` | `BSD-3-Clause` | 运行时 |
| **`cupertino_ui`** | `1.1.8` | `BSD-3-Clause` | 运行时 |
| **`http`** | `1.7.0` | `BSD-3-Clause` | 运行时 |
| **`web_socket_channel`** | `3.0.3` | `BSD-3-Clause` | 运行时 |
| **`shared_preferences`** | `2.5.6` | `BSD-3-Clause` | 运行时 |
| **`path_provider`** | `2.1.7` | `BSD-3-Clause` | 运行时 |
| **`markdown`** | `7.4.0` | `BSD-3-Clause` | 运行时 |
| **`webview_flutter`** | `4.14.1` | `BSD-3-Clause` | 运行时 |
| **`cupertino_icons`** | `1.0.9` | `MIT` | 运行时 |
| **`file_picker`** | `10.3.10` | `MIT` | 运行时 |
| **`lucide_icons_flutter`** | `3.1.25` | `MIT` | 运行时（`Copyright (c) 2024 vqhapp`，图标集基于 Lucide ISC） |
| **`flutter_lints`** | `6.0.0` | `BSD-3-Clause` | 仅开发检查 |

---

## 5. 源码适配与上游规范参考（Upstream Inspirations & Specifications）

| 上游项目 | 许可证 | 参考 / 适配内容说明 |
| :--- | :--- | :--- |
| **`getpaseo/paseo`** | `Apache-2.0` | ACP 智能体扩展注册表目录参考（本仓库现已扩展至 50 款标准 ACP CLI、全量外壳层引擎 67+ 款）、Codex/OpenCode/Pi 持久双向 RPC/SSE 交互模型及 `/handoff`、`/advisor`、`/committee` 协作预设规范（未捆绑源码或二进制） |
| **`stablyai/orca`** (`Copyright (c) 2026 Lovecast Inc.`) | `MIT` | Bot 系统适配来源（commit `a3c5d0e`）：24 个内置模板目录、Bot Home 目录约定（`SOUL.md`/`MEMORY.md`/`CLAUDE.md`/`memory/`）、首轮引导、侧边栏文件夹/搜索模型、连接器与导入来源发现/计划结构，以及按会话向各 CLI 注入 MCP 与常驻指令模式（`src/bots/cli-inject.js`），完整许可全文见根目录 [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) |
| **`HyunSeob/droidpod`** (`Copyright (c) 2026 HyunSeob`) | `MIT` | Android 手机被控核心选择性适配来源（commit `d96b593`）：无障碍控件树与选择器、截图几何编码、通知监听与 RemoteInput 快捷回复、敏感应用拦截、暂停纪元保护及 `sent`/`not_sent`/`unknown` RPC 契约（`android/app/src/main/java/net/localmcp/mobile/phone/`），详见根目录 [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) 与 [`android/UPSTREAM.md`](../android/UPSTREAM.md) |
| **`x500x/local-mcp-go`** | `Apache-2.0` | Android 独立节点 Go 侧车适配参考：`android_dns` DNS 探测与 DoH 回退、`cloudflared --edge` Quick Tunnel 绕过方案、`jniLibs` `useLegacyPackaging` W^X 打包规范及 Android 14/15 `SPECIAL_USE` 前台保活模式（`tools/mobile-node/`、`tools/tsfunnel/android_dns_linux.go`、`android/app/src/main/java/net/localmcp/mobile/KeepAliveService.kt`），以及 CLI stdio 守护设计参考（`src/cli/stdio.js`、`stdio-guard.js`、`stdio-entry.js`） |
| **`deepseek-ai/deepseek-harness`** (`DSH`) | `MIT` | 远程工作台 `src/ui/public/app.js` 中的移动端 `VisualViewport` 与外层滚动保护逻辑（`bindMobileViewportEngine`）移植自 `viewport.ts` |

---

## 6. 第三方品牌图标与商标说明

`src/ui/public/engine-icons.js` 与 `mobile/assets/engines/` 中内置的离线图标仅用于标识已发现或注册的第三方 AI 引擎，来源审计见 [`ENGINE_ICON_SOURCES.md`](ENGINE_ICON_SOURCES.md)。所有产品名称、标识与商标版权均归各自权利人所有。

---

各上游开源组件的完整许可证文本与版权声明均归原作者所有，遵循其各自公布的开源协议条款（`MIT`、`Apache-2.0`、`BSD-2-Clause`、`BSD-3-Clause`、`ISC`、`OFL-1.1`、`EPL-1.0`），标准许可全文见仓库根目录 [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) 与 [`LICENSE`](../LICENSE)。

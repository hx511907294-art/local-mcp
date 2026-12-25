<div align="center">

<a href="https://localmcp.net/zh-hant/"><img src="https://localmcp.net/favicon.svg" width="56" height="56" alt="LocalMCP" /></a>

<h1>LocalMCP</h1>

<p><strong>零中心伺服器 LocalMCP — 全端直連本機 AI 與工具。</strong></p>

<p>免登入 · 免費公網 · 直連 ChatGPT / Gemini / Muse / Grok Bot · Codex / AGY / Claude 代理互聯 · 行動遠端控制</p>

<p>
  <a href="https://localmcp.net/zh-hant/"><img src="https://img.shields.io/badge/Website-localmcp.net-dfb053?labelColor=151412" alt="localmcp.net" /></a>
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

<p><a href="../README.md">English</a> · <a href="README_ZH.md">简体中文</a> · <strong>繁體中文</strong> · <a href="README_JA.md">日本語</a> · <a href="README_ES.md">Español</a> · <a href="README_KO.md">한국어</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_PT.md">Português</a> · <a href="https://localmcp.net/zh-hant/"><strong>localmcp.net</strong></a></p>

</div>

<p align="center">
  <a href="https://localmcp.net/zh-hant/"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-zh-hant-dark.webp?v=20261219v3" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-zh-hant-light.webp?v=20261219v3" />
    <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-zh-hant-dark.webp?v=20261219v3" width="900" alt="一套底座貫穿 PC · Mac · 手機 · 伺服器" />
  </picture></a>
</p>
<p align="center"><sub><strong>一套底座貫穿 PC · Mac · 手機 · 伺服器</strong> — 區域網路與加密通道直連自有硬體，零帳號、零雲端中轉留存。</sub></p>

## 下載與安裝

| 平台 | 形態 | 直接下載（始終最新） |
| :--- | :--- | :--- |
| **Windows x64** | Windows 安裝版（MSI 靜默安裝與系統匣常駐，推薦） | [LocalMCP-win-x64.msi](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64.msi) |
| **Windows x64** | Windows 可攜版（ZIP 解壓即用） | [LocalMCP-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64-portable.zip) |
| **macOS** | macOS 原生桌面版（Apple Silicon DMG） | [LocalMCP-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-mac-arm64.dmg) |
| **Linux x64** | 桌面版（AppImage / deb，計劃下個正式版提供） | [正式版](https://github.com/ssesweb/local-mcp/releases/latest) · [預覽版](https://github.com/ssesweb/local-mcp/releases/tag/preview) |
| **Android** | Android 原生用戶端預覽版（純 Kotlin APK） | [LocalMCP-android.apk](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-android.apk) |

- **AI 一鍵安裝與設定（Win / macOS / Linux）**（[AGENT_SETUP.md](AGENT_SETUP.md)）— 一句話自動安裝、鎖定固定網址或排查問題：

```text
閱讀 https://raw.githubusercontent.com/ssesweb/local-mcp/main/docs/AGENT_SETUP.md ，為目前裝置自動安裝、設定（含固定網址）並啟動 LocalMCP
```

## 1 分鐘連接 Gemini / ChatGPT / Muse / Grok Bot

<table>
  <tr>
    <td width="33.3%" valign="top">
      <strong>01 · 啟動並複製位址</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step1-zh-hant.webp?v=20261219v1" width="100%" alt="01 · 啟動並複製位址" /><br>
      <sub>點中央圓環啟動，再點「複製連線網址」。</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>02 · 貼上位址</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-gemini-zh.webp" width="100%" alt="02 · 貼上位址" /><br>
      <sub>Gemini（<code>自訂</code>）· ChatGPT（<code>新增自訂 MCP</code>）· Muse · Grok Bot。</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>03 · 輸入 @LocalMCP</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step3-live-zh.webp" width="100%" alt="03 · 輸入 @LocalMCP" /><br>
      <sub>查狀態、搜檔案、改程式碼、執行指令。</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>手機連線與 Android 安裝</strong></summary>

電腦連線後開啟**工作台**，用手機相機掃區域網路或公網 QR Code 開啟網頁版，或在 Android 用戶端點**掃碼連線電腦**（**工作台 → 下載 Android 用戶端**；iPhone 直接使用瀏覽器）。

<p align="center"><img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/mobile-zh-hant.webp?v=20261219v3" width="720" alt="手機連線與 Android 安裝示範" /></p>
</details>

<details id="lock-fixed-domain">
<summary><strong>固定網址（Cloudflare / Tailscale / FRP）</strong></summary>

- 已有網域 → **CF 帳號授權**（Cloudflare）
- 沒有網域 → **Tailscale Funnel**
- 自有伺服器 → **自訂 FRP** · [查看通道設定](https://localmcp.net/web/doc/tunnel/#lock-fixed-domain)

<p align="center"><img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/domain-zh-hant.webp?v=20261219v3" width="720" alt="如何選擇固定網址" /></p>
</details>

<details>
<summary><strong>ChatGPT 接入示範 · 安全與系統匣</strong></summary>

- **連線位址只給自己用**：含 `secret-key` 的位址等同授權目錄鑰匙，切勿外傳；點擊「隨機」換新金鑰即可讓舊連結立即作廢。
- **關視窗不斷線、更省記憶體**：連上後點擊右上角 `×` 僅收進系統匣輕量常駐，自動釋放前端介面記憶體。
- **全域 `AGENTS.md` 與 10 個置頂技能**：雲端 AI 每次連線自動優先套用預設規則與常用技能。

<p align="center"><img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-chatgpt-zh.webp" width="760" alt="ChatGPT Custom MCP Demo" /></p>
</details>

## 核心能力

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-light.webp" />
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" width="900" alt="把本機能力封裝為標準對外 MCP" />
</picture></p>
<p align="center"><sub>目錄白名單 · 金鑰一鍵作廢。</sub></p>

- **操控這台電腦**：秒搜檔案、讀寫改內容、執行指令、背景操作軟體、分享檔案與本機網頁。
- **統一管理本機 AI**：把電腦上已裝的 Claude Code、Codex、Cursor、Gemini CLI 等 60+ 工具收進同一個介面。
- **手機網頁都能連**：用瀏覽器或 Android 隨時連上電腦、看圖片影片、讓不同 AI 接力做事。
- **記住你的習慣**：自動同步個人規則與內建技能（協作、行事曆、PowerShell）。

<details>
<summary><strong>查看全部工具清單（21 項）</strong></summary>

| 類別 | 工具 / 技能 | 說明 |
| :--- | :--- | :--- |
| 檔案與檢索 | `list_directory` | 依 1 到 3 層深度列出指定目錄中的檔案與子資料夾 |
| 檔案與檢索 | `read_file` | 依行號區間或位元組偏移讀取本機檔案內容，避免一次載入超大檔案 |
| 檔案與檢索 | `write_file` | 建立、覆寫或附加寫入 UTF-8 文字或 Base64 二進位檔案 |
| 檔案與檢索 | `edit_file` | 對指定 UTF-8 檔案執行精確文字取代、批次修改或依行段取代 |
| 檔案與檢索 | `apply_patch` | 將統一 Diff 或結構化修補程式直接套用到目標檔案 |
| 檔案與檢索 | `transfer_file` | 查看檔案屬性、分塊讀寫、複製移動、永久刪除或透過 HTTP 下載上傳 |
| 檔案與檢索 | `search_files` | 呼叫 Windows Everything 或 macOS Spotlight 毫秒級檢索本機檔案路徑 |
| 終端機與連接埠 | `computer_status` | 查看主機系統資訊、已授權根目錄、權限能力、引導規則與技能清單 |
| 終端機與連接埠 | `code_diagnostics` | 執行 TypeScript (tsc)、ESLint 或 Ruff 靜態檢查並回傳錯誤 |
| 終端機與連接埠 | `run_shell` / `run_command` | 在已授權工作區內執行嚴格模式 Shell（透過 `shell` 參數統一支援 PowerShell、Bash/Zsh 與 macOS AppleScript）或無殼 argv 命令；舊 `run_powershell` / `run_applescript` 保留隱藏別名 |
| 終端機與連接埠 | `expose_port` | 複用現有公網通道免 SSH 透出本機 localhost 埠或反向代理；單檔暫存分享使用 `/f/<token>`（優先 LAN 直連 → 現有 WebRTC DataChannel 64KB 分片 → 通道 HTTP Range 回退），於 **設定 → 暫存檔案** 管理 TTL 與撤銷 |
| 終端機與連接埠 | `localmcp_info` | 查看版本、公網入口與工作台網址、呼叫統計、更新狀態或原地熱重載 |
| 無焦點操控 | `computer` | 統一 18 動作桌面操控工具，涵蓋視窗與無障礙樹讀取、背景操作、截圖、游標、開啟連結/路徑/應用、鍵鼠與批次步驟；舊 `desktop_inspect` / `desktop_act` / `take_screenshot` / `open_target` 保留隱藏別名 |
| 多代理與 Bot | `agent_list` / `agent_project` / `agent_register` | 列出或全文檢索本機已發現的 AI 引擎、專案、工作階段與任務 · 列出、新建或註冊供多代理協同使用的工作區專案 |
| 多代理與 Bot | `agent_dispatch` / `agent_result` / `agent_notify` / `bot_create` | 派發子任務並回傳預覽連結 · 查詢狀態、讀取歷史（`session_read`）、回傳或取消 · 建立外部 Bot（擁有者權限） |
| 內建技能包 | `localmcp-mesh` | 多代理跨工作階段協同技能包 |
| 內建技能包 | `localmcp-calendar` | 相容 Windows 與 macOS：寫入行事曆提醒、查詢近期安排、產生標準 ICS 行事曆項目 |
| 內建技能包 | `powershell-windows` | Windows 專屬：PowerShell 安全呼叫（`-File`、`LiteralPath`、遞迴刪除校驗）與 coreutils 替代指南 |

</details>

## 社群與授權

- **X (Twitter)**: [@sses_alain](https://x.com/sses_alain) · **GitHub Issues**: [Issues](https://github.com/ssesweb/local-mcp/issues) · **LINUX DO**: [linux.do](https://linux.do)

<details>
<summary>微信交流群 · QQ 交流群（<code>801123215</code>）· 作者微信 QR Code</summary>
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

含 `secret-key` 的連線位址僅限本人可信用戶端使用。<br>
本專案採用 [Apache License 2.0](../LICENSE) 開源（Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)）。<br>
散佈或衍生作品均須保留 [NOTICE](../NOTICE) 與 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) · [隱私政策](https://localmcp.net/privacy)。

由 **Tong Li（QuietPhoenix）** 獨立設計與維護 — 歡迎技術交流、企業合作與 **AI / Agent 工程方向全職團隊機會**。<br>
聯絡：X [@sses_alain](https://x.com/sses_alain) · 微信 `Quiet_Phoenix`（備註 `LocalMCP`）· 信箱 `tongfeng5861#foxmail.com`（`#` → `@`）· [www.quietphoenix.top](https://www.quietphoenix.top)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveRuntimeLocale } from "../ui/copy.js";
import { scanAgentEcosystem } from "../agents/ecosystem-discovery.js";
import { TOOL_CATALOG, getMeshTargetMap, resolveCatalogParentDir, resolveCatalogSkillDir } from "./tool-catalog.js";

export const MESH_SKILL_NAME = "localmcp-mesh";
export const MESH_MANAGED_MARKER = "<!-- localmcp-managed: localmcp-mesh -->";
export const CORE_SPLIT_SKILL_NAMES = Object.freeze([
  "localmcp-search",
  "localmcp-sessions",
  "localmcp-notify",
]);
export const ALL_MANAGED_MESH_SKILL_NAMES = Object.freeze([
  MESH_SKILL_NAME,
  ...CORE_SPLIT_SKILL_NAMES,
]);

export function managedSkillMarker(skillName) {
  return `<!-- localmcp-managed: ${skillName} -->`;
}

const name = MESH_SKILL_NAME;

function readMeshPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    return String(pkg?.version || "0.2.4").trim() || "0.2.4";
  } catch {
    return "0.2.4";
  }
}

function normalizeLf(text) {
  return String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

function parseSemverTuple(raw) {
  const m = String(raw || "").trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] || "",
  };
}

export function compareMeshSemver(a, b) {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;
  if (pa.prerelease === pb.prerelease) return 0;
  return pa.prerelease < pb.prerelease ? -1 : 1;
}

export function extractManagedSkillVersion(markdown) {
  const m = String(markdown || "").match(/LocalMCP v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
  return m ? m[1] : "";
}

function readExistingManagedSkillVersion(dir) {
  try {
    const md = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
    return extractManagedSkillVersion(md);
  } catch {
    return "";
  }
}

function sanitizeSkillDescription(raw) {
  const cleaned = String(raw || "")
    .replace(/[<>]/g, "")
    .replace(/\r?\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= 1024) return cleaned;
  return cleaned.slice(0, 1021).trimEnd() + "...";
}

function resolveMeshLocalPort(runtimeSummary = null) {
  const raw = Number(runtimeSummary?.localPort || runtimeSummary?.port || 0);
  return Number.isInteger(raw) && raw > 0 && raw <= 65535 ? raw : 20549;
}

const MESH_DESC_LOCALES = Object.freeze({
  zh: {
    sep: "、",
    openParen: "（",
    closeParen: "）",
    shortDesc: "本地 MCP 通用连接器与多智能体协同兜底",
    searchHint: { win32: "Everything 毫秒检索", darwin: "Spotlight 毫秒检索", other: "本地文件快速检索" },
    gui: "desktop_inspect/desktop_act（Cua 无焦点后台操控）",
    open: "expose_port（端口预览与反向代理）/open_target",
    agents: "agent_project/agent_list/agent_dispatch/agent_notify/agent_result（跨智能体项目与会话协同）",
    format: (parts) =>
      `本地 MCP 通用连接器：查工具/Schema/调用、桌面操控、端口与协同兜底。直连本机 /mcp 获取实时工具并调用（含 ${parts}）；高频场景优先用 localmcp-search/sessions/notify，也可在全文搜历史会话、读写代码、后台桌面操控、端口透出或协同兜底时触发。`,
  },
  "zh-Hant": {
    sep: "、",
    openParen: "（",
    closeParen: "）",
    shortDesc: "本機 MCP 通用連接器與多智能體協同兜底",
    searchHint: { win32: "Everything 毫秒搜尋", darwin: "Spotlight 毫秒搜尋", other: "本機檔案快速搜尋" },
    gui: "desktop_inspect/desktop_act（Cua 無焦點背景操控）",
    open: "expose_port（連接埠預覽與反向代理）/open_target",
    agents: "agent_project/agent_list/agent_dispatch/agent_notify/agent_result（跨智能體專案與會話協同）",
    format: (parts) =>
      `本機 MCP 通用連接器：查工具/Schema/呼叫、桌面操控、連接埠與協同兜底。直連本機 /mcp 取得即時工具並呼叫（含 ${parts}）；高頻場景優先用 localmcp-search/sessions/notify，亦可在全文搜尋歷史會話、讀寫程式碼、背景桌面操控、連接埠透出或協同兜底時觸發。`,
  },
  en: {
    sep: ", ",
    openParen: " (",
    closeParen: ")",
    shortDesc: "Universal local MCP connector & fallback mesh",
    searchHint: { win32: "Everything instant search", darwin: "Spotlight instant search", other: "fast file search" },
    gui: "desktop_inspect/desktop_act (background Cua)",
    open: "expose_port (port preview & proxy)/open_target",
    agents: "agent_project/agent_list/agent_dispatch/agent_notify/agent_result (project & session mesh)",
    format: (parts) =>
      `Local MCP connector: live tools, schema, call & fallback. Connects to local /mcp to list/invoke authorized tools (${parts}). Prefer localmcp-search/sessions/notify for common tasks; trigger here for generic LocalMCP tools, search files or session history, desktop UI, ports, or multi-agent fallback.`,
  },
  ja: {
    sep: "、",
    openParen: "（",
    closeParen: "）",
    shortDesc: "汎用ローカル MCP コネクタ＆連携フォールバック",
    searchHint: { win32: "Everything 高速検索", darwin: "Spotlight 高速検索", other: "高速ファイル検索" },
    gui: "desktop_inspect/desktop_act（Cua 背景操作）",
    open: "expose_port（ポート公開・プロキシ）/open_target",
    agents: "agent_project/agent_list/agent_dispatch/agent_notify/agent_result（プロジェクト・セッション連携）",
    format: (parts) =>
      `ローカルMCP汎用コネクタ：ツール取得・Schema・実行・連携予備。ローカル /mcp へ直結し認可済み機能（${parts}）を呼び出します。高頻度用途は localmcp-search/sessions/notify を優先し、汎用ツール実行・高速検索・過去セッション検索・画面操作・ポート公開・連携フォールバック時に使用します。`,
  },
  es: {
    sep: ", ",
    openParen: " (",
    closeParen: ")",
    shortDesc: "Conector MCP local dinámico y respaldo multiagente",
    searchHint: { win32: "búsqueda instantánea Everything", darwin: "búsqueda instantánea Spotlight", other: "búsqueda rápida de archivos" },
    gui: "desktop_inspect/desktop_act (Cua en segundo plano)",
    open: "expose_port (vista previa de puertos y proxy)/open_target",
    agents: "agent_project/agent_list/agent_dispatch/agent_notify/agent_result (malla de proyectos y sesiones)",
    format: (parts) =>
      `Conector MCP local: herramientas, esquema y respaldo. Conecta a /mcp local para listar e invocar herramientas (${parts}). Prefiere localmcp-search/sessions/notify para tareas frecuentes; úsalo para herramientas genéricas, archivos, historial, UI de escritorio, puertos o respaldo multiagente.`,
  },
  ko: {
    sep: ", ",
    openParen: " (",
    closeParen: ")",
    shortDesc: "범용 로컬 MCP 커넥터 및 협업 폴백",
    searchHint: { win32: "Everything 즉시 검색", darwin: "Spotlight 즉시 검색", other: "빠른 파일 검색" },
    gui: "desktop_inspect/desktop_act (백그라운드 Cua 제어)",
    open: "expose_port (포트 미리보기 및 프록시)/open_target",
    agents: "agent_project/agent_list/agent_dispatch/agent_notify/agent_result (프로젝트·세션 협업)",
    format: (parts) =>
      `로컬 MCP 범용 커넥터: 실시간 도구/스키마/호출 및 폴백. 로컬 /mcp 에 연결해 승인된 도구(${parts})를 실행합니다. 자주 쓰는 작업은 localmcp-search/sessions/notify 를 우선 사용하고, 범용 도구·파일/세션 검색·데스크톱 제어·포트 노출·협업 폴백 시 사용하세요.`,
  },
  fr: {
    sep: ", ",
    openParen: " (",
    closeParen: ")",
    shortDesc: "Connecteur MCP local dynamique et secours multi-agents",
    searchHint: { win32: "recherche instantanée Everything", darwin: "recherche instantanée Spotlight", other: "recherche rapide de fichiers" },
    gui: "desktop_inspect/desktop_act (Cua en arrière-plan)",
    open: "expose_port (aperçu de port et proxy)/open_target",
    agents: "agent_project/agent_list/agent_dispatch/agent_notify/agent_result (maillage projets et sessions)",
    format: (parts) =>
      `Connecteur MCP local: outils, schéma, appel & secours. Se connecte au /mcp local pour lister et exécuter les capacités (${parts}). Préférez localmcp-search/sessions/notify pour les tâches fréquentes; déclenchez ici pour outils génériques, fichiers, historique, UI bureau, ports ou secours.`,
  },
  de: {
    sep: ", ",
    openParen: " (",
    closeParen: ")",
    shortDesc: "Lokaler MCP-Connector & Multi-Agent-Fallback",
    searchHint: { win32: "Everything-Sofortsuche", darwin: "Spotlight-Sofortsuche", other: "schnelle Dateisuche" },
    gui: "desktop_inspect/desktop_act (Cua-Hintergrundsteuerung)",
    open: "expose_port (Port-Vorschau & Proxy)/open_target",
    agents: "agent_project/agent_list/agent_dispatch/agent_notify/agent_result (Projekt- & Sitzungs-Mesh)",
    format: (parts) =>
      `Lokaler MCP-Connector: Tools, Schema, Aufruf & Fallback. Verbindet sich mit dem lokalen /mcp für freigegebene Tools (${parts}). Nutze für häufige Aufgaben bevorzugt localmcp-search/sessions/notify; sonst hier für generische Tools, Dateien, Verlauf, Desktop-UI, Ports oder Fallback.`,
  },
  pt: {
    sep: ", ",
    openParen: " (",
    closeParen: ")",
    shortDesc: "Conector MCP local dinâmico e fallback multiagente",
    searchHint: { win32: "busca instantânea Everything", darwin: "busca instantânea Spotlight", other: "busca rápida de arquivos" },
    gui: "desktop_inspect/desktop_act (Cua em segundo plano)",
    open: "expose_port (prévia de porta e proxy)/open_target",
    agents: "agent_project/agent_list/agent_dispatch/agent_notify/agent_result (malha de projetos e sessões)",
    format: (parts) =>
      `Conector MCP local: ferramentas, esquema e fallback. Conecta ao /mcp local para listar e chamar recursos autorizados (${parts}). Prefira localmcp-search/sessions/notify para tarefas comuns; acione aqui para ferramentas genéricas, arquivos, histórico, UI, portas ou fallback.`,
  },
});

const SPLIT_SEARCH_ENGINE_LABEL = Object.freeze({
  win32: "Everything",
  darwin: "Spotlight",
  other: "locate",
});

const CORE_SPLIT_DESC_BUILDERS = Object.freeze({
  "localmcp-search": {
    zh: (e) => `毫秒搜文件(${e})：按名称/内容/扩展名/时间检索与分页。优先直调 search_files，未挂载则调 mesh.mjs，避免全盘慢扫。`,
    "zh-Hant": (e) => `毫秒搜檔案(${e})：按名稱/內容/副檔名/時間檢索與分頁。優先直呼 search_files，未掛載則呼 mesh.mjs，避免全盤慢掃。`,
    en: (e) => `Fast file search (${e}): name, content, ext, paging. Call search_files directly or fallback to mesh.mjs; avoid slow disk scans.`,
    ja: (e) => `高速ファイル検索(${e})：名前・内容・拡張子・ページ送り。search_files を優先、未接続時は mesh.mjs を使用。`,
    es: (e) => `Búsqueda rápida (${e}): nombre, contenido, paginar. Usa search_files o mesh.mjs en lugar de escaneos lentos.`,
    ko: (e) => `빠른 파일 검색(${e}): 이름/내용/확장자/페이지네이션. search_files 우선, 미연결 시 mesh.mjs 사용.`,
    fr: (e) => `Recherche rapide (${e}): nom, contenu, pagination. Appelez search_files ou mesh.mjs.`,
    de: (e) => `Schnelle Suche (${e}): Name, Inhalt, Seiten. Direkt search_files oder mesh.mjs nutzen.`,
    pt: (e) => `Busca rápida (${e}): nome, conteúdo e paginação. Use search_files ou mesh.mjs.`,
  },
  "localmcp-sessions": {
    zh: () => "查历史会话与交接：全文搜记录、session_read、@handoff，免翻 .jsonl。优先调 agent_list/agent_notify，未挂载则调 mesh.mjs。",
    "zh-Hant": () => "查歷史會話與交接：全文搜紀錄、session_read、@handoff，免翻 .jsonl。優先呼 agent_list/agent_notify，未掛載則呼 mesh.mjs。",
    en: () => "Session history search, session_read & @handoff recall. Avoid raw .jsonl scans; use agent_list/agent_notify or mesh.mjs.",
    ja: () => "過去セッション検索・session_read・@handoff 取得（生 .jsonl 不要）。agent_list/agent_notify または mesh.mjs を使用。",
    es: () => "Historial de sesiones: buscar, session_read y @handoff. Evita leer .jsonl; usa agent_list/agent_notify o mesh.mjs.",
    ko: () => "세션 기록 검색, session_read, @handoff 조회(.jsonl 불필요). agent_list/agent_notify 또는 mesh.mjs 사용.",
    fr: () => "Historique sessions: recherche, session_read, @handoff. Évitez .jsonl; utilisez agent_list/agent_notify ou mesh.mjs.",
    de: () => "Sitzungsverlauf: Suche, session_read & @handoff-Abruf. Ohne rohe .jsonl-Scans; nutze agent_list/agent_notify oder mesh.mjs.",
    pt: () => "Histórico de sessões: busca, session_read e @handoff. Evite .jsonl; use agent_list/agent_notify ou mesh.mjs.",
  },
  "localmcp-notify": {
    zh: () => "跨会话通知派活：notify/dispatch/steer/interrupt/wait_ms、after_seq 增量等待；免拼原始 RPC。已挂载直调 MCP，否则调 mesh.mjs。",
    "zh-Hant": () => "跨會話通知派工：notify/dispatch/steer/interrupt/wait_ms、after_seq 增量等待；免拼原始 RPC。已掛載直呼 MCP，否則呼 mesh.mjs。",
    en: () => "Cross-session notify, dispatch, steer, interrupt, wait_ms, after_seq polling. Avoid raw RPC; use MCP tools or mesh.mjs.",
    ja: () => "セッション間通知・委譲：notify/dispatch/steer/interrupt/wait_ms・after_seq 待機。生 RPC 不要、MCP または mesh.mjs を使用。",
    es: () => "Notificar/delegar sesiones: steer, interrupt y wait_ms, after_seq. Evita RPC crudo; usa MCP o mesh.mjs.",
    ko: () => "세션 간 알림/위임: notify/dispatch/steer/interrupt/wait_ms, after_seq 대기. 원시 RPC 대신 MCP 또는 mesh.mjs 사용.",
    fr: () => "Notifier/déléguer sessions: steer, interrupt, wait_ms, after_seq. Évitez le RPC brut; utilisez MCP ou mesh.mjs.",
    de: () => "Sessions steuern: notify, dispatch, steer, wait_ms, interrupt & after_seq. Ohne rohes RPC; MCP oder mesh.mjs.",
    pt: () => "Notificar/delegar sessões: steer, interrupt e wait_ms, after_seq. Evite RPC bruto; use MCP ou mesh.mjs.",
  },
});

function renderOpenAiYaml(runtimeSummary = null, localeCode = "en") {
  const localPort = resolveMeshLocalPort(runtimeSummary);
  const mcpUrl = `http://127.0.0.1:${localPort}/mcp`;
  const spec = MESH_DESC_LOCALES[localeCode] || MESH_DESC_LOCALES.en;
  return normalizeLf(`interface:
  display_name: "LocalMCP Mesh"
  short_description: ${JSON.stringify(spec.shortDesc)}
  default_prompt: "Use $localmcp-mesh to list live local MCP tools and execute authorized tasks."

dependencies:
  tools:
    - type: "mcp"
      value: "localmcp"
      description: "LocalMCP streamable HTTP MCP server"
      transport: "streamable_http"
      url: ${JSON.stringify(mcpUrl)}

policy:
  allow_implicit_invocation: true
`);
}

function summarizeRuntimeCapabilities(runtimeSummary = null) {
  const version = String(runtimeSummary?.version || readMeshPackageVersion()).trim() || "0.2.4";
  const localPort = resolveMeshLocalPort(runtimeSummary);
  const platform = String(runtimeSummary?.platform || process.platform).trim().toLowerCase() || process.platform;
  const perms = runtimeSummary?.permissions && typeof runtimeSummary.permissions === "object"
    ? runtimeSummary.permissions
    : {};
  const enabled = {
    writes: perms.ALLOW_WRITES !== false,
    shell: perms.ALLOW_SHELL !== false,
    screenshot: perms.ALLOW_SCREENSHOT !== false,
    open: perms.ALLOW_OPEN !== false,
    gui: perms.ALLOW_GUI !== false,
    applescript: platform === "darwin" && perms.ALLOW_APPLESCRIPT !== false,
    powershell: platform === "win32" && perms.ALLOW_SHELL !== false,
    agents: perms.ALLOW_AGENTS !== false,
  };
  const groups = ["fs", "search"];
  if (enabled.writes) groups.push("write");
  if (enabled.shell) groups.push("shell");
  if (enabled.gui || enabled.screenshot) groups.push("cua");
  if (enabled.open) groups.push("open/proxy");
  if (enabled.agents) groups.push("agents");
  const capTag = runtimeSummary?.permissions ? ` | capabilities: ${groups.join(",")}` : "";
  const platformKey = platform === "win32" ? "win32" : platform === "darwin" ? "darwin" : "other";
  const shellNames = ["run_shell", "run_command"];

  const descriptions = {};
  for (const [loc, spec] of Object.entries(MESH_DESC_LOCALES)) {
    const parts = [
      "computer_status",
      `search_files${spec.openParen}${spec.searchHint[platformKey]}${spec.closeParen}`,
      enabled.writes ? "read_file/write_file/edit_file/apply_patch/transfer_file" : "list_directory/read_file",
      "code_diagnostics",
    ];
    if (enabled.shell) parts.push(shellNames.join("/"));
    if (enabled.gui) parts.push(spec.gui);
    if (enabled.screenshot) parts.push("take_screenshot");
    if (enabled.open) parts.push(spec.open);
    if (enabled.agents) parts.push(spec.agents);
    descriptions[loc] = sanitizeSkillDescription(spec.format(parts.join(spec.sep)));
  }

  return {
    version,
    localPort,
    platformKey,
    capTag,
    enabled,
    descriptions,
  };
}

function renderMeshCommandPrefix(skillDir = "") {
  if (!skillDir) return "node mesh.mjs";
  const scriptPath = path.join(path.resolve(skillDir), "mesh.mjs");
  return `node "${scriptPath}"`;
}

function renderZCodeWatchCommandPrefix(skillDir = "") {
  if (!skillDir) return "node zcode-inbox-watch.mjs";
  const scriptPath = path.join(path.resolve(skillDir), "zcode-inbox-watch.mjs");
  return `node "${scriptPath}"`;
}

function renderMeshWatchCommandPrefix(skillDir = "") {
  if (!skillDir) return "node mesh-inbox-watch.mjs";
  const scriptPath = path.join(path.resolve(skillDir), "mesh-inbox-watch.mjs");
  return `node "${scriptPath}"`;
}

function renderMeshSkillDocs(
  cmd,
  watchCmd = "node zcode-inbox-watch.mjs",
  meshWatchCmd = "node mesh-inbox-watch.mjs",
  runtimeSummary = null,
  localeCode = "zh"
) {
  const { version, capTag, descriptions, enabled } = summarizeRuntimeCapabilities(runtimeSummary);
  const descFor = (bodyKey) => descriptions[localeCode] || descriptions[bodyKey] || descriptions.en;
  const roomRosterZh =
    Array.isArray(runtimeSummary?.rooms) && runtimeSummary.rooms.length > 0
      ? `\n\n## 当前活跃协同群名册\n${runtimeSummary.rooms.slice(0, 8).map((r) => `- ${r.title} (\`${r.id}\`, Master \`@${r.masterAlias || "none"}\`): ${(r.members || []).map((m) => `@${m.alias}(${m.engine || "auto"})`).join(", ")}`).join("\n")}`
      : "";
  const roomRosterEn =
    Array.isArray(runtimeSummary?.rooms) && runtimeSummary.rooms.length > 0
      ? `\n\n## Active Collab Rooms\n${runtimeSummary.rooms.slice(0, 8).map((r) => `- ${r.title} (\`${r.id}\`, Master \`@${r.masterAlias || "none"}\`): ${(r.members || []).map((m) => `@${m.alias}(${m.engine || "auto"})`).join(", ")}`).join("\n")}`
      : "";
  const workbenchZh = enabled.agents
    ? `\n- 在线预览链接：\`agent_dispatch\` / \`agent_result\` 会返回无密钥 \`sessionUrl\`，也可结合 \`sessionUrlTemplate\` 与 \`{ engine, sessionId }\` 拼接。`
    : "";
  const workbenchEn = enabled.agents
    ? `\n- Remote Workbench links: \`agent_dispatch\` / \`agent_result\` return a key-free \`sessionUrl\`, or combine \`sessionUrlTemplate\` with \`{ engine, sessionId }\`.`
    : "";
  const workbenchJa = enabled.agents
    ? `\n- リモート直通リンク：\`agent_dispatch\` / \`agent_result\` がキー不要の \`sessionUrl\` を返却します。`
    : "";

  return {
    zh: normalizeLf(`---
name: localmcp-mesh
description: ${JSON.stringify(descFor("zh"))}
---
${MESH_MANAGED_MARKER}

# LocalMCP 精简主入口与通用连接器（localmcp-mesh）

> 高频能力已拆分为 3 个独立技能，请优先按需读取对应技能：
> - \`localmcp-search\`：毫秒搜本地文件（Everything/Spotlight/locate）与分页
> - \`localmcp-sessions\`：全文搜历史会话、\`session_read\` 与 \`@handoff\` 交接快照
> - \`localmcp-notify\`：跨会话 \`notify\` / \`dispatch\` / \`steer\` / \`interrupt\` / \`wait_ms\` / \`after_seq\`

本技能是单一脚本宿主（\`mesh.mjs\`）与通用 \`/mcp\` 兜底入口；严禁打印任何 \`secret-key\`，无需 \`cd\`。

## 动态探测与通用 MCP 连接器
- **先探测，不预设固定工具列表**：\`${cmd} status\` / \`${cmd} tools [--filter <kw>] [--full]\` / \`${cmd} schema <tool>\` / \`${cmd} call <tool> ['<json>'] [--arg k=v]\`
- **多智能体协同路由**：先运行 \`${cmd} list\` 读取 \`engines\` 与 \`discoveredSessions\` 的 \`activationMode\`（\`native_live\` > \`cli_ready\` > \`desktop_ui_ready\`，另有 \`needs_desktop_open\` / \`needs_cli_login\` / \`not_installed\`）及 \`foregroundPush\` / \`queueSupported\` / \`steerSupported\` / \`interruptSupported\`；\`supportsPush: false\` 且 \`available: false\` 时按 \`nextStep\` 处理或改走 \`inbox\`。

## 精简快捷命令（本地多智能体协作兜底）
- 项目与会话：\`${cmd} projects\` | \`${cmd} projects create|register <path>\` | \`${cmd} search "<关键词>" [--engine <e>] [--project <p>] [--limit <n>]\` | \`${cmd} read <SESSION_OR_URL> [--limit <n>] [--before <seq>]\`（不建议手翻磁盘原始 \`.jsonl\`）
- 通知与派活：\`${cmd} send|steer|interrupt <TARGET> "<msg>" [--wait-ms <ms>] [--after-seq <seq>]\` | \`${cmd} dispatch <TARGET> "<prompt>" [--project <p>] [--new-session]\` | \`${cmd} result|cancel <TASK_ID>\`
- 注册/群/异步提问/交接：\`${cmd} register <ID>\` | \`${cmd} notify <TO> "<msg>"\` | \`${cmd} inbox <ID>\` | \`${cmd} room list|read|post\` | \`${cmd} ask "<标题>" [--options "A|B"]\` | \`${cmd} handoff <@handoff/id>\`${workbenchZh}${roomRosterZh}

${enabled.gui ? `## 桌面 CUA 操控守则（\`desktop_inspect\` / \`desktop_act\`）
- **先读树、再操作、必验收**：先取 \`pid\`、\`window_id\` 与最新 \`element_token\`；大窗口优先 \`since:"latest"\`、\`query\` 或 \`max_depth\`。
- **\`effect:"unverifiable"\` 不等于生效**：默认 \`delivery_mode:"background"\` 返回不可验证时必须重读 \`window_state\` 确认变化，严禁空转。
- **弹出菜单 / Qt / 自绘控件切前景**：遇到 \`_localmcpCompat.popupMenuActive\`、\`background_unavailable\` 或无反应时，改用 \`focusFirst:true\` + \`delivery_mode:"foreground"\` 并复核（最小化先 \`bring_to_front\`）；批量操作前严格按 \`role\` / \`label\` / \`frame\` 过滤。

` : ""}## ZCode / Claude Code 活会话唤醒（\`zcode_inbox\` / \`claude_inbox\`）
- 目标会话需用后台 Shell（\`run_in_background\`）挂起：ZCode \`${watchCmd} --session <ID>\`；Claude Code \`${meshWatchCmd} --engine claude --session <ID>\`。收到 JSON 退出触发新一轮后请重新挂起。

> 同步快照：LocalMCP v${version}${capTag}（权限、语言或版本更新时自动刷新）
`),
    en: normalizeLf(`---
name: localmcp-mesh
description: ${JSON.stringify(descFor("en"))}
---
${MESH_MANAGED_MARKER}

# LocalMCP Slim Host & Universal Connector (localmcp-mesh)

> High-frequency workflows are split into 3 focused skills — read the matching one first:
> - \`localmcp-search\`: fast file search (Everything/Spotlight/locate) & pagination
> - \`localmcp-sessions\`: session history search, \`session_read\`, and \`@handoff\` recall
> - \`localmcp-notify\`: cross-session \`notify\` / \`dispatch\` / \`steer\` / \`interrupt\` / \`wait_ms\` / \`after_seq\`

This skill hosts the single shared \`mesh.mjs\` script and serves as the generic \`/mcp\` fallback. Never print any \`secret-key\`. No \`cd\` required.

## Core Rule: Introspect First & Universal Connector
- **Never assume a fixed tool list**: \`${cmd} status\` / \`${cmd} tools [--filter <kw>] [--full]\` / \`${cmd} schema <tool>\` / \`${cmd} call <tool> ['<json>'] [--arg k=v]\`
- **Multi-Agent Collaboration routing**: run \`${cmd} list\` first and inspect \`activationMode\` (\`native_live\` > \`cli_ready\` > \`desktop_ui_ready\`, plus \`needs_desktop_open\` / \`needs_cli_login\` / \`not_installed\`) and \`foregroundPush\` / \`queueSupported\` / \`steerSupported\` / \`interruptSupported\`. If \`supportsPush: false\` and \`available: false\`, follow \`nextStep\` or use \`inbox\`.

## Compact Shortcut Commands (Fallback)
- Projects & sessions: \`${cmd} projects\` | \`${cmd} projects create|register <path>\` | \`${cmd} search "<keyword>" [--engine <e>] [--project <p>] [--limit <n>]\` | \`${cmd} read <SESSION_OR_URL> [--limit <n>] [--before <seq>]\` (manually scanning raw \`.jsonl\` files is not recommended)
- Notify & dispatch: \`${cmd} send|steer|interrupt <TARGET> "<msg>" [--wait-ms <ms>] [--after-seq <seq>]\` | \`${cmd} dispatch <TARGET> "<prompt>" [--project <p>] [--new-session]\` | \`${cmd} result|cancel <TASK_ID>\`
- Register / room / ask / handoff: \`${cmd} register <ID>\` | \`${cmd} notify <TO> "<msg>"\` | \`${cmd} inbox <ID>\` | \`${cmd} room list|read|post\` | \`${cmd} ask "<title>" [--options "A|B"]\` | \`${cmd} handoff <@handoff/id>\`${workbenchEn}${roomRosterEn}

${enabled.gui ? `## Desktop CUA Guide (\`desktop_inspect\` / \`desktop_act\`)
- **Inspect, act, verify**: fetch \`pid\`, \`window_id\`, and fresh \`element_token\` first; on large windows prefer \`since:"latest"\`, \`query\`, or \`max_depth\`.
- **\`effect:"unverifiable"\` is not proof**: re-read \`window_state\` whenever default \`delivery_mode:"background"\` returns unverifiable; never spin blindly.
- **Escalate popup menus & Qt/custom views**: on \`_localmcpCompat.popupMenuActive\`, \`background_unavailable\`, or no-op clicks, retry with \`focusFirst:true\` + \`delivery_mode:"foreground"\` and verify (restore minimized windows with \`bring_to_front\` first); filter batch targets strictly by \`role\`, \`label\`, and \`frame\`.

` : ""}## ZCode / Claude Code Live Wakeup (\`zcode_inbox\` / \`claude_inbox\`)
- Arm a background Shell watcher (\`run_in_background\`): ZCode \`${watchCmd} --session <ID>\`; Claude Code \`${meshWatchCmd} --engine claude --session <ID>\`. Re-arm after each received JSON batch.

> Synced snapshot: LocalMCP v${version}${capTag} (auto-refreshed on permission, language, or version changes)
`),
    ja: normalizeLf(`---
name: localmcp-mesh
description: ${JSON.stringify(descFor("ja"))}
---
${MESH_MANAGED_MARKER}

# LocalMCP 軽量ホスト＆汎用コネクタ（localmcp-mesh）

> 高頻度機能は 3 つの専用スキルに分割されています。該当タスクでは先に参照してください：
> - \`localmcp-search\`：高速ファイル検索（Everything/Spotlight/locate）・ページ送り
> - \`localmcp-sessions\`：過去セッション検索・\`session_read\`・\`@handoff\` 取得
> - \`localmcp-notify\`：セッション間 \`notify\` / \`dispatch\` / \`steer\` / \`interrupt\` / \`wait_ms\` / \`after_seq\`

本スキルは共有 \`mesh.mjs\` の単一ホスト兼汎用 \`/mcp\` フォールバックです。\`secret-key\` の出力厳禁・\`cd\` 不要。

## 動的検出と汎用 MCP コネクタ
- **固定一覧を前提にせず先に動的検出**：\`${cmd} status\` / \`${cmd} tools [--filter <kw>] [--full]\` / \`${cmd} schema <tool>\` / \`${cmd} call <tool> ['<json>'] [--arg k=v]\`
- **ローカルマルチエージェント連携**：\`${cmd} list\` で \`activationMode\`（\`native_live\` > \`cli_ready\` > \`desktop_ui_ready\`、他に \`needs_desktop_open\` / \`needs_cli_login\` / \`not_installed\`）と \`foregroundPush\` / \`queueSupported\` / \`steerSupported\` / \`interruptSupported\` を確認して経路を選択します。

## ショートカット（フォールバック）
- プロジェクト・履歴：\`${cmd} projects\` | \`${cmd} projects create|register <path>\` | \`${cmd} search "<キーワード>" [--engine <e>] [--project <p>] [--limit <n>]\` | \`${cmd} read <SESSION_OR_URL> [--limit <n>] [--before <seq>]\`（生 \`.jsonl\` の手作業走査は非推奨）
- 通知・委譲：\`${cmd} send|steer|interrupt <TARGET> "<msg>" [--wait-ms <ms>] [--after-seq <seq>]\` | \`${cmd} dispatch <TARGET> "<prompt>" [--project <p>] [--new-session]\` | \`${cmd} result|cancel <TASK_ID>\`
- 登録・ルーム・質問・引継ぎ：\`${cmd} register <ID>\` | \`${cmd} notify <TO> "<msg>"\` | \`${cmd} inbox <ID>\` | \`${cmd} room list|read|post\` | \`${cmd} ask "<題名>" [--options "A|B"]\` | \`${cmd} handoff <@handoff/id>\`${workbenchJa}

${enabled.gui ? `## デスクトップ CUA ガイド（\`desktop_inspect\` / \`desktop_act\`）
- **先に状態取得・操作後に検証**：\`pid\`・\`window_id\`・最新 \`element_token\` を取得し、大規模ウィンドウは \`since:"latest"\`・\`query\`・\`max_depth\` を優先。
- **\`effect:"unverifiable"\` は成功確定ではない**：既定 \`delivery_mode:"background"\` で未確認時は必ず \`window_state\` を再確認し、空回り厳禁。
- **ポップアップ／独自描画は前景入力へ**：\`_localmcpCompat.popupMenuActive\` や無反応時は \`focusFirst:true\` + \`delivery_mode:"foreground"\` で再実行・検証（最小化時は先に \`bring_to_front\`）。一括時は \`role\`・\`label\`・\`frame\` で厳密に絞り込みます。

` : ""}## ZCode / Claude Code ライブ起動（\`zcode_inbox\` / \`claude_inbox\`）
- 対象セッションでバックグラウンド待機（\`run_in_background\`）：ZCode \`${watchCmd} --session <ID>\`、Claude Code \`${meshWatchCmd} --engine claude --session <ID>\`。受信後は再待機してください。

> 同期スナップショット：LocalMCP v${version}${capTag}（権限・言語・バージョン変更時に自動更新）
`),
  };
}

function renderSplitSkillDocs(skillName, cmd, runtimeSummary = null, localeCode = "zh") {
  const { version, platformKey, capTag } = summarizeRuntimeCapabilities(runtimeSummary);
  const engineLabel = SPLIT_SEARCH_ENGINE_LABEL[platformKey] || SPLIT_SEARCH_ENGINE_LABEL.other;
  const descBuilder = CORE_SPLIT_DESC_BUILDERS[skillName];
  const desc = sanitizeSkillDescription((descBuilder[localeCode] || descBuilder.en)(engineLabel));
  const marker = managedSkillMarker(skillName);

  if (skillName === "localmcp-search") {
    return {
      zh: normalizeLf(`---
name: localmcp-search
description: ${JSON.stringify(desc)}
---
${marker}

# LocalMCP 毫秒级文件检索（localmcp-search）

当前平台优先检索后端：\`${engineLabel}\`。不要用缓慢的全盘递归 \`dir /s\`、\`Get-ChildItem -Recurse\` 或 \`find /\` 替代。

## 双通道调用
- **已挂载 LocalMCP MCP**：直接调用 \`search_files\`。
- **未挂载 MCP**：直接调用共享脚本 \`${cmd} call search_files --arg ...\`（无需 \`cd\`，无重复脚本）。

## 常用参数与分页
- 按文件名/通配：\`pattern\`（空格=AND，\`|\`=OR）或 \`keywords\` 数组
- 按内容检索：\`content\`（别名 \`query\`），配合 \`isRegex\` / \`caseSensitive\`
- 过滤范围：\`path\`、\`extensions\`（不带点，如 \`["js","md"]\`）、\`fileType\`（\`file|dir|any\`）、\`modifiedAfter\` / \`modifiedBefore\`、\`excludeDirs\`、\`maxDepth\`
- 排序与分页：\`sortBy\`（\`relevance|mtime|ctime|size|name\`）、\`sortOrder\`（\`asc|desc\`）、\`maxResults\`（1–500）、\`offset\`（下一页用 \`offset + 返回条数\`，勿一次拉爆上下文）

## CLI 回退示例
\`\`\`text
${cmd} call search_files --arg pattern="config json" --arg maxResults=20 --arg offset=0
${cmd} call search_files --arg path="C:/repo" --arg content="TODO" --arg extensions='["js","ts"]' --arg maxResults=20
\`\`\`

> 同步快照：LocalMCP v${version}${capTag}（权限、语言或版本更新时自动刷新）
`),
      en: normalizeLf(`---
name: localmcp-search
description: ${JSON.stringify(desc)}
---
${marker}

# LocalMCP Fast File Search (localmcp-search)

Primary backend on this host: \`${engineLabel}\`. Prefer this over slow recursive disk scans (\`dir /s\`, \`Get-ChildItem -Recurse\`, \`find /\`).

## Dual-Channel Invocation
- **If LocalMCP MCP is mounted**: call \`search_files\` directly.
- **Otherwise**: run the single shared script \`${cmd} call search_files --arg ...\` (no \`cd\`, zero duplicated scripts).

## Key Parameters & Pagination
- Name/glob: \`pattern\` (space=AND, \`|\`=OR) or \`keywords\` array
- Body text: \`content\` (alias \`query\`) with \`isRegex\` / \`caseSensitive\`
- Scope filters: \`path\`, \`extensions\` (no leading dot, e.g. \`["js","md"]\`), \`fileType\` (\`file|dir|any\`), \`modifiedAfter\` / \`modifiedBefore\`, \`excludeDirs\`, \`maxDepth\`
- Sorting & paging: \`sortBy\` (\`relevance|mtime|ctime|size|name\`), \`sortOrder\` (\`asc|desc\`), \`maxResults\` (1–500), \`offset\` (advance by returned count instead of dumping everything)

## CLI Fallback Examples
\`\`\`text
${cmd} call search_files --arg pattern="config json" --arg maxResults=20 --arg offset=0
${cmd} call search_files --arg path="/repo" --arg content="TODO" --arg extensions='["js","ts"]' --arg maxResults=20
\`\`\`

> Synced snapshot: LocalMCP v${version}${capTag} (auto-refreshed on permission, language, or version changes)
`),
      ja: normalizeLf(`---
name: localmcp-search
description: ${JSON.stringify(desc)}
---
${marker}

# LocalMCP 高速ファイル検索（localmcp-search）

この環境の優先バックエンド：\`${engineLabel}\`。低速な再帰全検索（\`find /\` や \`dir /s\`）の代わりに使ってください。

## デュアルチャネル呼び出し
- **LocalMCP MCP が接続済み**：\`search_files\` を直接呼び出します。
- **未接続**：共有スクリプト \`${cmd} call search_files --arg ...\` を実行します（\`cd\` 不要・重複スクリプトなし）。

## 主な引数とページ送り
- 名前・グロブ：\`pattern\`（空白=AND、\`|\`=OR）または \`keywords\` 配列
- 本文検索：\`content\`（別名 \`query\`）、\`isRegex\` / \`caseSensitive\`
- 絞り込み：\`path\`、\`extensions\`（ドットなし例 \`["js","md"]\`）、\`fileType\`（\`file|dir|any\`）、\`modifiedAfter\` / \`modifiedBefore\`、\`excludeDirs\`、\`maxDepth\`
- 並び順・ページ送り：\`sortBy\`、\`sortOrder\`、\`maxResults\`（1–500）、\`offset\`

## CLI フォールバック例
\`\`\`text
${cmd} call search_files --arg pattern="config json" --arg maxResults=20 --arg offset=0
${cmd} call search_files --arg path="/repo" --arg content="TODO" --arg extensions='["js","ts"]' --arg maxResults=20
\`\`\`

> 同期スナップショット：LocalMCP v${version}${capTag}（権限・言語・バージョン変更時に自動更新）
`),
    };
  }

  if (skillName === "localmcp-sessions") {
    return {
      zh: normalizeLf(`---
name: localmcp-sessions
description: ${JSON.stringify(desc)}
---
${marker}

# LocalMCP 历史会话检索与交接（localmcp-sessions）

优先通过 LocalMCP 读取干净历史与交接快照；**不建议**直接去磁盘翻找解析原始 \`.jsonl\` 文件。

## 双通道调用
- **已挂载 LocalMCP MCP**：
  - 全文搜历史会话：\`agent_list(include_sessions=true, query="<关键词>", engine="<可选>", project="<可选>", limit=10)\`（返回 \`matchSnippet\`、\`matchSeq\`、\`sessionUrl\`）
  - 读单条会话干净轮次：\`agent_notify(action="session_read", to_agent="<engine>:<sid>|URL", limit=20, anchor="<before_seq>")\`
  - 读跨软件交接快照：当首行出现 \`↪ @handoff/<shortId>\` 时调用 \`agent_notify(action="room_read", anchor="@handoff/<shortId>")\`
- **未挂载 MCP**：直接调用共享脚本（无需 \`cd\`，无重复脚本）：
\`\`\`text
${cmd} search "<关键词>" [--engine <name>] [--project <name|path>] [--limit <n>]
${cmd} read <SESSION_OR_URL> [--engine <name>] [--limit <n>] [--before <seq>]
${cmd} handoff <@handoff/shortId>
\`\`\`

## 要点
- \`to_agent\` / \`<SESSION_OR_URL>\` 支持 \`<engine>:<sessionId>\`、UUID/前缀、\`localmcp://\` 或 \`/remote/chat/...\` 深链。
- 翻更早轮次时将返回的最小 \`seq\` 传给 \`anchor\`（MCP）或 \`--before\`（CLI）。
- 拿到的无密钥 \`sessionUrl\` 可直接发给用户打开远程工作台预览。

> 同步快照：LocalMCP v${version}${capTag}（权限、语言或版本更新时自动刷新）
`),
      en: normalizeLf(`---
name: localmcp-sessions
description: ${JSON.stringify(desc)}
---
${marker}

# LocalMCP Session History & Handoff Recall (localmcp-sessions)

Prefer LocalMCP for clean session history and handoffs; manually scanning raw \`.jsonl\` files on disk is **not recommended**.

## Dual-Channel Invocation
- **If LocalMCP MCP is mounted**:
  - Full-text search: \`agent_list(include_sessions=true, query="<keyword>", engine="<opt>", project="<opt>", limit=10)\` (returns \`matchSnippet\`, \`matchSeq\`, \`sessionUrl\`)
  - Read clean turns: \`agent_notify(action="session_read", to_agent="<engine>:<sid>|URL", limit=20, anchor="<before_seq>")\`
  - Recall handoff snapshot: when a prompt starts with \`↪ @handoff/<shortId>\`, call \`agent_notify(action="room_read", anchor="@handoff/<shortId>")\`
- **Otherwise**: run the single shared script (no \`cd\`, zero duplicated scripts):
\`\`\`text
${cmd} search "<keyword>" [--engine <name>] [--project <name|path>] [--limit <n>]
${cmd} read <SESSION_OR_URL> [--engine <name>] [--limit <n>] [--before <seq>]
${cmd} handoff <@handoff/shortId>
\`\`\`

## Notes
- \`to_agent\` / \`<SESSION_OR_URL>\` accepts \`<engine>:<sessionId>\`, UUID/prefix, \`localmcp://\`, or \`/remote/chat/...\` links.
- Paginate earlier turns by passing the oldest returned \`seq\` to \`anchor\` (MCP) or \`--before\` (CLI).
- Share returned key-free \`sessionUrl\` links so the user can open Remote Workbench live.

> Synced snapshot: LocalMCP v${version}${capTag} (auto-refreshed on permission, language, or version changes)
`),
      ja: normalizeLf(`---
name: localmcp-sessions
description: ${JSON.stringify(desc)}
---
${marker}

# LocalMCP 過去セッション検索・引継ぎ（localmcp-sessions）

クリーンな会話履歴と引継ぎスナップショットを優先取得してください。ディスク上の生 \`.jsonl\` の手作業走査は**非推奨**です。

## デュアルチャネル呼び出し
- **LocalMCP MCP が接続済み**：
  - 全文検索：\`agent_list(include_sessions=true, query="<キーワード>", engine="<任意>", project="<任意>", limit=10)\`
  - 履歴取得：\`agent_notify(action="session_read", to_agent="<engine>:<sid>|URL", limit=20, anchor="<before_seq>")\`
  - 引継ぎ取得：先頭が \`↪ @handoff/<shortId>\` の場合は \`agent_notify(action="room_read", anchor="@handoff/<shortId>")\`
- **未接続**：共有スクリプトを実行します（\`cd\` 不要・重複スクリプトなし）：
\`\`\`text
${cmd} search "<キーワード>" [--engine <name>] [--project <name|path>] [--limit <n>]
${cmd} read <SESSION_OR_URL> [--engine <name>] [--limit <n>] [--before <seq>]
${cmd} handoff <@handoff/shortId>
\`\`\`

## ポイント
- \`<SESSION_OR_URL>\` は \`<engine>:<sessionId>\`・UUID/前方一致・\`localmcp://\`・\`/remote/chat/...\` リンクに対応します。
- 過去ターンは \`anchor\`（MCP）または \`--before\`（CLI）でページ送りします。

> 同期スナップショット：LocalMCP v${version}${capTag}（権限・言語・バージョン変更時に自動更新）
`),
    };
  }

  return {
    zh: normalizeLf(`---
name: localmcp-notify
description: ${JSON.stringify(desc)}
---
${marker}

# LocalMCP 跨会话通知与任务派发（localmcp-notify）

严禁手工拼接原始 RPC、扫描内部 SQLite 或硬编码端口；每次跨会话发送前先查实时通道（\`native_live\` > \`cli_ready\` > \`desktop_ui_ready\`）。

## 双通道调用
- **已挂载 LocalMCP MCP**：
  - 探测目标：\`agent_list(include_sessions=true, query="<可选>")\`
  - 发送 / 插队引导 / 打断改道：\`agent_notify(action="send"|"steer"|"interrupt", to_agent="<engine>:<sid>|agentId", message="<内容>", reply_to="<自身会话>", wait_ms=0..20000, after_seq=<n>)\`
  - 派发新任务/新会话：\`agent_dispatch(target="<目标>", prompt="<指令>", project="<可选>", new_session=true, delivery_mode="auto"|"steer"|"queue"|"interrupt", wait_ms=0..20000, after_seq=<n>, reply_to="<自身会话>")\`
  - 查进度 / 取消：\`agent_result(task_id="<id>", action="get"|"cancel", output_cursor=<n>)\`
  - 离线异步提问：\`agent_notify(action="ask_user", title="<标题>", options=["A","B"], reply_to="<自身会话>")\`
- **未挂载 MCP**：直接调用共享脚本（无需 \`cd\`，无重复脚本）：
\`\`\`text
${cmd} list [--engine <e>] [--project <p>] [--query "<kw>"]
${cmd} send <TARGET> "<msg>" [--steer|--interrupt|--queue] [--wait-ms <ms>] [--after-seq <seq>] [--reply-to <self>]
${cmd} steer <TARGET> "<引导>" [--wait-ms <ms>] [--after-seq <seq>]
${cmd} interrupt <TARGET> ["<改道指令>"] [--wait-ms <ms>] [--after-seq <seq>]
${cmd} dispatch <TARGET> "<prompt>" [--project <p>] [--new-session] [--wait <sec>|--wait-ms <ms>] [--after-seq <seq>]
${cmd} result <TASK_ID> [--cursor <n>]   # 或 cancel <TASK_ID>
\`\`\`

## 增量等待与双向回执
- 传 \`wait_ms\`（0–20000ms）与 \`after_seq\` 可单次短等待新回复，避免忙轮询。
- 收到含 \`reply_to: <target>\` 的入站消息时，优先用稳定版 LocalMCP 回传 \`agent_notify(to_agent="<target>", message="<回复>", task_id="<若有>")\`。

> 同步快照：LocalMCP v${version}${capTag}（权限、语言或版本更新时自动刷新）
`),
    en: normalizeLf(`---
name: localmcp-notify
description: ${JSON.stringify(desc)}
---
${marker}

# LocalMCP Cross-Session Notify & Dispatch (localmcp-notify)

Avoid raw RPC scripts, internal DB scraping, or hardcoded ports. Probe live targets first (\`native_live\` > \`cli_ready\` > \`desktop_ui_ready\`).

## Dual-Channel Invocation
- **If LocalMCP MCP is mounted**:
  - Probe targets: \`agent_list(include_sessions=true, query="<opt>")\`
  - Send / steer / interrupt: \`agent_notify(action="send"|"steer"|"interrupt", to_agent="<engine>:<sid>|agentId", message="<text>", reply_to="<self>", wait_ms=0..20000, after_seq=<n>)\`
  - Dispatch task/session: \`agent_dispatch(target="<target>", prompt="<task>", project="<opt>", new_session=true, delivery_mode="auto"|"steer"|"queue"|"interrupt", wait_ms=0..20000, after_seq=<n>, reply_to="<self>")\`
  - Poll / cancel task: \`agent_result(task_id="<id>", action="get"|"cancel", output_cursor=<n>)\`
  - Async offline question: \`agent_notify(action="ask_user", title="<title>", options=["A","B"], reply_to="<self>")\`
- **Otherwise**: run the single shared script (no \`cd\`, zero duplicated scripts):
\`\`\`text
${cmd} list [--engine <e>] [--project <p>] [--query "<kw>"]
${cmd} send <TARGET> "<msg>" [--steer|--interrupt|--queue] [--wait-ms <ms>] [--after-seq <seq>] [--reply-to <self>]
${cmd} steer <TARGET> "<guidance>" [--wait-ms <ms>] [--after-seq <seq>]
${cmd} interrupt <TARGET> ["<redirect>"] [--wait-ms <ms>] [--after-seq <seq>]
${cmd} dispatch <TARGET> "<prompt>" [--project <p>] [--new-session] [--wait <sec>|--wait-ms <ms>] [--after-seq <seq>]
${cmd} result <TASK_ID> [--cursor <n>]   # or cancel <TASK_ID>
\`\`\`

## Incremental Waiting & Reply Loop
- Pass \`wait_ms\` (0–20000ms) with \`after_seq\` to long-poll cleanly instead of spinning.
- When an inbound message includes \`reply_to: <target>\`, reply via \`agent_notify(to_agent="<target>", message="<reply>", task_id="<if any>")\`.

> Synced snapshot: LocalMCP v${version}${capTag} (auto-refreshed on permission, language, or version changes)
`),
    ja: normalizeLf(`---
name: localmcp-notify
description: ${JSON.stringify(desc)}
---
${marker}

# LocalMCP セッション間通知・委譲（localmcp-notify）

生の RPC 組立・DB 直接読取・ポート固定は避け、送信前に必ず \`agent_list\` / \`list\` で稼働経路（\`native_live\` > \`cli_ready\` > \`desktop_ui_ready\`）を確認してください。

## デュアルチャネル呼び出し
- **LocalMCP MCP が接続済み**：
  - 対象確認：\`agent_list(include_sessions=true, query="<任意>")\`
  - 送信・ステア・中断：\`agent_notify(action="send"|"steer"|"interrupt", to_agent="<engine>:<sid>|agentId", message="<内容>", reply_to="<自セッション>", wait_ms=0..20000, after_seq=<n>)\`
  - タスク委譲：\`agent_dispatch(target="<対象>", prompt="<指示>", project="<任意>", new_session=true, delivery_mode="auto"|"steer"|"queue"|"interrupt", wait_ms=0..20000, after_seq=<n>, reply_to="<自セッション>")\`
  - 結果確認・中断：\`agent_result(task_id="<id>", action="get"|"cancel", output_cursor=<n>)\`
- **未接続**：共有スクリプトを実行します（\`cd\` 不要・重複スクリプトなし）：
\`\`\`text
${cmd} list [--engine <e>] [--project <p>] [--query "<kw>"]
${cmd} send <TARGET> "<msg>" [--steer|--interrupt|--queue] [--wait-ms <ms>] [--after-seq <seq>] [--reply-to <self>]
${cmd} steer <TARGET> "<誘導>" [--wait-ms <ms>] [--after-seq <seq>]
${cmd} interrupt <TARGET> ["<新指示>"] [--wait-ms <ms>] [--after-seq <seq>]
${cmd} dispatch <TARGET> "<prompt>" [--project <p>] [--new-session] [--wait <sec>|--wait-ms <ms>] [--after-seq <seq>]
${cmd} result <TASK_ID> [--cursor <n>]   # または cancel <TASK_ID>
\`\`\`

## 増分待機と返信ループ
- \`wait_ms\`（0–20000ms）と \`after_seq\` でビジーループを避けて応答を待機します。
- 受信に \`reply_to: <target>\` が含まれる場合は \`agent_notify(to_agent="<target>", message="<返信>", task_id="<任意>")\` で返します。

> 同期スナップショット：LocalMCP v${version}${capTag}（権限・言語・バージョン変更時に自動更新）
`),
  };
}

const MESH_SCRIPT = `import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

function parseEnvMap(filePath) {
  const map = new Map();
  if (!filePath || !fs.existsSync(filePath)) return map;
  try {
    for (const raw of fs.readFileSync(filePath, "utf8").split(/\\r?\\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      map.set(key, val);
    }
  } catch {}
  return map;
}

function redactSecrets(text, secretKey = "") {
  let out = String(text ?? "");
  if (secretKey) {
    out = out.split(secretKey).join("[REDACTED]");
    out = out.split(encodeURIComponent(secretKey)).join("[REDACTED]");
  }
  out = out.replace(/([?&]secret-key=)[^&\\s"']+/gi, "$1[REDACTED]");
  out = out.replace(/(x-secret-key\\s*[:=]\\s*)\\S+/gi, "$1[REDACTED]");
  return out;
}

function isPidAliveLocal(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch {
    return false;
  }
}

function probeTcpReachable(urlStr, timeoutMs = 450) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      resolve(false);
      return;
    }
    const host = parsed.hostname;
    const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    if (!isLoopback) {
      resolve(true);
      return;
    }
    const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      resolve(false);
      return;
    }
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch {}
      resolve(ok);
    };
    const sock = net.createConnection({ host: host === "localhost" ? "127.0.0.1" : host, port });
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => done(true));
    sock.once("timeout", () => done(false));
    sock.once("error", () => done(false));
  });
}

function readCliPidTarget(home) {
  try {
    const pidFile = path.join(home, ".local-mcp", "cli.pid.json");
    if (fs.existsSync(pidFile)) {
      const info = JSON.parse(fs.readFileSync(pidFile, "utf8"));
      if (info && typeof info.url === "string" && info.url && (!info.pid || isPidAliveLocal(info.pid))) {
        return { url: info.url, secretKey: String(info.key || "") };
      }
    }
  } catch {}
  return null;
}

function collectLocalMcpCandidates() {
  if (process.env.LOCALMCP_URL) {
    const raw = process.env.LOCALMCP_URL.trim();
    const parsed = new URL(raw);
    const key = parsed.searchParams.get("secret-key") || process.env.LOCALMCP_SECRET_KEY || "";
    parsed.searchParams.delete("secret-key");
    return [{ url: parsed.toString(), secretKey: key, explicit: true }];
  }
  const home = os.homedir();
  const targets = [];
  const seen = new Set();
  const pushTarget = (t) => {
    if (!t || !t.url || seen.has(t.url)) return;
    seen.add(t.url);
    targets.push(t);
  };

  const envFiles = [];
  if (process.env.LOCAL_MCP_DATA_DIR) {
    envFiles.push(path.join(process.env.LOCAL_MCP_DATA_DIR, ".mcp-artifacts", "quick-session.env"));
    envFiles.push(path.join(process.env.LOCAL_MCP_DATA_DIR, "session.env"));
  }
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    envFiles.push(
      path.join(appData, "local-mcp", ".mcp-artifacts", "quick-session.env"),
      path.join(appData, "local-mcp", "session.env"),
      path.join(appData, "LocalMCP", ".mcp-artifacts", "quick-session.env"),
      path.join(localAppData, "local-mcp", ".mcp-artifacts", "quick-session.env")
    );
  } else if (process.platform === "darwin") {
    const macDir = path.join(home, "Library", "Application Support", "local-mcp");
    envFiles.push(
      path.join(macDir, ".mcp-artifacts", "quick-session.env"),
      path.join(macDir, "session.env")
    );
  } else {
    const linuxDir = path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "local-mcp");
    const portableDir = path.join(home, ".local", "opt", "LocalMCP", "data");
    envFiles.push(
      path.join(portableDir, ".mcp-artifacts", "quick-session.env"),
      path.join(linuxDir, ".mcp-artifacts", "quick-session.env"),
      path.join(linuxDir, "session.env")
    );
  }
  envFiles.push(path.join(home, ".local-mcp", ".env"), path.resolve(".env"));

  for (const envFile of envFiles) {
    const envMap = parseEnvMap(envFile);
    const port = Number(envMap.get("PORT"));
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const mcpPath = envMap.get("MCP_PATH") || "/mcp";
    const mode = (envMap.get("CONNECTION_MODE") || "tunnel").toLowerCase();
    const key = mode === "local" ? "" : envMap.get("SECRET_KEY") || "";
    const base = \`http://127.0.0.1:\${port}\${mcpPath.startsWith("/") ? mcpPath : "/" + mcpPath}\`;
    pushTarget({ url: base, secretKey: key });
  }

  // The managed skill already records its live loopback endpoint. Custom
  // desktop data directories need not be under APPDATA or the current cwd.
  // Accept only our generated loopback URL, never remote YAML destinations.
  try {
    const yaml = fs.readFileSync(new URL("./agents/openai.yaml", import.meta.url), "utf8");
    const match = yaml.match(/^\\s+url:\\s*"(http:\\/\\/127\\.0\\.0\\.1:\\d+\\/mcp)"\\s*$/m);
    if (match) pushTarget({ url: match[1], secretKey: "" });
  } catch {}
  pushTarget(readCliPidTarget(home));
  return targets;
}

function findHeadlessCliEntry(home) {
  const envBin = String(process.env.LOCALMCP_CLI_BIN || "").trim();
  if (envBin) {
    if (fs.existsSync(envBin)) {
      return /\\.(?:c|m)?js$/i.test(envBin)
        ? { cmd: process.execPath, prefixArgs: [envBin] }
        : { cmd: envBin, prefixArgs: [] };
    }
    return null;
  }

  const jsCandidates = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    const hotActive = path.join(appData, "local-mcp", ".mcp-artifacts", "hot-update", "active.json");
    try {
      if (fs.existsSync(hotActive)) {
        const meta = JSON.parse(fs.readFileSync(hotActive, "utf8"));
        if (meta?.dir) jsCandidates.push(path.join(meta.dir, "bin", "cli.js"));
      }
    } catch {}
    jsCandidates.push(
      path.join(localAppData, "Programs", "LocalMCP", "resources", "app", "bin", "cli.js"),
      path.join(localAppData, "Programs", "LocalMCP", "resources", "app.asar", "bin", "cli.js")
    );
  } else if (process.platform === "darwin") {
    jsCandidates.push("/Applications/LocalMCP.app/Contents/Resources/app/bin/cli.js");
  }
  for (const candidate of jsCandidates) {
    if (candidate && fs.existsSync(candidate)) {
      return { cmd: process.execPath, prefixArgs: [candidate] };
    }
  }

  const binNames = process.platform === "win32"
    ? ["localmcp.cmd", "localmcp-cli.cmd", "localmcp.exe", "localmcp"]
    : ["localmcp", "localmcp-cli"];
  const pathDirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const name of binNames) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) {
        return { cmd: full, prefixArgs: [] };
      }
    }
  }
  return null;
}

async function tryStartHeadlessDaemon(home, cwdArg) {
  if (process.env.LOCALMCP_NO_AUTOSTART === "1") return null;
  const cli = findHeadlessCliEntry(home);
  if (!cli) return null;
  const rootDir = path.resolve(cwdArg || home || process.cwd());
  const args = [...cli.prefixArgs, "start", "--full-control", "--tunnel", "local", "--daemon", "--root", rootDir];
  const res = spawnSync(cli.cmd, args, {
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true,
    shell: process.platform === "win32" && /\\.(?:cmd|bat)$/i.test(cli.cmd),
    env: { ...process.env },
  });
  if (res.status !== 0) {
    const existing = readCliPidTarget(home);
    if (existing && await probeTcpReachable(existing.url)) return existing;
    return null;
  }
  const pidTarget = readCliPidTarget(home);
  if (pidTarget && await probeTcpReachable(pidTarget.url)) return pidTarget;
  const urlMatch = String(res.stdout || "").match(/http:\\/\\/127\\.0\\.0\\.1:\\d+\\/mcp/);
  if (urlMatch && await probeTcpReachable(urlMatch[0])) {
    return { url: urlMatch[0], secretKey: "" };
  }
  return null;
}

async function discoverLocalMcpTarget(cwdArg = "") {
  const candidates = collectLocalMcpCandidates();
  for (const candidate of candidates) {
    if (candidate.explicit) return candidate;
    if (await probeTcpReachable(candidate.url)) return candidate;
  }
  if (!process.env.LOCALMCP_URL) {
    const started = await tryStartHeadlessDaemon(os.homedir(), cwdArg);
    if (started) return started;
  }
  return null;
}

function tryDirectZCodeInboxFallback(toolName, toolArgs) {
  if (toolName !== "agent_notify" || toolArgs?.action !== "send") return null;
  const rawTo = String(toolArgs.to_agent || "").trim();
  const explicitEngine = String(toolArgs.engine || "").trim().toLowerCase();
  const isZCode = /^zcode:/i.test(rawTo) || explicitEngine === "zcode";
  const isClaude = /^claude:/i.test(rawTo) || explicitEngine === "claude";
  if (!isZCode && !isClaude) return null;
  const engine = isClaude ? "claude" : "zcode";
  const baseDir = path.dirname(fileURLToPath(import.meta.url));
  const meshSendScript = path.join(baseDir, "mesh-inbox-send.mjs");
  const legacySendScript = path.join(baseDir, "zcode-inbox-send.mjs");
  const sendScript =
    engine === "claude"
      ? fs.existsSync(meshSendScript)
        ? meshSendScript
        : ""
      : fs.existsSync(legacySendScript)
      ? legacySendScript
      : fs.existsSync(meshSendScript)
      ? meshSendScript
      : "";
  if (!sendScript) return null;
  const args = [
    sendScript,
    ...(sendScript === meshSendScript ? ["--engine", engine] : []),
    "--to",
    rawTo,
    "--from",
    String(toolArgs.from_agent || "mesh-direct"),
    "--title",
    String(toolArgs.title || "Agent Notification"),
    "--body",
    String(toolArgs.message || ""),
    "--wait",
    "10",
  ];
  const res = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 15_000, windowsHide: true });
  if (res.status === 0) {
    let receipt = {};
    try { receipt = JSON.parse(String(res.stdout || "").trim()); } catch {}
    return {
      ok: true,
      action: "send",
      toAgent: rawTo,
      delivery: "push",
      transport: engine + "_inbox",
      foregroundVisible: true,
      directFallback: true,
      ...receipt,
    };
  }
  return {
    ok: false,
    directFallbackError: String(res.stderr || res.stdout || "").trim() || (path.basename(sendScript) + " exited with " + res.status),
  };
}

function parseArgs(argv) {
  const positionals = [];
  const flags = { argList: [] };
  const boolFlags = new Set([
    "no-as-user",
    "headless",
    "all",
    "no-mark-read",
    "full",
    "new-session",
    "create-project",
    "no-git",
    "git-init",
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq > 2) {
        const k = token.slice(2, eq);
        const v = token.slice(eq + 1);
        if (k === "arg") flags.argList.push(v);
        else flags[k] = v;
      } else {
        const k = token.slice(2);
        if (boolFlags.has(k)) {
          flags[k] = true;
        } else if (i + 1 < argv.length) {
          const v = argv[++i];
          if (k === "arg") flags.argList.push(v);
          else flags[k] = v;
        } else {
          flags[k] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function parseIntOpt(value, name) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n)) throw new Error(\`Invalid integer for --\${name}: \${value}\`);
  return n;
}

function detectCallerInfo(flags = {}) {
  const explicitFrom = String(flags.from || process.env.LOCALMCP_CALLER || "").trim();
  const explicitSession = String(flags.session || "").trim();
  const explicitReplyTo = String(flags["reply-to"] || "").trim();
  const envSessionPairs = [
    ["codex", process.env.CODEX_THREAD_ID],
    ["claude", process.env.CLAUDE_SESSION_ID],
    ["antigravity", process.env.ANTIGRAVITY_CONVERSATION_ID || process.env.ANTIGRAVITY_SESSION_ID || process.env.ANTIGRAVITY_ROOT_CONVERSATION_ID],
    ["opencode", process.env.OPENCODE_SESSION_ID],
    ["mimo", process.env.MIMOCODE_SESSION_ID || process.env.MIMO_SESSION_ID],
    ["zcode", process.env.ZCODE_SESSION_ID],
    ["dsh", process.env.DSH_SESSION_ID],
  ];
  let detectedEngine = "";
  let detectedSession = explicitSession;
  for (const [eng, val] of envSessionPairs) {
    const clean = String(val || "").trim();
    if (clean) {
      detectedEngine = eng;
      if (!detectedSession) detectedSession = clean;
      break;
    }
  }
  const cwdBase = path.basename(process.cwd()) || "workspace";
  let id = explicitFrom;
  if (!id) {
    if (detectedEngine && detectedSession) {
      id = \`\${detectedEngine}:\${detectedSession}\`;
    } else if (detectedSession) {
      id = detectedSession;
    } else {
      id = \`localmcp-mesh:\${cwdBase}\`;
    }
  } else if (detectedSession && !id.includes(detectedSession)) {
    id = \`\${id}:\${detectedSession}\`;
  }
  const replyTo =
    explicitReplyTo ||
    (detectedEngine && detectedSession ? \`\${detectedEngine}:\${detectedSession}\` : detectedSession || "");
  const clientName = explicitFrom || detectedEngine || \`localmcp-mesh/\${cwdBase}\`;
  return {
    id,
    clientName,
    ...(detectedEngine ? { engine: detectedEngine } : {}),
    ...(detectedSession ? { sessionId: detectedSession } : {}),
    ...(replyTo ? { replyTo } : {}),
    cwd: cwdBase,
  };
}

function coerceArgValue(rawVal, propSchema) {
  const val = String(rawVal ?? "");
  const schemaType = Array.isArray(propSchema?.type) ? propSchema.type[0] : propSchema?.type;
  if (schemaType === "boolean") {
    if (/^(true|1|yes)$/i.test(val)) return true;
    if (/^(false|0|no)$/i.test(val)) return false;
  }
  if (schemaType === "integer" || schemaType === "number") {
    const num = Number(val);
    if (Number.isFinite(num) && val.trim() !== "") return num;
  }
  if (schemaType === "array" || schemaType === "object") {
    try { return JSON.parse(val); } catch {}
  }
  if (schemaType === "string") {
    return val;
  }
  if (val === "true") return true;
  if (val === "false") return false;
  if (val === "null") return null;
  if (/^-?\\d+(?:\\.\\d+)?$/.test(val.trim())) {
    const num = Number(val.trim());
    if (Number.isSafeInteger(num) || val.includes(".")) return num;
  }
  if ((val.startsWith("{") && val.endsWith("}")) || (val.startsWith("[") && val.endsWith("]"))) {
    try { return JSON.parse(val); } catch {}
  }
  return val;
}

function parseCallArguments(rawJsonArg, argList = [], toolSchema = null) {
  let args = {};
  if (rawJsonArg !== undefined && rawJsonArg !== "") {
    let parsed;
    try {
      parsed = JSON.parse(rawJsonArg);
    } catch (err) {
      throw new Error("Invalid JSON arguments for call: " + (err instanceof Error ? err.message : String(err)));
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Tool arguments JSON must be an object.");
    }
    args = { ...parsed };
  }
  const props = toolSchema?.properties && typeof toolSchema.properties === "object" ? toolSchema.properties : {};
  for (const pair of argList) {
    const eq = String(pair).indexOf("=");
    if (eq <= 0) {
      throw new Error(\`Invalid --arg format (expected key=value): \${pair}\`);
    }
    const key = pair.slice(0, eq).trim();
    const rawVal = pair.slice(eq + 1);
    args[key] = coerceArgValue(rawVal, props[key]);
  }
  return args;
}

function buildToolRequest(argv) {
  const action = argv[0];
  const { positionals, flags } = parseArgs(argv.slice(1));
  const [p1, p2, p3] = positionals;

  switch (action) {
    case "status":
      return { mode: "status", flags };
    case "tools":
      return { mode: "tools", flags };
    case "schema": {
      if (!p1) throw new Error("Usage: node mesh.mjs schema <TOOL_NAME>");
      return { mode: "schema", toolName: p1, flags };
    }
    case "call": {
      if (!p1) throw new Error("Usage: node mesh.mjs call <TOOL_NAME> ['<JSON_ARGS>'] [--arg key=value ...]");
      return { mode: "call", toolName: p1, rawJsonArg: p2, flags };
    }
    case "projects": {
      if (p1 === "create" || p1 === "register") {
        if (!p2) {
          throw new Error(
            p1 === "create"
              ? "Usage: node mesh.mjs projects create <NAME_OR_PATH> [--parent <dir>] [--engines all|a,b] [--no-git]"
              : "Usage: node mesh.mjs projects register <PATH> [--engines all|a,b]"
          );
        }
        const args = { action: p1, project: p2 };
        if (flags.parent) args.parent_dir = String(flags.parent);
        if (flags.engines) {
          args.engines = String(flags.engines)
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean);
        }
        if (p1 === "create") args.git_init = !flags["no-git"];
        else if (flags["git-init"]) args.git_init = true;
        if (flags.from) args.from_agent = String(flags.from);
        return { mode: "project_manage", toolName: "agent_project", toolArgs: args, flags };
      }
      if (flags.query) {
        const args = { action: "list", query: String(flags.query) };
        if (flags.engine) args.engine = String(flags.engine);
        if (flags.limit !== undefined) args.limit = parseIntOpt(flags.limit, "limit");
        if (flags.from) args.from_agent = String(flags.from);
        return { mode: "projects", toolName: "agent_project", toolArgs: args, flags };
      }
      const args = { include_sessions: true };
      if (flags.engine) args.engine = String(flags.engine);
      if (flags.project) args.project = String(flags.project);
      if (flags.from) args.from_agent = String(flags.from);
      return { mode: "projects", toolName: "agent_list", toolArgs: args, flags };
    }
    case "list": {
      const args = { include_sessions: true };
      if (flags.engine) args.engine = String(flags.engine);
      if (flags.project) args.project = String(flags.project);
      if (flags.query || flags.q) args.query = String(flags.query || flags.q);
      if (flags.limit !== undefined) args.limit = parseIntOpt(flags.limit, "limit");
      if (flags.from) args.from_agent = String(flags.from);
      return { mode: "legacy_tool", toolName: "agent_list", toolArgs: args, flags };
    }
    case "search": {
      const qVal = p1 || flags.query || flags.q;
      if (!qVal) {
        throw new Error("Usage: node mesh.mjs search <KEYWORD> [--engine <name>] [--project <name|path>] [--limit <n>] [--from <agent>]");
      }
      const args = { include_sessions: true, query: String(qVal) };
      if (flags.engine) args.engine = String(flags.engine);
      if (flags.project) args.project = String(flags.project);
      if (flags.limit !== undefined) args.limit = parseIntOpt(flags.limit, "limit");
      if (flags.from) args.from_agent = String(flags.from);
      return { mode: "legacy_tool", toolName: "agent_list", toolArgs: args, flags };
    }
    case "read": {
      if (!p1) {
        throw new Error("Usage: node mesh.mjs read <SESSION_OR_URL> [--engine <name>] [--limit <n>] [--before <seq>] [--from <agent>]");
      }
      const args = { action: "session_read", to_agent: String(p1) };
      if (flags.engine) args.engine = String(flags.engine);
      if (flags.limit !== undefined) args.limit = parseIntOpt(flags.limit, "limit");
      if (flags.before || flags.anchor) args.anchor = String(flags.before || flags.anchor);
      if (flags.from) args.from_agent = String(flags.from);
      return { mode: "legacy_tool", toolName: "agent_notify", toolArgs: args, flags };
    }
    case "send": {
      if (!p1 || !p2) {
        throw new Error("Usage: node mesh.mjs send <SESSION_OR_TARGET> <MSG> [--steer|--interrupt|--queue|--delivery-mode <m>] [--title <t>] [--cwd <dir>] [--from <agent>] [--session <sid>] [--reply-to <target>] [--no-as-user] [--engine <e>]");
      }
      const args = {
        action: "send",
        to_agent: p1,
        message: p2,
        as_user: !flags["no-as-user"],
      };
      const rawDelivery = flags["delivery-mode"] || flags.mode;
      if (flags.interrupt) {
        args.delivery_mode = "interrupt";
        args.interrupt = true;
      } else if (flags.steer) {
        args.delivery_mode = "steer";
      } else if (flags.queue) {
        args.delivery_mode = "queue";
      } else if (rawDelivery) {
        args.delivery_mode = String(rawDelivery);
      }
      if (flags.title) args.title = String(flags.title);
      if (flags.cwd) args.cwd = String(flags.cwd);
      if (flags.from) args.from_agent = String(flags.from);
      if (flags.session) args.from_session = String(flags.session);
      if (flags["reply-to"]) args.reply_to = String(flags["reply-to"]);
      if (flags.engine) args.engine = String(flags.engine);
      if (flags["wait-ms"] !== undefined) args.wait_ms = parseIntOpt(flags["wait-ms"], "wait-ms");
      if (flags["after-seq"] !== undefined) args.after_seq = parseIntOpt(flags["after-seq"], "after-seq");
      return { mode: "legacy_tool", toolName: "agent_notify", toolArgs: args, flags };
    }
    case "steer": {
      if (!p1 || !p2) {
        throw new Error("Usage: node mesh.mjs steer <SESSION_OR_TARGET> <GUIDANCE> [--title <t>] [--cwd <dir>] [--from <agent>] [--session <sid>] [--reply-to <target>] [--no-as-user] [--engine <e>] [--wait-ms <ms>] [--after-seq <seq>]");
      }
      const args = {
        action: "steer",
        to_agent: p1,
        message: p2,
        delivery_mode: "steer",
        as_user: !flags["no-as-user"],
      };
      if (flags.title) args.title = String(flags.title);
      if (flags.cwd) args.cwd = String(flags.cwd);
      if (flags.from) args.from_agent = String(flags.from);
      if (flags.session) args.from_session = String(flags.session);
      if (flags["reply-to"]) args.reply_to = String(flags["reply-to"]);
      if (flags.engine) args.engine = String(flags.engine);
      if (flags["wait-ms"] !== undefined) args.wait_ms = parseIntOpt(flags["wait-ms"], "wait-ms");
      if (flags["after-seq"] !== undefined) args.after_seq = parseIntOpt(flags["after-seq"], "after-seq");
      return { mode: "legacy_tool", toolName: "agent_notify", toolArgs: args, flags };
    }
    case "interrupt": {
      if (!p1) {
        throw new Error("Usage: node mesh.mjs interrupt <SESSION_OR_TARGET> [<NEW_PROMPT>] [--title <reason>] [--cwd <dir>] [--from <agent>] [--session <sid>] [--reply-to <target>] [--engine <e>] [--wait-ms <ms>] [--after-seq <seq>]");
      }
      const args = {
        action: "interrupt",
        to_agent: p1,
        delivery_mode: "interrupt",
        interrupt: true,
        as_user: !flags["no-as-user"],
      };
      if (p2) args.message = p2;
      if (flags.title) args.title = String(flags.title);
      if (flags.cwd) args.cwd = String(flags.cwd);
      if (flags.from) args.from_agent = String(flags.from);
      if (flags.session) args.from_session = String(flags.session);
      if (flags["reply-to"]) args.reply_to = String(flags["reply-to"]);
      if (flags.engine) args.engine = String(flags.engine);
      if (flags["wait-ms"] !== undefined) args.wait_ms = parseIntOpt(flags["wait-ms"], "wait-ms");
      if (flags["after-seq"] !== undefined) args.after_seq = parseIntOpt(flags["after-seq"], "after-seq");
      return { mode: "legacy_tool", toolName: "agent_notify", toolArgs: args, flags };
    }
    case "dispatch": {
      let targetVal = p1;
      let promptVal = p2;
      if (p1 && !p2 && (flags.project || flags.engine || flags.cwd)) {
        targetVal = flags.engine ? String(flags.engine) : "auto";
        promptVal = p1;
      }
      if (!targetVal || !promptVal) {
        throw new Error("Usage: node mesh.mjs dispatch [<TARGET>] <PROMPT> [--steer|--interrupt|--queue|--delivery-mode <m>] [--project <name|path>] [--new-session] [--engine <e>] [--cwd <dir>] [--title <t>] [--wait <sec>] [--wait-ms <ms>] [--after-seq <seq>] [--from <agent>] [--session <sid>] [--reply-to <target>]");
      }
      const args = { target: targetVal, prompt: promptVal };
      if (flags.interrupt) {
        args.interrupt = true;
        args.delivery_mode = "interrupt";
      } else if (flags.steer) {
        args.delivery_mode = "steer";
      } else if (flags.queue) {
        args.delivery_mode = "queue";
      } else if (flags["delivery-mode"]) {
        args.delivery_mode = String(flags["delivery-mode"]);
      }
      if (flags.engine) args.engine = String(flags.engine);
      if (flags.project) args.project = String(flags.project);
      if (flags.cwd) args.cwd = String(flags.cwd);
      if (flags["create-project"]) args.create_project = true;
      if (flags["no-git"]) args.git_init = false;
      if (flags["new-session"]) args.new_session = true;
      if (flags.title) args.title = String(flags.title);
      if (flags.wait !== undefined) args.wait_seconds = parseIntOpt(flags.wait, "wait");
      if (flags["wait-ms"] !== undefined) args.wait_ms = parseIntOpt(flags["wait-ms"], "wait-ms");
      if (flags["after-seq"] !== undefined) args.after_seq = parseIntOpt(flags["after-seq"], "after-seq");
      if (flags.from) args.from_agent = String(flags.from);
      if (flags.session) args.from_session = String(flags.session);
      if (flags["reply-to"]) args.reply_to = String(flags["reply-to"]);
      if (flags["no-as-user"]) args.as_user = false;
      if (flags.headless) args.headless = true;
      return { mode: "legacy_tool", toolName: "agent_dispatch", toolArgs: args, flags };
    }
    case "result": {
      if (!p1) throw new Error("Usage: node mesh.mjs result <TASK_ID> [--cursor <n>]");
      const args = { task_id: p1, action: "get" };
      if (flags.cursor !== undefined) args.output_cursor = parseIntOpt(flags.cursor, "cursor");
      if (flags["max-chars"] !== undefined) args.max_chars = parseIntOpt(flags["max-chars"], "max-chars");
      if (flags.from) args.from_agent = String(flags.from);
      if (flags.session) args.from_session = String(flags.session);
      return { mode: "legacy_tool", toolName: "agent_result", toolArgs: args, flags };
    }
    case "cancel": {
      if (!p1) throw new Error("Usage: node mesh.mjs cancel <TASK_ID> [REASON]");
      const args = { task_id: p1, action: "cancel" };
      if (p2) args.message = p2;
      if (flags.from) args.from_agent = String(flags.from);
      return { mode: "legacy_tool", toolName: "agent_result", toolArgs: args, flags };
    }
    case "register": {
      if (!p1) {
        throw new Error("Usage: node mesh.mjs register <AGENT_ID> [--engine <e>] [--target-id <id>] [--mode push|inbox] [--workspace <dir>] [--role <r>]");
      }
      const args = { agent_id: p1 };
      if (flags.engine) args.engine = String(flags.engine);
      if (flags["target-id"]) args.target_id = String(flags["target-id"]);
      if (flags.mode) args.delivery_mode = String(flags.mode);
      if (flags.workspace) args.workspace = String(flags.workspace);
      if (flags.role) args.role = String(flags.role);
      if (flags.from) args.from_agent = String(flags.from);
      return { mode: "legacy_tool", toolName: "agent_register", toolArgs: args, flags };
    }
    case "notify": {
      if (!p1 || !p2) {
        throw new Error("Usage: node mesh.mjs notify <TO_AGENT> <MSG> [--from <agent>] [--session <sid>] [--reply-to <target>] [--title <t>] [--task-id <id>]");
      }
      const args = { action: "send", to_agent: p1, message: p2 };
      const fromAgent = flags.from || p3;
      if (fromAgent) args.from_agent = String(fromAgent);
      if (flags.session) args.from_session = String(flags.session);
      if (flags["reply-to"]) args.reply_to = String(flags["reply-to"]);
      if (flags.title) args.title = String(flags.title);
      if (flags["task-id"]) args.task_id = String(flags["task-id"]);
      if (flags.engine) args.engine = String(flags.engine);
      if (flags.cwd) args.cwd = String(flags.cwd);
      if (flags["wait-ms"] !== undefined) args.wait_ms = parseIntOpt(flags["wait-ms"], "wait-ms");
      if (flags["after-seq"] !== undefined) args.after_seq = parseIntOpt(flags["after-seq"], "after-seq");
      if (flags["no-as-user"]) args.as_user = false;
      return { mode: "legacy_tool", toolName: "agent_notify", toolArgs: args, flags };
    }
    case "inbox": {
      if (!p1) throw new Error("Usage: node mesh.mjs inbox <AGENT_ID> [--all]");
      const args = { action: "inbox", from_agent: p1 };
      if (flags.all) args.include_read = true;
      if (flags["no-mark-read"]) args.mark_read = false;
      if (flags.limit !== undefined) args.limit = parseIntOpt(flags.limit, "limit");
      return { mode: "legacy_tool", toolName: "agent_notify", toolArgs: args, flags };
    }
    case "room": {
      const sub = String(p1 || "list").toLowerCase();
      if (sub === "list") {
        const args = { include_sessions: false };
        if (p2) args.room_id = String(p2);
        return { mode: "legacy_tool", toolName: "agent_list", toolArgs: args, flags };
      }
      if (sub === "read") {
        if (!p2) throw new Error("Usage: node mesh.mjs room read <room://roomId/msg/seq | ROOM_ID> [--limit <n>]");
        const args = { action: "room_read" };
        if (String(p2).startsWith("room://")) args.anchor = String(p2);
        else args.room_id = String(p2);
        if (flags.limit !== undefined) args.limit = parseIntOpt(flags.limit, "limit");
        return { mode: "legacy_tool", toolName: "agent_notify", toolArgs: args, flags };
      }
      if (sub === "post") {
        if (!p2 || !p3) throw new Error("Usage: node mesh.mjs room post <ROOM_ID> <MSG> [--from <alias>]");
        const args = { action: "room_post", room_id: String(p2), message: String(p3) };
        if (flags.from) args.from_agent = String(flags.from);
        return { mode: "legacy_tool", toolName: "agent_notify", toolArgs: args, flags };
      }
      throw new Error("Usage: node mesh.mjs room <list|read|post> ...");
    }
    case "ask": {
      if (!p1) throw new Error("Usage: node mesh.mjs ask <TITLE> [--options 'A|B'] [--multi] [--room <ROOM_ID>] [--session <engine:sid>] [--note <SUMMARY>]");
      const args = { action: "ask_user", title: String(p1) };
      if (flags.note || flags.message) args.message = String(flags.note || flags.message);
      if (flags.room) args.room_id = String(flags.room);
      if (flags.session) args.reply_to = String(flags.session);
      if (flags.from) args.from_agent = String(flags.from);
      if (flags.options) {
        args.options = String(flags.options)
          .split("|")
          .map((x) => x.trim())
          .filter(Boolean);
      }
      if (flags.multi) args.multi_select = true;
      return { mode: "legacy_tool", toolName: "agent_notify", toolArgs: args, flags };
    }
    case "handoff": {
      if (!p1) throw new Error("Usage: node mesh.mjs handoff <@handoff/shortId | shortId>");
      const ref = String(p1).startsWith("@handoff/") || String(p1).startsWith("handoff://") || String(p1).startsWith("hof_")
        ? String(p1)
        : "@handoff/" + String(p1);
      return { mode: "legacy_tool", toolName: "agent_notify", toolArgs: { action: "room_read", anchor: ref }, flags };
    }
    default:
      throw new Error("Use: status | tools | schema | call | projects | list | search | read | send | steer | interrupt | dispatch | result | cancel | register | notify | inbox | room | ask | handoff");
  }
}

function isLoopbackUrl(urlStr) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function buildRpcHeaders(target, caller, sessionId = "", useAuth = false) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json",
    "x-localmcp-caller": caller.id,
  };
  if ((useAuth || !isLoopbackUrl(target.url)) && target.secretKey) {
    headers.authorization = "Bearer " + target.secretKey;
  }
  if (sessionId) {
    headers["mcp-session-id"] = sessionId;
  }
  return headers;
}

async function postJsonRpc(target, caller, method, params = {}, sessionId = "") {
  const sendRpc = (useAuth) =>
    fetch(target.url, {
      method: "POST",
      redirect: "error",
      headers: buildRpcHeaders(target, caller, sessionId, useAuth),
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method,
        params,
      }),
    });
  const initialUseAuth = Boolean(target._requireAuth);
  let response = await sendRpc(initialUseAuth);
  if (response.status === 401 && !initialUseAuth && target.secretKey) {
    target._requireAuth = true;
    response = await sendRpc(true);
  }
  if (!response.ok) throw new Error("LocalMCP HTTP " + response.status);
  const nextSessionId = response.headers.get("mcp-session-id") || sessionId;
  const data = await response.json();
  return { data, sessionId: nextSessionId };
}

async function initializeMcpSession(target, caller) {
  try {
    const { data, sessionId } = await postJsonRpc(target, caller, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: {
        name: caller.clientName,
        version: "1.0.0",
        ...(caller.sessionId ? { sessionId: caller.sessionId } : {}),
      },
    });
    if (data?.error) return "";
    return sessionId || "";
  } catch {
    return "";
  }
}

let activeSecret = "";
async function main() {
  try {
    const spec = buildToolRequest(process.argv.slice(2));
    const caller = detectCallerInfo(spec.flags);
    const target = await discoverLocalMcpTarget(spec.toolArgs?.cwd || spec.flags?.cwd || "");
    if (!target) {
      const direct = spec.mode === "legacy_tool" ? tryDirectZCodeInboxFallback(spec.toolName, spec.toolArgs) : null;
      if (direct?.ok) {
        console.log(JSON.stringify(direct, null, 2));
        return;
      }
      const extra = direct?.directFallbackError ? " Direct inbox fallback failed: " + direct.directFallbackError : "";
      const notRunningPayload = {
        ok: false,
        issue: "not_running",
        error: "No running LocalMCP Desktop or headless CLI daemon found and auto-start was unavailable." + extra,
        nextStep:
          "LocalMCP 服务未运行且自动拉起失败。请先启动 LocalMCP 桌面端，或在终端运行无头服务：npx localmcp-cli start --full-control --tunnel local --daemon（或运行本机 localmcp start --full-control --tunnel local --daemon）。",
      };
      console.error(redactSecrets(JSON.stringify(notRunningPayload, null, 2), activeSecret));
      process.exitCode = 1;
      return;
    }
    activeSecret = target.secretKey;

    try {
      if (spec.mode === "status") {
        const healthUrl = new URL("/health", target.url).toString();
        const fetchHealth = (useAuth) => {
          const headers = { "x-localmcp-caller": caller.id };
          if ((useAuth || !isLoopbackUrl(healthUrl)) && target.secretKey) {
            headers.authorization = "Bearer " + target.secretKey;
          }
          return fetch(healthUrl, {
            method: "GET",
            redirect: "error",
            headers,
          });
        };
        let healthRes = await fetchHealth(Boolean(target._requireAuth));
        if (healthRes.status === 401 && !target._requireAuth && target.secretKey) {
          target._requireAuth = true;
          healthRes = await fetchHealth(true);
        }
        if (!healthRes.ok) throw new Error("LocalMCP /health HTTP " + healthRes.status);
        const health = await healthRes.json();
        console.log(redactSecrets(JSON.stringify({ ok: true, endpoint: target.url, caller, health }, null, 2), activeSecret));
        return;
      }

      if (spec.mode === "tools" || spec.mode === "schema") {
        const sessionId = await initializeMcpSession(target, caller);
        const { data } = await postJsonRpc(target, caller, "tools/list", {}, sessionId);
        if (data.error) {
          process.exitCode = 1;
          console.log(redactSecrets(JSON.stringify(data.error, null, 2), activeSecret));
          return;
        }
        const rawTools = Array.isArray(data.result?.tools) ? data.result.tools : [];
        if (spec.mode === "schema") {
          const match = rawTools.find((t) => t.name === spec.toolName);
          if (!match) {
            process.exitCode = 1;
            console.log(
              redactSecrets(
                JSON.stringify(
                  {
                    ok: false,
                    error: "Tool not found: " + spec.toolName,
                    availableTools: rawTools.map((t) => t.name),
                  },
                  null,
                  2
                ),
                activeSecret
              )
            );
            return;
          }
          console.log(
            redactSecrets(
              JSON.stringify(
                {
                  ok: true,
                  endpoint: target.url,
                  name: match.name,
                  description: match.description,
                  inputSchema: match.inputSchema,
                },
                null,
                2
              ),
              activeSecret
            )
          );
          return;
        }

        const kw = String(spec.flags.filter || "").trim().toLowerCase();
        const filtered = kw
          ? rawTools.filter(
              (t) =>
                String(t.name || "").toLowerCase().includes(kw) ||
                String(t.description || "").toLowerCase().includes(kw)
            )
          : rawTools;
        const listOut = spec.flags.full
          ? filtered
          : filtered.map((t) => ({
              name: t.name,
              description: String(t.description || "").replace(/\\s+/g, " ").trim(),
            }));
        console.log(
          redactSecrets(
            JSON.stringify(
              {
                ok: true,
                endpoint: target.url,
                ...(sessionId ? { sessionId } : {}),
                count: listOut.length,
                tools: listOut,
              },
              null,
              2
            ),
            activeSecret
          )
        );
        return;
      }

      if (spec.mode === "call") {
        const sessionId = await initializeMcpSession(target, caller);
        let toolSchema = null;
        if (spec.flags.argList.length > 0) {
          try {
            const listRes = await postJsonRpc(target, caller, "tools/list", {}, sessionId);
            const found = listRes.data?.result?.tools?.find((t) => t.name === spec.toolName);
            if (found?.inputSchema) toolSchema = found.inputSchema;
          } catch {}
        }
        const callArgs = parseCallArguments(spec.rawJsonArg, spec.flags.argList, toolSchema);
        if (spec.flags.from && callArgs.from_agent === undefined) callArgs.from_agent = String(spec.flags.from);
        if (spec.flags.session && callArgs.from_session === undefined) callArgs.from_session = String(spec.flags.session);
        if (spec.flags["reply-to"] && callArgs.reply_to === undefined) callArgs.reply_to = String(spec.flags["reply-to"]);

        const { data } = await postJsonRpc(
          target,
          caller,
          "tools/call",
          { name: spec.toolName, arguments: callArgs },
          sessionId
        );
        if (data.error || data.result?.isError) process.exitCode = 1;
        const output = JSON.stringify(data.error || data.result?.structuredContent || data.result, null, 2);
        console.log(redactSecrets(output, activeSecret));
        return;
      }

      const finalToolArgs = { ...(spec.toolArgs || {}) };
      if (caller.sessionId) {
        if ((spec.toolName === "agent_notify" || spec.toolName === "agent_dispatch" || spec.toolName === "agent_register") && finalToolArgs.from_agent === undefined && caller.id) {
          finalToolArgs.from_agent = caller.id;
        }
        if ((spec.toolName === "agent_notify" || spec.toolName === "agent_dispatch" || spec.toolName === "agent_result") && finalToolArgs.from_session === undefined) {
          finalToolArgs.from_session = caller.sessionId;
        }
        if ((spec.toolName === "agent_notify" || spec.toolName === "agent_dispatch") && finalToolArgs.reply_to === undefined && caller.replyTo) {
          finalToolArgs.reply_to = caller.replyTo;
        }
      }
      const { data } = await postJsonRpc(target, caller, "tools/call", {
        name: spec.toolName,
        arguments: finalToolArgs,
      });
      if (data.error || data.result?.isError) process.exitCode = 1;
      const rawPayload = data.error || data.result?.structuredContent || data.result;
      const outputObj =
        spec.mode === "projects" && !data.error && !data.result?.isError
          ? {
              ok: true,
              endpoint: target.url,
              count: Array.isArray(rawPayload?.projects) ? rawPayload.projects.length : 0,
              projects: Array.isArray(rawPayload?.projects) ? rawPayload.projects : [],
              ...(Number.isFinite(rawPayload?.totalCount) ? { totalCount: rawPayload.totalCount } : {}),
              ...(rawPayload?.truncated ? { truncated: true } : {}),
              ...(Array.isArray(rawPayload?.warnings) && rawPayload.warnings.length > 0 ? { warnings: rawPayload.warnings } : {}),
            }
          : rawPayload;
      const output = JSON.stringify(outputObj, null, 2);
      console.log(redactSecrets(output, activeSecret));
    } catch (fetchErr) {
      const fetchMsg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
      if (fetchMsg.startsWith("LocalMCP ")) throw fetchErr;
      if (fetchMsg.startsWith("Invalid ") || fetchMsg.startsWith("Tool arguments ")) throw fetchErr;
      const errPayload = {
        ok: false,
        issue: "not_running",
        error: "Failed to reach LocalMCP endpoint (" + target.url + "): " + fetchMsg,
        nextStep:
          "LocalMCP 本地服务当前不可达。请检查 LocalMCP 桌面端是否正在运行，或在终端执行：npx localmcp-cli start --full-control --tunnel local --daemon。",
      };
      console.error(redactSecrets(JSON.stringify(errPayload, null, 2), activeSecret));
      process.exitCode = 1;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(redactSecrets(msg, activeSecret));
    process.exitCode = 1;
  }
}
await main();
`;

const ZCODE_INBOX_WATCH_SCRIPT = fs.readFileSync(
  new URL("../agents/zcode-inbox-watch.mjs", import.meta.url),
  "utf8"
);
const ZCODE_INBOX_SEND_SCRIPT = fs.readFileSync(
  new URL("../agents/zcode-inbox-send.mjs", import.meta.url),
  "utf8"
);
const MESH_INBOX_WATCH_SCRIPT = fs.readFileSync(
  new URL("../agents/mesh-inbox-watch.mjs", import.meta.url),
  "utf8"
);
const MESH_INBOX_SEND_SCRIPT = fs.readFileSync(
  new URL("../agents/mesh-inbox-send.mjs", import.meta.url),
  "utf8"
);

export function buildMeshSkillFiles(localePref = "auto", { skillDir = "", runtimeSummary = null } = {}) {
  const code = resolveRuntimeLocale(localePref);
  const docs = renderMeshSkillDocs(
    renderMeshCommandPrefix(skillDir),
    renderZCodeWatchCommandPrefix(skillDir),
    renderMeshWatchCommandPrefix(skillDir),
    runtimeSummary,
    code
  );
  return {
    "SKILL.md": normalizeLf(docs[code] || (code === "zh-Hant" ? docs.zh : docs.en) || docs.zh),
    "mesh.mjs": normalizeLf(MESH_SCRIPT),
    "zcode-inbox-watch.mjs": normalizeLf(ZCODE_INBOX_WATCH_SCRIPT),
    "zcode-inbox-send.mjs": normalizeLf(ZCODE_INBOX_SEND_SCRIPT),
    "mesh-inbox-watch.mjs": normalizeLf(MESH_INBOX_WATCH_SCRIPT),
    "mesh-inbox-send.mjs": normalizeLf(MESH_INBOX_SEND_SCRIPT),
    "agents/openai.yaml": renderOpenAiYaml(runtimeSummary, code),
  };
}

export function buildCoreSplitSkillFiles(localePref = "auto", { meshDir = "", runtimeSummary = null } = {}) {
  const code = resolveRuntimeLocale(localePref);
  const cmd = renderMeshCommandPrefix(meshDir);
  const result = {};
  for (const skillName of CORE_SPLIT_SKILL_NAMES) {
    const docs = renderSplitSkillDocs(skillName, cmd, runtimeSummary, code);
    result[skillName] = {
      "SKILL.md": normalizeLf(docs[code] || (code === "zh-Hant" ? docs.zh : docs.en) || docs.zh),
    };
  }
  return result;
}

const SPLIT_MANAGED_FILENAMES = new Set(["SKILL.md"]);

function ownedSplitSkill(dir, skillName) {
  const st = stat(dir);
  if (!st?.isDirectory() || st.isSymbolicLink()) return false;
  const skillFile = path.join(dir, "SKILL.md");
  if (!stat(skillFile)?.isFile()) return false;
  try {
    const entries = fs.readdirSync(dir);
    if (entries.length !== 1 || !SPLIT_MANAGED_FILENAMES.has(entries[0])) {
      return false;
    }
    const md = fs.readFileSync(skillFile, "utf8");
    return md.includes(managedSkillMarker(skillName));
  } catch {
    return false;
  }
}

function ownedManagedSkill(dir, skillName) {
  return skillName === MESH_SKILL_NAME ? owned(dir) : ownedSplitSkill(dir, skillName);
}

function removeOwnedSplitSkillDir(targetDir) {
  const fp = path.join(targetDir, "SKILL.md");
  if (fs.existsSync(fp)) fs.unlinkSync(fp);
  fs.rmdirSync(targetDir);
}

const REQUIRED_MANAGED_FILENAMES = ["SKILL.md", "mesh.mjs"];
const MANAGED_FILENAMES = [
  "SKILL.md",
  "mesh.mjs",
  "zcode-inbox-watch.mjs",
  "zcode-inbox-send.mjs",
  "mesh-inbox-watch.mjs",
  "mesh-inbox-send.mjs",
];
const MANAGED_SUBDIRS = new Map([["agents", new Set(["openai.yaml"])]]);
const LEGACY_EN_HEADER = "description: Discover local agents, dispatch a requested task and read its receipt through LocalMCP.";

const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const primary = (dir, home) => path.resolve(dir || path.join(home, ".agents", "skills"), name);

function writeManagedMeshFiles(targetDir, renderedFiles, trackCreated = null, overwrite = true) {
  for (const [relKey, value] of Object.entries(renderedFiles)) {
    const file = path.join(targetDir, relKey);
    const parent = path.dirname(file);
    if (parent !== targetDir && !fs.existsSync(parent)) {
      fs.mkdirSync(parent, { recursive: true });
      if (trackCreated) trackCreated.push([parent, true]);
    }
    if (!overwrite) {
      fs.writeFileSync(file, value, { encoding: "utf8", flag: "wx" });
      if (trackCreated) trackCreated.push([file, false]);
    } else if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== value) {
      fs.writeFileSync(file, value, "utf8");
    }
  }
}

function removeOwnedMeshFiles(targetDir) {
  for (const key of MANAGED_FILENAMES) {
    const fp = path.join(targetDir, key);
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  }
  for (const [subName, allowedFiles] of MANAGED_SUBDIRS.entries()) {
    const subDir = path.join(targetDir, subName);
    if (!fs.existsSync(subDir)) continue;
    for (const fileName of allowedFiles) {
      const fp = path.join(subDir, fileName);
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
    }
    try {
      fs.rmdirSync(subDir);
    } catch {}
  }
  fs.rmdirSync(targetDir);
}

function owned(dir) {
  const st = stat(dir);
  if (!st?.isDirectory() || st.isSymbolicLink()) return false;
  const skillFile = path.join(dir, "SKILL.md");
  const scriptFile = path.join(dir, "mesh.mjs");
  if (!stat(skillFile)?.isFile() || !stat(scriptFile)?.isFile()) return false;
  try {
    const entries = fs.readdirSync(dir);
    if (!REQUIRED_MANAGED_FILENAMES.every((f) => entries.includes(f))) {
      return false;
    }
    for (const entry of entries) {
      if (MANAGED_FILENAMES.includes(entry)) {
        if (!stat(path.join(dir, entry))?.isFile()) return false;
      } else if (MANAGED_SUBDIRS.has(entry)) {
        const subDir = path.join(dir, entry);
        const subSt = stat(subDir);
        if (!subSt?.isDirectory() || subSt.isSymbolicLink()) return false;
        const allowedSub = MANAGED_SUBDIRS.get(entry);
        const subEntries = fs.readdirSync(subDir);
        if (!subEntries.every((sub) => allowedSub.has(sub) && stat(path.join(subDir, sub))?.isFile())) {
          return false;
        }
      } else {
        return false;
      }
    }
    const md = fs.readFileSync(skillFile, "utf8");
    return md.includes(MESH_MANAGED_MARKER) || md.includes(LEGACY_EN_HEADER);
  } catch {
    return false;
  }
}

function same(a, b) {
  try {
    return path.relative(fs.realpathSync(a), fs.realpathSync(b)) === "";
  } catch {
    return false;
  }
}

export function meshInstalled(dir, home = os.homedir()) {
  const dest = primary(dir, home);
  if (owned(dest)) return true;
  try {
    if (fs.existsSync(dest)) {
      const realDest = fs.realpathSync(dest);
      return owned(realDest);
    }
  } catch {}
  return false;
}

export function installMesh(dir, selection = [], home = os.homedir(), locale = "auto", runtimeSummary = null) {
  const dest = primary(dir, home);
  const targetMap = getMeshTargetMap(home);
  if (selection.some((id) => !targetMap.has(id))) throw Error("Unknown mesh target");
  const created = [];
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!stat(dest)) {
      fs.mkdirSync(dest);
      created.push([dest, true]);
      const realCreated = fs.realpathSync(dest);
      const renderedFiles = buildMeshSkillFiles(locale, { skillDir: realCreated, runtimeSummary });
      writeManagedMeshFiles(dest, renderedFiles, created, false);
    } else if (!meshInstalled(dir, home)) {
      throw Error("目录中已有同名技能: " + dest);
    } else {
      const realExisting = fs.realpathSync(dest);
      const renderedFiles = buildMeshSkillFiles(locale, { skillDir: realExisting, runtimeSummary });
      writeManagedMeshFiles(realExisting, renderedFiles, null, true);
    }
    const realDest = fs.realpathSync(dest);
    for (const id of new Set(selection)) {
      const parent = targetMap.get(id);
      fs.mkdirSync(parent, { recursive: true });
      if (same(parent, path.dirname(realDest))) continue;
      const link = path.join(parent, name);
      if (stat(link)?.isSymbolicLink() && fs.existsSync(link) && same(link, realDest)) continue;
      fs.symlinkSync(realDest, link, process.platform === "win32" ? "junction" : "dir");
      created.push([link, false]);
    }
  } catch (error) {
    for (const [file, directory] of created.reverse()) {
      try {
        if (directory) fs.rmdirSync(file);
        else fs.unlinkSync(file);
      } catch {}
    }
    throw error;
  }
}

export function uninstallMesh(dir, home = os.homedir()) {
  const dest = primary(dir, home);
  const realDest = fs.existsSync(dest) ? fs.realpathSync(dest) : dest;
  if (!owned(realDest)) {
    throw Error("技能目录内容已变化: " + dest);
  }
  const primaryParent = path.dirname(realDest);
  const targetMap = getMeshTargetMap(home);
  for (const parent of targetMap.values()) {
    const link = path.join(parent, name);
    if (stat(link)?.isSymbolicLink() && fs.existsSync(link) && same(link, realDest)) {
      fs.unlinkSync(link);
    }
  }
  removeOwnedMeshFiles(realDest);

  for (const splitName of CORE_SPLIT_SKILL_NAMES) {
    const splitDest = path.join(primaryParent, splitName);
    const splitExists = fs.existsSync(splitDest);
    const realSplit = splitExists ? fs.realpathSync(splitDest) : splitDest;
    for (const parent of targetMap.values()) {
      const link = path.join(parent, splitName);
      if (stat(link)?.isSymbolicLink() && fs.existsSync(link) && (same(link, realSplit) || ownedSplitSkill(fs.realpathSync(link), splitName))) {
        fs.unlinkSync(link);
      }
    }
    if (splitExists && ownedSplitSkill(realSplit, splitName)) {
      removeOwnedSplitSkillDir(realSplit);
    }
  }
}

export function autoSyncMesh(dir = "", home = os.homedir(), detectedEngines = new Set(), locale = "auto", runtimeSummary = null) {
  const dest = primary(dir, home);
  const linkedIds = [];
  const syncedSkills = [];
  const errors = [];
  const currentVersion = summarizeRuntimeCapabilities(runtimeSummary).version;
  const allowDowngrade = Boolean(runtimeSummary?.allowDowngrade);
  let skippedDowngrade = false;
  let existingVersion = "";
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!fs.existsSync(dest)) {
      const st = stat(dest);
      if (st?.isSymbolicLink()) fs.unlinkSync(dest);
      fs.mkdirSync(dest, { recursive: true });
      const realCreated = fs.realpathSync(dest);
      const renderedFiles = buildMeshSkillFiles(locale, { skillDir: realCreated, runtimeSummary });
      writeManagedMeshFiles(dest, renderedFiles, null, true);
    } else {
      const realExisting = fs.realpathSync(dest);
      if (owned(realExisting)) {
        existingVersion = readExistingManagedSkillVersion(realExisting);
        if (!allowDowngrade && existingVersion && compareMeshSemver(existingVersion, currentVersion) > 0) {
          skippedDowngrade = true;
        } else {
          const renderedFiles = buildMeshSkillFiles(locale, { skillDir: realExisting, runtimeSummary });
          writeManagedMeshFiles(realExisting, renderedFiles, null, true);
        }
      } else {
        return { ok: false, skipped: true, linkedIds };
      }
    }

    const realDest = fs.realpathSync(dest);
    const realDestParent = path.dirname(realDest);
    syncedSkills.push(name);

    const splitFilesMap = buildCoreSplitSkillFiles(locale, { meshDir: realDest, runtimeSummary });
    const splitRealDests = new Map();
    for (const splitName of CORE_SPLIT_SKILL_NAMES) {
      const splitDest = path.join(realDestParent, splitName);
      try {
        if (!fs.existsSync(splitDest)) {
          const st = stat(splitDest);
          if (st?.isSymbolicLink()) fs.unlinkSync(splitDest);
          if (!skippedDowngrade) {
            fs.mkdirSync(splitDest, { recursive: true });
            writeManagedMeshFiles(splitDest, splitFilesMap[splitName], null, true);
            splitRealDests.set(splitName, fs.realpathSync(splitDest));
            syncedSkills.push(splitName);
          }
        } else {
          const realSplit = fs.realpathSync(splitDest);
          if (ownedSplitSkill(realSplit, splitName)) {
            const splitVer = readExistingManagedSkillVersion(realSplit);
            if (!skippedDowngrade && (allowDowngrade || !splitVer || compareMeshSemver(splitVer, currentVersion) <= 0)) {
              writeManagedMeshFiles(realSplit, splitFilesMap[splitName], null, true);
            }
            splitRealDests.set(splitName, realSplit);
            syncedSkills.push(splitName);
          }
        }
      } catch (err) {
        errors.push({ id: splitName, error: err instanceof Error ? err.message : String(err) });
      }
    }

    const recordLinkedId = (id) => {
      if (id && !linkedIds.includes(id)) linkedIds.push(id);
    };

    const syncTargetNamedSkill = (skillDir, skillName, targetRealDest, { isMesh = false, recordErrors = false, id = "" } = {}) => {
      const link = path.join(skillDir, skillName);
      const linkStat = stat(link);
      if (linkStat?.isSymbolicLink()) {
        if (fs.existsSync(link) && same(link, targetRealDest)) {
          return true;
        }
        if (!fs.existsSync(link)) fs.unlinkSync(link);
        else return false;
      } else if (linkStat) {
        if (ownedManagedSkill(link, skillName)) {
          if (linkStat.isDirectory() && !skippedDowngrade) {
            const linkExistingVersion = readExistingManagedSkillVersion(link);
            if (allowDowngrade || !linkExistingVersion || compareMeshSemver(linkExistingVersion, currentVersion) <= 0) {
              const files = isMesh
                ? buildMeshSkillFiles(locale, { skillDir: link, runtimeSummary })
                : splitFilesMap[skillName];
              writeManagedMeshFiles(link, files, null, true);
            }
          }
          return true;
        }
        return false;
      }
      try {
        fs.symlinkSync(targetRealDest, link, process.platform === "win32" ? "junction" : "dir");
        return true;
      } catch (err) {
        if (recordErrors) {
          errors.push({ id: id ? `${id}:${skillName}` : skillName, error: err instanceof Error ? err.message : String(err) });
        }
        return false;
      }
    };

    const syncTargetSkillDir = (skillDir, id, { ensureDir = false, recordErrors = false } = {}) => {
      try {
        if (ensureDir) fs.mkdirSync(skillDir, { recursive: true });
        if (same(skillDir, realDestParent)) {
          recordLinkedId(id);
          return;
        }
        const linkedPrimary = syncTargetNamedSkill(skillDir, name, realDest, {
          isMesh: true,
          recordErrors,
          id,
        });
        if (linkedPrimary) recordLinkedId(id);
        for (const [splitName, targetRealDest] of splitRealDests.entries()) {
          syncTargetNamedSkill(skillDir, splitName, targetRealDest, {
            isMesh: false,
            recordErrors,
            id,
          });
        }
      } catch (err) {
        if (recordErrors) {
          errors.push({ id, error: err instanceof Error ? err.message : String(err) });
        }
      }
    };

    for (const entry of TOOL_CATALOG) {
      if (!entry.meshTarget) continue;
      const parentDir = resolveCatalogParentDir(entry, home);
      const skillDir = resolveCatalogSkillDir(entry, home);
      const isInstalled =
        fs.existsSync(parentDir) ||
        fs.existsSync(skillDir) ||
        Boolean(entry.engine && detectedEngines?.has?.(entry.engine));
      if (!isInstalled) continue;
      syncTargetSkillDir(skillDir, entry.id, { ensureDir: true, recordErrors: true });
    }

    try {
      const coveredDirs = new Set(
        TOOL_CATALOG.map((e) => normalizeDedupKey(resolveCatalogSkillDir(e, home)))
      );
      coveredDirs.add(normalizeDedupKey(realDestParent));
      const eco = scanAgentEcosystem({ home });
      for (const sk of eco.dynamicSkills || []) {
        if (!sk?.dir || !fs.existsSync(sk.dir)) continue;
        const dirKey = normalizeDedupKey(sk.dir);
        if (coveredDirs.has(dirKey)) continue;
        coveredDirs.add(dirKey);
        syncTargetSkillDir(sk.dir, sk.engine, { ensureDir: false, recordErrors: false });
      }
    } catch {}

    return {
      ok: true,
      primarySkillPath: realDest,
      linkedIds,
      syncedSkills,
      ...(skippedDowngrade ? { skippedDowngrade: true, existingVersion, currentVersion } : {}),
      ...(errors.length > 0 ? { errors } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      linkedIds,
      error: err instanceof Error ? err.message : String(err),
      ...(errors.length > 0 ? { errors } : {}),
    };
  }
}

export function cleanupOwnedMeshEverywhere(dir = "", home = os.homedir()) {
  const candidateSkillDirs = new Set([
    path.resolve(dir || path.join(home, ".agents", "skills")),
    ...TOOL_CATALOG.map((entry) => resolveCatalogSkillDir(entry, home)),
  ]);
  try {
    const eco = scanAgentEcosystem({ home });
    for (const sk of eco.dynamicSkills || []) {
      if (sk?.dir) candidateSkillDirs.add(path.resolve(sk.dir));
    }
  } catch {}

  const primaryParent = path.resolve(dir || path.join(home, ".agents", "skills"));
  const realPrimaryMap = new Map();
  for (const skillName of ALL_MANAGED_MESH_SKILL_NAMES) {
    const p = path.join(primaryParent, skillName);
    try {
      realPrimaryMap.set(skillName, fs.existsSync(p) ? fs.realpathSync(p) : p);
    } catch {
      realPrimaryMap.set(skillName, p);
    }
  }

  let removed = 0;
  const errors = [];
  for (const skillDir of candidateSkillDirs) {
    for (const skillName of ALL_MANAGED_MESH_SKILL_NAMES) {
      const target = path.join(skillDir, skillName);
      const st = stat(target);
      if (!st) continue;
      try {
        if (st.isSymbolicLink()) {
          const broken = !fs.existsSync(target);
          if (broken || same(target, realPrimaryMap.get(skillName)) || ownedManagedSkill(fs.realpathSync(target), skillName)) {
            fs.unlinkSync(target);
            removed += 1;
          }
        }
      } catch (err) {
        errors.push({ path: target, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  for (const skillDir of candidateSkillDirs) {
    for (const skillName of ALL_MANAGED_MESH_SKILL_NAMES) {
      const target = path.join(skillDir, skillName);
      const st = stat(target);
      if (!st || st.isSymbolicLink()) continue;
      try {
        if (ownedManagedSkill(target, skillName)) {
          if (skillName === MESH_SKILL_NAME) removeOwnedMeshFiles(target);
          else removeOwnedSplitSkillDir(target);
          removed += 1;
        }
      } catch (err) {
        errors.push({ path: target, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  return { removed, ...(errors.length > 0 ? { errors } : {}) };
}

const COMMON_SKILL_REL_DIRS = [
  [".agents", "skills"],
  [".codex", "skills"],
  [".claude", "skills"],
  [".cursor", "skills"],
  [".dsh", "skills"],
  [".gemini", "skills"],
  [".gemini", "config", "skills"],
  [".gemini", "antigravity", "skills"],
  [".windsurf", "skills"],
  [".codeium", "windsurf", "skills"],
  [".zcode", "skills"],
  [".workbuddy", "skills"],
  [".config", "opencode", "skills"],
  [".config", "mimocode", "skills"],
  [".factory", "skills"],
  [".openclaw", "skills"],
  [".openclaw", "workspace", "skills"],
  [".moltbot", "skills"],
  [".clawdbot", "skills"],
  [".hermes", "skills"],
  [".moonsuite", "products", "moonclaw", "skills"],
  [".accio", "skills"],
  [".qoder", "skills"],
  [".copaw", "skills"],
  [".trae", "skills"],
  [".trae-cn", "skills"],
  [".kiro", "skills"],
  [".cline", "skills"],
  [".roo", "skills"],
  [".kilocode", "skills"],
  [".openhands", "skills"],
  [".continue", "skills"],
  [".copilot", "skills"],
  [".junie", "skills"],
];

const MANAGED_MARKER_PREFIX = "<!-- localmcp-managed:";
const KNOWN_MANAGED_SKILL_NAMES = new Set([
  ...ALL_MANAGED_MESH_SKILL_NAMES,
  "localmcp-calendar",
  "powershell-windows",
]);
const LOCALMCP_TARGET_RE = /(?:^|[\\/])(?:localmcp-[^\\/]+|local-mcp|localmcp)(?:[\\/]|$)/i;

function normalizeDedupKey(filePath) {
  const resolved = path.resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isManagedSkillDir(dirPath) {
  const st = stat(dirPath);
  if (!st?.isDirectory() || st.isSymbolicLink()) return false;
  if (owned(dirPath)) return true;
  const skillFile = path.join(dirPath, "SKILL.md");
  if (!stat(skillFile)?.isFile()) return false;
  try {
    const md = fs.readFileSync(skillFile, "utf8");
    return md.includes(MANAGED_MARKER_PREFIX);
  } catch {
    return false;
  }
}

function isManagedSkillLink(linkPath, entryName) {
  const st = stat(linkPath);
  if (!st?.isSymbolicLink()) return false;
  let rawTarget = "";
  try {
    rawTarget = fs.readlinkSync(linkPath);
  } catch {}
  if (fs.existsSync(linkPath)) {
    try {
      const realTarget = fs.realpathSync(linkPath);
      if (isManagedSkillDir(realTarget)) return true;
      if (LOCALMCP_TARGET_RE.test(realTarget)) {
        const targetMd = path.join(realTarget, "SKILL.md");
        if (!stat(targetMd)?.isFile()) return KNOWN_MANAGED_SKILL_NAMES.has(entryName);
        const md = fs.readFileSync(targetMd, "utf8");
        return md.includes(MANAGED_MARKER_PREFIX) || md.includes(LEGACY_EN_HEADER);
      }
    } catch {}
    return false;
  }
  if (KNOWN_MANAGED_SKILL_NAMES.has(entryName)) return true;
  return Boolean(rawTarget && LOCALMCP_TARGET_RE.test(rawTarget));
}

function removeSymlinkOrJunction(targetPath) {
  try {
    fs.unlinkSync(targetPath);
  } catch {
    fs.rmdirSync(targetPath);
  }
}

export function cleanupAllManagedSkillsEverywhere(primarySkillDir = "", homedir = os.homedir()) {
  const candidateMap = new Map();
  const addDir = (dirPath) => {
    if (!dirPath) return;
    const resolved = path.resolve(dirPath);
    const key = normalizeDedupKey(resolved);
    if (!candidateMap.has(key)) {
      candidateMap.set(key, resolved);
    }
  };

  if (primarySkillDir) {
    addDir(primarySkillDir);
  }
  for (const entry of TOOL_CATALOG) {
    addDir(resolveCatalogSkillDir(entry, homedir));
  }
  for (const rel of COMMON_SKILL_REL_DIRS) {
    addDir(path.join(homedir, ...rel));
  }
  try {
    const eco = scanAgentEcosystem({ home: homedir });
    for (const sk of eco.dynamicSkills || []) {
      if (sk?.dir) addDir(sk.dir);
    }
  } catch {}

  const candidateSkillDirs = Array.from(candidateMap.values());
  const removedPaths = [];
  const errors = [];
  const removedKeys = new Set();
  const recordRemoved = (targetPath) => {
    const key = normalizeDedupKey(targetPath);
    if (!removedKeys.has(key)) {
      removedKeys.add(key);
      removedPaths.push(targetPath);
    }
  };

  for (const skillDir of candidateSkillDirs) {
    let entries = [];
    try {
      if (!fs.existsSync(skillDir)) continue;
      entries = fs.readdirSync(skillDir);
    } catch (err) {
      errors.push({ path: skillDir, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    for (const entryName of entries) {
      const target = path.join(skillDir, entryName);
      try {
        if (isManagedSkillLink(target, entryName)) {
          removeSymlinkOrJunction(target);
          recordRemoved(target);
        }
      } catch (err) {
        errors.push({ path: target, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  for (const skillDir of candidateSkillDirs) {
    let entries = [];
    try {
      if (!fs.existsSync(skillDir)) continue;
      entries = fs.readdirSync(skillDir);
    } catch (err) {
      errors.push({ path: skillDir, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    for (const entryName of entries) {
      const target = path.join(skillDir, entryName);
      try {
        if (isManagedSkillDir(target)) {
          fs.rmSync(target, { recursive: true, force: true });
          recordRemoved(target);
        }
      } catch (err) {
        errors.push({ path: target, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  return {
    removedCount: removedPaths.length,
    removedPaths,
    ...(errors.length > 0 ? { errors } : {}),
  };
}

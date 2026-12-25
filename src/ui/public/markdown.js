// Standard CommonMark + GFM + CJK-friendly + file:/// renderer for LocalMCP Remote Chat (/remote/chat).
import { isExplicitFilePath, normalizeUri, parseFileLink, parseMarkdown } from "./markdown-parser.js";
import { extractMathPlaceholders, restoreMathPlaceholders } from "./math.js";
import { renderMermaidDiagram } from "./mermaid.js";
import { highlightCode } from "./syntax-highlight.js";
import { isA2uiFenceLang, renderA2uiSurfaceHtml } from "./a2ui-renderer.js";
import { escHtml } from "./html-escape.js";

export { parseFileLink, escHtml };

const IMAGE_EXTS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg", "avif", "heic", "heif",
]);

const DOCUMENT_EXTS = new Set([
  "pdf", "doc", "docx", "xls", "xlsx", "csv", "tsv", "ppt", "pptx", "odt", "ods", "odp",
]);

const CODE_EXTS = new Set([
  "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx",
  "py", "pyw", "pyi", "sh", "bash", "zsh", "fish", "ps1", "psm1", "bat", "cmd",
  "json", "jsonc", "json5", "yaml", "yml", "toml", "ini", "conf", "cfg", "env",
  "html", "htm", "xml", "css", "scss", "less", "sql", "go", "rs", "c", "h",
  "cpp", "cc", "cxx", "hpp", "java", "kt", "swift", "rb", "php", "vue", "svelte",
]);

function fileExtension(filePath) {
  const raw = String(filePath || "");
  const slash = Math.max(raw.lastIndexOf("/"), raw.lastIndexOf("\\"));
  const base = raw.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot + 1).toLowerCase();
}

function classifyLinkPath(filePath) {
  const ext = fileExtension(filePath);
  if (!ext) return "file";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (DOCUMENT_EXTS.has(ext)) return "document";
  if (CODE_EXTS.has(ext)) return "code";
  return "file";
}

const ICON_SVG_ATTR =
  'class="md-link-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

const LINK_ICONS = {
  code: `<svg ${ICON_SVG_ATTR}><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"></path><polyline points="14 2 14 8 20 8"></polyline><path d="m10 13-2 2 2 2"></path><path d="m14 17 2-2-2-2"></path></svg>`,
  image: `<svg ${ICON_SVG_ATTR}><rect width="18" height="18" x="3" y="3" rx="2" ry="2"></rect><circle cx="9" cy="9" r="2"></circle><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"></path></svg>`,
  document: `<svg ${ICON_SVG_ATTR}><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" x2="8" y1="13" y2="13"></line><line x1="16" x2="8" y1="17" y2="17"></line><line x1="10" x2="8" y1="9" y2="9"></line></svg>`,
  file: `<svg ${ICON_SVG_ATTR}><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>`,
};

const TASK_CHECK_SVG =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';

const ALERT_ICON_ATTR =
  'class="md-alert-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

const ALERT_META = {
  note: {
    label: "NOTE",
    icon: `<svg ${ALERT_ICON_ATTR}><circle cx="12" cy="12" r="10"></circle><path d="M12 16v-4"></path><path d="M12 8h.01"></path></svg>`,
  },
  tip: {
    label: "TIP",
    icon: `<svg ${ALERT_ICON_ATTR}><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"></path><path d="M9 18h6"></path><path d="M10 22h4"></path></svg>`,
  },
  important: {
    label: "IMPORTANT",
    icon: `<svg ${ALERT_ICON_ATTR}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path><path d="M12 7v2"></path><path d="M12 13h.01"></path></svg>`,
  },
  warning: {
    label: "WARNING",
    icon: `<svg ${ALERT_ICON_ATTR}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"></path><path d="M12 9v4"></path><path d="M12 17h.01"></path></svg>`,
  },
  caution: {
    label: "CAUTION",
    icon: `<svg ${ALERT_ICON_ATTR}><polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"></polygon><line x1="12" x2="12" y1="8" y2="12"></line><line x1="12" x2="12.01" y1="16" y2="16"></line></svg>`,
  },
};

const ALERT_MARKER_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*\n|[ \t]+|$)/i;

function sanitizeExternalUrl(rawUrl) {
  const normalized = normalizeUri(String(rawUrl || "").trim());
  if (!normalized || isExplicitFilePath(normalized)) return "";
  try {
    const protocol = new URL(normalized).protocol;
    if (protocol === "http:" || protocol === "https:" || protocol === "mailto:") {
      return normalized;
    }
    return "";
  } catch {
    return "";
  }
}

function safeRemoteImageUrl(rawUrl) {
  const normalized = normalizeUri(String(rawUrl || "").trim());
  if (!normalized || isExplicitFilePath(normalized)) return "";
  try {
    const protocol = new URL(normalized).protocol;
    return protocol === "http:" || protocol === "https:" ? normalized : "";
  } catch {
    return "";
  }
}

function safeResolvedImageSrc(rawSrc) {
  const s = String(rawSrc || "").trim();
  if (!s) return "";
  if (s.startsWith("/") && !s.startsWith("//")) return s;
  try {
    const protocol = new URL(s).protocol;
    return protocol === "http:" || protocol === "https:" ? s : "";
  } catch {
    return "";
  }
}

function collectReferenceTargets(nodes, targets) {
  if (!Array.isArray(nodes)) return;
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    if (node.type === "definition" && node.identifier) {
      const id = String(node.identifier).toUpperCase();
      if (!targets.definitions.has(id)) targets.definitions.set(id, node);
    } else if (node.type === "footnoteDefinition" && node.identifier) {
      const id = String(node.identifier).toUpperCase();
      if (!targets.footnotes.has(id)) targets.footnotes.set(id, node);
    }
    if (Array.isArray(node.children)) {
      collectReferenceTargets(node.children, targets);
    }
  }
}

function plainTextFromNodes(nodes) {
  if (!Array.isArray(nodes)) return "";
  let out = "";
  for (const n of nodes) {
    if (!n || typeof n !== "object") continue;
    if (typeof n.value === "string") out += n.value;
    else if (Array.isArray(n.children)) out += plainTextFromNodes(n.children);
  }
  return out;
}

function shortBaseName(filePath) {
  const clean = String(filePath || "").replace(/[\\/]+$/, "");
  const idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return idx >= 0 ? clean.slice(idx + 1) || clean : clean;
}

function slugifyHeading(rawText) {
  const clean = String(rawText || "")
    .trim()
    .toLowerCase()
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[^\p{L}\p{N}\s_-]+/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return clean || "section";
}

function allocateHeadingSlug(rawText, ctx) {
  const base = slugifyHeading(rawText);
  if (!ctx?.headingSlugCounts) return base;
  const count = ctx.headingSlugCounts.get(base) || 0;
  ctx.headingSlugCounts.set(base, count + 1);
  return count === 0 ? base : `${base}-${count}`;
}

function decodeFragmentSafe(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function renderAnchor(url, childrenHtml, plainLabel, ctx) {
  const trimmedUrl = String(url || "").trim();
  if (trimmedUrl.startsWith("#") && trimmedUrl.length > 1) {
    const targetSlug = slugifyHeading(decodeFragmentSafe(trimmedUrl.slice(1)));
    return `<a class="md-link md-anchor-link" href="#md-h-${escHtml(targetSlug)}" data-md-target="${escHtml(targetSlug)}">${childrenHtml}</a>`;
  }
  if (!ctx?.untrustedExternal) {
    const file = parseFileLink(url);
    if (file) {
    const kind = classifyLinkPath(file.path);
    const icon = LINK_ICONS[kind] || LINK_ICONS.file;
    const trimmedPlain = String(plainLabel || "").trim();
    const displayHtml =
      /^file:\/\//i.test(trimmedPlain) && file.path
        ? escHtml(shortBaseName(file.path))
        : childrenHtml || escHtml(shortBaseName(file.path));
    const lineRange = file.line
      ? file.endLine && file.endLine > file.line
        ? `L${file.line}-${file.endLine}`
        : `L${file.line}`
      : "";
    const alreadyHasLine =
      lineRange &&
      (trimmedPlain.includes(`#L${file.line}`) ||
        trimmedPlain.includes(`:${file.line}`) ||
        trimmedPlain.includes(lineRange));
    const lineBadge =
      lineRange && !alreadyHasLine ? `<span class="md-file-line">${escHtml(lineRange)}</span>` : "";
    const titleStr = file.line
      ? `${file.path}#L${file.line}${file.endLine && file.endLine > file.line ? `-L${file.endLine}` : ""}`
      : file.path;
    const lineAttr = file.line ? ` data-file-line="${file.line}"` : "";
    const endLineAttr = file.endLine ? ` data-file-end-line="${file.endLine}"` : "";
    return `<button type="button" class="md-file-link" data-testid="markdown-file-reference" data-action="open-file-link" data-file-path="${escHtml(file.path)}"${lineAttr}${endLineAttr} title="${escHtml(titleStr)}">${icon}<span class="md-file-link-text">${displayHtml}</span>${lineBadge}</button>`;
    }
  }

  const safeHref = sanitizeExternalUrl(url);
  if (!safeHref) return childrenHtml || escHtml(plainLabel || "");
  return `<a class="md-link" href="${escHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${childrenHtml}</a>`;
}

function resolveImageSpec(url, alt, title, ctx) {
  const altText = String(alt || "");
  const titleText = String(title || "");
  if (ctx?.untrustedExternal) {
    return {
      kind: "none",
      src: "",
      deferSrc: false,
      rawSrc: "",
      localPath: "",
      alt: altText,
      title: titleText,
    };
  }
  const remoteSrc = safeRemoteImageUrl(url);
  if (remoteSrc) {
    return {
      kind: "remote",
      src: remoteSrc,
      deferSrc: false,
      rawSrc: "",
      localPath: "",
      alt: altText,
      title: titleText,
    };
  }
  if (typeof ctx?.resolveLocalImageUrl === "function") {
    const file = parseFileLink(url);
    if (file && file.path && classifyLinkPath(file.path) === "image") {
      const resolved = ctx.resolveLocalImageUrl(file.path, { alt: altText, title: titleText });
      const rawObj =
        typeof resolved === "string"
          ? { src: resolved }
          : resolved && typeof resolved === "object"
          ? resolved
          : null;
      const safeSrc = safeResolvedImageSrc(rawObj?.src);
      if (safeSrc) {
        const safeRaw = safeResolvedImageSrc(rawObj?.rawSrc);
        return {
          kind: "local",
          src: safeSrc,
          deferSrc: Boolean(rawObj?.deferSrc),
          rawSrc: safeRaw,
          localPath: file.path,
          alt: altText,
          title: titleText,
        };
      }
    }
  }
  return {
    kind: "none",
    src: "",
    deferSrc: false,
    rawSrc: "",
    localPath: "",
    alt: altText,
    title: titleText,
  };
}

function renderImageSpec(spec, { standalone = false } = {}) {
  if (!spec || spec.kind === "none") {
    return spec?.alt ? `<span class="md-img-alt">${escHtml(spec.alt)}</span>` : "";
  }
  const cls = standalone ? "md-img" : "md-img md-img-inline";
  const attrs = [`class="${cls}"`, 'data-img-state="loading"'];
  if (spec.deferSrc) {
    attrs.push(`data-local-src="${escHtml(spec.src)}"`);
  } else {
    attrs.push(`src="${escHtml(spec.src)}"`);
  }
  attrs.push(`alt="${escHtml(spec.alt)}"`);
  if (spec.title) attrs.push(`title="${escHtml(spec.title)}"`);
  if (spec.kind === "local") {
    attrs.push('data-local-image="1"');
    attrs.push(`data-local-path="${escHtml(spec.localPath)}"`);
    if (spec.rawSrc) attrs.push(`data-raw-src="${escHtml(spec.rawSrc)}"`);
  }
  attrs.push('loading="lazy"', 'decoding="async"', 'referrerpolicy="no-referrer"');
  const imgTag = `<img ${attrs.join(" ")} />`;
  if (!standalone) return imgTag;
  const caption = spec.alt ? `<figcaption class="md-figcaption">${escHtml(spec.alt)}</figcaption>` : "";
  return `<figure class="md-figure">${imgTag}${caption}</figure>`;
}

function renderImage(url, alt, ctx, { title = "", standalone = false } = {}) {
  return renderImageSpec(resolveImageSpec(url, alt, title, ctx), { standalone });
}

function getStandaloneImageNode(node, ctx) {
  if (!node || node.type !== "paragraph" || ctx?.inLink) return null;
  const children = Array.isArray(node.children) ? node.children : [];
  let imgNode = null;
  for (const ch of children) {
    if (!ch || typeof ch !== "object") continue;
    if (ch.type === "text" && !String(ch.value || "").trim()) continue;
    if ((ch.type === "image" || ch.type === "imageReference") && !imgNode) {
      imgNode = ch;
      continue;
    }
    return null;
  }
  return imgNode;
}

function renderParagraph(node, ctx) {
  const standaloneImg = getStandaloneImageNode(node, ctx);
  if (standaloneImg) {
    if (standaloneImg.type === "image") {
      const spec = resolveImageSpec(standaloneImg.url, standaloneImg.alt, standaloneImg.title, ctx);
      if (spec.kind !== "none") {
        return renderImageSpec(spec, { standalone: true });
      }
      return `<p class="md-p">${renderImageSpec(spec, { standalone: false })}</p>`;
    } else if (standaloneImg.type === "imageReference") {
      const id = String(standaloneImg.identifier || "").toUpperCase();
      const def = ctx.targets.definitions.get(id);
      if (def) {
        const spec = resolveImageSpec(def.url, standaloneImg.alt, def.title, ctx);
        if (spec.kind !== "none") {
          return renderImageSpec(spec, { standalone: true });
        }
        return `<p class="md-p">${renderImageSpec(spec, { standalone: false })}</p>`;
      }
    }
  }
  const mark = markHtmlTagDepth(ctx);
  const inner = renderChildren(node.children, { ...ctx, inInline: true });
  return `<p class="md-p">${inner}${closeOpenHtmlTagsSince(ctx, mark, { inlineOnly: true })}</p>`;
}

function extractBlockquoteAlert(node) {
  const blocks = Array.isArray(node?.children) ? node.children : [];
  if (blocks.length === 0) return null;
  const first = blocks[0];
  if (!first || first.type !== "paragraph" || !Array.isArray(first.children) || first.children.length === 0) {
    return null;
  }
  const firstInline = first.children[0];
  if (!firstInline || firstInline.type !== "text" || typeof firstInline.value !== "string") {
    return null;
  }
  const m = ALERT_MARKER_RE.exec(firstInline.value);
  if (!m) return null;
  const kind = m[1].toLowerCase();
  const restText = firstInline.value.slice(m[0].length);
  let nextFirstInlines = first.children.slice(1);
  if (restText) {
    nextFirstInlines = [{ ...firstInline, value: restText }, ...nextFirstInlines];
  } else if (nextFirstInlines[0]?.type === "break") {
    nextFirstInlines = nextFirstInlines.slice(1);
  }
  const bodyBlocks =
    nextFirstInlines.length > 0
      ? [{ ...first, children: nextFirstInlines }, ...blocks.slice(1)]
      : blocks.slice(1);
  return { kind, bodyBlocks };
}

function renderBlockquote(node, ctx) {
  const alert = extractBlockquoteAlert(node);
  if (alert && ALERT_META[alert.kind]) {
    const meta = ALERT_META[alert.kind];
    const bodyHtml = renderChildren(alert.bodyBlocks, { ...ctx, inBlockquote: true });
    return `<div class="md-alert md-alert-${alert.kind}" data-alert-type="${alert.kind}" role="note"><div class="md-alert-title">${meta.icon}<span>${meta.label}</span></div>${bodyHtml ? `<div class="md-alert-body">${bodyHtml}</div>` : ""}</div>`;
  }
  return `<blockquote class="md-quote">${renderChildren(node.children, { ...ctx, inBlockquote: true })}</blockquote>`;
}

function listItemLoose(item) {
  if (typeof item.spread === "boolean") return item.spread;
  return Array.isArray(item.children) && item.children.length > 1;
}

function listLoose(list) {
  if (list.spread) return true;
  return Array.isArray(list.children) && list.children.some(listItemLoose);
}

function renderList(node, ctx) {
  const loose = listLoose(node);
  const items = Array.isArray(node.children) ? node.children : [];
  const hasTasks = items.some((item) => typeof item?.checked === "boolean");
  const tag = node.ordered ? "ol" : "ul";
  const startAttr = node.ordered && typeof node.start === "number" && node.start !== 1 ? ` start="${node.start}"` : "";
  const cls = `md-list${hasTasks ? " contains-task-list" : ""}`;
  const itemsHtml = items.map((item) => renderListItem(item, loose, ctx)).join("");
  return `<${tag} class="${cls}"${startAttr}>${itemsHtml}</${tag}>`;
}

function renderListItem(item, loose, ctx) {
  const children = Array.isArray(item.children) ? item.children : [];
  const isTask = typeof item.checked === "boolean";
  const parts = [];
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (child.type === "paragraph") {
      const mark = markHtmlTagDepth(ctx);
      const inner = renderChildren(child.children, ctx) + closeOpenHtmlTagsSince(ctx, mark, { inlineOnly: true });
      parts.push(loose ? `<p class="md-p">${inner}</p>` : i === 0 ? inner : `<p class="md-p">${inner}</p>`);
    } else {
      parts.push(renderNode(child, ctx));
    }
  }
  const bodyHtml = parts.join("");
  if (isTask) {
    const checked = item.checked === true;
    return `<li class="md-task-item"><span class="md-task-box${checked ? " is-checked" : ""}" aria-hidden="true">${checked ? TASK_CHECK_SVG : ""}</span><div class="md-task-content">${bodyHtml}</div></li>`;
  }
  return `<li>${bodyHtml}</li>`;
}

function renderTable(node, ctx) {
  const align = Array.isArray(node.align) ? node.align : null;
  const rows = Array.isArray(node.children) ? node.children : [];
  const [headRow, ...bodyRows] = rows;
  const columns = align ? align.length : headRow?.children?.length || 0;
  if (columns === 0) return "";
  const wide = columns >= 4 && !ctx.inBlockquote;

  const renderRow = (row, cellTag) => {
    const rowCells = Array.isArray(row?.children) ? row.children : [];
    const cellsHtml = [];
    for (let idx = 0; idx < columns; idx += 1) {
      const cell = rowCells[idx];
      const cellAlign = align?.[idx];
      const alignStyle = cellAlign ? ` style="text-align:${escHtml(cellAlign)}"` : "";
      const mark = markHtmlTagDepth(ctx);
      const inner = cell ? renderChildren(cell.children, ctx) + closeOpenHtmlTagsSince(ctx, mark, { inlineOnly: true }) : "";
      cellsHtml.push(`<${cellTag}${alignStyle}>${inner}</${cellTag}>`);
    }
    return `<tr>${cellsHtml.join("")}</tr>`;
  };

  const thead = headRow ? `<thead>${renderRow(headRow, "th")}</thead>` : "";
  const tbody = bodyRows.length ? `<tbody>${bodyRows.map((r) => renderRow(r, "td")).join("")}</tbody>` : "";
  const wrapCls = `md-table-wrap${wide ? " md-table-wide" : " md-table-fill"}`;
  const tabIdx = wide ? ' tabindex="0"' : "";
  return `<div class="${wrapCls}"${tabIdx}><table class="md-table">${thead}${tbody}</table></div>`;
}

function renderCarousel(rawBody, ctx) {
  const slides = String(rawBody || "")
    .split(/^\s*<!--\s*slide\s*-->\s*$/im)
    .map((s) => s.trim())
    .filter(Boolean);
  if (slides.length === 0) return "";
  const total = String(slides.length).padStart(2, "0");
  const slidesHtml = slides
    .map((slideMd, idx) => {
      const num = String(idx + 1).padStart(2, "0");
      const slideInner = renderMarkdownInner(slideMd, {
        copyCodeLabel: ctx.copyCodeLabel,
        diagramViewLabel: ctx.diagramViewLabel,
        sourceViewLabel: ctx.sourceViewLabel,
        resolveLocalImageUrl: ctx.resolveLocalImageUrl,
        inCarousel: true,
        untrustedExternal: Boolean(ctx.untrustedExternal),
      });
      return `<div class="md-carousel-slide"><div class="md-carousel-bar"><span>SLIDE ${num} / ${total}</span></div><div class="md-carousel-body">${slideInner}</div></div>`;
    })
    .join("");
  return `<div class="md-carousel" data-slide-count="${slides.length}">${slidesHtml}</div>`;
}

const HIGHLIGHT_CACHE = new Map();
const MAX_HIGHLIGHT_CACHE = 160;
const MAX_HIGHLIGHT_CACHE_CHARS = 24 * 1024;

function highlightCodeCached(codeText, lang) {
  const isLazyFallback =
    typeof globalThis.__lmcpRequestHighlightRefresh === "function" &&
    typeof globalThis.__lmcpHighlightCode !== "function";
  const canCache = !isLazyFallback && codeText.length <= MAX_HIGHLIGHT_CACHE_CHARS;
  const cacheKey = canCache ? `${lang}\u0000${codeText}` : "";
  if (canCache && HIGHLIGHT_CACHE.has(cacheKey)) {
    const cached = HIGHLIGHT_CACHE.get(cacheKey);
    HIGHLIGHT_CACHE.delete(cacheKey);
    HIGHLIGHT_CACHE.set(cacheKey, cached);
    return cached;
  }
  const highlighted = highlightCode(codeText, { lang });
  if (canCache) {
    HIGHLIGHT_CACHE.set(cacheKey, highlighted);
    while (HIGHLIGHT_CACHE.size > MAX_HIGHLIGHT_CACHE) {
      const oldest = HIGHLIGHT_CACHE.keys().next().value;
      if (oldest === undefined) break;
      HIGHLIGHT_CACHE.delete(oldest);
    }
  }
  return highlighted;
}

function renderCode(node, ctx) {
  const rawLang = String(node.lang || "").trim();
  const langMatch = /^[\w-]+/.exec(rawLang);
  const lang = langMatch ? langMatch[0].slice(0, 24) : "";
  const lowerLang = lang.toLowerCase();
  const codeText = String(node.value ?? "");
  if (lowerLang === "carousel" && !ctx.inCarousel) {
    const carouselHtml = renderCarousel(codeText, ctx);
    if (carouselHtml) return carouselHtml;
  }
  if (!ctx.inCarousel && !ctx.untrustedExternal && isA2uiFenceLang(rawLang)) {
    const a2uiHtml = renderA2uiSurfaceHtml(codeText, { a2uiLabels: ctx.a2uiLabels });
    if (a2uiHtml) return a2uiHtml;
  }
  const isDiff = lowerLang === "diff" || lowerLang === "patch";
  const bodyHtml = !codeText
    ? ""
    : isDiff
    ? renderDiffLines(codeText)
    : lang
    ? highlightCodeCached(codeText, lang)
    : escHtml(codeText);

  const copyLabel = ctx.copyCodeLabel || "Copy";
  const copyIconSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`;

  if (lowerLang === "mermaid") {
    const rendered = renderMermaidDiagram(codeText);
    if (rendered?.svg) {
      const diagramLbl = ctx.diagramViewLabel || "图形";
      const sourceLbl = ctx.sourceViewLabel || "源码";
      return `
    <div class="md-code-card md-mermaid-card" data-mermaid-type="${escHtml(rendered.type)}">
      <div class="md-code-bar">
        <span class="md-code-lang">mermaid</span>
        <div class="md-mermaid-actions">
          <button type="button" class="md-mermaid-toggle" data-action="toggle-mermaid-view" data-diagram-label="${escHtml(diagramLbl)}" data-source-label="${escHtml(sourceLbl)}" aria-pressed="false" title="${escHtml(sourceLbl)}">${escHtml(sourceLbl)}</button>
          <button type="button" class="md-copy-btn" data-action="copy-raw" data-copy="${escHtml(codeText)}" title="${escHtml(copyLabel)}" aria-label="${escHtml(copyLabel)}">${copyIconSvg}</button>
        </div>
      </div>
      <div class="md-mermaid-stage">${rendered.svg}</div>
      <pre class="md-pre md-mermaid-source"><code>${bodyHtml}</code></pre>
    </div>
  `;
    }
  }

  return `
    <div class="md-code-card">
      <div class="md-code-bar">
        <span class="md-code-lang">${escHtml(lang || "code")}</span>
        <button type="button" class="md-copy-btn" data-action="copy-raw" data-copy="${escHtml(codeText)}" title="${escHtml(copyLabel)}" aria-label="${escHtml(copyLabel)}">${copyIconSvg}</button>
      </div>
      <pre class="md-pre${isDiff ? " is-diff" : ""}"><code>${bodyHtml}</code></pre>
    </div>
  `;
}

function referenceSuffix(node) {
  if (node.referenceType === "collapsed") return "][]";
  if (node.referenceType === "full") return `][${node.label ?? node.identifier ?? ""}]`;
  return "]";
}

function renderChildren(nodes, ctx) {
  if (!Array.isArray(nodes)) return "";
  return nodes.map((child) => renderNode(child, ctx)).join("");
}

const SAFE_HTML_ALIGN_VALUES = new Set(["left", "center", "right"]);
const SAFE_HTML_INLINE_OR_CONTAINER_TAGS = new Set([
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "del",
  "ins",
  "sup",
  "sub",
  "small",
  "span",
  "abbr",
  "dl",
  "dt",
  "dd",
  "li",
  "thead",
  "tbody",
  "tfoot",
  "tr",
]);

function escHtmlPreservingEntities(text) {
  return String(text ?? "")
    .replace(/&(?!(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,15});)/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseHtmlTagAttributes(rawAttrStr) {
  const attrs = new Map();
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = attrRe.exec(rawAttrStr || ""))) {
    const name = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    attrs.set(name, val);
  }
  return attrs;
}

function sanitizeHtmlDimension(rawVal) {
  const s = String(rawVal || "").trim();
  if (!s) return "";
  if (/^\d{1,4}(?:\.\d{1,2})?$/.test(s)) return s;
  if (/^\d{1,3}(?:\.\d{1,2})?%$/.test(s)) return s;
  const pxMatch = s.match(/^(\d{1,4})px$/i);
  if (pxMatch) return pxMatch[1];
  return "";
}

const INLINE_BALANCED_HTML_TAGS = new Set([
  "a",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "del",
  "ins",
  "small",
  "code",
  "kbd",
  "mark",
  "sup",
  "sub",
  "span",
  "abbr",
]);

function markHtmlTagDepth(ctx) {
  return Array.isArray(ctx?.openHtmlTags) ? ctx.openHtmlTags.length : 0;
}

function trackOpenHtmlTag(ctx, key, openHtml, closeHtml, isSelfClose) {
  if (isSelfClose) return `${openHtml}${closeHtml}`;
  if (Array.isArray(ctx?.openHtmlTags)) {
    ctx.openHtmlTags.push({ key, close: closeHtml });
  }
  return openHtml;
}

function closeHtmlTag(ctx, key) {
  const stack = ctx?.openHtmlTags;
  if (!Array.isArray(stack) || stack.length === 0) return "";
  let foundIdx = -1;
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (stack[i].key === key) {
      foundIdx = i;
      break;
    }
  }
  if (foundIdx < 0) return "";
  let out = "";
  while (stack.length > foundIdx) {
    out += stack.pop().close;
  }
  return out;
}

function closeOpenHtmlTagsSince(ctx, startLen = 0, { inlineOnly = false } = {}) {
  const stack = ctx?.openHtmlTags;
  if (!Array.isArray(stack) || stack.length <= startLen) return "";
  let out = "";
  while (stack.length > startLen) {
    const top = stack[stack.length - 1];
    if (inlineOnly && !INLINE_BALANCED_HTML_TAGS.has(top.key)) break;
    out += stack.pop().close;
  }
  return out;
}

function emitBalancedHtmlTag(ctx, key, openHtml, closeHtml, isClose, isSelfClose) {
  if (isClose) return closeHtmlTag(ctx, key);
  return trackOpenHtmlTag(ctx, key, openHtml, closeHtml, isSelfClose);
}

function sanitizeGitHubHtmlTag(rawTag, ctx) {
  const m = rawTag.match(/^<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)\b([\s\S]*?)(\/?)\s*>$/);
  if (!m) return escHtml(rawTag);
  const isClose = m[1] === "/";
  const isSelfClose = m[4] === "/";
  const tag = m[2].toLowerCase();
  const attrStr = m[3] || "";
  const attrs = isClose ? new Map() : parseHtmlTagAttributes(attrStr);

  if (tag === "br") return isClose ? "" : "<br />";
  if (tag === "hr") return isClose ? "" : '<hr class="md-hr" />';

  if (tag === "img") {
    if (isClose) return "";
    const src = attrs.get("src") || "";
    const alt = attrs.get("alt") || "";
    const title = attrs.get("title") || "";
    const spec = resolveImageSpec(src, alt, title, ctx);
    if (!spec || spec.kind === "none") {
      return spec?.alt ? `<span class="md-img-alt">${escHtml(spec.alt)}</span>` : "";
    }
    const outAttrs = ['class="md-img md-img-inline"', 'data-img-state="loading"'];
    if (spec.deferSrc) {
      outAttrs.push(`data-local-src="${escHtml(spec.src)}"`);
    } else {
      outAttrs.push(`src="${escHtml(spec.src)}"`);
    }
    outAttrs.push(`alt="${escHtml(spec.alt)}"`);
    if (spec.title) outAttrs.push(`title="${escHtml(spec.title)}"`);
    if (spec.kind === "local") {
      outAttrs.push('data-local-image="1"');
      outAttrs.push(`data-local-path="${escHtml(spec.localPath)}"`);
      if (spec.rawSrc) outAttrs.push(`data-raw-src="${escHtml(spec.rawSrc)}"`);
    }
    const safeW = sanitizeHtmlDimension(attrs.get("width"));
    const safeH = sanitizeHtmlDimension(attrs.get("height"));
    if (safeW) outAttrs.push(`width="${escHtml(safeW)}"`);
    if (safeH) outAttrs.push(`height="${escHtml(safeH)}"`);
    outAttrs.push('loading="lazy"', 'decoding="async"', 'referrerpolicy="no-referrer"');
    return `<img ${outAttrs.join(" ")} />`;
  }

  if (tag === "source") {
    if (isClose || ctx?.untrustedExternal) return "";
    const media = String(attrs.get("media") || "").trim();
    const srcset = String(attrs.get("srcset") || "").trim();
    if (!/^\(\s*prefers-color-scheme\s*:\s*(?:dark|light)\s*\)$/i.test(media)) return "";
    const safeSrcset = safeRemoteImageUrl(srcset);
    if (!safeSrcset) return "";
    return `<source media="${escHtml(media)}" srcset="${escHtml(safeSrcset)}" />`;
  }

  if (tag === "picture") return emitBalancedHtmlTag(ctx, tag, '<picture class="md-picture">', "</picture>", isClose, isSelfClose);
  if (tag === "details") {
    const openHtml = `<details class="md-details"${attrs.has("open") ? " open" : ""}>`;
    return emitBalancedHtmlTag(ctx, tag, openHtml, "</details>", isClose, isSelfClose);
  }
  if (tag === "summary") return emitBalancedHtmlTag(ctx, tag, '<summary class="md-summary">', "</summary>", isClose, isSelfClose);
  if (tag === "center") return emitBalancedHtmlTag(ctx, tag, '<div class="md-html-div" data-align="center">', "</div>", isClose, isSelfClose);

  if (tag === "div" || tag === "p") {
    const align = String(attrs.get("align") || "").trim().toLowerCase();
    const alignAttr = SAFE_HTML_ALIGN_VALUES.has(align) ? ` data-align="${align}"` : "";
    const cls = tag === "div" ? "md-html-div" : "md-p";
    return emitBalancedHtmlTag(ctx, tag, `<${tag} class="${cls}"${alignAttr}>`, `</${tag}>`, isClose, isSelfClose);
  }

  if (/^h[1-6]$/.test(tag)) {
    const align = String(attrs.get("align") || "").trim().toLowerCase();
    const alignAttr = SAFE_HTML_ALIGN_VALUES.has(align) ? ` data-align="${align}"` : "";
    return emitBalancedHtmlTag(ctx, tag, `<${tag} class="md-h md-${tag}"${alignAttr}>`, `</${tag}>`, isClose, isSelfClose);
  }

  if (tag === "a") {
    if (isClose) return closeHtmlTag(ctx, tag);
    const href = String(attrs.get("href") || "").trim();
    if (href.startsWith("#") && href.length > 1) {
      const targetSlug = slugifyHeading(decodeFragmentSafe(href.slice(1)));
      const openHtml = `<a class="md-link md-anchor-link" href="#md-h-${escHtml(targetSlug)}" data-md-target="${escHtml(targetSlug)}">`;
      return trackOpenHtmlTag(ctx, tag, openHtml, "</a>", isSelfClose);
    }
    const safeHref = sanitizeExternalUrl(href);
    const openHtml = safeHref
      ? `<a class="md-link" href="${escHtml(safeHref)}" target="_blank" rel="noopener noreferrer">`
      : '<a class="md-link">';
    return trackOpenHtmlTag(ctx, tag, openHtml, "</a>", isSelfClose);
  }

  if (tag === "table") {
    return emitBalancedHtmlTag(ctx, tag, '<div class="md-table-wrap"><table class="md-table">', "</table></div>", isClose, isSelfClose);
  }
  if (tag === "th" || tag === "td") {
    if (isClose) return closeHtmlTag(ctx, tag);
    const out = [];
    const styleParts = [];
    const align = String(attrs.get("align") || "").trim().toLowerCase();
    if (SAFE_HTML_ALIGN_VALUES.has(align)) styleParts.push(`text-align:${align}`);
    const valign = String(attrs.get("valign") || "").trim().toLowerCase();
    if (valign === "top" || valign === "middle" || valign === "bottom") {
      styleParts.push(`vertical-align:${valign}`);
    }
    const safeW = sanitizeHtmlDimension(attrs.get("width"));
    if (safeW) {
      styleParts.push(`width:${safeW.endsWith("%") ? safeW : `${safeW}px`}`);
    }
    if (styleParts.length > 0) out.push(`style="${styleParts.join(";")}"`);
    const colspan = Number.parseInt(attrs.get("colspan") || "", 10);
    if (Number.isFinite(colspan) && colspan >= 2 && colspan <= 50) out.push(`colspan="${colspan}"`);
    const rowspan = Number.parseInt(attrs.get("rowspan") || "", 10);
    if (Number.isFinite(rowspan) && rowspan >= 2 && rowspan <= 50) out.push(`rowspan="${rowspan}"`);
    return trackOpenHtmlTag(ctx, tag, `<${tag}${out.length ? ` ${out.join(" ")}` : ""}>`, `</${tag}>`, isSelfClose);
  }

  if (tag === "blockquote") return emitBalancedHtmlTag(ctx, tag, '<blockquote class="md-quote">', "</blockquote>", isClose, isSelfClose);
  if (tag === "ul") return emitBalancedHtmlTag(ctx, tag, '<ul class="md-list">', "</ul>", isClose, isSelfClose);
  if (tag === "ol") {
    const startNum = Number.parseInt(attrs.get("start") || "", 10);
    const startAttr = Number.isFinite(startNum) && startNum > 1 ? ` start="${startNum}"` : "";
    return emitBalancedHtmlTag(ctx, tag, `<ol class="md-list"${startAttr}>`, "</ol>", isClose, isSelfClose);
  }
  if (tag === "pre") return emitBalancedHtmlTag(ctx, tag, '<pre class="md-pre">', "</pre>", isClose, isSelfClose);
  if (tag === "code") return emitBalancedHtmlTag(ctx, tag, '<code class="md-inline-code">', "</code>", isClose, isSelfClose);
  if (tag === "kbd") return emitBalancedHtmlTag(ctx, tag, '<kbd class="md-kbd">', "</kbd>", isClose, isSelfClose);
  if (tag === "mark") return emitBalancedHtmlTag(ctx, tag, '<mark class="md-mark">', "</mark>", isClose, isSelfClose);

  if (SAFE_HTML_INLINE_OR_CONTAINER_TAGS.has(tag)) {
    const title = attrs.get("title");
    const titleAttr = (tag === "abbr" || tag === "span") && title ? ` title="${escHtml(title)}"` : "";
    return emitBalancedHtmlTag(ctx, tag, `<${tag}${titleAttr}>`, `</${tag}>`, isClose, isSelfClose);
  }

  return escHtml(rawTag);
}

function renderGitHubHtmlNode(rawValue, ctx) {
  const withoutComments = String(rawValue ?? "").replace(/<!--[\s\S]*?-->/g, "");
  if (!withoutComments.trim()) return "";
  const tokenRe = /<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*\/?>/g;
  let out = "";
  let lastIdx = 0;
  let m;
  while ((m = tokenRe.exec(withoutComments))) {
    if (m.index > lastIdx) {
      out += escHtmlPreservingEntities(withoutComments.slice(lastIdx, m.index));
    }
    out += sanitizeGitHubHtmlTag(m[0], ctx);
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < withoutComments.length) {
    out += escHtmlPreservingEntities(withoutComments.slice(lastIdx));
  }
  return out;
}

function renderTextWithHighlights(rawText) {
  const src = String(rawText ?? "");
  if (!src.includes("==")) return escHtml(src);
  const re = /(^|[^\w=])==([^\s=](?:[^=\n]|=(?!=))*?[^\s=]|[^\s=])==(?=$|[^\w=])/g;
  let out = "";
  let last = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    out += escHtml(src.slice(last, m.index) + m[1]);
    out += `<mark class="md-mark">${escHtml(m[2])}</mark>`;
    last = m.index + m[0].length;
  }
  if (last === 0) return escHtml(src);
  out += escHtml(src.slice(last));
  return out;
}

function docHashHex(str) {
  let h = 0x811c9dc5;
  const s = String(str ?? "");
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function renderNode(node, ctx) {
  if (!node || typeof node !== "object") return "";
  switch (node.type) {
    case "text":
      return renderTextWithHighlights(node.value);
    case "paragraph":
      return renderParagraph(node, ctx);
    case "heading": {
      const depth = Math.min(6, Math.max(1, Number(node.depth) || 1));
      const slug = allocateHeadingSlug(plainTextFromNodes(node.children), ctx);
      const mark = markHtmlTagDepth(ctx);
      const inner = renderChildren(node.children, ctx) + closeOpenHtmlTagsSince(ctx, mark, { inlineOnly: true });
      return `<h${depth} id="md-h-${escHtml(slug)}" data-md-anchor="${escHtml(slug)}" class="md-h md-h${depth}">${inner}</h${depth}>`;
    }
    case "blockquote":
      return renderBlockquote(node, ctx);
    case "thematicBreak":
      return `<hr class="md-hr" />`;
    case "break":
      return "<br />";
    case "strong":
      return `<strong>${renderChildren(node.children, ctx)}</strong>`;
    case "emphasis":
      return `<em>${renderChildren(node.children, ctx)}</em>`;
    case "delete":
      return `<del>${renderChildren(node.children, ctx)}</del>`;
    case "inlineCode": {
      const normalized = String(node.value ?? "").replace(/\r?\n|\r/g, " ");
      return `<code class="md-inline-code">${escHtml(normalized)}</code>`;
    }
    case "html":
      return renderGitHubHtmlNode(node.value, ctx);
    case "code":
      return renderCode(node, ctx);
    case "list":
      return renderList(node, ctx);
    case "listItem":
      return renderListItem(node, listItemLoose(node), ctx);
    case "table":
      return renderTable(node, ctx);
    case "link": {
      const childCtx = { ...ctx, inLink: true, inInline: true };
      return renderAnchor(node.url, renderChildren(node.children, childCtx), plainTextFromNodes(node.children), ctx);
    }
    case "linkReference": {
      const id = String(node.identifier || "").toUpperCase();
      const def = ctx.targets.definitions.get(id);
      const childCtx = { ...ctx, inInline: true };
      if (!def) {
        return `[${renderChildren(node.children, childCtx)}${escHtml(referenceSuffix(node))}`;
      }
      return renderAnchor(def.url, renderChildren(node.children, { ...childCtx, inLink: true }), plainTextFromNodes(node.children), ctx);
    }
    case "image":
      return renderImage(node.url, node.alt, ctx, { title: node.title, standalone: false });
    case "imageReference": {
      const id = String(node.identifier || "").toUpperCase();
      const def = ctx.targets.definitions.get(id);
      if (!def) return escHtml(`![${node.alt ?? ""}${referenceSuffix(node)}`);
      return renderImage(def.url, node.alt, ctx, { title: def.title, standalone: false });
    }
    case "footnoteReference": {
      const id = String(node.identifier || "").toUpperCase();
      if (!ctx.footnoteCounts.has(id)) ctx.footnoteOrder.push(id);
      ctx.footnoteCounts.set(id, (ctx.footnoteCounts.get(id) || 0) + 1);
      const num = ctx.footnoteOrder.indexOf(id) + 1;
      const refId = `md-fnref-${ctx.docHash}-${num}`;
      const targetId = `md-fn-${ctx.docHash}-${num}`;
      return `<sup class="md-fn-ref"><a class="md-fn-link" id="${refId}" href="#${targetId}">[${num}]</a></sup>`;
    }
    case "definition":
    case "footnoteDefinition":
      return "";
    default:
      return Array.isArray(node.children) ? renderChildren(node.children, ctx) : "";
  }
}

function renderFootnoteSection(ctx) {
  if (ctx.footnoteOrder.length === 0) return "";
  const items = [];
  for (let i = 0; i < ctx.footnoteOrder.length; i += 1) {
    const id = ctx.footnoteOrder[i];
    const def = ctx.targets.footnotes.get(id);
    if (!def) continue;
    const num = i + 1;
    const fnMark = markHtmlTagDepth(ctx);
    const bodyHtml = renderChildren(def.children, ctx) + closeOpenHtmlTagsSince(ctx, fnMark);
    const backIcon = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 14 4 9 9 4"></polyline><path d="M20 20v-7a4 4 0 0 0-4-4H4"></path></svg>';
    const backLink = `<a class="md-fn-back" href="#md-fnref-${ctx.docHash}-${num}" aria-label="back">${backIcon}</a>`;
    const mergedBody = bodyHtml.endsWith("</p>")
      ? `${bodyHtml.slice(0, -4)}${backLink}</p>`
      : `${bodyHtml}${backLink}`;
    items.push(`<li id="md-fn-${ctx.docHash}-${num}">${mergedBody}</li>`);
  }
  if (items.length === 0) return "";
  return `<section class="md-footnotes" data-footnotes="1"><ol class="md-list">${items.join("")}</ol></section>`;
}

const FM_KEY_RE = /^([\p{L}_][\p{L}\p{N}_.-]*)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/u;

function unquoteYamlScalar(raw) {
  const s = String(raw ?? "").trim();
  if (s.length >= 2) {
    if (s.startsWith('"') && s.endsWith('"')) {
      return s.slice(1, -1).replace(/\\(["\\])/g, "$1");
    }
    if (s.startsWith("'") && s.endsWith("'")) {
      return s.slice(1, -1).replace(/''/g, "'");
    }
  }
  return s;
}

function parseSimpleYamlFrontmatter(rawBody) {
  const lines = String(rawBody ?? "").split("\n");
  const entries = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) {
      i += 1;
      continue;
    }
    const m = FM_KEY_RE.exec(line);
    if (!m) return null;
    const key = m[1];
    const rest = (m[2] ?? "").trim();

    if (/^[|>][+-]?$/.test(rest)) {
      const folded = rest.startsWith(">");
      const block = [];
      let baseIndent = -1;
      i += 1;
      while (i < lines.length) {
        const next = lines[i];
        if (!next.trim()) {
          block.push("");
          i += 1;
          continue;
        }
        const indent = next.match(/^[ \t]*/)[0].length;
        if (indent === 0) break;
        if (baseIndent === -1) baseIndent = indent;
        block.push(next.slice(Math.min(indent, baseIndent)));
        i += 1;
      }
      while (block.length && !block[block.length - 1].trim()) block.pop();
      const val = folded
        ? block.map((b) => b.trim()).join("\n").replace(/([^\n])\n([^\n])/g, "$1 $2")
        : block.join("\n");
      entries.push({ key, kind: "text", value: val });
      continue;
    }

    if (!rest) {
      const items = [];
      let j = i + 1;
      let hasNonBlank = false;
      let isSimpleList = true;
      while (j < lines.length) {
        const next = lines[j];
        if (!next.trim()) {
          j += 1;
          continue;
        }
        const indent = next.match(/^[ \t]*/)[0].length;
        if (indent === 0) break;
        hasNonBlank = true;
        const itemMatch = next.match(/^[ \t]+-[ \t]+(.*)$/);
        if (!itemMatch) {
          isSimpleList = false;
          break;
        }
        items.push(unquoteYamlScalar(itemMatch[1]));
        j += 1;
      }
      if (!isSimpleList) return null;
      if (hasNonBlank && items.length > 0) {
        entries.push({ key, kind: "list", items });
        i = j;
        continue;
      }
      entries.push({ key, kind: "text", value: "" });
      i += 1;
      continue;
    }

    entries.push({ key, kind: "text", value: unquoteYamlScalar(rest) });
    i += 1;
  }
  return entries.length > 0 ? entries : null;
}

function splitYamlFrontmatter(normalized) {
  const clean = normalized.startsWith("\uFEFF") ? normalized.slice(1) : normalized;
  if (!/^---[ \t]*\n/.test(clean)) return { frontmatter: "", body: normalized };
  const firstNl = clean.indexOf("\n");
  const rest = clean.slice(firstNl + 1);
  const lines = rest.split("\n");
  let closeIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[i])) {
      closeIdx = i;
      break;
    }
  }
  if (closeIdx <= 0) return { frontmatter: "", body: normalized };
  const fmBody = lines.slice(0, closeIdx).join("\n");
  if (!fmBody.trim()) return { frontmatter: "", body: normalized };
  const hasYamlKey = fmBody.split("\n").some((line) => FM_KEY_RE.test(line));
  if (!hasYamlKey) return { frontmatter: "", body: normalized };
  const body = lines.slice(closeIdx + 1).join("\n");
  return { frontmatter: fmBody, body };
}

function renderYamlFrontmatter(rawBody) {
  const entries = parseSimpleYamlFrontmatter(rawBody);
  if (!entries) {
    return `<div class="md-frontmatter md-frontmatter-fallback" data-frontmatter="yaml"><pre class="md-frontmatter-raw"><code>${escHtml(rawBody.trim())}</code></pre></div>`;
  }
  const rows = entries
    .map((entry) => {
      const valHtml =
        entry.kind === "list"
          ? `<span class="md-fm-tags">${entry.items.map((item) => `<span class="md-fm-tag">${escHtml(item)}</span>`).join("")}</span>`
          : escHtml(entry.value).replace(/\n/g, "<br />");
      return `<div class="md-fm-row"><dt class="md-fm-key">${escHtml(entry.key)}</dt><dd class="md-fm-val">${valHtml}</dd></div>`;
    })
    .join("");
  return `<div class="md-frontmatter" data-frontmatter="yaml"><dl class="md-fm-list">${rows}</dl></div>`;
}

function renderMarkdownInner(
  source,
  {
    copyCodeLabel = "复制代码",
    diagramViewLabel = "图形",
    sourceViewLabel = "源码",
    resolveLocalImageUrl = null,
    inCarousel = false,
    a2uiLabels = null,
    untrustedExternal = false,
  } = {}
) {
  const raw = String(source ?? "").replace(/\r\n?/g, "\n").trim();
  if (!raw) return "";

  const split = inCarousel ? { frontmatter: "", body: raw } : splitYamlFrontmatter(raw);
  const frontmatterHtml = split.frontmatter ? renderYamlFrontmatter(split.frontmatter) : "";
  const bodySource = split.body.trim();
  if (!bodySource) return frontmatterHtml;

  const mathExtracted = extractMathPlaceholders(bodySource);
  const ast = parseMarkdown(mathExtracted.text);
  const targets = { definitions: new Map(), footnotes: new Map() };
  collectReferenceTargets(ast.children, targets);

  const ctx = {
    copyCodeLabel,
    diagramViewLabel,
    sourceViewLabel,
    a2uiLabels: a2uiLabels && typeof a2uiLabels === "object" ? a2uiLabels : null,
    resolveLocalImageUrl: typeof resolveLocalImageUrl === "function" ? resolveLocalImageUrl : null,
    untrustedExternal: Boolean(untrustedExternal),
    docHash: docHashHex(bodySource),
    inBlockquote: false,
    inCarousel: Boolean(inCarousel),
    inLink: false,
    inInline: false,
    targets,
    footnoteOrder: [],
    footnoteCounts: new Map(),
    headingSlugCounts: new Map(),
    openHtmlTags: [],
  };

  const bodyHtml =
    (ast.children || [])
      .map((node) => {
        if (node.type === "paragraph") {
          return renderParagraph(node, ctx);
        }
        if (node.type === "heading") {
          const depth = Math.min(6, Math.max(1, Number(node.depth) || 1));
          const slug = allocateHeadingSlug(plainTextFromNodes(node.children), ctx);
          const mark = markHtmlTagDepth(ctx);
          const inner = renderChildren(node.children, { ...ctx, inInline: true }) + closeOpenHtmlTagsSince(ctx, mark, { inlineOnly: true });
          return `<h${depth} id="md-h-${escHtml(slug)}" data-md-anchor="${escHtml(slug)}" class="md-h md-h${depth}">${inner}</h${depth}>`;
        }
        return renderNode(node, ctx);
      })
      .join("") + closeOpenHtmlTagsSince(ctx, 0);

  const footnotesHtml = renderFootnoteSection(ctx) + closeOpenHtmlTagsSince(ctx, 0);
  const combined = `${frontmatterHtml}${bodyHtml}${footnotesHtml}`;
  return restoreMathPlaceholders(combined, mathExtracted.items, mathExtracted.tokenPrefix);
}

export function renderMarkdownInnerHtml(
  source,
  { copyCodeLabel = "复制代码", diagramViewLabel = "图形", sourceViewLabel = "源码", resolveLocalImageUrl = null, a2uiLabels = null, untrustedExternal = false } = {}
) {
  return renderMarkdownInner(source, { copyCodeLabel, diagramViewLabel, sourceViewLabel, resolveLocalImageUrl, inCarousel: false, a2uiLabels, untrustedExternal });
}

export function renderMarkdown(
  source,
  { copyCodeLabel = "复制代码", diagramViewLabel = "图形", sourceViewLabel = "源码", resolveLocalImageUrl = null, a2uiLabels = null, untrustedExternal = false } = {}
) {
  const innerHtml = renderMarkdownInner(source, { copyCodeLabel, diagramViewLabel, sourceViewLabel, resolveLocalImageUrl, inCarousel: false, a2uiLabels, untrustedExternal });
  if (!innerHtml) return "";
  return `<div class="md-prose">${innerHtml}</div>`;
}

export function renderDiffLines(rawText) {
  const lines = String(rawText || "").replace(/\r\n?/g, "\n").split("\n");
  return lines
    .map((line) => {
      if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("*** ")) {
        return `<span class="diff-ln diff-meta">${escHtml(line)}</span>`;
      }
      if (line.startsWith("@@")) {
        return `<span class="diff-ln diff-hunk">${escHtml(line)}</span>`;
      }
      if (line.startsWith("+")) {
        return `<span class="diff-ln diff-add">${escHtml(line)}</span>`;
      }
      if (line.startsWith("-")) {
        return `<span class="diff-ln diff-del">${escHtml(line)}</span>`;
      }
      return `<span class="diff-ln">${escHtml(line)}</span>`;
    })
    .join("\n");
}

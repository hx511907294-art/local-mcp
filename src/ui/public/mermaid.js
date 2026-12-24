// Zero-dependency CSP-safe SVG renderer for common Mermaid diagrams.
// Supports flowchart/graph (TD/TB/BT/LR/RL + subgraphs + shapes + edge labels + safe styles),
// sequenceDiagram, stateDiagram / stateDiagram-v2, and pie.
// Falls back to null on incomplete, empty, or unsupported syntax so callers can render the raw code card.

const FONT_FAMILY_SANS = "var(--font-sans)";
const FONT_FAMILY_MONO = "var(--font-mono)";
const FONT_SIZE = 13;
const LINE_HEIGHT = 19;

const PIE_PALETTE = [
  "var(--gold)",
  "var(--alert-note)",
  "var(--alert-tip)",
  "var(--alert-important)",
  "var(--alert-warning)",
  "var(--alert-caution)",
  "#5ea8a7",
  "#c282a8",
  "#8ea06d",
  "#7b92c4",
];

function escXml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function fnv1aHex(str) {
  let h = 0x811c9dc5;
  const s = String(str ?? "");
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function decodeSafeEntities(text) {
  return String(text ?? "")
    .replace(/#quot;/g, '"')
    .replace(/#lt;/g, "<")
    .replace(/#gt;/g, ">")
    .replace(/#amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function normalizeLabelRaw(raw) {
  let s = String(raw ?? "").trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    s = s.slice(1, -1);
  }
  if (s.length >= 4 && s.startsWith("`") && s.endsWith("`")) {
    s = s.slice(1, -1);
  }
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/\\n/g, "\n");
  s = s.replace(/<\/?(?:b|strong|i|em|u|s|small|code|span|sub|sup)\b[^>]*>/gi, "");
  s = decodeSafeEntities(s);
  return s;
}

function estimateCharWidth(ch, fontSize = FONT_SIZE) {
  const code = ch.codePointAt(0) || 0;
  if (code === 0x20 || code === 0x09) return fontSize * 0.34;
  if (
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  ) {
    return fontSize * 1.02;
  }
  if ("ilIj1.,:;|!'`()[]{}".includes(ch)) return fontSize * 0.36;
  if ("mwMW@%&".includes(ch)) return fontSize * 0.78;
  if (code >= 0x41 && code <= 0x5a) return fontSize * 0.64;
  if (code >= 0x30 && code <= 0x39) return fontSize * 0.56;
  return fontSize * 0.56;
}

function estimateTextWidth(text, fontSize = FONT_SIZE) {
  let w = 0;
  for (const ch of String(text ?? "")) {
    w += estimateCharWidth(ch, fontSize);
  }
  return w;
}

function wrapSingleLine(line, maxPx, fontSize = FONT_SIZE) {
  const trimmed = String(line ?? "").trim();
  if (!trimmed) return [""];
  if (estimateTextWidth(trimmed, fontSize) <= maxPx) return [trimmed];

  const chars = Array.from(trimmed);
  const out = [];
  let cur = "";
  let curW = 0;
  let lastBreakIdx = -1;

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    const cw = estimateCharWidth(ch, fontSize);
    if (curW + cw > maxPx && cur.length > 0) {
      if (lastBreakIdx > Math.floor(cur.length * 0.35)) {
        out.push(cur.slice(0, lastBreakIdx + 1).trim());
        const tail = cur.slice(lastBreakIdx + 1).trimStart();
        cur = tail + ch;
        curW = estimateTextWidth(cur, fontSize);
      } else {
        out.push(cur.trim());
        cur = ch === " " ? "" : ch;
        curW = ch === " " ? 0 : cw;
      }
      lastBreakIdx = -1;
      for (let j = 0; j < cur.length; j += 1) {
        if (" /+-,;:)]}".includes(cur[j])) lastBreakIdx = j;
      }
      continue;
    }
    cur += ch;
    curW += cw;
    if (" /+-,;:)]}".includes(ch)) {
      lastBreakIdx = cur.length - 1;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out.length > 0 ? out : [trimmed];
}

function parseLabelLines(raw, maxLinePx = 320, fontSize = FONT_SIZE) {
  const normalized = normalizeLabelRaw(raw);
  const rawLines = normalized.split("\n");
  const lines = [];
  for (const rl of rawLines) {
    const wrapped = wrapSingleLine(rl, maxLinePx, fontSize);
    for (const wl of wrapped) lines.push(wl);
  }
  if (lines.length === 0) lines.push("");
  return lines;
}

const SAFE_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}(?:\.\d+)?(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|[a-zA-Z]{3,20})$/;
const SAFE_DASH_RE = /^\d{1,2}(?:\.\d+)?(?:\s*,?\s+\d{1,2}(?:\.\d+)?)*$/;

function parseSafeStyleMap(rawStyleStr) {
  const map = {};
  const parts = String(rawStyleStr || "").split(",");
  for (const part of parts) {
    const idx = part.indexOf(":");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (!val) continue;
    if ((key === "fill" || key === "stroke" || key === "color") && SAFE_COLOR_RE.test(val)) {
      map[key] = val;
    } else if (key === "stroke-width") {
      const m = val.match(/^(\d{1,2}(?:\.\d+)?)(?:px)?$/i);
      if (m) map[key] = String(Math.min(6, Math.max(0.5, Number(m[1]))));
    } else if (key === "stroke-dasharray" && SAFE_DASH_RE.test(val)) {
      map[key] = val;
    }
  }
  return map;
}

function splitMermaidStatements(rawLines) {
  const out = [];
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("%%")) continue;
    let buf = "";
    let inQuote = false;
    let bracketDepth = 0;
    for (let i = 0; i < trimmed.length; i += 1) {
      const ch = trimmed[i];
      if (ch === '"' && trimmed[i - 1] !== "\\") {
        inQuote = !inQuote;
        buf += ch;
        continue;
      }
      if (!inQuote) {
        if (ch === "[" || ch === "(" || ch === "{") bracketDepth += 1;
        else if ((ch === "]" || ch === ")" || ch === "}") && bracketDepth > 0) bracketDepth -= 1;
        else if (ch === ";" && bracketDepth === 0) {
          if (buf.trim()) out.push(buf.trim());
          buf = "";
          continue;
        } else if (ch === "%" && trimmed[i + 1] === "%") {
          break;
        }
      }
      buf += ch;
    }
    if (buf.trim()) out.push(buf.trim());
  }
  return out;
}

function skipSpaces(str, pos) {
  let i = pos;
  while (i < str.length && (str[i] === " " || str[i] === "\t")) i += 1;
  return i;
}

function readBalanced(str, startIdx, openStr, closeStr) {
  let i = startIdx + openStr.length;
  let inQuote = false;
  let depth = 1;
  while (i < str.length) {
    const ch = str[i];
    if (ch === '"' && str[i - 1] !== "\\") {
      inQuote = !inQuote;
      i += 1;
      continue;
    }
    if (!inQuote) {
      if (str.startsWith(closeStr, i)) {
        depth -= 1;
        if (depth === 0) {
          return {
            content: str.slice(startIdx + openStr.length, i),
            next: i + closeStr.length,
          };
        }
      } else if (openStr.length === 1 && ch === openStr) {
        depth += 1;
      }
    }
    i += 1;
  }
  return null;
}

const SHAPE_DELIMS = [
  { open: "(((", close: ")))", shape: "doublecircle" },
  { open: "([", close: "])", shape: "stadium" },
  { open: "[[", close: "]]", shape: "subroutine" },
  { open: "[(", close: ")]", shape: "cylinder" },
  { open: "((", close: "))", shape: "circle" },
  { open: "{{", close: "}}", shape: "hexagon" },
  { open: "[/", close: "/]", shape: "parallelogram" },
  { open: "[\\", close: "\\]", shape: "parallelogram-alt" },
  { open: "[", close: "]", shape: "rect" },
  { open: "(", close: ")", shape: "rounded" },
  { open: "{", close: "}", shape: "diamond" },
  { open: ">", close: "]", shape: "asymmetric" },
];

const NODE_ID_RE = /^[A-Za-z0-9_.\u4e00-\u9fa5-]+/;

function readNodeToken(str, startPos) {
  let i = skipSpaces(str, startPos);
  if (i >= str.length) return null;
  const idMatch = NODE_ID_RE.exec(str.slice(i));
  if (!idMatch) return null;
  let id = idMatch[0];
  if (id === "end" && (i + id.length >= str.length || /^\s/.test(str.slice(i + id.length)))) {
    return null;
  }
  i += id.length;

  let shape = null;
  let rawLabel = null;
  let className = "";

  for (const delim of SHAPE_DELIMS) {
    if (str.startsWith(delim.open, i)) {
      const balanced = readBalanced(str, i, delim.open, delim.close);
      if (balanced) {
        shape = delim.shape;
        rawLabel = balanced.content;
        i = balanced.next;
        break;
      }
    }
  }

  if (str.startsWith(":::", i)) {
    const cm = /^[A-Za-z0-9_-]+/.exec(str.slice(i + 3));
    if (cm) {
      className = cm[0];
      i += 3 + cm[0].length;
    }
  }

  return { id, shape, rawLabel, className, next: i };
}

function readPipeLabel(str, startPos) {
  const i = skipSpaces(str, startPos);
  if (str[i] !== "|") return { label: "", next: startPos };
  let j = i + 1;
  let inQuote = false;
  while (j < str.length) {
    const ch = str[j];
    if (ch === '"' && str[j - 1] !== "\\") inQuote = !inQuote;
    else if (ch === "|" && !inQuote) {
      return { label: str.slice(i + 1, j).trim(), next: j + 1 };
    }
    j += 1;
  }
  return { label: "", next: startPos };
}

function readEdgeOperator(str, startPos) {
  let i = skipSpaces(str, startPos);
  if (i >= str.length) return null;
  const rest = str.slice(i);

  // Pattern: -- "label" --> or -- label --> / ---
  const textSolid = rest.match(/^--\s+((?:"[^"]*"|.+?))\s+(-->|---|-+o|-+x)/);
  if (textSolid) {
    const endOp = textSolid[2];
    const arrowEnd = endOp.endsWith(">") ? "arrow" : endOp.endsWith("o") ? "circle" : endOp.endsWith("x") ? "cross" : "none";
    const pipe = readPipeLabel(str, i + textSolid[0].length);
    return {
      style: "solid",
      arrowStart: "none",
      arrowEnd,
      label: pipe.label || textSolid[1].trim(),
      next: pipe.next,
    };
  }

  // Pattern: -. "label" .-> or -. label .->
  const textDotted = rest.match(/^-\.\s+((?:"[^"]*"|.+?))\s+(\.-+>?|\.-+)/);
  if (textDotted) {
    const arrowEnd = textDotted[2].endsWith(">") ? "arrow" : "none";
    return {
      style: "dotted",
      arrowStart: "none",
      arrowEnd,
      label: textDotted[1].trim(),
      next: i + textDotted[0].length,
    };
  }

  // Pattern: == "label" ==> or == label ==>
  const textThick = rest.match(/^==\s+((?:"[^"]*"|.+?))\s+(==+>?|===+)/);
  if (textThick) {
    const arrowEnd = textThick[2].endsWith(">") ? "arrow" : "none";
    return {
      style: "thick",
      arrowStart: "none",
      arrowEnd,
      label: textThick[1].trim(),
      next: i + textThick[0].length,
    };
  }

  // Direct arrow operators
  const direct = rest.match(/^(<-+->|<=+=>|<-\.+->|-+\.+->|-+\.+-|=+>|===+|--+>|---+|--+o|--+x|o--+o|x--+x|->)/);
  if (direct) {
    const op = direct[1];
    let style = "solid";
    let arrowStart = "none";
    let arrowEnd = "none";
    if (op.includes(".")) style = "dotted";
    else if (op.includes("=")) style = "thick";
    if (op.startsWith("<")) arrowStart = "arrow";
    else if (op.startsWith("o")) arrowStart = "circle";
    else if (op.startsWith("x")) arrowStart = "cross";
    if (op.endsWith(">")) arrowEnd = "arrow";
    else if (op.endsWith("o")) arrowEnd = "circle";
    else if (op.endsWith("x")) arrowEnd = "cross";
    const pipe = readPipeLabel(str, i + op.length);
    return {
      style,
      arrowStart,
      arrowEnd,
      label: pipe.label,
      next: pipe.next,
    };
  }

  return null;
}

function readNodeGroup(str, startPos) {
  const nodes = [];
  let pos = startPos;
  while (pos < str.length) {
    const node = readNodeToken(str, pos);
    if (!node) break;
    nodes.push(node);
    pos = skipSpaces(str, node.next);
    if (str[pos] === "&") {
      pos = skipSpaces(str, pos + 1);
      continue;
    }
    break;
  }
  return nodes.length > 0 ? { nodes, next: pos } : null;
}

function parseFlowchart(lines) {
  if (lines.length === 0) return null;
  const headMatch = lines[0].trim().match(/^(?:flowchart|graph)(?:\s+(TD|TB|BT|LR|RL))?(?:\s*;)?$/i);
  if (!headMatch) return null;
  let direction = (headMatch[1] || "TD").toUpperCase();
  if (direction === "TB") direction = "TD";

  const stmts = splitMermaidStatements(lines.slice(1));
  const nodeMap = new Map();
  const edges = [];
  const subgraphs = [];
  const sgStack = [];
  const classDefs = new Map();
  const nodeClasses = new Map();
  const nodeStyles = new Map();
  let autoSgSeq = 0;

  const ensureNode = (tok) => {
    let n = nodeMap.get(tok.id);
    if (!n) {
      n = {
        id: tok.id,
        shape: tok.shape || "rect",
        rawLabel: tok.rawLabel !== null ? tok.rawLabel : tok.id,
        hasExplicitLabel: tok.rawLabel !== null,
        subgraphId: sgStack.length > 0 ? sgStack[sgStack.length - 1].id : "",
      };
      nodeMap.set(tok.id, n);
    } else {
      if (tok.shape) n.shape = tok.shape;
      if (tok.rawLabel !== null) {
        n.rawLabel = tok.rawLabel;
        n.hasExplicitLabel = true;
      }
      if (!n.subgraphId && sgStack.length > 0) {
        n.subgraphId = sgStack[sgStack.length - 1].id;
      }
    }
    if (sgStack.length > 0) {
      const sg = sgStack[sgStack.length - 1];
      if (!sg.nodeIds.includes(n.id)) sg.nodeIds.push(n.id);
    }
    if (tok.className) {
      nodeClasses.set(tok.id, tok.className);
    }
    return n;
  };

  for (const stmt of stmts) {
    if (/^end$/i.test(stmt)) {
      if (sgStack.length > 0) sgStack.pop();
      continue;
    }
    const dirMatch = stmt.match(/^direction\s+(TD|TB|BT|LR|RL)$/i);
    if (dirMatch) {
      if (sgStack.length === 0) {
        direction = dirMatch[1].toUpperCase() === "TB" ? "TD" : dirMatch[1].toUpperCase();
      }
      continue;
    }
    const sgMatch = stmt.match(/^subgraph\s+(.+)$/i);
    if (sgMatch) {
      const rawSg = sgMatch[1].trim();
      let sgId = "";
      let sgTitle = "";
      const named = rawSg.match(/^([A-Za-z0-9_.-]+)\s*\[(.+)\]$/);
      if (named) {
        sgId = named[1];
        sgTitle = normalizeLabelRaw(named[2]);
      } else {
        autoSgSeq += 1;
        sgId = `sg_${autoSgSeq}`;
        sgTitle = normalizeLabelRaw(rawSg);
      }
      const sg = {
        id: sgId,
        title: sgTitle,
        parentId: sgStack.length > 0 ? sgStack[sgStack.length - 1].id : "",
        nodeIds: [],
      };
      subgraphs.push(sg);
      sgStack.push(sg);
      continue;
    }
    const cdMatch = stmt.match(/^classDef\s+([A-Za-z0-9_-]+)\s+(.+)$/i);
    if (cdMatch) {
      classDefs.set(cdMatch[1], parseSafeStyleMap(cdMatch[2]));
      continue;
    }
    const clMatch = stmt.match(/^class\s+([A-Za-z0-9_.,\s-]+?)\s+([A-Za-z0-9_-]+)$/i);
    if (clMatch) {
      for (const nid of clMatch[1].split(",")) {
        const cleanId = nid.trim();
        if (cleanId) nodeClasses.set(cleanId, clMatch[2]);
      }
      continue;
    }
    const stMatch = stmt.match(/^style\s+([A-Za-z0-9_.-]+)\s+(.+)$/i);
    if (stMatch) {
      nodeStyles.set(stMatch[1], {
        ...(nodeStyles.get(stMatch[1]) || {}),
        ...parseSafeStyleMap(stMatch[2]),
      });
      continue;
    }
    if (/^(?:linkStyle|click|accTitle|accDescr)\b/i.test(stmt)) {
      continue;
    }

    // Parse node / edge chains: A & B -->|label| C --> D
    let group = readNodeGroup(stmt, 0);
    if (!group) continue;
    for (const tok of group.nodes) ensureNode(tok);
    let pos = group.next;

    while (pos < stmt.length) {
      const edgeOp = readEdgeOperator(stmt, pos);
      if (!edgeOp) break;
      const nextGroup = readNodeGroup(stmt, edgeOp.next);
      if (!nextGroup) break;
      for (const tok of nextGroup.nodes) ensureNode(tok);
      for (const src of group.nodes) {
        for (const dst of nextGroup.nodes) {
          edges.push({
            from: src.id,
            to: dst.id,
            style: edgeOp.style,
            arrowStart: edgeOp.arrowStart,
            arrowEnd: edgeOp.arrowEnd,
            label: edgeOp.label ? normalizeLabelRaw(edgeOp.label).replace(/\n/g, " ") : "",
          });
        }
      }
      group = nextGroup;
      pos = nextGroup.next;
    }
  }

  if (nodeMap.size === 0) return null;

  // Merge classDef styles with per-node inline style overrides
  for (const [id, clsName] of nodeClasses.entries()) {
    const n = nodeMap.get(id);
    if (!n) continue;
    const defStyle = classDefs.get(clsName) || {};
    n.style = { ...defStyle, ...(nodeStyles.get(id) || {}) };
  }
  for (const [id, st] of nodeStyles.entries()) {
    const n = nodeMap.get(id);
    if (n && !n.style) n.style = st;
  }

  return {
    kind: "flowchart",
    direction,
    nodes: [...nodeMap.values()],
    edges,
    subgraphs,
  };
}

function parseStateDiagram(lines) {
  if (lines.length === 0) return null;
  if (!/^stateDiagram(?:-v2)?(?:\s*;)?$/i.test(lines[0].trim())) return null;

  const stmts = splitMermaidStatements(lines.slice(1));
  let direction = "TD";
  const nodeMap = new Map();
  const edges = [];
  let startCount = 0;
  let endCount = 0;

  const ensureState = (id, label = null, shape = "rounded") => {
    let n = nodeMap.get(id);
    if (!n) {
      n = {
        id,
        shape,
        rawLabel: label !== null ? label : id,
        hasExplicitLabel: label !== null,
        subgraphId: "",
      };
      nodeMap.set(id, n);
    } else if (label !== null) {
      n.rawLabel = label;
      n.hasExplicitLabel = true;
    }
    return n;
  };

  for (const stmt of stmts) {
    const dirM = stmt.match(/^direction\s+(TD|TB|BT|LR|RL)$/i);
    if (dirM) {
      direction = dirM[1].toUpperCase() === "TB" ? "TD" : dirM[1].toUpperCase();
      continue;
    }
    const asM = stmt.match(/^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)$/i);
    if (asM) {
      ensureState(asM[2], asM[1], "rounded");
      continue;
    }
    const transM = stmt.match(/^(\[\*\]|[A-Za-z0-9_.\u4e00-\u9fa5-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_.\u4e00-\u9fa5-]+)(?:\s*:\s*(.+))?$/);
    if (transM) {
      let fromId = transM[1];
      let toId = transM[2];
      if (fromId === "[*]") {
        startCount += 1;
        fromId = `__start_${startCount}`;
        ensureState(fromId, "", "state-start");
      } else {
        ensureState(fromId);
      }
      if (toId === "[*]") {
        endCount += 1;
        toId = `__end_${endCount}`;
        ensureState(toId, "", "state-end");
      } else {
        ensureState(toId);
      }
      edges.push({
        from: fromId,
        to: toId,
        style: "solid",
        arrowStart: "none",
        arrowEnd: "arrow",
        label: transM[3] ? normalizeLabelRaw(transM[3]).replace(/\n/g, " ") : "",
      });
      continue;
    }
    const descM = stmt.match(/^([A-Za-z0-9_.\u4e00-\u9fa5-]+)\s*:\s*(.+)$/);
    if (descM) {
      ensureState(descM[1], descM[2], "rounded");
    }
  }

  if (nodeMap.size === 0) return null;
  return {
    kind: "flowchart",
    direction,
    nodes: [...nodeMap.values()],
    edges,
    subgraphs: [],
  };
}

function measureFlowNode(node, isHorizontal) {
  if (node.shape === "state-start" || node.shape === "state-end") {
    node.lines = [];
    node.w = 24;
    node.h = 24;
    return;
  }
  const maxLinePx =
    node.shape === "diamond" ? 165 : isHorizontal ? 220 : 320;
  const lines = parseLabelLines(node.rawLabel, maxLinePx, FONT_SIZE);
  let maxW = 0;
  for (const ln of lines) {
    maxW = Math.max(maxW, estimateTextWidth(ln, FONT_SIZE));
  }
  const textH = Math.max(LINE_HEIGHT, lines.length * LINE_HEIGHT);
  let w = Math.max(76, maxW + 30);
  let h = Math.max(40, textH + 18);

  if (node.shape === "diamond") {
    w = Math.max(108, Math.ceil(maxW + textH * 0.72 + 44));
    h = Math.max(68, Math.ceil(textH + Math.min(maxW, 200) * 0.32 + 28));
  } else if (node.shape === "circle" || node.shape === "doublecircle") {
    const d = Math.max(54, Math.ceil(Math.hypot(maxW, textH) + 22));
    w = d;
    h = d;
  } else if (node.shape === "hexagon") {
    w = Math.max(96, maxW + 46);
    h = Math.max(44, textH + 20);
  } else if (node.shape === "cylinder") {
    w = Math.max(88, maxW + 32);
    h = Math.max(54, textH + 30);
  } else if (node.shape === "stadium") {
    w = Math.max(86, maxW + 38);
    h = Math.max(40, textH + 18);
  } else if (node.shape === "parallelogram" || node.shape === "parallelogram-alt") {
    w = Math.max(92, maxW + 46);
    h = Math.max(40, textH + 18);
  } else if (node.shape === "subroutine") {
    w = Math.max(92, maxW + 44);
    h = Math.max(40, textH + 18);
  }

  node.lines = lines;
  node.w = Math.ceil(w);
  node.h = Math.ceil(h);
}

function layoutAndRenderFlowchart(graph, rawSource) {
  const isHorizontal = graph.direction === "LR" || graph.direction === "RL";
  const isReverse = graph.direction === "BT" || graph.direction === "RL";
  const nodeById = new Map();
  for (const n of graph.nodes) {
    measureFlowNode(n, isHorizontal);
    nodeById.set(n.id, n);
  }

  // Adjacency for cycle detection and ranking
  const adj = new Map();
  const inDeg = new Map();
  for (const n of graph.nodes) {
    adj.set(n.id, []);
    inDeg.set(n.id, 0);
  }
  const edgeObjs = graph.edges.filter((e) => nodeById.has(e.from) && nodeById.has(e.to));
  for (const e of edgeObjs) {
    if (e.from === e.to) {
      e.isSelf = true;
      continue;
    }
    adj.get(e.from).push(e);
  }

  // DFS back-edge marking
  const color = new Map();
  const dfs = (u) => {
    color.set(u, 1);
    for (const e of adj.get(u) || []) {
      const c = color.get(e.to) || 0;
      if (c === 1) {
        e.isBack = true;
      } else if (c === 0) {
        dfs(e.to);
      }
    }
    color.set(u, 2);
  };
  for (const n of graph.nodes) {
    if (!color.get(n.id)) dfs(n.id);
  }

  // Longest-path DAG rank assignment
  const dagOut = new Map();
  for (const n of graph.nodes) dagOut.set(n.id, []);
  for (const e of edgeObjs) {
    if (e.isSelf || e.isBack) continue;
    dagOut.get(e.from).push(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
  }

  const queue = [];
  const rank = new Map();
  for (const n of graph.nodes) {
    rank.set(n.id, 0);
    if ((inDeg.get(n.id) || 0) === 0) queue.push(n.id);
  }
  const topo = [];
  while (queue.length > 0) {
    const u = queue.shift();
    topo.push(u);
    const ru = rank.get(u) || 0;
    for (const v of dagOut.get(u) || []) {
      if ((rank.get(v) || 0) < ru + 1) rank.set(v, ru + 1);
      const d = (inDeg.get(v) || 0) - 1;
      inDeg.set(v, d);
      if (d === 0) queue.push(v);
    }
  }
  // Safety fallback for any unvisited nodes
  for (const n of graph.nodes) {
    if (!topo.includes(n.id)) topo.push(n.id);
  }

  let maxRank = 0;
  for (const r of rank.values()) maxRank = Math.max(maxRank, r);
  const layers = Array.from({ length: maxRank + 1 }, () => []);
  const orderIdx = new Map();
  for (const id of topo) {
    const r = rank.get(id) || 0;
    orderIdx.set(id, layers[r].length);
    layers[r].push(nodeById.get(id));
  }

  // 2-pass barycenter crossing reduction
  const parents = new Map();
  const children = new Map();
  for (const n of graph.nodes) {
    parents.set(n.id, []);
    children.set(n.id, []);
  }
  for (const e of edgeObjs) {
    if (e.isSelf || e.isBack) continue;
    parents.get(e.to).push(e.from);
    children.get(e.from).push(e.to);
  }
  const reorderLayer = (layerNodes, neighborFn) => {
    layerNodes.sort((a, b) => {
      const na = neighborFn(a.id);
      const nb = neighborFn(b.id);
      const avgA = na.length ? na.reduce((s, id) => s + (orderIdx.get(id) || 0), 0) / na.length : orderIdx.get(a.id) || 0;
      const avgB = nb.length ? nb.reduce((s, id) => s + (orderIdx.get(id) || 0), 0) / nb.length : orderIdx.get(b.id) || 0;
      if (Math.abs(avgA - avgB) > 1e-4) return avgA - avgB;
      return (orderIdx.get(a.id) || 0) - (orderIdx.get(b.id) || 0);
    });
    layerNodes.forEach((n, idx) => orderIdx.set(n.id, idx));
  };
  for (let pass = 0; pass < 2; pass += 1) {
    for (let r = 1; r <= maxRank; r += 1) reorderLayer(layers[r], (id) => parents.get(id) || []);
    for (let r = maxRank - 1; r >= 0; r -= 1) reorderLayer(layers[r], (id) => children.get(id) || []);
  }

  // Assign coordinates
  const RANK_GAP = isHorizontal ? 62 : 52;
  const NODE_GAP = isHorizontal ? 30 : 34;

  // Extra rank gap when edges between consecutive layers carry labels
  const labeledGap = new Array(maxRank).fill(0);
  for (const e of edgeObjs) {
    if (e.isSelf || e.isBack || !e.label) continue;
    const ra = rank.get(e.from) || 0;
    const rb = rank.get(e.to) || 0;
    if (rb === ra + 1) {
      const extra = isHorizontal ? Math.min(90, estimateTextWidth(e.label, FONT_SIZE) * 0.65 + 16) : 22;
      labeledGap[ra] = Math.max(labeledGap[ra], extra);
    }
  }

  const orderedLayers = isReverse ? [...layers].reverse() : layers;
  const layerSpan = orderedLayers.map((nodes) => {
    const gapTotal = Math.max(0, nodes.length - 1) * NODE_GAP;
    const nodeTotal = nodes.reduce((s, n) => s + (isHorizontal ? n.h : n.w), 0);
    return nodeTotal + gapTotal;
  });
  const maxSpan = Math.max(120, ...layerSpan);

  let cursor = 0;
  for (let li = 0; li < orderedLayers.length; li += 1) {
    const nodes = orderedLayers[li];
    const thickness = Math.max(24, ...nodes.map((n) => (isHorizontal ? n.w : n.h)));
    const span = layerSpan[li];
    let cross = (maxSpan - span) / 2;
    for (const n of nodes) {
      if (isHorizontal) {
        n.x = cursor + (thickness - n.w) / 2;
        n.y = cross;
        cross += n.h + NODE_GAP;
      } else {
        n.x = cross;
        n.y = cursor + (thickness - n.h) / 2;
        cross += n.w + NODE_GAP;
      }
      n.cx = n.x + n.w / 2;
      n.cy = n.y + n.h / 2;
    }
    const origRank = isReverse ? maxRank - 1 - li : li;
    const extraGap = origRank >= 0 && origRank < labeledGap.length ? labeledGap[origRank] : 0;
    cursor += thickness + RANK_GAP + extraGap;
  }

  // Compute subgraph bounding boxes (bottom-up for nesting)
  const sgBoxes = [];
  const sgById = new Map();
  for (const sg of graph.subgraphs) sgById.set(sg.id, sg);
  const sgDepth = (sg) => {
    let d = 0;
    let cur = sg;
    while (cur && cur.parentId && d < 8) {
      d += 1;
      cur = sgById.get(cur.parentId);
    }
    return d;
  };
  const sgSorted = [...graph.subgraphs].sort((a, b) => sgDepth(b) - sgDepth(a));
  const sgRectMap = new Map();
  for (const sg of sgSorted) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const nid of sg.nodeIds) {
      const n = nodeById.get(nid);
      if (!n) continue;
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.w);
      maxY = Math.max(maxY, n.y + n.h);
    }
    for (const childSg of graph.subgraphs) {
      if (childSg.parentId === sg.id && sgRectMap.has(childSg.id)) {
        const cr = sgRectMap.get(childSg.id);
        minX = Math.min(minX, cr.x);
        minY = Math.min(minY, cr.y);
        maxX = Math.max(maxX, cr.x + cr.w);
        maxY = Math.max(maxY, cr.y + cr.h);
      }
    }
    if (!Number.isFinite(minX)) continue;
    const padX = 18;
    const padTop = sg.title ? 34 : 18;
    const padBottom = 16;
    const titleW = sg.title ? estimateTextWidth(sg.title, FONT_SIZE) + 28 : 0;
    const rawW = maxX - minX + padX * 2;
    const w = Math.max(rawW, titleW);
    const shiftX = (w - rawW) / 2;
    const rect = {
      id: sg.id,
      title: sg.title,
      x: minX - padX - shiftX,
      y: minY - padTop,
      w,
      h: maxY - minY + padTop + padBottom,
      depth: sgDepth(sg),
    };
    sgRectMap.set(sg.id, rect);
    sgBoxes.push(rect);
  }
  sgBoxes.sort((a, b) => a.depth - b.depth);

  // Track global bounds including edge curves & labels
  let boundMinX = Infinity;
  let boundMinY = Infinity;
  let boundMaxX = -Infinity;
  let boundMaxY = -Infinity;
  const expandBounds = (x, y) => {
    if (x < boundMinX) boundMinX = x;
    if (y < boundMinY) boundMinY = y;
    if (x > boundMaxX) boundMaxX = x;
    if (y > boundMaxY) boundMaxY = y;
  };
  for (const n of graph.nodes) {
    expandBounds(n.x, n.y);
    expandBounds(n.x + n.w, n.y + n.h);
  }
  for (const r of sgBoxes) {
    expandBounds(r.x, r.y);
    expandBounds(r.x + r.w, r.y + r.h);
  }

  // Group outgoing edges to slightly offset parallel start ports on diamonds/boxes
  const outCount = new Map();
  const outIndex = new Map();
  for (const e of edgeObjs) {
    if (e.isSelf) continue;
    outCount.set(e.from, (outCount.get(e.from) || 0) + 1);
  }
  const seenOut = new Map();
  for (const e of edgeObjs) {
    if (e.isSelf) continue;
    const idx = seenOut.get(e.from) || 0;
    outIndex.set(e, idx);
    seenOut.set(e.from, idx + 1);
  }

  const hash = fnv1aHex(rawSource);
  const arrowMarkerId = `mmd-arr-${hash}`;
  const arrowStartId = `mmd-arrs-${hash}`;
  const dotMarkerId = `mmd-dot-${hash}`;
  const crossMarkerId = `mmd-x-${hash}`;

  const edgeSvgParts = [];
  const labelSvgParts = [];
  let backLane = 0;

  const anchorPoint = (node, side) => {
    if (side === "top") return { x: node.cx, y: node.y };
    if (side === "bottom") return { x: node.cx, y: node.y + node.h };
    if (side === "left") return { x: node.x, y: node.cy };
    return { x: node.x + node.w, y: node.cy };
  };

  for (const e of edgeObjs) {
    const src = nodeById.get(e.from);
    const dst = nodeById.get(e.to);
    const strokeDash = e.style === "dotted" ? ' stroke-dasharray="5,4"' : "";
    const strokeWidth = e.style === "thick" ? "2.4" : "1.5";
    const markerEnd =
      e.arrowEnd === "arrow"
        ? ` marker-end="url(#${arrowMarkerId})"`
        : e.arrowEnd === "circle"
        ? ` marker-end="url(#${dotMarkerId})"`
        : e.arrowEnd === "cross"
        ? ` marker-end="url(#${crossMarkerId})"`
        : "";
    const markerStart =
      e.arrowStart === "arrow"
        ? ` marker-start="url(#${arrowStartId})"`
        : e.arrowStart === "circle"
        ? ` marker-start="url(#${dotMarkerId})"`
        : e.arrowStart === "cross"
        ? ` marker-start="url(#${crossMarkerId})"`
        : "";

    let d = "";
    let lx = 0;
    let ly = 0;

    if (e.isSelf) {
      const sx = src.x + src.w;
      const sy = src.cy - 10;
      const ex = src.x + src.w;
      const ey = src.cy + 10;
      const ox = sx + 38;
      d = `M ${sx} ${sy} C ${ox} ${sy - 14}, ${ox} ${ey + 14}, ${ex} ${ey}`;
      lx = ox + 4;
      ly = src.cy;
      expandBounds(ox + 8, sy - 14);
      expandBounds(ox + 8, ey + 14);
    } else if (e.isBack) {
      backLane += 1;
      const offset = 28 + backLane * 18;
      if (isHorizontal) {
        const s = anchorPoint(src, "bottom");
        const t = anchorPoint(dst, "bottom");
        const yLane = Math.max(boundMaxY, s.y, t.y) + offset;
        d = `M ${s.x} ${s.y} C ${s.x} ${yLane}, ${t.x} ${yLane}, ${t.x} ${t.y}`;
        lx = (s.x + t.x) / 2;
        ly = yLane - 8;
        expandBounds(lx, yLane + 6);
      } else {
        const s = anchorPoint(src, "right");
        const t = anchorPoint(dst, "right");
        const xLane = Math.max(boundMaxX, s.x, t.x) + offset;
        d = `M ${s.x} ${s.y} C ${xLane} ${s.y}, ${xLane} ${t.y}, ${t.x} ${t.y}`;
        lx = xLane + 4;
        ly = (s.y + t.y) / 2;
        expandBounds(xLane + 8, ly);
      }
    } else {
      const totalOut = outCount.get(e.from) || 1;
      const idxOut = outIndex.get(e) || 0;
      const spreadRatio = totalOut > 1 ? idxOut / (totalOut - 1) - 0.5 : 0;

      if (isHorizontal) {
        const sSide = isReverse ? "left" : "right";
        const tSide = isReverse ? "right" : "left";
        const s = anchorPoint(src, sSide);
        const t = anchorPoint(dst, tSide);
        const dr = Math.abs((rank.get(dst.id) || 0) - (rank.get(src.id) || 0));
        if (dr > 1 && Math.abs(s.y - t.y) < 36) {
          const bypassY = Math.min(src.y, dst.y) - 26;
          d = `M ${s.x} ${s.y} C ${(s.x + t.x) / 2} ${bypassY}, ${(s.x + t.x) / 2} ${bypassY}, ${t.x} ${t.y}`;
          lx = (s.x + t.x) / 2;
          ly = bypassY;
          expandBounds(lx, bypassY - 8);
        } else {
          const sy = src.shape === "diamond" && totalOut > 1 ? s.y + spreadRatio * 14 : s.y;
          const midX = (s.x + t.x) / 2;
          d = `M ${s.x} ${sy} C ${midX} ${sy}, ${midX} ${t.y}, ${t.x} ${t.y}`;
          lx = midX;
          ly = (sy + t.y) / 2;
        }
      } else {
        const sSide = isReverse ? "top" : "bottom";
        const tSide = isReverse ? "bottom" : "top";
        const s = anchorPoint(src, sSide);
        const t = anchorPoint(dst, tSide);
        const dr = Math.abs((rank.get(dst.id) || 0) - (rank.get(src.id) || 0));
        if (dr > 1 && Math.abs(s.x - t.x) < 36) {
          const bypassX = Math.max(src.x + src.w, dst.x + dst.w) + 32;
          d = `M ${s.x} ${s.y} C ${bypassX} ${s.y + (t.y - s.y) * 0.25}, ${bypassX} ${s.y + (t.y - s.y) * 0.75}, ${t.x} ${t.y}`;
          lx = bypassX;
          ly = (s.y + t.y) / 2;
          expandBounds(bypassX + 8, ly);
        } else if (src.shape === "diamond" && totalOut > 1 && Math.abs(t.x - s.x) > 40) {
          // Leave from left/right corner of diamond for clean branching
          const dirX = t.x < s.x ? "left" : "right";
          const ds = anchorPoint(src, dirX);
          d = `M ${ds.x} ${ds.y} Q ${t.x} ${ds.y}, ${t.x} ${t.y}`;
          lx = ds.x * 0.35 + t.x * 0.65;
          ly = ds.y * 0.62 + t.y * 0.38;
        } else {
          const midY = (s.y + t.y) / 2;
          d = `M ${s.x} ${s.y} C ${s.x} ${midY}, ${t.x} ${midY}, ${t.x} ${t.y}`;
          lx = (s.x + t.x) / 2;
          ly = midY;
        }
      }
    }

    edgeSvgParts.push(
      `<path class="mmd-edge" d="${d}" fill="none" stroke="var(--border-strong)" stroke-width="${strokeWidth}"${strokeDash}${markerStart}${markerEnd} />`
    );

    if (e.label) {
      const labelW = Math.max(28, Math.ceil(estimateTextWidth(e.label, FONT_SIZE) + 16));
      const labelH = 22;
      expandBounds(lx - labelW / 2, ly - labelH / 2);
      expandBounds(lx + labelW / 2, ly + labelH / 2);
      labelSvgParts.push(
        `<g class="mmd-edge-label">` +
          `<rect x="${(lx - labelW / 2).toFixed(1)}" y="${(ly - labelH / 2).toFixed(1)}" width="${labelW}" height="${labelH}" rx="2" fill="var(--code-bg)" stroke="var(--border)" stroke-width="1" />` +
          `<text x="${lx.toFixed(1)}" y="${(ly + 4.5).toFixed(1)}" text-anchor="middle" fill="var(--fg)" font-family="${FONT_FAMILY_SANS}" font-size="${FONT_SIZE}">${escXml(e.label)}</text>` +
          `</g>`
      );
    }
  }

  const sgSvgParts = sgBoxes.map((r) => {
    const titleSvg = r.title
      ? `<text x="${(r.x + 12).toFixed(1)}" y="${(r.y + 21).toFixed(1)}" fill="var(--muted)" font-family="${FONT_FAMILY_SANS}" font-size="${FONT_SIZE}" font-weight="600">${escXml(r.title)}</text>`
      : "";
    return (
      `<g class="mmd-subgraph">` +
      `<rect x="${r.x.toFixed(1)}" y="${r.y.toFixed(1)}" width="${r.w.toFixed(1)}" height="${r.h.toFixed(1)}" rx="3" fill="var(--rail)" fill-opacity="0.55" stroke="var(--border-strong)" stroke-width="1" stroke-dasharray="4,3" />` +
      titleSvg +
      `</g>`
    );
  });

  const nodeSvgParts = graph.nodes.map((n) => {
    const st = n.style || {};
    const fill = st.fill || (n.shape === "diamond" ? "var(--gold-soft)" : "var(--card)");
    const stroke = st.stroke || (n.shape === "diamond" ? "var(--gold)" : "var(--border-strong)");
    const strokeW = st["stroke-width"] || (n.shape === "diamond" ? "1.6" : "1.2");
    const strokeDash = st["stroke-dasharray"] ? ` stroke-dasharray="${escXml(st["stroke-dasharray"])}"` : "";
    const textFill = st.color || "var(--fg)";

    const x = n.x;
    const y = n.y;
    const w = n.w;
    const h = n.h;
    const cx = n.cx;
    const cy = n.cy;

    let shapeSvg = "";
    if (n.shape === "state-start") {
      shapeSvg = `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10" fill="var(--gold)" stroke="var(--gold)" stroke-width="1.5" />`;
    } else if (n.shape === "state-end") {
      shapeSvg =
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="11" fill="none" stroke="var(--gold)" stroke-width="1.8" />` +
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="6" fill="var(--gold)" />`;
    } else if (n.shape === "diamond") {
      const pts = `${cx.toFixed(1)},${y.toFixed(1)} ${(x + w).toFixed(1)},${cy.toFixed(1)} ${cx.toFixed(1)},${(y + h).toFixed(1)} ${x.toFixed(1)},${cy.toFixed(1)}`;
      shapeSvg = `<polygon points="${pts}" fill="${escXml(fill)}" stroke="${escXml(stroke)}" stroke-width="${escXml(strokeW)}"${strokeDash} />`;
    } else if (n.shape === "circle" || n.shape === "doublecircle") {
      const r = w / 2;
      shapeSvg = `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${escXml(fill)}" stroke="${escXml(stroke)}" stroke-width="${escXml(strokeW)}"${strokeDash} />`;
      if (n.shape === "doublecircle") {
        shapeSvg += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(r - 4).toFixed(1)}" fill="none" stroke="${escXml(stroke)}" stroke-width="1.2" />`;
      }
    } else if (n.shape === "stadium") {
      shapeSvg = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${(h / 2).toFixed(1)}" fill="${escXml(fill)}" stroke="${escXml(stroke)}" stroke-width="${escXml(strokeW)}"${strokeDash} />`;
    } else if (n.shape === "rounded") {
      shapeSvg = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="6" fill="${escXml(fill)}" stroke="${escXml(stroke)}" stroke-width="${escXml(strokeW)}"${strokeDash} />`;
    } else if (n.shape === "subroutine") {
      shapeSvg =
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${escXml(fill)}" stroke="${escXml(stroke)}" stroke-width="${escXml(strokeW)}"${strokeDash} />` +
        `<line x1="${(x + 8).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x + 8).toFixed(1)}" y2="${(y + h).toFixed(1)}" stroke="${escXml(stroke)}" stroke-width="1.2" />` +
        `<line x1="${(x + w - 8).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x + w - 8).toFixed(1)}" y2="${(y + h).toFixed(1)}" stroke="${escXml(stroke)}" stroke-width="1.2" />`;
    } else if (n.shape === "cylinder") {
      const rx = w / 2;
      const ry = 7;
      const bodyTop = y + ry;
      const bodyBot = y + h - ry;
      shapeSvg =
        `<path d="M ${x.toFixed(1)} ${bodyTop.toFixed(1)} L ${x.toFixed(1)} ${bodyBot.toFixed(1)} A ${rx.toFixed(1)} ${ry} 0 0 0 ${(x + w).toFixed(1)} ${bodyBot.toFixed(1)} L ${(x + w).toFixed(1)} ${bodyTop.toFixed(1)} Z" fill="${escXml(fill)}" stroke="${escXml(stroke)}" stroke-width="${escXml(strokeW)}" />` +
        `<ellipse cx="${cx.toFixed(1)}" cy="${bodyTop.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry}" fill="${escXml(fill)}" stroke="${escXml(stroke)}" stroke-width="${escXml(strokeW)}" />`;
    } else if (n.shape === "hexagon") {
      const ins = 14;
      const pts = [
        `${(x + ins).toFixed(1)},${y.toFixed(1)}`,
        `${(x + w - ins).toFixed(1)},${y.toFixed(1)}`,
        `${(x + w).toFixed(1)},${cy.toFixed(1)}`,
        `${(x + w - ins).toFixed(1)},${(y + h).toFixed(1)}`,
        `${(x + ins).toFixed(1)},${(y + h).toFixed(1)}`,
        `${x.toFixed(1)},${cy.toFixed(1)}`,
      ].join(" ");
      shapeSvg = `<polygon points="${pts}" fill="${escXml(fill)}" stroke="${escXml(stroke)}" stroke-width="${escXml(strokeW)}"${strokeDash} />`;
    } else if (n.shape === "parallelogram" || n.shape === "parallelogram-alt") {
      const skew = 12;
      const pts =
        n.shape === "parallelogram"
          ? `${(x + skew).toFixed(1)},${y.toFixed(1)} ${(x + w).toFixed(1)},${y.toFixed(1)} ${(x + w - skew).toFixed(1)},${(y + h).toFixed(1)} ${x.toFixed(1)},${(y + h).toFixed(1)}`
          : `${x.toFixed(1)},${y.toFixed(1)} ${(x + w - skew).toFixed(1)},${y.toFixed(1)} ${(x + w).toFixed(1)},${(y + h).toFixed(1)} ${(x + skew).toFixed(1)},${(y + h).toFixed(1)}`;
      shapeSvg = `<polygon points="${pts}" fill="${escXml(fill)}" stroke="${escXml(stroke)}" stroke-width="${escXml(strokeW)}"${strokeDash} />`;
    } else if (n.shape === "asymmetric") {
      const notch = 12;
      const pts = `${x.toFixed(1)},${y.toFixed(1)} ${(x + w).toFixed(1)},${y.toFixed(1)} ${(x + w).toFixed(1)},${(y + h).toFixed(1)} ${x.toFixed(1)},${(y + h).toFixed(1)} ${(x + notch).toFixed(1)},${cy.toFixed(1)}`;
      shapeSvg = `<polygon points="${pts}" fill="${escXml(fill)}" stroke="${escXml(stroke)}" stroke-width="${escXml(strokeW)}"${strokeDash} />`;
    } else {
      shapeSvg = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${escXml(fill)}" stroke="${escXml(stroke)}" stroke-width="${escXml(strokeW)}"${strokeDash} />`;
    }

    let textSvg = "";
    if (n.lines && n.lines.length > 0) {
      const totalH = n.lines.length * LINE_HEIGHT;
      const firstBaseY = cy - totalH / 2 + LINE_HEIGHT * 0.72 + (n.shape === "cylinder" ? 3 : 0);
      const tspans = n.lines
        .map(
          (ln, idx) =>
            `<tspan x="${cx.toFixed(1)}" dy="${idx === 0 ? "0" : LINE_HEIGHT}">${escXml(ln)}</tspan>`
        )
        .join("");
      textSvg = `<text x="${cx.toFixed(1)}" y="${firstBaseY.toFixed(1)}" text-anchor="middle" fill="${escXml(textFill)}" font-family="${FONT_FAMILY_SANS}" font-size="${FONT_SIZE}">${tspans}</text>`;
    }

    return `<g class="mmd-node" data-node-id="${escXml(n.id)}">${shapeSvg}${textSvg}</g>`;
  });

  const pad = 20;
  const vbX = Math.floor(boundMinX - pad);
  const vbY = Math.floor(boundMinY - pad);
  const vbW = Math.max(120, Math.ceil(boundMaxX - boundMinX + pad * 2));
  const vbH = Math.max(80, Math.ceil(boundMaxY - boundMinY + pad * 2));

  const defs =
    `<defs>` +
    `<marker id="${arrowMarkerId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--border-strong)" /></marker>` +
    `<marker id="${arrowStartId}" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 10 1 L 0 5 L 10 9 z" fill="var(--border-strong)" /></marker>` +
    `<marker id="${dotMarkerId}" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="6" markerHeight="6"><circle cx="4" cy="4" r="3" fill="var(--border-strong)" /></marker>` +
    `<marker id="${crossMarkerId}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7"><path d="M 2 2 L 8 8 M 8 2 L 2 8" stroke="var(--border-strong)" stroke-width="1.6" fill="none" /></marker>` +
    `</defs>`;

  return {
    type: "flowchart",
    width: vbW,
    height: vbH,
    svg: `<svg class="mmd-svg" xmlns="http://www.w3.org/2000/svg" viewBox="${vbX} ${vbY} ${vbW} ${vbH}" width="${vbW}" height="${vbH}" role="img" aria-label="mermaid flowchart">${defs}${sgSvgParts.join("")}${edgeSvgParts.join("")}${nodeSvgParts.join("")}${labelSvgParts.join("")}</svg>`,
  };
}

function parseAndRenderSequence(lines, rawSource) {
  if (lines.length === 0 || !/^sequenceDiagram(?:\s*;)?$/i.test(lines[0].trim())) return null;
  const stmts = splitMermaidStatements(lines.slice(1));
  const participants = [];
  const pMap = new Map();
  const events = [];
  let autonumber = false;
  let msgNum = 0;
  const frameStack = [];

  const ensureParticipant = (id, label = null, kind = "participant") => {
    const cleanId = id.trim();
    if (!cleanId) return null;
    let p = pMap.get(cleanId);
    if (!p) {
      p = {
        id: cleanId,
        label: label ? normalizeLabelRaw(label).replace(/\n/g, " ") : cleanId,
        kind,
      };
      pMap.set(cleanId, p);
      participants.push(p);
    } else if (label) {
      p.label = normalizeLabelRaw(label).replace(/\n/g, " ");
      if (kind === "actor") p.kind = "actor";
    }
    return p;
  };

  for (const stmt of stmts) {
    if (/^autonumber$/i.test(stmt)) {
      autonumber = true;
      continue;
    }
    const pM = stmt.match(/^(participant|actor)\s+([A-Za-z0-9_.\u4e00-\u9fa5-]+)(?:\s+as\s+(.+))?$/i);
    if (pM) {
      ensureParticipant(pM[2], pM[3] || pM[2], pM[1].toLowerCase());
      continue;
    }
    const frameStart = stmt.match(/^(loop|alt|opt|par|critical|rect)\s*(.*)$/i);
    if (frameStart) {
      const f = {
        kind: frameStart[1].toLowerCase(),
        label: frameStart[2].trim(),
        startIdx: events.length,
        dividers: [],
      };
      frameStack.push(f);
      events.push({ type: "frame-start", frame: f });
      continue;
    }
    const frameMid = stmt.match(/^(else|and)\s*(.*)$/i);
    if (frameMid && frameStack.length > 0) {
      events.push({ type: "frame-mid", label: `${frameMid[1].toLowerCase()}${frameMid[2].trim() ? " " + frameMid[2].trim() : ""}`, frame: frameStack[frameStack.length - 1] });
      continue;
    }
    if (/^end$/i.test(stmt) && frameStack.length > 0) {
      const f = frameStack.pop();
      events.push({ type: "frame-end", frame: f });
      continue;
    }
    const noteM = stmt.match(/^Note\s+(left of|right of|over)\s+([^:]+):\s*(.+)$/i);
    if (noteM) {
      const targets = noteM[2].split(",").map((s) => s.trim()).filter(Boolean);
      for (const t of targets) ensureParticipant(t);
      events.push({
        type: "note",
        pos: noteM[1].toLowerCase(),
        targets,
        lines: parseLabelLines(noteM[3], 220, FONT_SIZE),
      });
      continue;
    }
    const msgM = stmt.match(/^([A-Za-z0-9_.\u4e00-\u9fa5-]+?)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*([+-])?\s*([A-Za-z0-9_.\u4e00-\u9fa5-]+)\s*:\s*(.*)$/);
    if (msgM) {
      ensureParticipant(msgM[1]);
      ensureParticipant(msgM[4]);
      msgNum += 1;
      const op = msgM[2];
      events.push({
        type: "message",
        from: msgM[1],
        to: msgM[4],
        dashed: op.startsWith("--"),
        head: op.endsWith("x") ? "cross" : op.endsWith(")") ? "open" : "arrow",
        label: normalizeLabelRaw(msgM[5]).replace(/\n/g, " "),
        num: autonumber ? msgNum : 0,
      });
    }
  }

  if (participants.length === 0 || events.length === 0) return null;

  const pWidths = participants.map((p) => Math.max(92, Math.ceil(estimateTextWidth(p.label, FONT_SIZE) + 28)));
  const MIN_GAP = 42;
  const centers = [];
  let xCursor = 24;
  for (let i = 0; i < participants.length; i += 1) {
    const half = pWidths[i] / 2;
    if (i === 0) {
      centers.push(xCursor + half);
      xCursor += pWidths[i];
    } else {
      const gap = Math.max(MIN_GAP, 130 - (pWidths[i - 1] + pWidths[i]) / 2);
      xCursor += gap + half;
      centers.push(xCursor);
      xCursor += half;
    }
  }
  const pIndex = new Map(participants.map((p, i) => [p.id, i]));
  const boxH = 40;
  const topY = 20;
  let y = topY + boxH + 28;
  const drawEvents = [];
  const openFrames = new Map();

  for (const ev of events) {
    if (ev.type === "frame-start") {
      openFrames.set(ev.frame, { top: y - 4, dividers: [] });
      y += 32;
    } else if (ev.type === "frame-mid") {
      const rec = openFrames.get(ev.frame);
      if (rec) rec.dividers.push({ y, label: ev.label });
      y += 32;
    } else if (ev.type === "frame-end") {
      const rec = openFrames.get(ev.frame);
      if (rec) {
        drawEvents.push({ type: "frame", frame: ev.frame, top: rec.top, bottom: y + 4, dividers: rec.dividers });
        openFrames.delete(ev.frame);
      }
      y += 14;
    } else if (ev.type === "note") {
      const nh = Math.max(30, ev.lines.length * LINE_HEIGHT + 12);
      drawEvents.push({ ...ev, y, h: nh });
      y += nh + 16;
    } else if (ev.type === "message") {
      const isSelf = ev.from === ev.to;
      drawEvents.push({ ...ev, y: y + (ev.label ? 12 : 0), isSelf });
      y += isSelf ? 54 : 44;
    }
  }

  const bottomBoxY = y + 12;
  const showBottom = events.filter((e) => e.type === "message").length >= 4;
  const vbW = Math.max(260, Math.ceil(xCursor + 60));
  const vbH = Math.ceil(showBottom ? bottomBoxY + boxH + 20 : bottomBoxY + 12);

  const hash = fnv1aHex(rawSource);
  const arrId = `mmd-sqa-${hash}`;
  const crossId = `mmd-sqx-${hash}`;
  const defs =
    `<defs>` +
    `<marker id="${arrId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--border-strong)" /></marker>` +
    `<marker id="${crossId}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7"><path d="M 2 2 L 8 8 M 8 2 L 2 8" stroke="var(--border-strong)" stroke-width="1.6" fill="none" /></marker>` +
    `</defs>`;

  const parts = [];
  // Frames behind lifelines
  for (const ev of drawEvents) {
    if (ev.type !== "frame") continue;
    const fx = 12;
    const fw = vbW - 24;
    const fh = ev.bottom - ev.top;
    const tag = `${ev.frame.kind}${ev.frame.label ? " · " + ev.frame.label : ""}`;
    const tw = Math.max(54, Math.ceil(estimateTextWidth(tag, FONT_SIZE) + 18));
    parts.push(
      `<rect x="${fx}" y="${ev.top}" width="${fw}" height="${fh}" rx="2" fill="var(--rail)" fill-opacity="0.4" stroke="var(--border-strong)" stroke-width="1" stroke-dasharray="4,3" />` +
      `<rect x="${fx}" y="${ev.top}" width="${tw}" height="20" rx="2" fill="var(--elevated)" stroke="var(--border-strong)" stroke-width="1" />` +
      `<text x="${fx + 9}" y="${ev.top + 14.5}" fill="var(--fg)" font-family="${FONT_FAMILY_SANS}" font-size="${FONT_SIZE}" font-weight="600">${escXml(tag)}</text>`
    );
    for (const div of ev.dividers) {
      parts.push(
        `<line x1="${fx}" y1="${div.y}" x2="${fx + fw}" y2="${div.y}" stroke="var(--border-strong)" stroke-width="1" stroke-dasharray="3,3" />` +
        `<text x="${fx + 10}" y="${div.y + 16}" fill="var(--muted)" font-family="${FONT_FAMILY_MONO}" font-size="${FONT_SIZE}">[${escXml(div.label)}]</text>`
      );
    }
  }

  // Lifelines
  const lineEnd = showBottom ? bottomBoxY : y;
  participants.forEach((p, i) => {
    const cx = centers[i];
    parts.push(`<line x1="${cx.toFixed(1)}" y1="${topY + boxH}" x2="${cx.toFixed(1)}" y2="${lineEnd}" stroke="var(--border)" stroke-width="1.2" stroke-dasharray="4,4" />`);
  });

  // Messages and notes
  for (const ev of drawEvents) {
    if (ev.type === "note") {
      const idxs = ev.targets.map((t) => pIndex.get(t)).filter((v) => v !== undefined);
      if (idxs.length === 0) continue;
      const maxW = Math.max(...ev.lines.map((ln) => estimateTextWidth(ln, FONT_SIZE)), 40);
      const nw = Math.ceil(maxW + 22);
      const midX = (centers[Math.min(...idxs)] + centers[Math.max(...idxs)]) / 2;
      let nx = midX - nw / 2;
      if (ev.pos === "left of") nx = centers[idxs[0]] - nw - 14;
      else if (ev.pos === "right of") nx = centers[idxs[0]] + 14;
      nx = Math.max(8, Math.min(vbW - nw - 8, nx));
      const tspans = ev.lines
        .map((ln, idx) => `<tspan x="${(nx + nw / 2).toFixed(1)}" dy="${idx === 0 ? "0" : LINE_HEIGHT}">${escXml(ln)}</tspan>`)
        .join("");
      parts.push(
        `<rect x="${nx.toFixed(1)}" y="${ev.y}" width="${nw}" height="${ev.h}" rx="2" fill="var(--gold-soft)" stroke="var(--gold)" stroke-width="1" />` +
        `<text x="${(nx + nw / 2).toFixed(1)}" y="${(ev.y + 19).toFixed(1)}" text-anchor="middle" fill="var(--fg)" font-family="${FONT_FAMILY_SANS}" font-size="${FONT_SIZE}">${tspans}</text>`
      );
    } else if (ev.type === "message") {
      const sx = centers[pIndex.get(ev.from)];
      const tx = centers[pIndex.get(ev.to)];
      const dash = ev.dashed ? ' stroke-dasharray="5,4"' : "";
      const marker = ev.head === "cross" ? ` marker-end="url(#${crossId})"` : ` marker-end="url(#${arrId})"`;
      const fullLabel = ev.num ? `${ev.num}. ${ev.label}` : ev.label;
      if (ev.isSelf) {
        parts.push(
          `<path d="M ${sx} ${ev.y} L ${sx + 38} ${ev.y} L ${sx + 38} ${ev.y + 24} L ${sx} ${ev.y + 24}" fill="none" stroke="var(--border-strong)" stroke-width="1.5"${dash}${marker} />`
        );
        if (fullLabel) {
          parts.push(`<text x="${sx + 44}" y="${ev.y + 16}" fill="var(--fg)" font-family="${FONT_FAMILY_SANS}" font-size="${FONT_SIZE}">${escXml(fullLabel)}</text>`);
        }
      } else {
        parts.push(`<line x1="${sx.toFixed(1)}" y1="${ev.y}" x2="${tx.toFixed(1)}" y2="${ev.y}" stroke="var(--border-strong)" stroke-width="1.5"${dash}${marker} />`);
        if (fullLabel) {
          const lx = (sx + tx) / 2;
          const lw = Math.ceil(estimateTextWidth(fullLabel, FONT_SIZE) + 12);
          parts.push(
            `<rect x="${(lx - lw / 2).toFixed(1)}" y="${ev.y - 21}" width="${lw}" height="18" rx="2" fill="var(--code-bg)" />` +
            `<text x="${lx.toFixed(1)}" y="${ev.y - 7}" text-anchor="middle" fill="var(--fg)" font-family="${FONT_FAMILY_SANS}" font-size="${FONT_SIZE}">${escXml(fullLabel)}</text>`
          );
        }
      }
    }
  }

  // Participant boxes
  const drawBoxes = (by) => {
    participants.forEach((p, i) => {
      const w = pWidths[i];
      const bx = centers[i] - w / 2;
      parts.push(
        `<rect x="${bx.toFixed(1)}" y="${by}" width="${w}" height="${boxH}" rx="2" fill="var(--card)" stroke="${p.kind === "actor" ? "var(--gold)" : "var(--border-strong)"}" stroke-width="1.3" />` +
        `<text x="${centers[i].toFixed(1)}" y="${by + 24.5}" text-anchor="middle" fill="var(--fg)" font-family="${FONT_FAMILY_SANS}" font-size="${FONT_SIZE}" font-weight="600">${escXml(p.label)}</text>`
      );
    });
  };
  drawBoxes(topY);
  if (showBottom) drawBoxes(bottomBoxY);

  return {
    type: "sequence",
    width: vbW,
    height: vbH,
    svg: `<svg class="mmd-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vbW} ${vbH}" width="${vbW}" height="${vbH}" role="img" aria-label="mermaid sequence diagram">${defs}${parts.join("")}</svg>`,
  };
}

function parseAndRenderPie(lines) {
  if (lines.length === 0) return null;
  const headM = lines[0].trim().match(/^pie(?:\s+(showData))?(?:\s+title\s+(.+))?$/i);
  if (!headM) return null;
  const showData = Boolean(headM[1]);
  let title = headM[2] ? normalizeLabelRaw(headM[2]) : "";
  const items = [];
  for (const rawLine of lines.slice(1)) {
    const t = rawLine.trim();
    if (!t || t.startsWith("%%")) continue;
    const tM = t.match(/^title\s+(.+)$/i);
    if (tM) {
      title = normalizeLabelRaw(tM[1]);
      continue;
    }
    const itemM = t.match(/^"([^"]+)"\s*:\s*([0-9]+(?:\.[0-9]+)?)$/);
    if (itemM) {
      const val = Number(itemM[2]);
      if (Number.isFinite(val) && val > 0) {
        items.push({ label: normalizeLabelRaw(itemM[1]), value: val });
      }
    }
  }
  if (items.length === 0) return null;
  const total = items.reduce((s, it) => s + it.value, 0);
  if (!(total > 0)) return null;

  const r = 82;
  const titleOffset = title ? 36 : 16;
  const cx = 112;
  const cy = titleOffset + r + 8;
  const maxLegendW = Math.max(
    140,
    ...items.map((it) => {
      const pct = ((it.value / total) * 100).toFixed(1);
      const suffix = showData ? ` (${it.value}, ${pct}%)` : ` (${pct}%)`;
      return Math.ceil(estimateTextWidth(it.label + suffix, FONT_SIZE) + 28);
    })
  );
  const legendX = cx + r + 36;
  const legendH = items.length * 26;
  const vbW = Math.ceil(legendX + maxLegendW + 18);
  const vbH = Math.ceil(Math.max(cy + r + 22, titleOffset + legendH + 34));

  const parts = [];
  if (title) {
    parts.push(`<text x="${(vbW / 2).toFixed(1)}" y="24" text-anchor="middle" fill="var(--fg)" font-family="${FONT_FAMILY_SANS}" font-size="14" font-weight="600">${escXml(title)}</text>`);
  }

  let angle = -Math.PI / 2;
  items.forEach((it, idx) => {
    const color = PIE_PALETTE[idx % PIE_PALETTE.length];
    const frac = it.value / total;
    const sweep = frac * Math.PI * 2;
    if (items.length === 1) {
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" stroke="var(--card)" stroke-width="1.5" />`);
    } else {
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(angle + sweep);
      const y2 = cy + r * Math.sin(angle + sweep);
      const large = sweep > Math.PI ? 1 : 0;
      parts.push(`<path d="M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${color}" stroke="var(--card)" stroke-width="1.5" />`);
    }
    angle += sweep;

    const ly = titleOffset + 16 + idx * 26;
    const pct = (frac * 100).toFixed(1);
    const labelText = showData ? `${it.label} (${it.value}, ${pct}%)` : `${it.label} (${pct}%)`;
    parts.push(
      `<rect x="${legendX}" y="${ly}" width="12" height="12" rx="2" fill="${color}" />` +
      `<text x="${legendX + 20}" y="${ly + 10.5}" fill="var(--fg)" font-family="${FONT_FAMILY_SANS}" font-size="${FONT_SIZE}">${escXml(labelText)}</text>`
    );
  });

  return {
    type: "pie",
    width: vbW,
    height: vbH,
    svg: `<svg class="mmd-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vbW} ${vbH}" width="${vbW}" height="${vbH}" role="img" aria-label="mermaid pie chart">${parts.join("")}</svg>`,
  };
}

export function renderMermaidDiagram(source) {
  const raw = String(source ?? "").replace(/\r\n?/g, "\n").trim();
  if (!raw || raw.length > 64 * 1024) return null;
  const lines = raw.split("\n").filter((ln) => {
    const t = ln.trim();
    return t.length > 0 && !t.startsWith("%%");
  });
  if (lines.length === 0) return null;

  const first = lines[0].trim();
  try {
    if (/^(?:flowchart|graph)(?:\s+(?:TD|TB|BT|LR|RL))?(?:\s*;)?$/i.test(first)) {
      const parsed = parseFlowchart(lines);
      if (!parsed) return null;
      return layoutAndRenderFlowchart(parsed, raw);
    }
    if (/^stateDiagram(?:-v2)?(?:\s*;)?$/i.test(first)) {
      const parsed = parseStateDiagram(lines);
      if (!parsed) return null;
      return layoutAndRenderFlowchart(parsed, raw);
    }
    if (/^sequenceDiagram(?:\s*;)?$/i.test(first)) {
      return parseAndRenderSequence(lines, raw);
    }
    if (/^pie(?:\s+showData)?(?:\s+title\s+.+)?$/i.test(first)) {
      return parseAndRenderPie(lines);
    }
  } catch {
    return null;
  }
  return null;
}

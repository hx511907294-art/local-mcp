// Zero-dependency LaTeX-to-MathML renderer and currency-safe math extractor for LocalMCP.
// Protects math blocks and spans before CommonMark parsing so underscores and asterisks are preserved.

function escXml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const SYMBOLS = {
  alpha: "\u03B1", beta: "\u03B2", gamma: "\u03B3", delta: "\u03B4",
  epsilon: "\u03F5", varepsilon: "\u03B5", zeta: "\u03B6", eta: "\u03B7",
  theta: "\u03B8", vartheta: "\u03D1", iota: "\u03B9", kappa: "\u03BA",
  lambda: "\u03BB", mu: "\u03BC", nu: "\u03BD", xi: "\u03BE",
  pi: "\u03C0", varpi: "\u03D6", rho: "\u03C1", sigma: "\u03C3",
  tau: "\u03C4", upsilon: "\u03C5", phi: "\u03D5", varphi: "\u03C6",
  chi: "\u03C7", psi: "\u03C8", omega: "\u03C9",
  Gamma: "\u0393", Delta: "\u0394", Theta: "\u0398", Lambda: "\u039B",
  Xi: "\u039E", Pi: "\u03A0", Sigma: "\u03A3", Upsilon: "\u03A5",
  Phi: "\u03A6", Psi: "\u03A8", Omega: "\u03A9",
  times: "\u00D7", cdot: "\u00B7", div: "\u00F7", pm: "\u00B1", mp: "\u2213",
  le: "\u2264", leq: "\u2264", ge: "\u2265", geq: "\u2265",
  ne: "\u2260", neq: "\u2260", approx: "\u2248", equiv: "\u2261",
  sim: "\u223C", simeq: "\u2243", propto: "\u221D", infty: "\u221E",
  partial: "\u2202", nabla: "\u2207", forall: "\u2200", exists: "\u2203",
  in: "\u2208", notin: "\u2209", ni: "\u220B",
  subset: "\u2282", subseteq: "\u2286", supset: "\u2283", supseteq: "\u2287",
  cup: "\u222A", cap: "\u2229", emptyset: "\u2205", varnothing: "\u2205",
  sum: "\u2211", prod: "\u220F", int: "\u222B", iint: "\u222C", oint: "\u222E",
  to: "\u2192", rightarrow: "\u2192", leftarrow: "\u2190", leftrightarrow: "\u2194",
  Rightarrow: "\u21D2", Leftarrow: "\u21D0", Leftrightarrow: "\u21D4",
  implies: "\u21D2", iff: "\u21D4", mapsto: "\u21A6",
  uparrow: "\u2191", downarrow: "\u2193",
  land: "\u2227", wedge: "\u2227", lor: "\u2228", vee: "\u2228", neg: "\u00AC", lnot: "\u00AC",
  ldots: "\u2026", cdots: "\u22EF", dots: "\u2026", vdots: "\u22EE", ddots: "\u22F1",
  circ: "\u2218", bullet: "\u2022", star: "\u22C6", oplus: "\u2295", otimes: "\u2297",
  perp: "\u22A5", parallel: "\u2225", angle: "\u2220", triangle: "\u25B3",
  deg: "\u00B0", degree: "\u00B0", prime: "\u2032",
  langle: "\u27E8", rangle: "\u27E9", lfloor: "\u230A", rfloor: "\u230B",
  lceil: "\u2308", rceil: "\u2309",
};

const OPERATORS = new Set([
  "=", "+", "-", "<", ">", ",", ";", ":", "!", "|", "/", "(", ")", "[", "]", "{", "}",
  "\u00D7", "\u00B7", "\u00F7", "\u00B1", "\u2213", "\u2264", "\u2265", "\u2260",
  "\u2248", "\u2261", "\u223C", "\u2243", "\u221D", "\u2208", "\u2209", "\u220B",
  "\u2282", "\u2286", "\u2283", "\u2287", "\u222A", "\u2229", "\u2192", "\u2190",
  "\u2194", "\u21D2", "\u21D0", "\u21D4", "\u21A6", "\u2227", "\u2228", "\u00AC",
  "\u2211", "\u220F", "\u222B", "\u222C", "\u222E", "\u2218", "\u2295", "\u2297",
]);

const BIG_OPS = new Set(["sum", "prod", "int", "iint", "oint", "lim", "max", "min", "sup", "inf"]);

const FUNC_NAMES = new Set([
  "log", "ln", "lg", "exp", "sin", "cos", "tan", "cot", "sec", "csc",
  "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh",
  "lim", "max", "min", "sup", "inf", "det", "dim", "ker", "mod", "gcd", "lcm", "arg", "deg", "Pr",
]);

const TEXT_CMDS = new Set(["text", "textrm", "mathrm", "operatorname"]);
const BOLD_CMDS = new Set(["mathbf", "boldsymbol", "bm"]);
const ACCENT_MAP = {
  bar: "\u00AF",
  overline: "\u00AF",
  hat: "^",
  widehat: "^",
  tilde: "~",
  widetilde: "~",
  vec: "\u2192",
  dot: "\u02D9",
  ddot: "\u00A8",
};

const MATRIX_DELIMS = {
  pmatrix: ["(", ")"],
  bmatrix: ["[", "]"],
  Bmatrix: ["{", "}"],
  vmatrix: ["|", "|"],
  Vmatrix: ["\u2016", "\u2016"],
  cases: ["{", ""],
  matrix: ["", ""],
  aligned: ["", ""],
  align: ["", ""],
};

function createParser(src) {
  let i = 0;

  const peek = () => src[i] || "";
  const skipWs = () => {
    while (i < src.length && /\s/.test(src[i])) i += 1;
  };

  function readGroup() {
    skipWs();
    if (i >= src.length) return "";
    if (src[i] === "{") {
      i += 1;
      let depth = 1;
      const start = i;
      while (i < src.length && depth > 0) {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === "{") depth += 1;
        else if (src[i] === "}") {
          depth -= 1;
          if (depth === 0) {
            const content = src.slice(start, i);
            i += 1;
            return content;
          }
        }
        i += 1;
      }
      return src.slice(start);
    }
    if (src[i] === "\\") {
      const start = i;
      i += 1;
      if (i < src.length && /[A-Za-z]/.test(src[i])) {
        while (i < src.length && /[A-Za-z]/.test(src[i])) i += 1;
      } else if (i < src.length) {
        i += 1;
      }
      return src.slice(start, i);
    }
    return src[i++];
  }

  function readOptionalBracket() {
    skipWs();
    if (src[i] !== "[") return "";
    i += 1;
    let depth = 1;
    const start = i;
    while (i < src.length && depth > 0) {
      if (src[i] === "\\") {
        i += 2;
        continue;
      }
      if (src[i] === "[") depth += 1;
      else if (src[i] === "]") {
        depth -= 1;
        if (depth === 0) {
          const content = src.slice(start, i);
          i += 1;
          return content;
        }
      }
      i += 1;
    }
    return src.slice(start);
  }

  function readDelimiter() {
    skipWs();
    if (i >= src.length) return "";
    if (src[i] === "\\") {
      const m = src.slice(i + 1).match(/^([A-Za-z]+|.)/);
      if (!m) return "";
      i += 1 + m[1].length;
      if (m[1] === "{") return "{";
      if (m[1] === "}") return "}";
      if (m[1] === "|") return "\u2016";
      return SYMBOLS[m[1]] || m[1];
    }
    const ch = src[i++];
    return ch === "." ? "" : ch;
  }

  function renderSubExpr(sub) {
    const out = parseSequence(sub);
    return out.length === 1 ? out[0] : `<mrow>${out.join("")}</mrow>`;
  }

  function parseMatrix(envName) {
    const endTag = `\\end{${envName}}`;
    const endIdx = src.indexOf(endTag, i);
    const body = endIdx >= 0 ? src.slice(i, endIdx) : src.slice(i);
    i = endIdx >= 0 ? endIdx + endTag.length : src.length;
    const rows = body.split(/\\\\/).map((r) => r.trim()).filter(Boolean);
    const trs = rows
      .map((row) => {
        const cols = row.split("&").map((c) => c.trim());
        const tds = cols.map((c) => `<mtd>${renderSubExpr(c)}</mtd>`).join("");
        return `<mtr>${tds}</mtr>`;
      })
      .join("");
    const [openD, closeD] = MATRIX_DELIMS[envName] || ["", ""];
    const table = `<mtable>${trs}</mtable>`;
    if (!openD && !closeD) return table;
    const o = openD ? `<mo stretchy="true">${escXml(openD)}</mo>` : "";
    const c = closeD ? `<mo stretchy="true">${escXml(closeD)}</mo>` : "";
    return `<mrow>${o}${table}${c}</mrow>`;
  }

  function parseAtom() {
    skipWs();
    if (i >= src.length) return null;
    const ch = src[i];

    if (ch === "{") {
      const grp = readGroup();
      return { html: renderSubExpr(grp), isBigOp: false };
    }
    if (ch === "}") {
      i += 1;
      return null;
    }
    if (ch === "'") {
      let primes = "";
      while (src[i] === "'") {
        primes += "\u2032";
        i += 1;
      }
      return { html: `<mo>${primes}</mo>`, isBigOp: false, isPrime: true };
    }
    if (ch === "\\") {
      i += 1;
      if (i >= src.length) return null;
      const next = src[i];
      if (!/[A-Za-z]/.test(next)) {
        i += 1;
        if (next === "," || next === ";" || next === ":" || next === "!") {
          const width = next === "," ? "0.17em" : next === ";" ? "0.28em" : next === "!" ? "-0.17em" : "0.22em";
          return { html: `<mspace width="${width}" />`, isBigOp: false };
        }
        if (next === "\\") {
          return { html: `<mspace linebreak="newline" />`, isBigOp: false };
        }
        if (next === "{" || next === "}" || next === "%" || next === "$" || next === "_" || next === "&" || next === "#") {
          return { html: `<mo>${escXml(next)}</mo>`, isBigOp: false };
        }
        return { html: `<mo>${escXml(next)}</mo>`, isBigOp: false };
      }
      let cmd = "";
      while (i < src.length && /[A-Za-z]/.test(src[i])) cmd += src[i++];
      if (cmd === "quad" || cmd === "qquad") {
        return { html: `<mspace width="${cmd === "quad" ? "1em" : "2em"}" />`, isBigOp: false };
      }
      if (cmd === "left" || cmd === "right") {
        const d = readDelimiter();
        return d ? { html: `<mo stretchy="true">${escXml(d)}</mo>`, isBigOp: false } : { html: "", isBigOp: false };
      }
      if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac") {
        const num = readGroup();
        const den = readGroup();
        return { html: `<mfrac>${renderSubExpr(num)}${renderSubExpr(den)}</mfrac>`, isBigOp: false };
      }
      if (cmd === "sqrt") {
        const idx = readOptionalBracket();
        const body = readGroup();
        return {
          html: idx ? `<mroot>${renderSubExpr(body)}${renderSubExpr(idx)}</mroot>` : `<msqrt>${renderSubExpr(body)}</msqrt>`,
          isBigOp: false,
        };
      }
      if (cmd === "begin") {
        const env = readGroup().trim();
        if (Object.prototype.hasOwnProperty.call(MATRIX_DELIMS, env)) {
          return { html: parseMatrix(env), isBigOp: false };
        }
        return { html: `<mtext>${escXml(env)}</mtext>`, isBigOp: false };
      }
      if (TEXT_CMDS.has(cmd)) {
        const txt = readGroup();
        return { html: `<mtext>${escXml(txt)}</mtext>`, isBigOp: false };
      }
      if (BOLD_CMDS.has(cmd)) {
        const grp = readGroup();
        return { html: `<mstyle mathvariant="bold">${renderSubExpr(grp)}</mstyle>`, isBigOp: false };
      }
      if (cmd === "mathbb" || cmd === "mathcal" || cmd === "mathit" || cmd === "mathsf") {
        const grp = readGroup();
        const variant = cmd === "mathbb" ? "double-struck" : cmd === "mathcal" ? "script" : cmd === "mathsf" ? "sans-serif" : "italic";
        return { html: `<mstyle mathvariant="${variant}">${renderSubExpr(grp)}</mstyle>`, isBigOp: false };
      }
      if (Object.prototype.hasOwnProperty.call(ACCENT_MAP, cmd)) {
        const grp = readGroup();
        return { html: `<mover accent="true">${renderSubExpr(grp)}<mo>${escXml(ACCENT_MAP[cmd])}</mo></mover>`, isBigOp: false };
      }
      if (cmd === "underline") {
        const grp = readGroup();
        return { html: `<munder accentunder="true">${renderSubExpr(grp)}<mo>_</mo></munder>`, isBigOp: false };
      }
      if (FUNC_NAMES.has(cmd)) {
        return { html: `<mi mathvariant="normal">${escXml(cmd)}</mi>`, isBigOp: BIG_OPS.has(cmd) };
      }
      if (Object.prototype.hasOwnProperty.call(SYMBOLS, cmd)) {
        const sym = SYMBOLS[cmd];
        const tag = OPERATORS.has(sym) ? "mo" : "mi";
        return { html: `<${tag}>${escXml(sym)}</${tag}>`, isBigOp: BIG_OPS.has(cmd) };
      }
      return { html: `<mi>${escXml(cmd)}</mi>`, isBigOp: false };
    }
    if (/[0-9]/.test(ch)) {
      let num = "";
      while (i < src.length && /[0-9.]/.test(src[i])) num += src[i++];
      return { html: `<mn>${escXml(num)}</mn>`, isBigOp: false };
    }
    if (/[A-Za-z]/.test(ch)) {
      i += 1;
      return { html: `<mi>${escXml(ch)}</mi>`, isBigOp: false };
    }
    if (OPERATORS.has(ch)) {
      i += 1;
      return { html: `<mo>${escXml(ch === "-" ? "\u2212" : ch)}</mo>`, isBigOp: false };
    }
    i += 1;
    return { html: `<mtext>${escXml(ch)}</mtext>`, isBigOp: false };
  }

  function parseAll() {
    const nodes = [];
    while (i < src.length) {
      skipWs();
      if (i >= src.length || peek() === "}") break;
      const base = parseAtom();
      if (!base) continue;

      let sub = null;
      let sup = null;
      while (i < src.length) {
        skipWs();
        if (src[i] === "_" && sub === null) {
          i += 1;
          sub = renderSubExpr(readGroup());
        } else if (src[i] === "^" && sup === null) {
          i += 1;
          sup = renderSubExpr(readGroup());
        } else if (src[i] === "'" && sup === null) {
          let primes = "";
          while (src[i] === "'") {
            primes += "\u2032";
            i += 1;
          }
          sup = `<mo>${primes}</mo>`;
        } else {
          break;
        }
      }

      if (sub !== null && sup !== null) {
        nodes.push(base.isBigOp ? `<munderover>${base.html}${sub}${sup}</munderover>` : `<msubsup>${base.html}${sub}${sup}</msubsup>`);
      } else if (sub !== null) {
        nodes.push(base.isBigOp ? `<munder>${base.html}${sub}</munder>` : `<msub>${base.html}${sub}</msub>`);
      } else if (sup !== null) {
        nodes.push(base.isBigOp ? `<mover>${base.html}${sup}</mover>` : `<msup>${base.html}${sup}</msup>`);
      } else if (base.html) {
        nodes.push(base.html);
      }
    }
    return nodes;
  }

  return { parseAll };
}

function parseSequence(tex) {
  return createParser(String(tex ?? "")).parseAll();
}

export function renderLatexToMathMl(latex, { display = false } = {}) {
  const raw = String(latex ?? "").trim();
  if (!raw) return "";
  try {
    const nodes = parseSequence(raw);
    const body = nodes.join("");
    const mode = display ? "block" : "inline";
    return `<math xmlns="http://www.w3.org/1998/Math/MathML" display="${mode}">${body}</math>`;
  } catch {
    return `<span class="md-math-raw">${escXml(raw)}</span>`;
  }
}

function looksLikeInlineMath(inner) {
  const s = String(inner ?? "");
  if (!s || s.length > 240) return false;
  if (/^\s|\s$/.test(s)) return false;
  if (s.includes("\n\n")) return false;
  // Reject bare currency/number fragments such as $29.99 or $1,200
  if (/^\d[\d,.\s]*$/.test(s)) return false;
  // If starting with a digit and containing no LaTeX/math operator, avoid matching prose like "$10 and $20"
  if (/^\d/.test(s) && !/[\\^_=+\-*/<>()[\]{}]/.test(s)) return false;
  return true;
}

export function extractMathPlaceholders(source) {
  const text = String(source ?? "");
  if (!text.includes("$") && !text.includes("\\[") && !text.includes("\\(")) {
    return { text, items: [], tokenPrefix: "" };
  }

  let tokenPrefix = "LMCPMATHTOK";
  while (text.includes(tokenPrefix)) {
    tokenPrefix += "X";
  }

  const items = [];
  const makePlaceholder = (latex, display) => {
    const id = items.length;
    items.push({ latex, display });
    return display ? `\n\n${tokenPrefix}${id}END\n\n` : `${tokenPrefix}${id}END`;
  };

  let out = "";
  let i = 0;
  let atLineStart = true;
  let fenceChar = "";
  let fenceLen = 0;

  while (i < text.length) {
    // Handle fenced code blocks at line start verbatim
    if (atLineStart) {
      const rest = text.slice(i);
      const fm = rest.match(/^( {0,3})(`{3,}|~{3,})/);
      if (fm) {
        const run = fm[2];
        const nl = text.indexOf("\n", i);
        const lineEnd = nl >= 0 ? nl + 1 : text.length;
        const lineContent = text.slice(i, lineEnd);
        if (!fenceChar) {
          fenceChar = run[0];
          fenceLen = run.length;
        } else if (run[0] === fenceChar && run.length >= fenceLen && /^\s*$/.test(lineContent.slice(fm[0].length))) {
          fenceChar = "";
          fenceLen = 0;
        }
        out += lineContent;
        i = lineEnd;
        atLineStart = true;
        continue;
      }
      if (fenceChar) {
        const nl = text.indexOf("\n", i);
        const lineEnd = nl >= 0 ? nl + 1 : text.length;
        out += text.slice(i, lineEnd);
        i = lineEnd;
        atLineStart = true;
        continue;
      }
    }

    const ch = text[i];

    // Skip inline code spans with exact backtick run length
    if (ch === "`") {
      let runEnd = i;
      while (text[runEnd] === "`") runEnd += 1;
      const runLen = runEnd - i;
      const fence = "`".repeat(runLen);
      let closeIdx = text.indexOf(fence, runEnd);
      while (closeIdx >= 0) {
        if (text[closeIdx + runLen] !== "`" && text[closeIdx - 1] !== "`") break;
        closeIdx = text.indexOf(fence, closeIdx + runLen);
      }
      if (closeIdx >= 0) {
        const chunk = text.slice(i, closeIdx + runLen);
        out += chunk;
        atLineStart = chunk.endsWith("\n");
        i = closeIdx + runLen;
        continue;
      }
      out += fence;
      i = runEnd;
      atLineStart = false;
      continue;
    }

    // Preserve escaped dollar signs
    if (ch === "\\" && text[i + 1] === "$") {
      out += "\\$";
      i += 2;
      atLineStart = false;
      continue;
    }

    // Display math: \[ ... \]
    if (ch === "\\" && text[i + 1] === "[") {
      const closeIdx = text.indexOf("\\]", i + 2);
      if (closeIdx >= 0) {
        const inner = text.slice(i + 2, closeIdx).trim();
        if (inner) {
          out += makePlaceholder(inner, true);
          i = closeIdx + 2;
          atLineStart = false;
          continue;
        }
      }
    }

    // Inline math: \( ... \)
    if (ch === "\\" && text[i + 1] === "(") {
      const closeIdx = text.indexOf("\\)", i + 2);
      if (closeIdx >= 0) {
        const inner = text.slice(i + 2, closeIdx).trim();
        if (inner && !inner.includes("\n\n")) {
          out += makePlaceholder(inner, false);
          i = closeIdx + 2;
          atLineStart = false;
          continue;
        }
      }
    }

    // Display math: $$ ... $$
    if (ch === "$" && text[i + 1] === "$") {
      let closeIdx = text.indexOf("$$", i + 2);
      while (closeIdx >= 0 && text[closeIdx - 1] === "\\") {
        closeIdx = text.indexOf("$$", closeIdx + 2);
      }
      if (closeIdx >= 0) {
        const inner = text.slice(i + 2, closeIdx).trim();
        if (inner) {
          out += makePlaceholder(inner, true);
          i = closeIdx + 2;
          atLineStart = false;
          continue;
        }
      }
    }

    // Currency-safe inline math: $ ... $
    if (ch === "$" && text[i + 1] !== "$") {
      const prev = i > 0 ? text[i - 1] : "";
      const prevOk = !prev || !/[A-Za-z0-9\\$]/.test(prev);
      if (prevOk && i + 2 < text.length && !/\s/.test(text[i + 1])) {
        let j = i + 1;
        let found = -1;
        while (j < text.length) {
          if (text[j] === "\\") {
            j += 2;
            continue;
          }
          if (text[j] === "\n" && text[j + 1] === "\n") break;
          if (text[j] === "`") break;
          if (text[j] === "$") {
            found = j;
            break;
          }
          j += 1;
        }
        if (found > i + 1) {
          const inner = text.slice(i + 1, found);
          const next = found + 1 < text.length ? text[found + 1] : "";
          const nextOk = !next || !/[0-9$]/.test(next);
          if (nextOk && looksLikeInlineMath(inner)) {
            out += makePlaceholder(inner, false);
            i = found + 1;
            atLineStart = false;
            continue;
          }
        }
      }
    }

    out += ch;
    atLineStart = ch === "\n";
    i += 1;
  }

  if (items.length === 0) return { text, items: [], tokenPrefix: "" };
  return { text: out, items, tokenPrefix };
}

export function restoreMathPlaceholders(html, items, tokenPrefix) {
  if (!tokenPrefix || !Array.isArray(items) || items.length === 0) return html;
  const escapedPrefix = tokenPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const blockParaRe = new RegExp(`<p class="md-p">${escapedPrefix}(\\d+)END</p>`, "g");
  let out = html.replace(blockParaRe, (full, idxStr) => {
    const item = items[Number(idxStr)];
    if (!item || !item.display) return full;
    return `<div class="md-math-block" data-latex="${escXml(item.latex)}">${renderLatexToMathMl(item.latex, { display: true })}</div>`;
  });
  const inlineRe = new RegExp(`${escapedPrefix}(\\d+)END`, "g");
  out = out.replace(inlineRe, (full, idxStr) => {
    const item = items[Number(idxStr)];
    if (!item) return full;
    if (item.display) {
      return `<div class="md-math-block" data-latex="${escXml(item.latex)}">${renderLatexToMathMl(item.latex, { display: true })}</div>`;
    }
    return `<span class="md-math-inline" data-latex="${escXml(item.latex)}">${renderLatexToMathMl(item.latex, { display: false })}</span>`;
  });
  return out;
}

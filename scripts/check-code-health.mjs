#!/usr/bin/env node
// Standalone read-only code-health audit for src/ (zero external dependencies).
// Reports duplicate functions (exact & same-shape), ES-module cycles, coupling hubs,
// and layer violations. Not wired into CI to keep pipeline latency unchanged.
//
// Usage:
//   node scripts/check-code-health.mjs [--json] [--top 10]

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "src");

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const topIdx = args.indexOf("--top");
const topN = topIdx >= 0 ? Math.max(1, Number(args[topIdx + 1]) || 10) : 10;

const SKIP_DIRS = new Set(["node_modules", "public-dist", "dist", "vendor"]);
const SKIP_FILE_RE = /(\.min\.js|\.bundle\.js|\.test\.js|\.spec\.js|\.d\.ts|markdown-bundle\.js|bot-avatar-bundle\.js)$/i;

const KEYWORDS = new Set([
  "async", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default",
  "delete", "do", "else", "export", "extends", "false", "finally", "for", "from", "function",
  "get", "if", "import", "in", "instanceof", "let", "new", "null", "of", "return", "set",
  "static", "super", "switch", "this", "throw", "true", "try", "typeof", "undefined", "var",
  "void", "while", "with", "yield", "as",
]);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, out);
    } else if (entry.isFile() && /\.(mjs|cjs|js)$/i.test(entry.name)) {
      if (SKIP_FILE_RE.test(entry.name)) continue;
      out.push(full);
    }
  }
  return out;
}

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, "/");

function tokenize(src) {
  const tokens = [];
  const n = src.length;
  let i = 0;
  let line = 1;
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (c === "\n") { line++; i++; continue; }
    if (c === " " || c === "\t" || c === "\r" || c === "\f" || c === "\v") { i++; continue; }
    if (c === "/" && next === "/") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") line++;
        i++;
      }
      i += 2;
      continue;
    }
    if (c === "'" || c === '"') {
      const startLine = line;
      let j = i + 1;
      while (j < n && src[j] !== c) {
        if (src[j] === "\\") { if (src[j + 1] === "\n") line++; j += 2; continue; }
        if (src[j] === "\n") line++;
        j++;
      }
      tokens.push({ type: "str", val: src.slice(i, j + 1), line: startLine });
      i = j + 1;
      continue;
    }
    if (c === "`") {
      const startLine = line;
      let j = i + 1;
      let depth = 0;
      while (j < n) {
        const ch = src[j];
        if (ch === "\\") { if (src[j + 1] === "\n") line++; j += 2; continue; }
        if (ch === "\n") line++;
        if (ch === "$" && src[j + 1] === "{") { depth++; j += 2; continue; }
        if (ch === "}" && depth > 0) { depth--; j++; continue; }
        if (ch === "`" && depth === 0) { j++; break; }
        j++;
      }
      tokens.push({ type: "tpl", val: src.slice(i, j), line: startLine });
      i = j;
      continue;
    }
    if (c === "/") {
      const prev = tokens[tokens.length - 1];
      const canRegex = !prev
        || (prev.type === "punct" && !["}", ")", "]", "++", "--"].includes(prev.val))
        || (prev.type === "kw" && ["return", "throw", "case", "in", "of", "typeof", "void", "delete", "new"].includes(prev.val));
      if (canRegex) {
        let j = i + 1;
        let inClass = false;
        let ok = false;
        while (j < n && src[j] !== "\n") {
          if (src[j] === "\\") { j += 2; continue; }
          if (src[j] === "[") inClass = true;
          else if (src[j] === "]") inClass = false;
          else if (src[j] === "/" && !inClass) { ok = true; j++; break; }
          j++;
        }
        if (ok) {
          while (j < n && /[a-z]/i.test(src[j])) j++;
          tokens.push({ type: "re", val: src.slice(i, j), line });
          i = j;
          continue;
        }
      }
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[0-9a-fA-FxXoObB._n]/.test(src[j])) j++;
      tokens.push({ type: "num", val: src.slice(i, j), line });
      i = j;
      continue;
    }
    if (/[a-zA-Z_$]/.test(c)) {
      let j = i + 1;
      while (j < n && /[a-zA-Z0-9_$]/.test(src[j])) j++;
      const val = src.slice(i, j);
      tokens.push({ type: KEYWORDS.has(val) ? "kw" : "id", val, line });
      i = j;
      continue;
    }
    const tri = src.slice(i, i + 3);
    if (["===", "!==", ">>>", "...", "**=", "&&=", "||=", "??="].includes(tri)) {
      tokens.push({ type: "punct", val: tri, line });
      i += 3;
      continue;
    }
    const bi = src.slice(i, i + 2);
    if (["==", "!=", "<=", ">=", "&&", "||", "??", "=>", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "<<", ">>", "**"].includes(bi)) {
      tokens.push({ type: "punct", val: bi, line });
      i += 2;
      continue;
    }
    tokens.push({ type: "punct", val: c, line });
    i++;
  }
  return tokens;
}

function findSCCs(adj) {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) || []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }
    if (lowlink.get(v) === indices.get(v)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      if (scc.length > 1 || adj.get(v)?.has(v)) sccs.push(scc.sort());
    }
  }
  for (const v of adj.keys()) {
    if (!indices.has(v)) strongConnect(v);
  }
  return sccs;
}

function findElementaryCycles(adj, scc, limit = 30) {
  const sccSet = new Set(scc);
  const cycles = [];
  const seen = new Set();
  for (const start of scc) {
    const chain = [start];
    const inPath = new Set([start]);
    function dfs(u) {
      if (cycles.length >= limit) return;
      for (const v of adj.get(u) || []) {
        if (!sccSet.has(v)) continue;
        if (v === start) {
          const cyc = chain.map(rel);
          const minIdx = cyc.indexOf([...cyc].sort()[0]);
          const rotated = [...cyc.slice(minIdx), ...cyc.slice(0, minIdx)];
          const canon = rotated.join(" -> ");
          if (!seen.has(canon)) {
            seen.add(canon);
            cycles.push([...rotated, rotated[0]]);
          }
          continue;
        }
        if (v < start || inPath.has(v) || chain.length >= 6) continue;
        inPath.add(v);
        chain.push(v);
        dfs(v);
        chain.pop();
        inPath.delete(v);
      }
    }
    dfs(start);
  }
  return cycles;
}

function extractFunctions(fileRel, tokens) {
  const fns = [];
  const n = tokens.length;
  for (let i = 0; i < n; i++) {
    const t = tokens[i];
    let name = null;
    let bodyStart = -1;
    if (t.type === "kw" && t.val === "function") {
      let j = i + 1;
      if (tokens[j]?.val === "*") j++;
      if (tokens[j]?.type === "id") { name = tokens[j].val; j++; }
      else name = "<anon>";
      if (tokens[j]?.val === "(") {
        let pd = 1; j++;
        while (j < n && pd > 0) {
          if (tokens[j].val === "(") pd++;
          else if (tokens[j].val === ")") pd--;
          j++;
        }
        if (tokens[j]?.val === "{") bodyStart = j;
      }
    } else if (t.type === "punct" && t.val === "=>" && tokens[i + 1]?.val === "{") {
      bodyStart = i + 1;
      let k = i - 1;
      if (tokens[k]?.val === ")") {
        let pd = 1; k--;
        while (k >= 0 && pd > 0) {
          if (tokens[k].val === ")") pd++;
          else if (tokens[k].val === "(") pd--;
          k--;
        }
      } else if (tokens[k]?.type === "id") k--;
      if (tokens[k]?.val === "async") k--;
      if (tokens[k]?.val === "=" && tokens[k - 1]?.type === "id") name = tokens[k - 1].val;
      else if (tokens[k]?.val === ":" && (tokens[k - 1]?.type === "id" || tokens[k - 1]?.type === "str")) name = tokens[k - 1].val;
      else name = "<arrow>";
    } else if (t.type === "id" && tokens[i + 1]?.val === "(") {
      const prev = tokens[i - 1];
      const isCtrl = ["if", "for", "while", "switch", "catch", "with", "return", "new", "typeof", "await"].includes(t.val);
      if (!isCtrl && prev?.val !== "." && prev?.val !== "?." && prev?.val !== "function") {
        let j = i + 2;
        let pd = 1;
        while (j < n && pd > 0) {
          if (tokens[j].val === "(") pd++;
          else if (tokens[j].val === ")") pd--;
          j++;
        }
        if (tokens[j]?.val === "{") {
          name = t.val;
          bodyStart = j;
        }
      }
    }
    if (bodyStart !== -1) {
      let bd = 1;
      let j = bodyStart + 1;
      while (j < n && bd > 0) {
        if (tokens[j].val === "{") bd++;
        else if (tokens[j].val === "}") bd--;
        j++;
      }
      const bodyEnd = j - 1;
      const bodyToks = tokens.slice(bodyStart, bodyEnd + 1);
      const startLine = tokens[i].line;
      const endLine = tokens[bodyEnd]?.line || startLine;
      const lineCount = endLine - startLine + 1;
      if (lineCount >= 6 && bodyToks.length >= 25) {
        const exactSig = bodyToks.map((x) => `${x.type}:${x.val}`).join(" ");
        const idMap = new Map();
        let idIdx = 0;
        const shapeSig = bodyToks.map((x) => {
          if (x.type === "id") {
            if (!idMap.has(x.val)) idMap.set(x.val, `$v${idIdx++}`);
            return `id:${idMap.get(x.val)}`;
          }
          if (x.type === "str") return "str:$S";
          if (x.type === "num") return "num:$N";
          if (x.type === "tpl") return "tpl:$T";
          if (x.type === "re") return "re:$R";
          return `${x.type}:${x.val}`;
        }).join(" ");
        fns.push({
          file: fileRel,
          name: name || "<anon>",
          startLine,
          endLine,
          lineCount,
          exactHash: crypto.createHash("sha1").update(exactSig).digest("hex").slice(0, 12),
          shapeHash: crypto.createHash("sha1").update(shapeSig).digest("hex").slice(0, 12),
        });
      }
    }
  }
  return fns;
}

function layerOf(f) {
  const parts = rel(f).split("/");
  if (parts.length === 2) return "root";
  if (parts[1] === "ui" && parts[2] === "public") return "ui/public";
  return parts[1];
}

const files = walk(SRC).sort();
const fileSet = new Set(files.map((f) => path.resolve(f)));
const staticAdj = new Map(files.map((f) => [f, new Set()]));
const allAdj = new Map(files.map((f) => [f, new Set()]));
const inDeg = new Map(files.map((f) => [f, 0]));
const allFns = [];

function resolveImport(fromFile, spec) {
  if (!spec || !spec.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const c of [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`, path.join(base, "index.js"), path.join(base, "index.mjs")]) {
    if (fileSet.has(c)) return c;
  }
  return null;
}

for (const f of files) {
  const tokens = tokenize(fs.readFileSync(f, "utf8"));
  allFns.push(...extractFunctions(rel(f), tokens));
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "kw" && t.val === "import") {
      const next = tokens[i + 1];
      if (next?.val === "(" && tokens[i + 2]?.type === "str") {
        const target = resolveImport(f, tokens[i + 2].val.slice(1, -1));
        if (target) allAdj.get(f).add(target);
        continue;
      }
      if (next?.type === "str") {
        const target = resolveImport(f, next.val.slice(1, -1));
        if (target) { staticAdj.get(f).add(target); allAdj.get(f).add(target); }
        continue;
      }
      for (let j = i + 1; j < Math.min(i + 200, tokens.length); j++) {
        if (tokens[j].val === ";") break;
        if (tokens[j].type === "kw" && tokens[j].val === "from" && tokens[j + 1]?.type === "str") {
          const target = resolveImport(f, tokens[j + 1].val.slice(1, -1));
          if (target) { staticAdj.get(f).add(target); allAdj.get(f).add(target); }
          break;
        }
      }
    } else if (t.type === "kw" && t.val === "export" && (tokens[i + 1]?.val === "{" || tokens[i + 1]?.val === "*")) {
      for (let j = i + 1; j < Math.min(i + 200, tokens.length); j++) {
        if (tokens[j].val === ";") break;
        if (tokens[j].type === "kw" && tokens[j].val === "from" && tokens[j + 1]?.type === "str") {
          const target = resolveImport(f, tokens[j + 1].val.slice(1, -1));
          if (target) { staticAdj.get(f).add(target); allAdj.get(f).add(target); }
          break;
        }
        if (tokens[j].type === "kw" && ["const", "let", "var", "function", "class", "default", "async"].includes(tokens[j].val)) break;
      }
    } else if (t.type === "id" && t.val === "require" && tokens[i + 1]?.val === "(" && tokens[i + 2]?.type === "str") {
      const target = resolveImport(f, tokens[i + 2].val.slice(1, -1));
      if (target) { staticAdj.get(f).add(target); allAdj.get(f).add(target); }
    }
  }
}

for (const nbrs of allAdj.values()) {
  for (const v of nbrs) inDeg.set(v, (inDeg.get(v) || 0) + 1);
}

const exactGroups = new Map();
const shapeGroups = new Map();
for (const fn of allFns) {
  if (!exactGroups.has(fn.exactHash)) exactGroups.set(fn.exactHash, []);
  exactGroups.get(fn.exactHash).push(fn);
  if (!shapeGroups.has(fn.shapeHash)) shapeGroups.set(fn.shapeHash, []);
  shapeGroups.get(fn.shapeHash).push(fn);
}

function dedupMembers(list) {
  const out = [];
  for (const m of list) {
    if (!out.some((x) => x.file === m.file && Math.abs(x.startLine - m.startLine) <= 1)) out.push(m);
  }
  return out;
}

function summarizeCluster(kind, members) {
  const avgLines = Math.round(members.reduce((s, m) => s + m.lineCount, 0) / members.length);
  return {
    kind,
    copies: members.length,
    files: new Set(members.map((m) => m.file)).size,
    avgLines,
    dupLines: avgLines * (members.length - 1),
    members: members.map((m) => ({ file: m.file, range: `${m.startLine}-${m.endLine}`, name: m.name, lines: m.lineCount })),
  };
}

const exactClusters = [...exactGroups.values()]
  .map(dedupMembers)
  .filter((g) => g.length >= 2)
  .map((g) => summarizeCluster("exact", g))
  .sort((a, b) => b.dupLines - a.dupLines);

const exactHashes = new Set([...exactGroups.values()].filter((g) => dedupMembers(g).length >= 2).map((g) => g[0].exactHash));
const shapeClusters = [...shapeGroups.values()]
  .map(dedupMembers)
  .filter((g) => g.length >= 2 && !(g.every((m) => exactHashes.has(m.exactHash)) && new Set(g.map((m) => m.exactHash)).size === 1))
  .map((g) => summarizeCluster("same-shape", g))
  .sort((a, b) => b.dupLines - a.dupLines);

const staticSCCs = findSCCs(staticAdj);
const allSCCs = findSCCs(allAdj);
const staticCycles = staticSCCs.flatMap((scc) => findElementaryCycles(staticAdj, scc));
const allCycles = allSCCs.flatMap((scc) => findElementaryCycles(allAdj, scc));

const layerRules = [
  ["core", new Set(["ui", "ui/public", "tools", "bots", "agents", "rooms", "peers", "cli", "remote-desktop", "root"])],
  ["tools", new Set(["ui", "ui/public", "cli"])],
  ["ui/public", new Set(["core", "tools", "bots", "agents", "rooms", "peers", "cli", "remote-desktop", "root"])],
  ["agents", new Set(["ui", "ui/public", "cli"])],
  ["bots", new Set(["ui", "ui/public", "cli"])],
];
const layerViolations = [];
for (const [u, nbrs] of allAdj) {
  const lu = layerOf(u);
  for (const v of nbrs) {
    const lv = layerOf(v);
    for (const [fromL, forbidden] of layerRules) {
      if (lu === fromL && forbidden.has(lv)) {
        layerViolations.push({ from: rel(u), fromLayer: lu, to: rel(v), toLayer: lv, dynamic: !staticAdj.get(u).has(v) });
      }
    }
  }
}

const report = {
  filesScanned: files.length,
  functionsScanned: allFns.length,
  staticEdges: [...staticAdj.values()].reduce((s, x) => s + x.size, 0),
  dynamicEdges: [...allAdj.values()].reduce((s, x) => s + x.size, 0) - [...staticAdj.values()].reduce((s, x) => s + x.size, 0),
  duplication: {
    exactClusterCount: exactClusters.length,
    sameShapeClusterCount: shapeClusters.length,
    topExact: exactClusters.slice(0, topN),
    topSameShape: shapeClusters.slice(0, topN),
  },
  dependencies: {
    staticSccCount: staticSCCs.length,
    allSccCount: allSCCs.length,
    staticCycles,
    allCycles,
    topFanIn: [...inDeg.entries()].sort((a, b) => b[1] - a[1]).slice(0, topN).map(([f, count]) => ({ file: rel(f), count })),
    topFanOut: [...allAdj.entries()].map(([f, s]) => ({ file: rel(f), count: s.size })).sort((a, b) => b.count - a.count).slice(0, topN),
    layerViolationCount: layerViolations.length,
    layerViolations,
  },
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`src/ Code Health: ${report.filesScanned} files, ${report.functionsScanned} functions, ${report.staticEdges} static + ${report.dynamicEdges} dynamic edges`);
  console.log(`Duplicates: ${report.duplication.exactClusterCount} exact clusters, ${report.duplication.sameShapeClusterCount} same-shape clusters`);
  console.log(`Cycles: ${staticSCCs.length} static SCC(s) (${staticCycles.length} cycles), ${allSCCs.length} total SCC(s) (${allCycles.length} cycles incl. dynamic)`);
  console.log(`Layer violations: ${layerViolations.length}`);
  if (staticCycles.length) {
    console.log("\nStatic Cycles:");
    for (const c of staticCycles) console.log(`  - ${c.join(" -> ")}`);
  }
  console.log(`\nTop ${topN} Exact Duplicate Clusters:`);
  for (const c of report.duplication.topExact) {
    console.log(`  [${c.copies}x ~${c.avgLines}L, dup=${c.dupLines}L, ${c.files} files] ${c.members[0].name} (${c.members.map((m) => `${m.file}:${m.range}`).join(", ")})`);
  }
  console.log(`\nTop ${topN} Fan-In:`);
  for (const h of report.dependencies.topFanIn) console.log(`  ${String(h.count).padStart(3)}  ${h.file}`);
  console.log(`\nTop ${topN} Fan-Out:`);
  for (const h of report.dependencies.topFanOut) console.log(`  ${String(h.count).padStart(3)}  ${h.file}`);
}

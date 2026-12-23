#!/usr/bin/env node
import { execFileSync } from "node:child_process";

const SETUP_STEP_RE =
  /\b(?:checkout|setup[- ](?:node|python|java|gradle)|install(?:ing)?\s+(?:dependencies|python|linux|chromium|playwright)|cache\b|restore\b|download\b|disable crlf|resolve playwright|set up job|complete job|post\s+)/i;

function parseArgs(argv = process.argv.slice(2)) {
  const opts = {
    workflow: "ci.yml",
    limit: 20,
    repo: "",
    json: false,
    budgetMin: 6,
    jobBudgetMin: 4,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--workflow" && argv[i + 1]) {
      opts.workflow = argv[++i];
    } else if (arg.startsWith("--workflow=")) {
      opts.workflow = arg.slice("--workflow=".length);
    } else if (arg === "--limit" && argv[i + 1]) {
      opts.limit = Math.max(1, Number.parseInt(argv[++i], 10) || 20);
    } else if (arg.startsWith("--limit=")) {
      opts.limit = Math.max(1, Number.parseInt(arg.slice("--limit=".length), 10) || 20);
    } else if (arg === "--repo" && argv[i + 1]) {
      opts.repo = argv[++i];
    } else if (arg.startsWith("--repo=")) {
      opts.repo = arg.slice("--repo=".length);
    } else if (arg === "--budget-min" && argv[i + 1]) {
      opts.budgetMin = Math.max(0.1, Number.parseFloat(argv[++i]) || 6);
    } else if (arg.startsWith("--budget-min=")) {
      opts.budgetMin = Math.max(0.1, Number.parseFloat(arg.slice("--budget-min=".length)) || 6);
    } else if (arg === "--job-budget-min" && argv[i + 1]) {
      opts.jobBudgetMin = Math.max(0.1, Number.parseFloat(argv[++i]) || 4);
    } else if (arg.startsWith("--job-budget-min=")) {
      opts.jobBudgetMin = Math.max(0.1, Number.parseFloat(arg.slice("--job-budget-min=".length)) || 4);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/ci-timing-report.mjs [--workflow ci.yml] [--limit 20] [--repo owner/repo] [--budget-min 6] [--job-budget-min 4] [--json]"
      );
      process.exit(0);
    }
  }
  return opts;
}

function ghJson(args) {
  const raw = execFileSync("gh", args, {
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(raw);
}

function msBetween(startIso, endIso) {
  const s = Date.parse(startIso || "");
  const e = Date.parse(endIso || "");
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return 0;
  return e - s;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function fmtSec(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

function fmtMin(ms) {
  return `${(ms / 60000).toFixed(2)}m`;
}

function normalizeJobGroup(name) {
  const base = String(name || "unknown").trim();
  const m = base.match(/^([^(]+)/);
  return (m ? m[1] : base).trim();
}

function summarizeRun(run, detail) {
  const jobs = Array.isArray(detail?.jobs) ? detail.jobs : [];
  const totalMs = msBetween(run.createdAt, run.updatedAt);
  const jobSummaries = jobs.map((job) => {
    const queueMs = msBetween(run.createdAt, job.startedAt);
    const jobMs = msBetween(job.startedAt, job.completedAt);
    let setupMs = 0;
    let execMs = 0;
    for (const step of Array.isArray(job.steps) ? job.steps : []) {
      const stepMs = msBetween(step.startedAt, step.completedAt);
      if (SETUP_STEP_RE.test(String(step.name || ""))) {
        setupMs += stepMs;
      } else {
        execMs += stepMs;
      }
    }
    if (setupMs + execMs === 0 && jobMs > 0) {
      execMs = jobMs;
    }
    return {
      name: job.name,
      group: normalizeJobGroup(job.name),
      conclusion: job.conclusion || job.status || "",
      queueMs,
      setupMs,
      execMs,
      totalMs: jobMs,
    };
  });
  return {
    databaseId: run.databaseId,
    event: run.event,
    conclusion: run.conclusion,
    headSha: String(run.headSha || "").slice(0, 7),
    createdAt: run.createdAt,
    totalMs,
    jobs: jobSummaries,
  };
}

function main() {
  const opts = parseArgs();
  const repoArgs = opts.repo ? ["--repo", opts.repo] : [];
  const runs = ghJson([
    "run",
    "list",
    ...repoArgs,
    "--workflow",
    opts.workflow,
    "--limit",
    String(opts.limit),
    "--json",
    "databaseId,status,conclusion,event,createdAt,updatedAt,headSha",
  ]);
  const completed = (Array.isArray(runs) ? runs : []).filter((r) => r.status === "completed");
  const detailedRuns = [];
  for (const run of completed) {
    try {
      const detail = ghJson([
        "run",
        "view",
        String(run.databaseId),
        ...repoArgs,
        "--json",
        "jobs",
      ]);
      detailedRuns.push(summarizeRun(run, detail));
    } catch {
      detailedRuns.push(summarizeRun(run, { jobs: [] }));
    }
  }

  const runDurations = detailedRuns
    .filter((r) => r.conclusion !== "cancelled" && r.totalMs > 0)
    .map((r) => r.totalMs)
    .sort((a, b) => a - b);

  const groupMap = new Map();
  for (const run of detailedRuns) {
    if (run.conclusion === "cancelled") continue;
    for (const job of run.jobs) {
      if (!job.totalMs) continue;
      if (!groupMap.has(job.group)) {
        groupMap.set(job.group, { queue: [], setup: [], exec: [], total: [], overBudget: [] });
      }
      const entry = groupMap.get(job.group);
      entry.queue.push(job.queueMs);
      entry.setup.push(job.setupMs);
      entry.exec.push(job.execMs);
      entry.total.push(job.totalMs);
      if (job.totalMs > opts.jobBudgetMin * 60000) {
        entry.overBudget.push({ runId: run.databaseId, name: job.name, totalMs: job.totalMs });
      }
    }
  }

  const jobStats = [];
  for (const [group, entry] of groupMap.entries()) {
    const qSorted = [...entry.queue].sort((a, b) => a - b);
    const sSorted = [...entry.setup].sort((a, b) => a - b);
    const eSorted = [...entry.exec].sort((a, b) => a - b);
    const tSorted = [...entry.total].sort((a, b) => a - b);
    jobStats.push({
      group,
      samples: tSorted.length,
      queueP50Ms: percentile(qSorted, 50),
      setupP50Ms: percentile(sSorted, 50),
      execP50Ms: percentile(eSorted, 50),
      totalP50Ms: percentile(tSorted, 50),
      totalP95Ms: percentile(tSorted, 95),
      overBudgetCount: entry.overBudget.length,
      overBudget: entry.overBudget,
    });
  }
  jobStats.sort((a, b) => b.totalP95Ms - a.totalP95Ms);

  const budgetMs = opts.budgetMin * 60000;
  const overBudgetRuns = detailedRuns
    .filter((r) => r.conclusion !== "cancelled" && r.totalMs > budgetMs)
    .map((r) => ({ databaseId: r.databaseId, headSha: r.headSha, event: r.event, conclusion: r.conclusion, totalMs: r.totalMs }));

  const report = {
    workflow: opts.workflow,
    requestedLimit: opts.limit,
    completedRuns: detailedRuns.length,
    nonCancelledRuns: runDurations.length,
    budgetMin: opts.budgetMin,
    jobBudgetMin: opts.jobBudgetMin,
    wallTime: {
      minMs: runDurations[0] || 0,
      p50Ms: percentile(runDurations, 50),
      p95Ms: percentile(runDurations, 95),
      maxMs: runDurations[runDurations.length - 1] || 0,
      meanMs: runDurations.length ? Math.round(runDurations.reduce((a, b) => a + b, 0) / runDurations.length) : 0,
    },
    overBudgetRuns,
    jobStats,
  };

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`CI Timing Report: ${opts.workflow} (completed=${report.completedRuns}, non-cancelled=${report.nonCancelledRuns})`);
  console.log(
    `Wall time: p50=${fmtMin(report.wallTime.p50Ms)} p95=${fmtMin(report.wallTime.p95Ms)} min=${fmtMin(report.wallTime.minMs)} max=${fmtMin(report.wallTime.maxMs)} mean=${fmtMin(report.wallTime.meanMs)} (budget=${opts.budgetMin}m)`
  );
  console.log("");
  console.log("Job group breakdowns (p50 queue / setup / exec / total, p95 total):");
  for (const j of jobStats) {
    const flag = j.totalP95Ms > opts.jobBudgetMin * 60000 ? " [OVER BUDGET]" : "";
    console.log(
      `  - ${j.group} (n=${j.samples}): queue=${fmtSec(j.queueP50Ms)} setup=${fmtSec(j.setupP50Ms)} exec=${fmtSec(j.execP50Ms)} p50=${fmtMin(j.totalP50Ms)} p95=${fmtMin(j.totalP95Ms)}${flag}`
    );
  }
  if (overBudgetRuns.length > 0) {
    console.log("");
    console.log(`Runs over ${opts.budgetMin}m budget (${overBudgetRuns.length}):`);
    for (const r of overBudgetRuns) {
      console.log(`  - run ${r.databaseId} (${r.headSha}, ${r.event}, ${r.conclusion}): ${fmtMin(r.totalMs)}`);
    }
  }
}

main();

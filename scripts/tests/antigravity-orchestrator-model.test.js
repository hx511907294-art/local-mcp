import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  clearAntigravityLiveModelCache,
  extractAntigravityLiveModel,
  getCachedAntigravityLiveModel,
  loadAntigravitySessionDetail,
  parseAntigravityEntries,
  refreshAntigravityLiveModel,
  resolveAntigravityLiveModelInfo,
  setCachedAntigravityLiveModel,
} from "../../src/ui/sessions/antigravity.js";

function makeTempBrainSession(sid, lines) {
  const homeDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-ag-model-"));
  const logsDir = path.join(homeDir, ".gemini", "antigravity", "brain", sid, ".system_generated", "logs");
  mkdirSync(logsDir, { recursive: true });
  const logFile = path.join(logsDir, "transcript_full.jsonl");
  writeFileSync(logFile, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, "utf8");
  return { homeDir, logFile };
}

test("extractAntigravityLiveModel promotes planExecute Carbon to Orchestrator (Carbon)", () => {
  const stepPayload = {
    steps: [
      {
        type: "CORTEX_STEP_TYPE_USER_INPUT",
        userInput: {
          userAgentSpec: {
            builtinAgent: {
              defaultAgent: { isGoogle: false, isInteractive: true, surface: "AGENT_SURFACE_HUB", planExecute: true },
            },
          },
          userConfig: {
            plannerConfig: {
              planModel: "MODEL_PLACEHOLDER_M437",
              planExecuteConfig: { executionModel: "MODEL_PLACEHOLDER_M526" },
            },
          },
        },
      },
    ],
  };

  const info = extractAntigravityLiveModel(stepPayload);
  assert.ok(info);
  assert.equal(info.model, "gemini-pro-orchestrator");
  assert.equal(info.modelLabel, "Orchestrator (Carbon)");
  assert.equal(info.modelEnum, "MODEL_PLACEHOLDER_M667");
  assert.equal(info.planExecute, true);

  const parsed = parseAntigravityEntries(
    {
      headLines: [JSON.stringify({ step_index: 0, type: "USER_INPUT", source: "USER", content: "启动前后端" })],
      tailLines: [
        JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", model: "gemini-4-hydrogen-medium", content: "执行中" }),
      ],
    },
    {
      id: "af42574d-008e-458a-a84d-477423e42e1a",
      logFile: path.join(os.tmpdir(), "brain", "af42574d", "transcript.jsonl"),
      mtimeMs: Date.now(),
      liveModel: info,
    }
  );
  assert.equal(parsed.usage?.model, "gemini-pro-orchestrator");
  assert.equal(parsed.usage?.modelLabel, "Orchestrator (Carbon)");
});

test("extractAntigravityLiveModel resolves Orchestrator (Neon) and single-model sessions", () => {
  const neonInfo = extractAntigravityLiveModel({
    userInput: {
      userConfig: {
        plannerConfig: { planModel: "MODEL_PLACEHOLDER_M537" },
      },
    },
  });
  assert.ok(neonInfo);
  assert.equal(neonInfo.model, "gemini-pro-orchestrator-neon");
  assert.equal(neonInfo.modelLabel, "Orchestrator (Neon)");
  assert.equal(neonInfo.modelEnum, "MODEL_PLACEHOLDER_M537");

  const singleInfo = extractAntigravityLiveModel({
    userInput: {
      userAgentSpec: { builtinAgent: { defaultAgent: { planExecute: false } } },
      userConfig: {
        plannerConfig: { planModel: "MODEL_PLACEHOLDER_M556" },
      },
    },
  });
  assert.ok(singleInfo);
  assert.equal(singleInfo.model, "gemini-helium-high");
  assert.equal(singleInfo.modelLabel, "Gemini Helium (High)");
  assert.equal(singleInfo.modelEnum, "MODEL_PLACEHOLDER_M556");
  assert.equal(singleInfo.planExecute, false);

  const neonPlanExec = resolveAntigravityLiveModelInfo("MODEL_PLACEHOLDER_M533", { planExecute: true });
  assert.equal(neonPlanExec?.model, "gemini-pro-orchestrator-neon");
  assert.equal(neonPlanExec?.modelLabel, "Orchestrator (Neon)");
});

test("extractAntigravityLiveModel handles GetConversationMetadata fallback", () => {
  const metaOrch = extractAntigravityLiveModel({
    metadata: {
      staticConfig: {
        cascadeConfig: {
          plannerConfig: { planModel: "MODEL_PLACEHOLDER_M537" },
        },
      },
    },
  });
  assert.equal(metaOrch?.model, "gemini-pro-orchestrator-neon");
  assert.equal(metaOrch?.modelLabel, "Orchestrator (Neon)");

  const metaSingle = extractAntigravityLiveModel({
    metadata: {
      staticConfig: {
        builtinAgent: { model: "MODEL_PLACEHOLDER_M556" },
      },
    },
  });
  assert.equal(metaSingle?.model, "gemini-helium-high");
  assert.equal(metaSingle?.modelLabel, "Gemini Helium (High)");
});

test("parseAntigravityEntries falls back to transcript model when offline or missing live meta", () => {
  clearAntigravityLiveModelCache();
  const parsed = parseAntigravityEntries(
    {
      headLines: [JSON.stringify({ step_index: 0, type: "USER_INPUT", source: "USER", content: "普通会话" })],
      tailLines: [
        JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", model: "gemini-4-hydrogen-medium", content: "回复" }),
      ],
    },
    {
      id: "11111111-2222-3333-4444-555555555555",
      logFile: path.join(os.tmpdir(), "brain", "11111111", "transcript.jsonl"),
      mtimeMs: Date.now(),
      liveModel: null,
    }
  );
  assert.equal(parsed.usage?.model, "gemini-4-hydrogen-medium");
  assert.equal(parsed.usage?.modelLabel, undefined);
});

test("refreshAntigravityLiveModel queries lastUserInputStepIndex and populates detail cache", async () => {
  clearAntigravityLiveModelCache();
  const sid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const { homeDir } = makeTempBrainSession(sid, [
    { step_index: 0, type: "USER_INPUT", source: "USER", content: "启动测试" },
    { step_index: 1, type: "PLANNER_RESPONSE", model: "gemini-4-hydrogen-medium", content: "子步骤运行中" },
  ]);
  const calls = [];
  const hub = { pid: 99999, httpPort: 50999, csrfToken: "test-csrf" };
  const mockFetch = async (url, init) => {
    const method = url.split("/").pop();
    const body = JSON.parse(init?.body || "{}");
    calls.push({ method, body });
    if (method === "GetAllCascadeTrajectories") {
      return new Response(
        JSON.stringify({ trajectorySummaries: { [sid]: { stepCount: 12, lastUserInputStepIndex: 10 } } }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (method === "GetCascadeTrajectorySteps") {
      assert.equal(body.cascadeId, sid);
      assert.equal(body.stepOffset, 10);
      assert.equal(body.limit, 1);
      return new Response(
        JSON.stringify({
          steps: [
            {
              type: "CORTEX_STEP_TYPE_USER_INPUT",
              userInput: {
                userAgentSpec: { builtinAgent: { defaultAgent: { planExecute: true } } },
                userConfig: {
                  plannerConfig: {
                    planModel: "MODEL_PLACEHOLDER_M437",
                    planExecuteConfig: { executionModel: "MODEL_PLACEHOLDER_M526" },
                  },
                },
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response("{}", { status: 404 });
  };

  try {
    const refreshed = await refreshAntigravityLiveModel(homeDir, sid, {
      hub,
      fetchImpl: mockFetch,
      hubConfigs: { enumToLabel: new Map(), enumToSlug: new Map(), slugToEnum: new Map(), models: [] },
      force: true,
    });
    assert.equal(refreshed?.model, "gemini-pro-orchestrator");
    assert.equal(refreshed?.modelLabel, "Orchestrator (Carbon)");
    assert.equal(getCachedAntigravityLiveModel(sid)?.model, "gemini-pro-orchestrator");
    assert.ok(calls.some((c) => c.method === "GetAllCascadeTrajectories"));
    assert.ok(calls.some((c) => c.method === "GetCascadeTrajectorySteps"));

    // Verify loadAntigravitySessionDetail offline falls back cleanly to transcript.jsonl when daemon is absent.
    const offlineDetail = loadAntigravitySessionDetail(homeDir, sid, null, { allowIncremental: false });
    assert.equal(offlineDetail?.usage?.model, "gemini-4-hydrogen-medium");

    // Verify setCachedAntigravityLiveModel clears cleanly.
    setCachedAntigravityLiveModel(sid, null);
    assert.equal(getCachedAntigravityLiveModel(sid), null);
  } finally {
    clearAntigravityLiveModelCache();
    rmSync(homeDir, { recursive: true, force: true });
  }
});

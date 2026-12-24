import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MESH_SKILL_NAME,
  CORE_SPLIT_SKILL_NAMES,
  ALL_MANAGED_MESH_SKILL_NAMES,
  managedSkillMarker,
  buildMeshSkillFiles,
  buildCoreSplitSkillFiles,
  autoSyncMesh,
  uninstallMesh,
  cleanupOwnedMeshEverywhere,
  cleanupAllManagedSkillsEverywhere,
  extractManagedSkillVersion,
} from "../../src/core/mesh.js";
import {
  MAX_INSTRUCTIONS_SKILLS_CHARS,
  truncateSkillDescription,
  formatInstructionsSkillsSection,
  buildServerInstructions,
  invalidateDiscoveryCache,
} from "../../src/core/context-discovery.js";
import { SUPPORTED_UI_LOCALES } from "../../src/ui/copy.js";

function parseYamlDescription(markdown, label) {
  const match = markdown.match(/^---\n[\s\S]*?^description:\s*(".*")$/m);
  assert.ok(match, `${label}: missing quoted YAML description`);
  return JSON.parse(match[1]);
}

function makeTempDir(t, prefix = "lmcp-skill-split-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("autoSyncMesh writes slim localmcp-mesh + 3 focused split skills sharing single mesh.mjs and protects user skills", (t) => {
  const home = makeTempDir(t);
  const codexSkills = path.join(home, ".codex", "skills");
  const claudeSkills = path.join(home, ".claude", "skills");
  fs.mkdirSync(codexSkills, { recursive: true });
  fs.mkdirSync(claudeSkills, { recursive: true });

  // Unmanaged user skill colliding with a split skill name must never be overwritten or deleted
  const userCollisionDir = path.join(claudeSkills, "localmcp-search");
  fs.mkdirSync(userCollisionDir, { recursive: true });
  fs.writeFileSync(
    path.join(userCollisionDir, "SKILL.md"),
    "---\nname: localmcp-search\ndescription: My custom search notes\n---\n# Keep me\n",
    "utf8"
  );

  // Unmanaged user skill with an unrelated name
  const userOtherDir = path.join(home, ".agents", "skills", "my-own-helper");
  fs.mkdirSync(userOtherDir, { recursive: true });
  fs.writeFileSync(
    path.join(userOtherDir, "SKILL.md"),
    "---\nname: my-own-helper\ndescription: User helper\n---\n# User\n",
    "utf8"
  );

  const res = autoSyncMesh("", home, new Set(["codex", "claude"]), "zh", {
    version: "0.3.0",
    localPort: 20549,
    platform: "win32",
    permissions: { ALLOW_WRITES: true, ALLOW_SHELL: true, ALLOW_GUI: true, ALLOW_OPEN: true, ALLOW_AGENTS: true },
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.syncedSkills, [...ALL_MANAGED_MESH_SKILL_NAMES]);

  const primaryRoot = path.join(home, ".agents", "skills");
  const sharedMeshScript = path.join(res.primarySkillPath, "mesh.mjs");
  assert.equal(fs.existsSync(sharedMeshScript), true);

  for (const skillName of ALL_MANAGED_MESH_SKILL_NAMES) {
    const dir = path.join(primaryRoot, skillName);
    const mdPath = path.join(dir, "SKILL.md");
    assert.equal(fs.existsSync(mdPath), true, `missing ${skillName}/SKILL.md`);
    const md = fs.readFileSync(mdPath, "utf8");
    assert.equal(md.includes("\r"), false, `${skillName}/SKILL.md must use LF`);
    assert.ok(md.includes(managedSkillMarker(skillName)), `${skillName} missing managed marker`);
    assert.equal(extractManagedSkillVersion(md), "0.3.0", `${skillName} missing version snapshot`);

    if (skillName !== MESH_SKILL_NAME) {
      // Zero duplicated scripts inside split skills; every split skill points at single shared mesh.mjs
      assert.deepEqual(fs.readdirSync(dir), ["SKILL.md"], `${skillName} must not duplicate scripts`);
      assert.ok(md.includes(sharedMeshScript), `${skillName} must reference shared mesh.mjs`);
      const lines = md.trim().split("\n").length;
      assert.ok(lines >= 20 && lines <= 45, `${skillName} line count=${lines} should stay tight (20-45)`);
    } else {
      assert.ok(md.includes("localmcp-search"));
      assert.ok(md.includes("localmcp-sessions"));
      assert.ok(md.includes("localmcp-notify"));
    }

    // Linked into codex skills dir
    const codexLink = path.join(codexSkills, skillName);
    assert.ok(fs.existsSync(codexLink), `${skillName} must link into .codex/skills`);
    assert.equal(fs.realpathSync(codexLink), fs.realpathSync(dir));
  }

  // Older instance must not downgrade any of the 4 managed skills
  const beforeSearchMd = fs.readFileSync(path.join(primaryRoot, "localmcp-search", "SKILL.md"), "utf8");
  const downgrade = autoSyncMesh("", home, new Set(["codex", "claude"]), "zh", {
    version: "0.2.10",
    localPort: 35039,
    platform: "win32",
  });
  assert.equal(downgrade.ok, true);
  assert.equal(downgrade.skippedDowngrade, true);
  assert.equal(fs.readFileSync(path.join(primaryRoot, "localmcp-search", "SKILL.md"), "utf8"), beforeSearchMd);

  // User collision in claude must remain untouched
  assert.ok(fs.readFileSync(path.join(userCollisionDir, "SKILL.md"), "utf8").includes("My custom search notes"));

  // cleanupAllManagedSkillsEverywhere removes all 4 managed skills & links while preserving user skills
  const cleaned = cleanupAllManagedSkillsEverywhere("", home);
  assert.equal(cleaned.errors, undefined);
  assert.ok(cleaned.removedCount >= 4, `expected >= 4 removed, got ${cleaned.removedCount}`);

  for (const skillName of ALL_MANAGED_MESH_SKILL_NAMES) {
    assert.equal(fs.existsSync(path.join(primaryRoot, skillName)), false, `${skillName} primary should be gone`);
    assert.equal(fs.existsSync(path.join(codexSkills, skillName)), false, `${skillName} codex link should be gone`);
  }
  assert.ok(fs.readFileSync(path.join(userCollisionDir, "SKILL.md"), "utf8").includes("My custom search notes"));
  assert.ok(fs.readFileSync(path.join(userOtherDir, "SKILL.md"), "utf8").includes("User helper"));
});

test("cleanupOwnedMeshEverywhere and uninstallMesh clean all 4 owned skills while preserving user skills", (t) => {
  const home = makeTempDir(t);
  const codexSkills = path.join(home, ".codex", "skills");
  fs.mkdirSync(codexSkills, { recursive: true });

  // Add custom note inside a split skill dir so ownership check refuses to delete it
  autoSyncMesh("", home, new Set(["codex"]), "en", { version: "0.3.0", platform: "darwin" });
  const tamperedNotify = path.join(home, ".agents", "skills", "localmcp-notify");
  fs.writeFileSync(path.join(tamperedNotify, "my-note.md"), "keep", "utf8");

  const ownedClean = cleanupOwnedMeshEverywhere("", home);
  assert.equal(ownedClean.errors, undefined);
  assert.equal(fs.existsSync(path.join(home, ".agents", "skills", "localmcp-mesh")), false);
  assert.equal(fs.existsSync(path.join(home, ".agents", "skills", "localmcp-search")), false);
  assert.equal(fs.existsSync(path.join(home, ".agents", "skills", "localmcp-sessions")), false);
  assert.equal(fs.existsSync(path.join(tamperedNotify, "my-note.md")), true);

  // Also test uninstallMesh removes split skills cleanly
  fs.rmSync(tamperedNotify, { recursive: true, force: true });
  autoSyncMesh("", home, new Set(["codex"]), "ja", { version: "0.3.0", platform: "linux" });
  uninstallMesh("", home);
  for (const skillName of ALL_MANAGED_MESH_SKILL_NAMES) {
    assert.equal(fs.existsSync(path.join(home, ".agents", "skills", skillName)), false);
    assert.equal(fs.existsSync(path.join(codexSkills, skillName)), false);
  }
});

test("split skill descriptions fit core triggers in first 60 chars across all 9 locales and fit 8000-char instructions budget", (t) => {
  const home = makeTempDir(t);
  const expectedKeywords = {
    "localmcp-search": {
      en: /Fast file search.*Everything.*paging/i,
      zh: /毫秒搜文件.*Everything.*分页/,
      ja: /高速ファイル検索.*Everything.*ページ送り/,
    },
    "localmcp-sessions": {
      en: /Session history search.*session_read.*@handoff/i,
      zh: /历史会话.*session_read.*@handoff/,
      ja: /過去セッション検索.*session_read.*@handoff/,
    },
    "localmcp-notify": {
      en: /notify.*dispatch.*steer.*interrupt.*wait_ms/i,
      zh: /notify.*dispatch.*steer.*interrupt.*wait_ms/i,
      ja: /notify.*dispatch.*steer.*interrupt.*wait_ms/i,
    },
  };

  for (const locale of SUPPORTED_UI_LOCALES) {
    const seen = new Set();
    const split = buildCoreSplitSkillFiles(locale, {
      meshDir: "/tmp/localmcp-mesh",
      runtimeSummary: { version: "0.3.0", localPort: 20549, platform: "win32" },
    });
    const mesh = buildMeshSkillFiles(locale, {
      skillDir: "/tmp/localmcp-mesh",
      runtimeSummary: { version: "0.3.0", localPort: 20549, platform: "win32" },
    });

    const meshDesc = parseYamlDescription(mesh["SKILL.md"], `localmcp-mesh[${locale}]`);
    const meshHead = truncateSkillDescription(meshDesc, 60);
    assert.ok(meshHead.length <= 60 && meshHead.length >= 20, `localmcp-mesh[${locale}] head=${meshHead}`);
    assert.match(meshHead, /MCP/i);

    for (const skillName of CORE_SPLIT_SKILL_NAMES) {
      const desc = parseYamlDescription(split[skillName]["SKILL.md"], `${skillName}[${locale}]`);
      const head = truncateSkillDescription(desc, 60);
      assert.ok(head.length <= 60 && head.length >= 20, `${skillName}[${locale}] head=${head}`);
      assert.equal(seen.has(head), false, `${skillName}[${locale}] duplicate head=${head}`);
      seen.add(head);
      const pattern = expectedKeywords[skillName]?.[locale];
      if (pattern) {
        assert.match(head, pattern, `${skillName}[${locale}] first 60 chars missing trigger: ${head}`);
      }
    }
  }

  // Dual-channel wording & CLI flag parity for --wait-ms and --after-seq in mesh.mjs
  const zhSplit = buildCoreSplitSkillFiles("zh", {
    meshDir: path.join(home, ".agents", "skills", "localmcp-mesh"),
    runtimeSummary: { version: "0.3.0", localPort: 20549, platform: "win32" },
  });
  assert.match(zhSplit["localmcp-search"]["SKILL.md"], /search_files/);
  assert.match(zhSplit["localmcp-sessions"]["SKILL.md"], /session_read/);
  assert.match(zhSplit["localmcp-sessions"]["SKILL.md"], /@handoff/);
  assert.match(zhSplit["localmcp-sessions"]["SKILL.md"], /\.jsonl/);
  assert.match(zhSplit["localmcp-notify"]["SKILL.md"], /wait_ms/);
  assert.match(zhSplit["localmcp-notify"]["SKILL.md"], /after_seq/);

  const meshScript = buildMeshSkillFiles("zh", { skillDir: "/tmp/localmcp-mesh" })["mesh.mjs"];
  assert.match(meshScript, /flags\["wait-ms"\]/);
  assert.match(meshScript, /flags\["after-seq"\]/);

  // Real buildServerInstructions integration check with all 4 synced skills
  autoSyncMesh("", home, new Set(["codex"]), "zh", { version: "0.3.0", platform: "win32" });
  invalidateDiscoveryCache();
  const guidePath = path.join(home, "GUIDE.md");
  fs.writeFileSync(guidePath, "- Keep core rule first\n", "utf8");
  const instr = buildServerInstructions({
    config: {
      state: {
        platform: "win32",
        serverName: "SkillSplitBox",
        version: "0.3.0",
        allowedRoots: [home],
        guideFilePath: guidePath,
        guideSourceMode: "none",
        homedir: home,
        primarySkillDir: "",
        disabledSkills: [],
        pinnedSkills: [],
        uiLanguage: "zh",
        allowAgents: true,
      },
    },
  });
  const skillsIdx = instr.indexOf("Local skills (4 total, primary:");
  assert.ok(skillsIdx > 0, "expected all 4 split skills in instructions");
  const section = instr.slice(skillsIdx);
  assert.ok(section.length <= MAX_INSTRUCTIONS_SKILLS_CHARS);
  for (const skillName of ALL_MANAGED_MESH_SKILL_NAMES) {
    assert.ok(section.includes(`- ${skillName}: `), `missing ${skillName} in instructions catalog`);
  }
  const sanity = formatInstructionsSkillsSection({
    skills: {
      skills: ALL_MANAGED_MESH_SKILL_NAMES.map((name) => ({
        name,
        description:
          name === MESH_SKILL_NAME
            ? parseYamlDescription(buildMeshSkillFiles("en")["SKILL.md"], name)
            : parseYamlDescription(buildCoreSplitSkillFiles("en")[name]["SKILL.md"], name),
      })),
      activeDirectory: { path: path.join(home, ".agents", "skills") },
    },
    instrLocale: "en",
  });
  assert.ok(sanity.length <= MAX_INSTRUCTIONS_SKILLS_CHARS);
});

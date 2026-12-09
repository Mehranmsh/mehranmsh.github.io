import assert from "node:assert/strict";
import test from "node:test";
import { planIntelligenceRepairRoute, selectDeterministicRepairRuleForObjective } from "./intelligence-repair-routing.mjs";

const baseSha = "a".repeat(40);
const targetPath = "scripts/example.js";

test("routes an explicit debugger-removal objective without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath, objective: "Remove the standalone debugger statement",
    source: "const ready = true;\ndebugger;\nreturn ready;\n"
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "remove-standalone-debugger-v1");
});

test("does not remove debugger when the objective says preserve it", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath, objective: "Do not remove debugger; preserve it",
    source: "debugger;\n"
  });
  assert.equal(route.mode, "manual_review_required");
  assert.equal(route.reason, "objective_not_matched");
});

test("routes an explicit trailing-whitespace cleanup objective without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "Remove trailing whitespace from the affected source line",
    source: "const ready = true;   \nreturn ready;\n"
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "trim-single-line-trailing-whitespace-v1");
});

test("routes a Persian trailing-whitespace cleanup objective without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "فاصله‌های اضافی انتهای خط را حذف کن",
    source: "const ready = true;   \nreturn ready;\n"
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "trim-single-line-trailing-whitespace-v1");
});

test("routes the mission's deterministic whitespace objective without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "Remove trailing whitespace from the single confirmed source line.",
    source: "const ready = true;   \nreturn ready;\n"
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "trim-single-line-trailing-whitespace-v1");
});

test("does not trim trailing whitespace when the objective forbids it", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "Do not remove trailing whitespace; preserve it",
    source: "const ready = true;   \nreturn ready;\n"
  });
  assert.equal(route.mode, "manual_review_required");
  assert.equal(route.reason, "objective_not_matched");
});

test("does not choose one deterministic repair when the objective requests two different repairs", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "Remove the debugger statement and trim trailing whitespace",
    source: "debugger;\nconst ready = true;   \n"
  });
  assert.equal(route.mode, "manual_review_required");
  assert.equal(route.repairRuleId, null);
  assert.equal(route.reason, "objective_not_matched");
});

test("routes an explicit console.debug cleanup objective without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "Remove the standalone console.debug statement",
    source: 'console.debug("temporary trace");\n'
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "remove-standalone-console-debug-v1");
});

test("routes an explicit console.log cleanup objective without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "Remove the standalone console.log statement",
    source: 'console.log("temporary trace");\n'
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "remove-standalone-console-log-v1");
});

test("never removes console statements when the objective says to preserve them", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "Do not remove console.log; preserve console.debug",
    source: 'console.log("keep");\n'
  });
  assert.equal(route.mode, "manual_review_required");
  assert.equal(route.reason, "objective_not_matched");
});

test("ambiguous console matches stay out of deterministic repair", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "Remove console.debug statements",
    source: 'console.debug("one");\nconsole.debug("two");\n'
  });
  assert.equal(route.mode, "manual_review_required");
  assert.equal(route.repairRuleId, null);
  assert.equal(route.reason, "deterministic_pattern_ambiguous");
});

test("routes Persian console.debug cleanup objectives without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "دستور console.debug را حذف کن",
    source: 'console.debug("temporary trace");\n'
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "remove-standalone-console-debug-v1");
});

test("routes Persian console.log cleanup objectives without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "دستور console.log را پاک کن",
    source: 'console.log("temporary trace");\n'
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "remove-standalone-console-log-v1");
});

test("does not remove console.log when Persian objective says to preserve it", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "console.log را حذف نکن و حفظ کن",
    source: 'console.log("keep");\n'
  });
  assert.equal(route.mode, "manual_review_required");
  assert.equal(route.reason, "objective_not_matched");
});

test("routes Persian console.info cleanup without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "دستور console.info را حذف کن",
    source: 'console.info("temporary trace");\n'
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "remove-standalone-console-info-v1");
});

test("does not remove console.info when Persian objective says preserve it", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "console.info را حذف نکن و حفظ کن",
    source: 'console.info("keep");\n'
  });
  assert.equal(route.mode, "manual_review_required");
});

test("routes Persian console.warn cleanup without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "دستور console.warn را حذف کن",
    source: 'console.warn("temporary trace");\n'
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "remove-standalone-console-warn-v1");
});

test("does not remove console.warn when Persian objective says preserve it", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "console.warn را حذف نکن و حفظ کن",
    source: 'console.warn("keep");\n'
  });
  assert.equal(route.mode, "manual_review_required");
});

test("routes Persian console.error cleanup without AI", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "دستور console.error را حذف کن",
    source: 'console.error("temporary trace");\n'
  });
  assert.equal(route.mode, "deterministic_no_ai");
  assert.equal(route.repairRuleId, "remove-standalone-console-error-v1");
});

test("does not remove console.error when Persian objective says preserve it", () => {
  const route = planIntelligenceRepairRoute({
    baseSha, targetPath,
    objective: "console.error را حذف نکن و حفظ کن",
    source: 'console.error("keep");\n'
  });
  assert.equal(route.mode, "manual_review_required");
});


test("identifies unique deterministic repair intents for queue routing", () => {
  assert.equal(selectDeterministicRepairRuleForObjective("Remove the standalone debugger statement"), "remove-standalone-debugger-v1");
  assert.equal(selectDeterministicRepairRuleForObjective("دستور console.warn را حذف کن"), "remove-standalone-console-warn-v1");
  assert.equal(selectDeterministicRepairRuleForObjective("Do not remove console.log; preserve it"), null);
  assert.equal(selectDeterministicRepairRuleForObjective("Remove debugger and trim trailing whitespace"), null);
  assert.equal(selectDeterministicRepairRuleForObjective("Investigate why the patch failed and improve the planner"), null);
});


test("every generated deterministic mission objective resolves to its exact no-AI repair rule", async () => {
  const { buildGithubNativeSelfRepairMission } = await import("./intelligence-github-native-queue.mjs");
  const cases = [
    ["standalone_debugger_statement", "scripts/example.js", "debugger;\\n", "remove-standalone-debugger-v1"],
    ["single_trailing_whitespace_line", "scripts/example.js", "const value = 1;  \\n", "trim-single-line-trailing-whitespace-v1"],
    ["single_standalone_console_debug", "scripts/example.js", 'console.debug("trace");\\n', "remove-standalone-console-debug-v1"],
    ["single_standalone_console_log", "scripts/example.js", 'console.log("trace");\\n', "remove-standalone-console-log-v1"],
    ["single_standalone_console_info", "scripts/example.js", 'console.info("trace");\\n', "remove-standalone-console-info-v1"],
    ["single_standalone_console_warn", "scripts/example.js", 'console.warn("trace");\\n', "remove-standalone-console-warn-v1"],
    ["single_standalone_console_error", "scripts/example.js", 'console.error("trace");\\n', "remove-standalone-console-error-v1"]
  ];
  for (const [code, targetPath, source, expectedRule] of cases) {
    const built = buildGithubNativeSelfRepairMission({
      baseSha, findings: [{ severity: "medium", code, targetPath, detail: "one confirmed finding" }]
    });
    assert.equal(built.skipped, false, code);
    assert.equal(built.mission.ai_required, false, code);
    assert.equal(built.mission.d1_required, false, code);
    const route = planIntelligenceRepairRoute({
      baseSha, targetPath, source, objective: built.mission.objective
    });
    assert.equal(route.mode, "deterministic_no_ai", code + ": " + built.mission.objective);
    assert.equal(route.repairRuleId, expectedRule, code);
  }
});

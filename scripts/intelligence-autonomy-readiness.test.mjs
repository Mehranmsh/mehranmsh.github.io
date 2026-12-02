import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { auditIntelligenceAutonomy } from "./intelligence-autonomy-readiness.mjs";

const requiredPaths = [
  "scripts/intelligence-agent.mjs",
  "worker.js",
  "scripts/intelligence-capabilities.mjs",
  "scripts/intelligence-executor-diagnostics.mjs",
  "scripts/intelligence-remediation-planner.mjs",
  "scripts/intelligence-checkpoint.mjs",
  "scripts/intelligence-error-quarantine.mjs",
  "scripts/intelligence-self-improvement.mjs",
  "scripts/intelligence-patch-policy.mjs",
  "scripts/intelligence-patch-generation-service.mjs",
  "scripts/intelligence-patch-artifact.mjs",
  "scripts/intelligence-private-patch-store.mjs",
  "scripts/intelligence-patch-apply.mjs",
  "scripts/intelligence-proposal-pr-runner.mjs",
  "scripts/intelligence-recovery-supervisor.cjs",
  ".github/workflows/mehran-intelligence-runner.yml"
];

test("autonomy readiness audit verifies the real repository lifecycle contracts", () => {
  const sources = requiredPaths.map((path) => ({ path, source: readFileSync(path, "utf8") }));
  sources.push({ path: "scripts/intelligence-autonomy-readiness.test.mjs", source: "test(\"readiness\")" });
  sources.push({ path: "music-studio.html", source: readFileSync("music-studio.html", "utf8") });
  const result = auditIntelligenceAutonomy(sources);
  assert.equal(result.status, "completed");
  assert.equal(result.readiness, "static_contracts_present", JSON.stringify(result.blockers));
  assert.equal(result.passedContracts, requiredPaths.length);
  assert.ok(result.testFileCount >= 1);
  assert.ok(result.applicationModules.music);
});

test("autonomy readiness audit reports missing lifecycle components instead of claiming readiness", () => {
  const result = auditIntelligenceAutonomy([
    { path: "scripts/intelligence-agent.mjs", source: "/agent/v1/tasks/next /result" }
  ]);
  assert.equal(result.status, "completed");
  assert.equal(result.readiness, "attention_required");
  assert.ok(result.blockers.some((item) => item.component === "scheduled_runner"));
  assert.ok(result.blockers.some((item) => item.component === "private_patch_storage"));
});

test("autonomy readiness audit rejects unsafe or ambiguous inventories", () => {
  assert.equal(auditIntelligenceAutonomy(null).status, "blocked");
  assert.equal(auditIntelligenceAutonomy([
    { path: "../secrets", source: "x" }
  ]).status, "blocked");
});


test("autonomy readiness reports per-module source, entrypoint, and local test evidence", () => {
  const result = auditIntelligenceAutonomy([
    { path: "index.html", source: '<main id="page-social"></main><main id="page-nexus"></main><main id="page-ai"></main>' },
    { path: "social/feed.mjs", source: "export function feed() {}" },
    { path: "social/feed.test.mjs", source: "test feed fixture" },
    { path: "nexus/catalog.mjs", source: "export function catalog() {}" },
    { path: "ai/prompt.mjs", source: "export function prompt() {}" },
    { path: "music-studio.html", source: "<main>Music</main>" },
    { path: "studio/render.mjs", source: "export function render() {}" }
  ]);
  const modules = result.applicationModuleAudit;
  assert.equal(modules.modules.social, true);
  assert.equal(modules.details.find(item => item.id === "social").sourceFileCount, 2);
  assert.equal(modules.details.find(item => item.id === "social").testFileCount, 1);
  assert.deepEqual(modules.details.find(item => item.id === "social").entrypoints, ["index.html#page-social"]);
  assert.equal(modules.details.find(item => item.id === "nexus").coverageAssessment, "coverage_not_demonstrated");
  assert.deepEqual(modules.modulesWithoutLocalTests, ["nexus", "ai", "music", "studio"]);
});


test("autonomy readiness attributes cross-module integration tests without overstating local coverage", () => {
  const result = auditIntelligenceAutonomy([
    { path: "index.html", source: '<main id="page-social"></main><main id="page-nexus"></main><main id="page-ai"></main>' },
    { path: "nexus/catalog.mjs", source: "export function catalog() {}" },
    { path: "scripts/nexus-integration.test.mjs", source: 'assert(document.querySelector("#page-nexus")); import "../index.html";' }
  ]);
  const nexus = result.applicationModuleAudit.details.find(item => item.id === "nexus");
  assert.equal(nexus.testFileCount, 0);
  assert.equal(nexus.relatedTestFileCount, 1);
  assert.equal(nexus.testEvidence, "cross_module_test_references_found");
  assert.equal(nexus.coverageAssessment, "test_files_present_review_required");
  assert.deepEqual(nexus.relatedTestFiles, ["scripts/nexus-integration.test.mjs"]);
});

test("autonomy readiness requires explicit user-data, wallet, and transaction capability boundaries", () => {
  const result = auditIntelligenceAutonomy([
    { path: "scripts/intelligence-capabilities.mjs", source: "INTELLIGENCE_CAPABILITIES validateIntelligenceCapabilityRequest user_data_access read_secrets wallet_operations" }
  ]);
  const policy = result.checks.find(item => item.id === "capability_policy");
  assert.ok(policy);
  assert.equal(policy.passed, false);
  assert.deepEqual(policy.missingMarkers, ["transaction_execution"]);
  assert.ok(result.blockers.some(item => item.component === "capability_policy"));
});

test("autonomy readiness requires the Worker to default to deterministic claims and gate AI claims", () => {
  const result = auditIntelligenceAutonomy([
    { path: "worker.js", source: 'url.searchParams.get("mode") || "deterministic" areAutomaticIntelligenceAIPatchTasksEnabled(env)' }
  ]);
  const workerPolicy = result.checks.find(item => item.id === "worker_task_claim_policy");
  assert.ok(workerPolicy);
  assert.equal(workerPolicy.passed, false);
  assert.deepEqual(workerPolicy.missingMarkers, ["ai_patch_tasks_disabled"]);
  assert.ok(result.blockers.some(item => item.component === "worker_task_claim_policy"));
});

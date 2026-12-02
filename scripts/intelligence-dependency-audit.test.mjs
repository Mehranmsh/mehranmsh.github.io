import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { auditRepositoryDependencies, auditRegressionCoverage, auditIntelligenceToolchain, auditIntelligenceSafetyBoundaries } from "./intelligence-dependency-audit.mjs";

test("dependency audit resolves local imports and reports missing local modules", () => {
  const result = auditRepositoryDependencies([
    { path: "scripts/a.mjs", source: 'import "./b.mjs"; import "./missing.mjs";' },
    { path: "scripts/b.mjs", source: 'export const value = 1;' }
  ]);
  assert.equal(result.status, "completed");
  assert.equal(result.files, 2);
  assert.equal(result.edges, 1);
  assert.deepEqual(result.unresolved, [{ from: "scripts/a.mjs", specifier: "./missing.mjs" }]);
  assert.equal(result.cycleCount, 0);
});

test("dependency audit detects cycles without following external imports", () => {
  const result = auditRepositoryDependencies([
    { path: "a.mjs", source: 'import "node:fs"; import "./b.mjs";' },
    { path: "b.mjs", source: 'export * from "./a.mjs";' }
  ]);
  assert.equal(result.edges, 2);
  assert.equal(result.cycleCount, 1);
});

test("dependency audit rejects unsafe or oversized inventories", () => {
  assert.equal(auditRepositoryDependencies([{ path: "../secret", source: "" }]).status, "blocked");
  assert.equal(auditRepositoryDependencies(new Array(5001)).status, "blocked");
});

test("regression coverage audit reports candidate source files without paired tests", () => {
  const result = auditRegressionCoverage([
    { path: "scripts/covered.mjs", source: "" },
    { path: "scripts/covered.test.mjs", source: "" },
    { path: "scripts/uncovered.mjs", source: "" },
    { path: "index.html", source: "" }
  ]);
  assert.equal(result.status, "completed");
  assert.equal(result.candidateCount, 1);
  assert.deepEqual(result.candidates, ["scripts/uncovered.mjs"]);
});

test("toolchain audit detects runner, capability, and classifier drift", () => {
  const actions = ["inspect_repository", "run_repository_tests"];
  const capabilityBlocks = actions.map((action) =>
    `  ${action}: freezeCapability({ id: "${action}", status: "active", permissionTier: "read_only", executors: ["github_actions_runner"] }),`
  ).join("\\n");
  const result = auditIntelligenceToolchain([
    { path: "scripts/intelligence-agent.mjs", source: `const allowedActions = new Set([ "${actions.join('", "')}" ]);` },
    { path: "scripts/intelligence-capabilities.mjs", source: capabilityBlocks },
    { path: "scripts/intelligence-executor-diagnostics.mjs", source: `const ACTIONS = new Set([ "${actions[0]}" ]);` }
  ]);
  assert.equal(result.status, "completed");
  assert.deepEqual(result.findings, [
    { action: "inspect_repository", code: "runner_action_missing_dispatch" },
    { action: "run_repository_tests", code: "runner_action_missing_dispatch" },
    { action: "run_repository_tests", code: "runner_action_missing_failure_classifier" }
  ]);
});

test("toolchain audit reports active actions without a runner dispatch", () => {
  const result = auditIntelligenceToolchain([
    { path: "scripts/intelligence-agent.mjs", source: readFileSync("scripts/intelligence-agent.mjs", "utf8") },
    { path: "scripts/intelligence-capabilities.mjs", source: readFileSync("scripts/intelligence-capabilities.mjs", "utf8") },
    { path: "scripts/intelligence-executor-diagnostics.mjs", source: readFileSync("scripts/intelligence-executor-diagnostics.mjs", "utf8") },
    { path: ".github/workflows/mehran-intelligence-runner.yml", source: readFileSync(".github/workflows/mehran-intelligence-runner.yml", "utf8") }
  ]);
  assert.equal(result.status, "completed");
  assert.deepEqual(result.findings, []);
});


test("toolchain audit verifies Worker scheduler and verified proposal outbox execution lanes", () => {
  const paths = ["scripts/intelligence-agent.mjs", "scripts/intelligence-capabilities.mjs", "scripts/intelligence-executor-diagnostics.mjs", ".github/workflows/mehran-intelligence-runner.yml", "worker.js", ".github/workflows/intelligence-proposal-pr-runner.yml", "scripts/intelligence-proposal-pr-runner.mjs"];
  const sources = paths.map(path => ({ path, source: readFileSync(path, "utf8") }));
  const result = auditIntelligenceToolchain(sources);
  assert.equal(result.status, "completed");
  assert.deepEqual(result.findings, []);
});

test("toolchain audit detects a missing verified proposal outbox route", () => {
  const paths = ["scripts/intelligence-agent.mjs", "scripts/intelligence-capabilities.mjs", "scripts/intelligence-executor-diagnostics.mjs", ".github/workflows/mehran-intelligence-runner.yml", "worker.js", ".github/workflows/intelligence-proposal-pr-runner.yml", "scripts/intelligence-proposal-pr-runner.mjs"];
  const sources = paths.map(path => ({ path, source: readFileSync(path, "utf8") }));
  const workflow = sources.find(item => item.path === ".github/workflows/intelligence-proposal-pr-runner.yml");
  workflow.source = workflow.source.replaceAll("scripts/intelligence-proposal-pr-runner.mjs", "scripts/missing-runner.mjs");
  const result = auditIntelligenceToolchain(sources);
  assert.ok(result.findings.some(item => item.action === "create_pull_request" && item.code === "verified_proposal_outbox_route_mismatch"));
});

test("safety boundary audit verifies blocked privileged capabilities", () => {
  const registry = [
    "read_secrets", "wallet_operations", "user_data_access", "arbitrary_shell", "merge_pull_request", "deploy", "transaction_execution"
  ].map((action) => {
    const permission = ["read_secrets", "wallet_operations", "user_data_access", "arbitrary_shell"].includes(action)
      ? 'permissionTier: "forbidden",'
      : "requiresApproval: true,";
    return action + ': freezeCapability({ status: "blocked", ' + permission + ' executors: [] }),';
  }).join("\n");
  const result = auditIntelligenceSafetyBoundaries([
    { path: "scripts/intelligence-capabilities.mjs", source: registry }
  ]);
  assert.equal(result.status, "completed");
  assert.deepEqual(result.findings, []);
});

test("safety boundary audit flags any privileged capability that becomes executable", () => {
  const registry = 'read_secrets: freezeCapability({ status: "active", permissionTier: "forbidden", executors: ["github_actions_runner"] }),';
  const result = auditIntelligenceSafetyBoundaries([
    { path: "scripts/intelligence-capabilities.mjs", source: registry }
  ]);
  assert.deepEqual(result.findings, [
    { action: "read_secrets", code: "privileged_capability_not_safely_blocked" },
    { action: "wallet_operations", code: "privileged_capability_not_safely_blocked" },
    { action: "user_data_access", code: "privileged_capability_not_safely_blocked" },
    { action: "arbitrary_shell", code: "privileged_capability_not_safely_blocked" },
    { action: "merge_pull_request", code: "privileged_capability_not_safely_blocked" },
    { action: "deploy", code: "privileged_capability_not_safely_blocked" },
    { action: "transaction_execution", code: "privileged_capability_not_safely_blocked" }
  ]);
});

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  selectPrivateInboxCandidates, normalizePrivateInboxMissionScope,
  resolvePrivateInboxMissionId, isPrivateInboxMissionPersisted
} from "./intelligence-github-native-inbox-bridge.mjs";

const repairForbidden = ["direct_source_writes","production_patch_application","unisolated_branch_creation","unverified_pull_request_creation","merge","deployment","secret_access","credential_or_token_output","wallet_data_access","wallet_operations","financial_operations","arbitrary_shell","changes_to_production_state"];

test("inbox scan window includes newer missions beyond the old maxItems*3 prefix", () => {
  const entries = Array.from({ length: 18 }, (_, index) => ({
    type: "file",
    name: `00-${String(index).padStart(2, "0")}-already-ingested.json`
  }));
  entries.push({ type: "file", name: "zz-new-repair-mission.json" });
  const selected = selectPrivateInboxCandidates(entries, { maxScanItems: 100 });
  assert.equal(selected.length, 19);
  assert.equal(selected.at(-1).name, "zz-new-repair-mission.json");
});

test("inbox scan window is bounded and ignores non-JSON or non-file entries", () => {
  const entries = [
    { type: "dir", name: "folder" },
    { type: "file", name: "readme.md" },
    ...Array.from({ length: 30 }, (_, index) => ({
      type: "file", name: `mission-${String(index).padStart(2, "0")}.json`
    }))
  ];
  const selected = selectPrivateInboxCandidates(entries, { maxScanItems: 7 });
  assert.equal(selected.length, 7);
});

test("auto-classify diagnostics become read-only before queue execution", () => {
  const mission = {
    objective: "Review repository architecture and report verified risks.",
    scope: {
      mode: "auto_classify",
      allowed_actions: ["inspect_repository", "source_security_audit", "repository_quality_check", "run_repository_tests", "propose_code_patch"],
      patch_target_path: "scripts/intelligence-remediation-planner.mjs",
      forbidden: repairForbidden
    }
  };
  const result = normalizePrivateInboxMissionScope(mission);
  assert.equal(result.ok, true);
  assert.equal(result.mode, "read_only_diagnostic");
  assert.equal(result.scope.mode, "read_only_diagnostic");
  assert.equal(result.scope.allowed_actions.includes("propose_code_patch"), false);
  assert.equal("patch_target_path" in result.scope, false);
  assert.ok(result.scope.forbidden.includes("source_changes"));
});

test("auto-classify explicit repair keeps its bounded target and proposal permission", () => {
  const mission = {
    objective: "Fix the retry classification and add a regression test for the corrected behavior.",
    scope: {
      mode: "auto_classify",
      allowed_actions: ["inspect_repository", "source_security_audit", "repository_quality_check", "run_repository_tests", "propose_code_patch"],
      patch_target_path: "scripts/intelligence-remediation-planner.mjs",
      forbidden: repairForbidden
    }
  };
  const result = normalizePrivateInboxMissionScope(mission);
  assert.equal(result.ok, true);
  assert.equal(result.mode, "bounded_app_repair");
  assert.equal(result.scope.mode, "bounded_app_repair");
  assert.equal(result.scope.allowed_actions.includes("propose_code_patch"), true);
  assert.equal(result.scope.patch_target_path, "scripts/intelligence-remediation-planner.mjs");
});

test("auto-classify change requests without an allowlisted target are rejected", () => {
  const mission = {
    objective: "Fix the retry classification and add a regression test for the corrected behavior.",
    scope: {
      mode: "auto_classify",
      allowed_actions: ["inspect_repository", "source_security_audit", "repository_quality_check", "run_repository_tests", "propose_code_patch"],
      forbidden: repairForbidden
    }
  };
  assert.deepEqual(normalizePrivateInboxMissionScope(mission), {
    ok: false,
    reason: "change_intent_requires_allowlisted_target"
  });
});


test("inbox bridge uses the schema-required mission_id", () => {
  const source = { mission_id: "mission-identity-007", objective: "Review repository." };
  assert.equal(resolvePrivateInboxMissionId(source, "fallback-name.json"), "mission-identity-007");
  assert.equal(resolvePrivateInboxMissionId({ objective: source.objective }, "fallback-name.json").length, 32);
});

import { bridgePrivateInboxToGithubNativeQueue } from "./intelligence-github-native-inbox-bridge.mjs";

test("diagnostics-only inbox bridge exits before network access or queue intake", async () => {
  let fetchCalls = 0;
  const result = await bridgePrivateInboxToGithubNativeQueue({
    token: "x".repeat(48),
    diagnosticsOnly: true,
    fetchImpl: async () => { fetchCalls++; throw new Error("network must not be called"); }
  });
  assert.equal(fetchCalls, 0);
  assert.equal(result.success, true);
  assert.equal(result.executionDisabled, true);
  assert.equal(result.reason, "diagnostics_only_execution_disabled");
  assert.equal(result.imported, 0);
});


test("inbox deduplication recognizes missions already awaiting merge", () => {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "mehran-inbox-awaiting-merge-"));
  try {
    process.chdir(root);
    const directory = join("intelligence", "github-native", "awaiting_merge");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "pending-repair.json"), JSON.stringify({
      id: "mission-already-proposed",
      inbox_name: "pending-repair.json",
      status: "awaiting_merge"
    }));
    assert.equal(isPrivateInboxMissionPersisted("mission-already-proposed", "pending-repair.json"), true);
    assert.equal(isPrivateInboxMissionPersisted("different-mission", "different-file.json"), false);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
});


test("auto-classified repair rejects test-file targets unsupported by the repair runner", () => {
  const mission = {
    objective: "Add a focused regression test to scripts/example.test.mjs for the observed contract.",
    scope: {
      mode: "auto_classify",
      patch_target_path: "scripts/example.test.mjs",
      allowed_actions: ["inspect_repository", "source_security_audit", "repository_quality_check", "run_repository_tests", "propose_code_patch"],
      forbidden: repairForbidden
    }
  };
  assert.deepEqual(normalizePrivateInboxMissionScope(mission), {
    ok: false,
    reason: "repair_target_not_supported_by_github_native_executor"
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  findStandaloneDebuggerStatements,
  resolveConfirmedGithubNativeDiagnostic
} from "./intelligence-github-native-tick.mjs";
import { buildGithubNativeSelfRepairMission } from "./intelligence-github-native-queue.mjs";
import { isBoundedGithubNativeRepairMission } from "./intelligence-github-native-repair-runner.mjs";

test("self-healing evidence chain carries one detected source defect through same-SHA confirmation into an eligible bounded mission", () => {
  const baseSha = "b".repeat(40);
  const targetPath = "scripts/self-healing-fixture.js";
  const source = "debugger;\nexport const fixtureValue = 42;\n";
  const sourceSha256 = createHash("sha256").update(source).digest("hex");

  // Use the production scanner, not a hand-authored finding.
  const detected = findStandaloneDebuggerStatements(
    [targetPath],
    path => {
      assert.equal(path, targetPath);
      return source;
    }
  );
  assert.equal(detected.length, 1);
  assert.equal(detected[0].targetPath, targetPath);

  const rootCauseKey = "finding:standalone_debugger_statement";
  const findingCodes = ["standalone_debugger_statement"];
  const digest = createHash("sha256").update(JSON.stringify({
    baseSha, rootCauseKey, findingCodes, paths: [targetPath], targetPath
  })).digest("hex");
  const taskResult = {
    executed: true,
    status: "completed",
    result: {
      success: true,
      evidence: {
        baseSha,
        files: [{ path: targetPath, sha256: sourceSha256 }],
        diagnostic: { rootCauseKey, targetPath, findingCodes, digest },
        verification: {
          status: "confirmed",
          checks: [{
            path: targetPath,
            ruleId: "remove-standalone-debugger-v1",
            matchedCount: 1,
            sourceSha256,
            passed: true
          }]
        }
      }
    }
  };
  const findings = detected.map(item => ({
    severity: "medium",
    code: "standalone_debugger_statement",
    targetPath: item.targetPath
  }));

  const verification = resolveConfirmedGithubNativeDiagnostic(taskResult, {
    baseSha,
    findings
  });
  assert.equal(verification?.status, "confirmed");
  assert.equal(verification?.base_sha, baseSha);
  assert.equal(verification?.target_path, targetPath);
  assert.equal(verification?.finding_code, "standalone_debugger_statement");

  const planned = buildGithubNativeSelfRepairMission({
    baseSha,
    findings,
    runId: "self-healing-fixture-run",
    diagnosticVerification: verification
  });
  assert.equal(planned.skipped, false);
  assert.equal(planned.mission.mode, "bounded_app_repair");
  assert.equal(planned.mission.scope.patch_target_path, targetPath);
  assert.equal(planned.mission.scope.deterministic_rule_id, "remove-standalone-debugger-v1");
  assert.equal(planned.mission.ai_required, false);
  assert.equal(planned.mission.d1_required, false);
  assert.equal(isBoundedGithubNativeRepairMission(planned.mission), true);

  // The same evidence must not authorize a mission on a different commit.
  const staleBaseMission = {
    ...planned.mission,
    base_sha: "c".repeat(40)
  };
  assert.equal(isBoundedGithubNativeRepairMission(staleBaseMission), false);

  // Test files are not eligible production repair targets.
  assert.deepEqual(findStandaloneDebuggerStatements(
    ["scripts/self-healing-fixture.test.mjs"],
    () => "debugger;\n"
  ), []);
});

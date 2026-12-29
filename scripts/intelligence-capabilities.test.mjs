import test from "node:test";
import "./intelligence-scheduler-diagnostics.test.mjs";
import "./intelligence-scheduler-claim-d1.test.mjs";
import "./intelligence-task-next-error-classifier.test.mjs";
import "./intelligence-mission-generator-policy.test.mjs";
import "./intelligence-mission-generator-d1.test.mjs";
import "./intelligence-self-improvement.test.mjs";
import "./intelligence-ai-budget-policy.test.mjs";
import { applyValidatedPatchInMemory, readBoundedResponse } from "./intelligence-patch-apply.mjs";
import { buildIntelligenceInspectionExcerpt, INTELLIGENCE_INSPECTION_EXCERPT_POLICY } from "./intelligence-inspection-excerpts.mjs";
import { resolveExistingInspectionPath } from "./intelligence-inspection-path-resolution.mjs";
import { buildDeterministicRoutinePlan } from "./intelligence-routine-planner.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validatePatchProposal, PATCH_PROPOSAL_POLICY, isAllowedPatchPath, isAllowedInspectionPath } from "./intelligence-patch-policy.mjs";
import { createPatchArtifactRecord, verifyPatchArtifactRecord } from "./intelligence-patch-artifact.mjs";
import { storePrivatePatchArtifact, verifyPrivatePatchArtifactAtPath, getVerifiedPrivatePatchArtifactAtPath, getPrivatePatchArtifactPath, PRIVATE_PATCH_ARTIFACT_STORE_POLICY } from "./intelligence-private-patch-store.mjs";
import { buildPatchGenerationPrompt, validateGeneratedPatch, PATCH_GENERATION_POLICY } from "./intelligence-patch-generation.mjs";
import { generatePatchArtifact, PATCH_GENERATION_SERVICE_POLICY, canonicalizeAppendOnlyHunkHeader } from "./intelligence-patch-generation-service.mjs";
import { nextWorkersAIDailyResetAt, isWorkersAIDailyQuotaCircuitOpen } from "./intelligence-ai-quota.mjs";
import { isAutomaticIntelligenceAIEnabled, areAutomaticIntelligenceAIPatchTasksEnabled } from "./intelligence-ai-policy.mjs";
import { discardFindingsWithUnknownEvidencePaths, validateRepositoryAnalysis } from "./intelligence-analysis-validation.mjs";
import {
  INTELLIGENCE_CAPABILITIES,
  INTELLIGENCE_ACTION_TYPES,
  PREAPPROVED_INTELLIGENCE_ACTION_TYPES,
  getIntelligenceCapability,
  validateIntelligenceCapabilityRequest
} from "./intelligence-capabilities.mjs";

import "./intelligence-remediation-planner.test.mjs";
const workerSource = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const aiBudgetStoreSource = readFileSync(new URL("./intelligence-ai-budget-github-store.mjs", import.meta.url), "utf8");
const indexSource = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const runnerSource = readFileSync(new URL("../.github/workflows/mehran-intelligence-runner.yml", import.meta.url), "utf8");
const wranglerSource = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const githubApiRetrySource = readFileSync(new URL("./intelligence-github-api-retry.mjs", import.meta.url), "utf8");
const inspectionPolicySource = readFileSync(new URL("./intelligence-inspection-policy.mjs", import.meta.url), "utf8");
const proposalRunnerSource = readFileSync(new URL("./intelligence-proposal-pr-runner.mjs", import.meta.url), "utf8");
const analysisValidationSource = readFileSync(new URL("./intelligence-analysis-validation.mjs", import.meta.url), "utf8");
const agentSource = readFileSync(new URL("./intelligence-agent.mjs", import.meta.url), "utf8");
const proposalWorkflowSource = readFileSync(new URL("../.github/workflows/intelligence-proposal-pr-runner.yml", import.meta.url), "utf8");
const routinePlannerSource = readFileSync(new URL("./intelligence-routine-planner.mjs", import.meta.url), "utf8");
const scheduledStart = workerSource.indexOf("async scheduled(controller, env, ctx)");
const scheduledEnd = workerSource.indexOf("async fetch(request, env)", scheduledStart);
assert.ok(scheduledStart >= 0 && scheduledEnd > scheduledStart, "Worker scheduled handler must be locatable");
const workerSchedulerSource = workerSource.slice(scheduledStart, scheduledEnd);

test("patch-generation provider failures preserve only sanitized diagnostics", () => {
  const patchGenerationStart = workerSource.indexOf('purpose: "patch_generation"');
  const patchGenerationEnd = workerSource.indexOf('if (!generated.ok)', patchGenerationStart);
  assert.ok(patchGenerationStart >= 0 && patchGenerationEnd > patchGenerationStart);
  const patchGenerationSource = workerSource.slice(patchGenerationStart, patchGenerationEnd);
  assert.match(patchGenerationSource, /Array\.isArray\(error\?\.providerAttempts\)/);
  assert.match(patchGenerationSource, /sanitizeIntelligenceProviderAttempts\(providerAttempts\)/);
  assert.match(patchGenerationSource, /recordIntelligenceAIProviderDiagnostics\(env, body\.requestId, providerAttempts\)/);
  assert.match(patchGenerationSource, /stage: "patch_generation_provider"/);
  assert.doesNotMatch(patchGenerationSource, /error\.message|error\.stack|Authorization|Bearer /);
});

test("automatic Workers AI requires explicit opt-in and enables the bounded deployment gate", () => {
  assert.equal(isAutomaticIntelligenceAIEnabled({}), false);
  assert.match(runnerSource, /MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: \\$\\{\\{ vars\\.MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED \\|\\| 'false' \\}\\}/);
  assert.match(wranglerSource, /"MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED": "true"/);
  assert.equal(isAutomaticIntelligenceAIEnabled({ MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: "TRUE" }), false);
  assert.equal(isAutomaticIntelligenceAIEnabled({ MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: "true" }), true);
  assert.match(runnerSource, /MEHRAN_INTELLIGENCE_AI_TASKS_ENABLED: \\$\\{\\{ vars\\.MEHRAN_INTELLIGENCE_AI_TASKS_ENABLED \\|\\| 'false' \\}\\}/);
  assert.equal(areAutomaticIntelligenceAIPatchTasksEnabled({
    MEHRAN_INTELLIGENCE_AI_TASKS_ENABLED: "true",
    MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: "true"
  }), true);
  assert.match(workerSource, /options\?\.automatic === true && !isAutomaticIntelligenceAIEnabled\(env\)/);
  assert.match(runnerSource, /areAutomaticIntelligenceAIPatchTasksEnabled\(process\.env\)/);
  assert.match(workerSource, /automatic: true/);
});

test("Workers AI inference failures expose only bounded sanitized diagnostics to the private runner", () => {
  assert.match(workerSource, /const diagnostic = safeWorkersAIErrorDetails\(err\)/);
  assert.match(workerSource, /stage:"workers_ai_inference"/);
  assert.match(workerSource, /fallback\(failureReason, detail\)/);
  assert.match(workerSource, /noProviderConfigured \? "ai_binding_unavailable"/);
  assert.match(workerSource, /onlyQuotaBlocked \? "daily_ai_budget_unavailable"/);
  assert.match(runnerSource, /payload\.diagnostic\.stage === "workers_ai_inference"/);
  assert.ok(runnerSource.includes('causeMessage: String(diagnostic.causeMessage || "").replace('));
  assert.match(runnerSource, /providerAttempts: \(Array\.isArray\(diagnostic\.providerAttempts\) \? diagnostic\.providerAttempts : \[\]\)\.slice\(0, 4\)\.map/);
  assert.match(runnerSource, /const providers = new Set\(\["cloudflare", "groq", "gemini", "openrouter", "policy"\]\)/);
  assert.match(runnerSource, /const reasons = new Set\(\["not_configured", "daily_quota_circuit_open", "budget_reservation_error", "daily_quota", "quota_or_rate_limit", "authentication_failed", "provider_error", "non_free_model_blocked"\]\)/);
  assert.match(runnerSource, /errorMessage: safeMessage\(item\?\.errorMessage\)/);
  assert.match(runnerSource, /causeMessage: safeMessage\(item\?\.causeMessage\)/);
  assert.match(runnerSource, /Bounded safe diagnostic:/);
  assert.doesNotMatch(runnerSource, /console\.log\([^\n]*payload\.diagnostic[^\n]*requestBody/);
});

test("patch-generation provider diagnostics survive the authenticated runner boundary", () => {
  assert.match(runnerSource, /payload\.diagnostic\.stage === "patch_generation_provider"/);
  assert.match(runnerSource, /sanitizeIntelligenceProviderAttempts\(payload\.diagnostic\.providerAttempts\)/);
  const branchStart = runnerSource.indexOf('payload.diagnostic.stage === "patch_generation_provider"');
  const branchEnd = runnerSource.indexOf('payload.diagnostic.stage === "analysis_validation"', branchStart);
  assert.ok(branchStart >= 0 && branchEnd > branchStart);
  const branch = runnerSource.slice(branchStart, branchEnd);
  assert.match(branch, /stage: "patch_generation_provider"/);
  assert.match(branch, /code: "model_request_failed"/);
  assert.doesNotMatch(branch, /payload\.error|error\.message|error\.stack|requestBody|Authorization|Bearer /);
});

test("objective report-shape diagnostics are preserved in sanitized runner evidence", () => {
  assert.ok(runnerSource.includes("objectiveReportShapes: Object.entries("));
  for (const shape of [
    "report_missing", "invalid_report_json", "objective_verification_missing",
    "objective_verification_invalid", "reason_missing", "reason_explicit_not_recorded",
    "reason_invalid", "reason_present"
  ]) {
    assert.ok(runnerSource.includes('"'+shape+'"'), "runner must preserve the "+shape+" aggregate");
  }
  assert.ok(runnerSource.includes("Number.isSafeInteger(count) && count >= 0 ? count : 0"));
  assert.ok(runnerSource.includes("!Array.isArray(data.attentionRequiredDiagnostics.objectiveReportShapes)"));
});

test("semantic analysis validation diagnostics are allowlisted and persisted into private task results", () => {
  assert.ok(runnerSource.includes('payload.diagnostic.stage === "analysis_validation"'));
  assert.ok(runnerSource.includes('"quote_mismatch"'));
  assert.ok(runnerSource.includes('"unknown_evidence_path"'));
  assert.ok(runnerSource.includes('field: allowedFields.has(diagnostic.field) ? diagnostic.field : null'));
  assert.ok(runnerSource.includes('const safeDiagnostic = {'));
  assert.ok(runnerSource.includes('failureCode === "http_conflict_or_stale_claim" && retryable'));
  assert.ok(runnerSource.includes('detail.stage === "patch_request_validation"'));
  assert.ok(runnerSource.includes('detail.stage === "patch_generation"'));
  assert.ok(runnerSource.includes('failureCode: normalizedFailureCode,'));
  assert.ok(runnerSource.includes('httpStatusLabel: httpStatus ? "HTTP " + httpStatus : null'));
  assert.ok(runnerSource.includes('result = (\`Bounded runner failed: \${diagnostic}. Safe diagnostic: \${JSON.stringify(safeDiagnostic)}\`)'));
  assert.doesNotMatch(runnerSource, /result = \`Bounded runner failed: \${diagnostic}\`/);
  assert.ok(runnerSource.includes('.slice(0, 3000)'));
  const diagnosticBranch = runnerSource.slice(
    runnerSource.indexOf('payload.diagnostic.stage === "analysis_validation"'),
    runnerSource.indexOf('payload.diagnostic.stage === "budget_reservation"')
  );
  assert.doesNotMatch(diagnosticBranch, /message|excerpt|quoteText|sourceCode/i);
});

test("upstream HTTP 5xx failures receive bounded retries while persistent Workers AI failures remain non-retryable", () => {
  assert.match(runnerSource, /const isWorkersAIInferenceFailure = detail\.stage === "workers_ai_inference"/);
  assert.match(runnerSource, /retryable = !isWorkersAIInferenceFailure && \(/);
  assert.match(runnerSource, /Workers AI inference failure is recorded as non-retryable/);
  assert.match(runnerSource, /upstreamHttpStatus >= 500 && upstreamHttpStatus <= 599/);
  assert.match(runnerSource, /upstreamHttpStatus === 408 \|\| upstreamHttpStatus === 429/);
  assert.match(runnerSource, /transientHttpFailure/);
  assert.match(runnerSource, /const fetchGitHubWithRetry = \(url, label\) => fetchGitHubReadWithRetry/);
  assert.match(runnerSource, /fetchGitHubReadWithRetry\(\{/);
  assert.match(githubApiRetrySource, /new Set\(\[429, 502, 503, 504\]\)/);
  assert.match(githubApiRetrySource, /maxAttempts/);
  assert.match(githubApiRetrySource, /parseRetryAfter/);
  assert.match(githubApiRetrySource, /error\.status = status/);
  assert.match(runnerSource, /error\?\.name === "TimeoutError" \|\| error\?\.name === "AbortError"/);
  assert.match(runnerSource, /detail\.httpStatus \?\? detail\.status/);
  assert.match(runnerSource, /network_transport/);
  assert.match(runnerSource, /transientTransportFailure/);
  assert.match(runnerSource, /allowedTransportCodes\.has\(error\?\.code\)/);
});

test("bounded inspection serialization preserves a schema-valid semantic analysis", () => {
  const serializerStart = runnerSource.indexOf("function serializeBoundedResult");
  const serializerEnd = runnerSource.indexOf('for (let count = 0;', serializerStart);
  const serializer = runnerSource.slice(serializerStart, serializerEnd);
  assert.match(serializer, /analysis: compactAnalysis/);
  assert.match(serializer, /findings: \[\]/);
  assert.match(serializer, /Semantic findings were compacted/);
  assert.match(serializer, /bounded\.length > maxChars/);
  assert.match(serializer, /item\?\.rootCause/);
});

test("semantic inspection selects deterministic path-aware source windows instead of file prefixes", () => {
  const anchor = 'if (path === "/agent/v1/repository/analyze"';
  const source = "prefix ".repeat(900) + "\\n" + anchor + " && ownerOrchestrationRoute" +
    "middle ".repeat(900) + "\\nif (path === \"/agent/v1/tasks/next\")";
  const excerpt = buildIntelligenceInspectionExcerpt("worker.js", source);
  assert.ok(excerpt.includes(anchor));
  assert.ok(excerpt.includes('if (path === "/agent/v1/tasks/next")'));
  assert.ok(excerpt.length <= INTELLIGENCE_INSPECTION_EXCERPT_POLICY.maxCharsPerFile);
  assert.equal(excerpt, buildIntelligenceInspectionExcerpt("worker.js", source));
  assert.equal(buildIntelligenceInspectionExcerpt("worker.js", source, 0), "");
  assert.equal(INTELLIGENCE_INSPECTION_EXCERPT_POLICY.selection, "deterministic_path_aware_source_windows");
  assert.equal(INTELLIGENCE_INSPECTION_EXCERPT_POLICY.sourceExecution, false);
});

test("semantic inspection falls back to a bounded prefix only when no path anchors exist", () => {
  const source = "x".repeat(5000);
  assert.equal(buildIntelligenceInspectionExcerpt("unknown-path", source, 640), "x".repeat(640));
  assert.equal(buildIntelligenceInspectionExcerpt("unknown-path", ""), "");
});

test("deterministic task claims include inspection and fixed tests but exclude AI patch generation", () => {
  const claimStart = workerSource.indexOf('if (path === "/agent/v1/tasks/next" && method === "GET")');
  const claimEnd = workerSource.indexOf("const checkpointMatch", claimStart);
  assert.ok(claimStart >= 0 && claimEnd > claimStart);
  const claim = workerSource.slice(claimStart, claimEnd);
  assert.match(claim, /const claimMode = url\.searchParams\.get\("mode"\) \|\| "all"/);
  assert.match(claim, /claimMode === "deterministic"/);
  assert.match(claim, /claimMode === "patch-proposals-only"/);
  assert.match(claim, /\? "'repository_quality_check','service_health_report','source_security_audit','inspect_repository','run_repository_tests'"/);
  assert.match(claim, /: claimMode === "all"/);
  assert.match(claim, /\? "'propose_code_patch'"/);
  assert.match(claim, /"SELECT t\.id,t\.status,t\.work_package_id[\s\S]*claimableActionTypes/);
});

test("optional AI tasks are deferred without blocking required deterministic work or claiming success", () => {
  const quiescentStart = workerSource.indexOf("function isIntelligenceReportQuiescent");
  const quiescentEnd = workerSource.indexOf("export default", quiescentStart);
  const quiescent = workerSource.slice(quiescentStart, quiescentEnd);
  assert.match(quiescent, /\boptionalQueued\b/);
  assert.match(quiescent, /counts\.queued <= counts\.blockedDependencies \+ optionalQueued/);

  const snapshotStart = workerSource.indexOf("async function refreshIntelligenceWorkPackageSnapshot");
  const snapshotEnd = workerSource.indexOf("async function ensureIntelligenceSchedulerRunsTable", snapshotStart);
  const snapshot = workerSource.slice(snapshotStart, snapshotEnd);
  assert.match(snapshot, /packageScope\.optionalActions/);
  assert.match(snapshot, /optionalActions\.includes\(task\.action_type\)/);
  assert.match(snapshot, /areRequiredIntelligenceTasksComplete\(\{ total: counts\.total, completed: counts\.completed, optionalPendingCount: optionalPendingTasks\.length \}\)/);
  assert.match(snapshot, /counts\.queued - counts\.optionalQueued > counts\.blockedDependencies/);
  assert.match(snapshot, /allRequiredCompleted && optionalPendingTasks\.length === 0 && objectiveVerification\.verified/);
  assert.match(snapshot, /deferredOptionalActions/);

  const planner = workerSource.slice(workerSource.indexOf("scope.acceptanceCriteria = objectiveCriteria.criteria"));
  assert.match(planner, /scope\.optionalActions = normalizedTasks\.some\(task =>\s*task\.actionType === "propose_code_patch" && task\.deterministicOnly !== true\s*\)/);
  assert.match(workerSource, /scope\.optionalActions may contain only the explicitly authorized optional AI patch capability/);

  const packageRouteStart = workerSource.indexOf('if (packageMatch && method === "GET")');
  const packageRouteEnd = workerSource.indexOf('if (path === "/agent/v1/tasks/next"', packageRouteStart);
  const packageRoute = workerSource.slice(packageRouteStart, packageRouteEnd);
  assert.match(packageRoute, /const optionalPendingTasks = rows\.filter/);
  assert.match(packageRoute, /counts\.optionalQueued = optionalPendingTasks\.filter/);
  assert.match(packageRoute, /areRequiredIntelligenceTasksComplete\(\{ total: counts\.total, completed: counts\.completed, optionalPendingCount: optionalPendingTasks\.length \}\)/);
  assert.match(packageRoute, /allRequiredCompleted && optionalPendingTasks\.length === 0 && objectiveVerification\.verified/);
});

test("symbolic app inventory requests resolve to a fixed six-file allowlisted slice", () => {
  const inspectStart = runnerSource.indexOf('if (task.actionType === "inspect_repository")');
  const inspectEnd = runnerSource.indexOf('if (task.actionType === "source_security_audit")', inspectStart);
  assert.ok(inspectStart >= 0 && inspectEnd > inspectStart);
  const inspect = runnerSource.slice(inspectStart, inspectEnd);
  assert.match(inspect, /requestedPaths\.includes\("@app-inventory"\)/);
  assert.match(inspect, /requestedPaths\.length !== 1/);
  assert.match(inspect, /"scripts\/intelligence-agent\.mjs"/);
  assert.match(inspect, /"scripts\/intelligence-patch-policy\.mjs"/);
  assert.match(inspect, /fixed six-file core slice/);
  assert.match(routinePlannerSource, /paths: \["@app-inventory"\]/);
});

test("repository inspection is fully deterministic and does not call the semantic AI endpoint", () => {
  const inspectStart = runnerSource.indexOf('if (task.actionType === "inspect_repository")');
  const inspectEnd = runnerSource.indexOf('if (task.actionType === "source_security_audit")', inspectStart);
  assert.ok(inspectStart >= 0 && inspectEnd > inspectStart);
  const inspect = runnerSource.slice(inspectStart, inspectEnd);
  assert.ok(inspect.includes("bounded_read_only_repository_inspection"));
  assert.ok(inspect.includes("blobSha,"));
  assert.ok(inspect.includes('execFileSync("git", ["cat-file", "blob", blobSha]'));
  assert.ok(inspect.includes('execFileSync("git", ["rev-parse", blobSpec]'));
  assert.ok(inspect.includes("lineCount:"));
  assert.ok(inspect.includes("symbols:"));
  assert.ok(inspect.includes("Deterministic repository inventory completed"));
  assert.ok(inspect.includes("No model inference or semantic review was used."));
  assert.doesNotMatch(inspect, /orchestratorToken|repository\/analyze|ownerHeaders|request\(/);
  assert.match(workerSource, /inspect_repository_inventory_only/);
  assert.match(workerSource, /inspect_repository_schema/);
});

test("runner resumes a durable completed result checkpoint without repeating execution", () => {
  assert.ok(runnerSource.includes('savedCheckpoint.phase === "result_ready"'));
  assert.ok(runnerSource.includes('savedCheckpoint.actionType === task.actionType'));
  assert.ok(runnerSource.includes('savedCheckpoint.result.length <= 3000'));
  assert.ok(runnerSource.includes('resumedFromCheckpoint = true'));
  assert.ok(runnerSource.includes('task will not be repeated') || runnerSource.includes('execution will not be repeated'));
  assert.ok(runnerSource.includes('phase: "result_ready"'));
  assert.ok(runnerSource.includes('resultSha256: createHash("sha256").update(result).digest("hex")'));
  assert.ok(runnerSource.includes('saved.checkpointSaved !== true'));
  assert.ok(workerSource.includes('checkpointBytes > 4096'));
});

test("all eight active capabilities are registered with their permission tiers", () => {
  const expected = [
    "project_status_report",
    "social_metrics_report",
    "service_health_report",
    "repository_quality_check",
    "source_security_audit",
    "inspect_repository",
    "run_repository_tests",
    "propose_code_patch"
  ];
  assert.deepEqual(INTELLIGENCE_ACTION_TYPES, expected);
  assert.deepEqual(PREAPPROVED_INTELLIGENCE_ACTION_TYPES, expected);
  for (const id of expected) {
    const item = getIntelligenceCapability(id);
    const isolated = id === "run_repository_tests";
    const proposal = id === "propose_code_patch";
    assert.equal(item.status, "active");
    assert.equal(item.permissionTier, proposal ? "proposal_only" : isolated ? "isolated_ci" : "read_only");
    assert.equal(item.requiresApproval, false);
    assert.ok(Object.isFrozen(item.executors));
    const input = id === "inspect_repository"
      ? { paths: ["@app-inventory"] }
      : isolated ? { baseSha: "a".repeat(40) }
      : proposal ? { baseSha: "c".repeat(40), objective: "Add a regression test for a safe parser boundary", targetPath: "scripts/intelligence-capabilities.test.mjs" } : {};
    assert.equal(validateIntelligenceCapabilityRequest(id, input).ok, true);
  }
});

test("fixed repository tests are active only through the isolated GitHub runner", () => {
  const capability = getIntelligenceCapability("run_repository_tests");
  assert.equal(capability.status, "active");
  assert.equal(capability.permissionTier, "isolated_ci");
  assert.equal(capability.requiresApproval, false);
  assert.equal(capability.autonomous, true);
  assert.deepEqual(capability.executors, ["github_actions_runner"]);
  assert.equal(validateIntelligenceCapabilityRequest("run_repository_tests", { baseSha: "b".repeat(40) }).ok, true);
  assert.equal(validateIntelligenceCapabilityRequest("run_repository_tests", { baseSha: "not-a-commit" }).ok, false);
  assert.equal(validateIntelligenceCapabilityRequest("run_repository_tests", { baseSha: "b".repeat(40), command: "echo unsafe" }).code, "unknown_input_field");
  assert.equal(validateIntelligenceCapabilityRequest("propose_code_patch", { baseSha: "c".repeat(40), objective: "Add a regression test for a safe parser boundary", targetPath: "scripts/intelligence-capabilities.test.mjs" }).ok, true);
  assert.equal(validateIntelligenceCapabilityRequest("propose_code_patch", { objective: "Add a regression test for a safe parser boundary" }).code, "missing_required_field");
  assert.equal(validateIntelligenceCapabilityRequest("propose_code_patch", { baseSha: "invalid", objective: "Add a regression test for a safe parser boundary", targetPath: "scripts/intelligence-capabilities.test.mjs" }).code, "invalid_input_value");
  assert.match(workerSource, /validPatchBaseSha/);
  assert.match(workerSource, /actionType === "run_repository_tests"/);
  assert.match(workerSource, /report\.mode !== "isolated_fixed_repository_test"/);
  assert.match(workerSource, /before\.action_payload/);
  assert.match(workerSource, /expectedPayload\.baseSha !== parsedReport\.baseSha/);
  assert.match(runnerSource, /if \(task\.actionType === "run_repository_tests"\)/);
  assert.match(runnerSource, /function runFixedRepositoryTests\(task\)/);
  assert.match(runnerSource, /node --check worker\.js/);
  assert.match(runnerSource, /"--network", "none"/);
  assert.match(runnerSource, /"--read-only"/);
  assert.match(runnerSource, /"--cap-drop", "ALL"/);
  assert.match(runnerSource, /"--security-opt", "no-new-privileges"/);
  assert.match(runnerSource, /"--memory", "768m"/);
  assert.match(runnerSource, /"--cpus", "1"/);
  assert.match(runnerSource, /"--pids-limit", "64"/);
  const dockerArgsStart = runnerSource.indexOf("const args = [", runnerSource.indexOf("function runFixedRepositoryTests"));
  const dockerArgsEnd = runnerSource.indexOf('spawnSync("docker", args', dockerArgsStart);
  assert.ok(dockerArgsStart >= 0 && dockerArgsEnd > dockerArgsStart);
  assert.doesNotMatch(runnerSource.slice(dockerArgsStart, dockerArgsEnd), /--env|["']-e["']/);
  assert.doesNotMatch(runnerSource, /"--network", "host"/);
});

test("executor metadata matches the actual Worker and GitHub Actions routing", () => {
  const expected = {
    project_status_report: ["cloudflare_worker_scheduler"],
    social_metrics_report: ["cloudflare_worker_scheduler"],
    service_health_report: ["cloudflare_worker_scheduler", "github_actions_runner"],
    repository_quality_check: ["cloudflare_worker_scheduler", "github_actions_runner"],
    source_security_audit: ["github_actions_runner"],
    inspect_repository: ["github_actions_runner"],
    run_repository_tests: ["github_actions_runner"],
    propose_code_patch: ["github_actions_runner"]
  };
  for (const [id, executors] of Object.entries(expected)) {
    assert.deepEqual(getIntelligenceCapability(id).executors, executors, id);
  }

  assert.match(workerSchedulerSource, /action_type IN \('project_status_report','social_metrics_report'\)/);
  assert.match(workerSchedulerSource, /action_type IN \('service_health_report','repository_quality_check'\)/);
  assert.doesNotMatch(workerSchedulerSource, /t\.action_type IN \([^)]*(?:source_security_audit|inspect_repository|propose_code_patch)/, "Worker scheduler must not claim GitHub-only task types");
  assert.match(workerSource, /action_type IN \('repository_quality_check','service_health_report','source_security_audit','inspect_repository','run_repository_tests','propose_code_patch'\)/);
  assert.match(runnerSource, /if \(task\.actionType === "inspect_repository"\)/);
  assert.match(runnerSource, /if \(task\.actionType === "run_repository_tests"\)/);
  assert.match(runnerSource, /function runFixedRepositoryTests\(task\)/);

  const runnerActions = runnerSource.match(/const capabilityActions = \[([^\]]+)\]/);
  assert.ok(runnerActions, "GitHub runner must declare its action allowlist");
  assert.deepEqual(
    [...runnerActions[1].matchAll(/"([a-z_]+)"/g)].map(match => match[1]),
    ["service_health_report", "repository_quality_check", "source_security_audit", "inspect_repository", "propose_code_patch"]
  );
});

test("security audit gathers bounded evidence from fixed official research sources", () => {
  for (const url of [
    "https://docs.github.com/en/actions/security-guides/security-hardening-for-github-actions",
    "https://developers.cloudflare.com/workers-ai/",
    "https://owasp.org/www-project-top-10-for-large-language-model-applications/"
  ]) assert.ok(runnerSource.includes(url), `missing official source: ${url}`);
  assert.match(runnerSource, /redirect: "error"/);
  assert.match(runnerSource, /AbortSignal\.timeout\(12000\)/);
  assert.match(runnerSource, /totalBytes > 500000/);
  assert.match(runnerSource, /contentTreatedAsUntrustedData: true/);
  assert.match(runnerSource, /Promise\.all\(officialGuidanceSources\.map\(readOfficialGuidance\)\)/);
  assert.match(runnerSource, /research: \{ sourceCount: researchSources\.length/);
  assert.match(runnerSource, /fixed official documentation URLs/);
});

test("runner does not create an automatic self-assessment follow-up", () => {
  assert.doesNotMatch(runnerSource, /selfImprovementPackageId/);
  assert.doesNotMatch(runnerSource, /mehran-intelligence-self-improvement-evidence-review-v1/);
  assert.doesNotMatch(runnerSource, /request\("\/agent\/v1\/missions\/plan"/);
});

test("repository inspection report file-size limits stay aligned across Worker and Runner", () => {
  assert.match(workerSource, /file\.bytes > 700000/);
  assert.match(runnerSource, /file\.size > 700000/);
  assert.match(runnerSource, /file\.bytes > 700000/);
});

test("AI mission planner uses JSON mode and extracts one complete balanced object", () => {
  const start = workerSource.indexOf("function extractIntelligenceJsonObject(raw)");
  const plannerStart = workerSource.indexOf("async function planIntelligenceMission(env, input)");
  const plannerEnd = workerSource.indexOf("export function verifyIntelligenceReport", plannerStart);
  assert.ok(start >= 0 && plannerStart > start && plannerEnd > plannerStart);
  const planner = workerSource.slice(plannerStart, plannerEnd);
  assert.match(planner, /jsonMode: true, temperature: 0, maxTokens: 1200/);
  assert.match(planner, /INTELLIGENCE_MISSION_PLANNER_JSON_REJECTED/);
  assert.match(planner, /failureKind: "complete_object_not_found"/);
  assert.match(planner, /failureKind: "json_syntax_error"/);
  assert.match(planner, /responseChars: modelResponse.length/);
  assert.match(planner, /parsePosition: positionMatch \? Number\(positionMatch\[1\]\) : null/);
  assert.match(planner, /runIntelligenceAI\(env/);
  assert.match(planner, /extractIntelligenceJsonObject\(modelResponse\)/);
  assert.match(planner, /repositoryBaseSha/);
  assert.match(planner, /commits\/main/);
  assert.match(planner, /baseSha copied exactly from the immutable repository SHA above/);
  assert.match(workerSource, /bindTrustedIntelligenceMissionBaseSha\(item, repositoryBaseSha\)/);
  assert.match(workerSource.slice(start, plannerStart), /if \(depth === 0 && start >= 0\) return text\.slice\(start, index \+ 1\)/);
  assert.match(workerSource.slice(start, plannerStart), /if \(escaped\) escaped = false/);
  assert.match(workerSource.slice(start, plannerStart), /raw.length > 12000/);
});

test("AI planner strips schema-optional fields that are invalid for another action", () => {
  assert.match(workerSource, /const normalizedTasks = plan\.tasks\.map\(item =>/);
  assert.match(workerSource, /normalized\.paths = normalizeInspectionPaths\(normalized\.paths\)/);
  assert.match(workerSource, /else \{\s*delete normalized\.paths;/);
  assert.match(workerSource, /bindTrustedIntelligenceMissionBaseSha\(item, repositoryBaseSha\)/);
  assert.match(workerSource, /if \(normalized\.actionType !== "propose_code_patch"\) \{ delete normalized\.objective; delete normalized\.targetPath; \}/);
  assert.match(workerSource, /const acceptedTaskIds = new Set\(\)/);
  assert.match(workerSource, /acceptedTaskIds\.has\(dep\)/);
  assert.match(workerSource, /seenDependencies\.has\(dep\)/);
  assert.match(workerSource, /acceptedTaskIds\.add\(normalized\.taskId\)/);
  assert.match(workerSource, /tasks: normalizedTasks/);
});

test("pull request creation is active only through the dedicated verified proposal outbox", () => {
  const capability = getIntelligenceCapability("create_pull_request");
  assert.equal(capability.status, "active");
  assert.equal(capability.permissionTier, "branch_scoped_write");
  assert.equal(capability.executionMode, "verified_proposal_outbox");
  assert.equal(capability.requiresApproval, false);
  assert.equal(capability.autonomous, true);
  assert.deepEqual(capability.executors, ["github_actions_runner"]);
  assert.equal(INTELLIGENCE_ACTION_TYPES.includes("create_pull_request"), false);
  assert.equal(PREAPPROVED_INTELLIGENCE_ACTION_TYPES.includes("create_pull_request"), false);
  assert.equal(validateIntelligenceCapabilityRequest("create_pull_request", {}).code, "missing_required_field");
});

test("verified merge and deployment remain guarded while secrets, wallet and arbitrary shell stay blocked", () => {
  for (const id of ["merge_pull_request", "deploy"]) {
    assert.equal(getIntelligenceCapability(id).status, "active");
    assert.equal(getIntelligenceCapability(id).requiresApproval, false);
    assert.equal(getIntelligenceCapability(id).autonomous, true);
    assert.ok(getIntelligenceCapability(id).executors.length > 0, id);
  }
  for (const id of ["read_secrets", "wallet_operations", "arbitrary_shell"]) {
    assert.equal(getIntelligenceCapability(id).status, "blocked");
    assert.deepEqual(getIntelligenceCapability(id).executors, []);
    assert.equal(validateIntelligenceCapabilityRequest(id, {}).ok, false);
    assert.equal(validateIntelligenceCapabilityRequest(id, {}).code, "capability_blocked");
  }
});

test("unknown capabilities and malformed inputs fail closed", () => {
  assert.equal(validateIntelligenceCapabilityRequest("unknown", {}).code, "unknown_capability");
  assert.equal(validateIntelligenceCapabilityRequest("project_status_report", null).code, "invalid_input");
  assert.equal(validateIntelligenceCapabilityRequest("project_status_report", { command: "echo unsafe" }).code, "unknown_input_field");
});

test("patch proposal capability is active only for bounded private proposal generation", () => {
  const good = { objective: "Add a regression test for a safe parser boundary", baseSha: "c".repeat(40), targetPath: "scripts/intelligence-capabilities.test.mjs" };
  const capability = getIntelligenceCapability("propose_code_patch");
  assert.equal(capability.status, "active");
  assert.equal(capability.permissionTier, "proposal_only");
  assert.equal(capability.inputSchema.properties.objective.minLength, 12);
  assert.equal(capability.inputSchema.properties.objective.maxLength, 800);
  assert.equal(capability.requiresApproval, false);
  assert.equal(capability.autonomous, true);
  assert.equal(validateIntelligenceCapabilityRequest("propose_code_patch", good).ok, true);
  assert.equal(validateIntelligenceCapabilityRequest("propose_code_patch", { ...good, command: "unsafe" }).code, "unknown_input_field");
  assert.deepEqual(capability.executors, ["github_actions_runner"]);
});

test("PR creation schema accepts only scoped proposal branches and immutable commit metadata", () => {
  const capability = getIntelligenceCapability("create_pull_request");
  assert.equal(capability.inputSchema.properties.branch.pattern, "^intelligence/proposal-[a-f0-9-]{8,64}$");
  assert.equal(capability.inputSchema.properties.headSha.pattern, "^[a-f0-9]{40}$");
  const valid = {
    branch: "intelligence/proposal-22345678-1234-4234-8234-123456789abc",
    title: "[INTELLIGENCE] Add bounded regression test",
    headSha: "a".repeat(40)
  };
  assert.equal(validateIntelligenceCapabilityRequest("create_pull_request", valid).ok, true);
  assert.equal(validateIntelligenceCapabilityRequest("create_pull_request", { ...valid, branch: "main" }).code, "invalid_input_value");
  assert.equal(validateIntelligenceCapabilityRequest("create_pull_request", { ...valid, headSha: "not-a-sha" }).code, "invalid_input_value");
  assert.equal(validateIntelligenceCapabilityRequest("create_pull_request", { ...valid, merge: true }).code, "unknown_input_field");
});


// Autonomous metadata is policy only; privileged actions remain owner-gated.
test("bounded patch proposals and verified ready PR creation are pre-authorized while privileged actions remain gated", () => {
  const proposal = getIntelligenceCapability("propose_code_patch");
  assert.equal(proposal.requiresApproval, false);
  assert.equal(proposal.autonomous, true);
  assert.equal(proposal.status, "active");
  assert.equal(proposal.permissionTier, "proposal_only");
  assert.equal(validateIntelligenceCapabilityRequest("propose_code_patch", {
    objective: "Add a regression test for a safe parser boundary",
    baseSha: "c".repeat(40),
    targetPath: "scripts/intelligence-capabilities.test.mjs"
  }).ok, true);
  const pullRequest = getIntelligenceCapability("create_pull_request");
  assert.equal(pullRequest.status, "active");
  assert.equal(pullRequest.permissionTier, "branch_scoped_write");
  assert.equal(validateIntelligenceCapabilityRequest("create_pull_request", {
    branch: "intelligence/proposal-22345678-1234-4234-8234-123456789abc",
    title: "[INTELLIGENCE] Add bounded regression test",
    headSha: "a".repeat(40)
  }).ok, true);
  for (const id of ["merge_pull_request", "deploy"]) {
    assert.equal(getIntelligenceCapability(id).requiresApproval, false, id);
    assert.equal(getIntelligenceCapability(id).autonomous, true, id);
  }
  for (const id of ["read_secrets", "wallet_operations", "arbitrary_shell"]) {
    assert.equal(getIntelligenceCapability(id).requiresApproval, true, id);
    assert.equal(getIntelligenceCapability(id).autonomous, undefined, id);
  }
});

test("ready PR automation is event-driven, main-only, test-gated, and never merges or deploys", () => {
  assert.doesNotMatch(proposalWorkflowSource, /^\s{2}schedule:/m, "proposal polling must not run on a timer");
  assert.match(proposalWorkflowSource, /workflow_run:/);
  assert.match(proposalWorkflowSource, /workflow_dispatch:/);
  assert.ok(proposalWorkflowSource.includes("if: github.ref == 'refs/heads/main'"));
  assert.ok(proposalWorkflowSource.includes("contents: read"));
  assert.ok(proposalWorkflowSource.includes("contents: write"));
  assert.ok(proposalWorkflowSource.includes("pull-requests: write"));
  assert.doesNotMatch(proposalWorkflowSource, /pull_request_target|pull_request:/);
  assert.match(proposalWorkflowSource, /node scripts\/intelligence-proposal-pr-runner\.mjs/);
  assert.match(proposalWorkflowSource, /MEHRAN_AGENT_TOKEN:/);
  assert.match(proposalWorkflowSource, /MEHRAN_ORCHESTRATOR_TOKEN:/);
  assert.match(proposalWorkflowSource, /GITHUB_TOKEN:/);

  assert.match(proposalRunnerSource, /proposals\.slice\(0,3\)/);
  assert.match(proposalRunnerSource, /isAllowedPatchPath\(targetPath\)/);
  assert.match(proposalRunnerSource, /const targetPath = String\(proposal\.targetPath \|\| ""\)/);
  assert.match(proposalRunnerSource, /--network", "none"/);
  assert.match(proposalRunnerSource, /draft: false/);
  assert.match(proposalRunnerSource, /existingOpenPr/);
  assert.match(proposalRunnerSource, /base: "main"/);
  assert.doesNotMatch(proposalRunnerSource, /wrangler deploy/i);
});

test("repository inspection is active, pre-authorized, exact-path allowlisted, and read-only", () => {
  const capability = getIntelligenceCapability("inspect_repository");
  assert.equal(capability.status, "active");
  assert.equal(capability.permissionTier, "read_only");
  assert.equal(capability.requiresApproval, false);
  assert.equal(capability.autonomous, true);
  assert.deepEqual(capability.executors, ["github_actions_runner"]);
  assert.equal(validateIntelligenceCapabilityRequest("inspect_repository", {
    paths: ["@app-inventory"]
  }).ok, true);
  assert.equal(validateIntelligenceCapabilityRequest("inspect_repository", { paths: ["../../secrets"] }).ok, false);
  assert.equal(validateIntelligenceCapabilityRequest("inspect_repository", { paths: [] }).ok, false);
  assert.equal(validateIntelligenceCapabilityRequest("inspect_repository", {
    paths: ["worker.js", "worker.js"]
  }).ok, false);
});

test("private runner processes queued work without automatically seeding baseline or test packages", () => {
  assert.doesNotMatch(runnerSource, /mehran-intelligence-repo-inspection-v2-/);
  assert.doesNotMatch(runnerSource, /mehran-intelligence-self-improvement-v3-/);
  assert.doesNotMatch(runnerSource, /mehran-intelligence-fixed-tests-v2-/);
  assert.match(runnerSource, /const allowAiTasks = areAutomaticIntelligenceAIPatchTasksEnabled\(process\.env\)/);
  assert.match(runnerSource, /const deterministicTaskClaimPath = "\/agent\/v1\/tasks\/next\?mode=deterministic"/);
  assert.match(runnerSource, /let aiProposalClaimed = false/);
  assert.match(runnerSource, /reservedAiProposalSlot = allowAiTasks && !aiProposalClaimed && count === 4/);
  assert.match(runnerSource, /if \(reservedAiProposalSlot\)[\s\S]*?request\(optionalAiTaskClaimPath\)[\s\S]*?request\(deterministicTaskClaimPath\)/);
  assert.match(runnerSource, /if \(!claim\.task && allowAiTasks && !aiProposalClaimed\)[\s\S]*?request\(optionalAiTaskClaimPath\)/);
  assert.match(runnerSource, /task\?\.actionType === "propose_code_patch"\) aiProposalClaimed = true/);
  assert.ok(runnerSource.indexOf("deterministicTaskClaimPath") < runnerSource.indexOf("reservedAiProposalSlot"),
    "deterministic tasks retain first priority before the reserved AI repair slot");
  assert.match(runnerSource, /permanently non-empty deterministic queue cannot starve the repair path/);
  assert.match(runnerSource, /mode=deterministic/);
  assert.match(workerSource, /const claimMode = url\.searchParams\.get\("mode"\) \|\| "all"/);
  assert.match(workerSource, /claimMode === "deterministic"/);
  assert.match(workerSource, /claimMode === "patch-proposals-only"/);
  assert.match(workerSource, /claimableActionTypes/);
  assert.match(runnerSource, /Automatic baseline, AI self-improvement, and fixed-test package seeding is intentionally disabled/);
  assert.doesNotMatch(runnerSource, /^\s{2}(?:schedule|push):/m, "legacy Worker-backed runner must remain manual-only");
  assert.doesNotMatch(runnerSource, /create-review-pr-from-verified-patch/);
  assert.match(runnerSource, /^permissions:\s*\n\s*contents: read/m, "workflow-wide default remains read-only");
  assert.match(runnerSource, /execute-safe-reports:\s*\n\s*# Grant write access only to the bounded execution job; all other jobs keep read-only permissions\.\s*\n\s*permissions:\s*\n\s*contents: write\s*\n\s*pull-requests: write/, "repository write permissions are scoped to the bounded execution job");
});


const isolatedTestWorkflowSource = readFileSync(
  new URL("../.github/workflows/mehran-intelligence-tests.yml", import.meta.url),
  "utf8"
);

test("isolated test workflow runs one fixed suite without secrets or network access", () => {
  assert.match(isolatedTestWorkflowSource, /workflow_dispatch:/);
  assert.match(isolatedTestWorkflowSource, /pull_request:/);
  assert.match(isolatedTestWorkflowSource, /github\.event\.pull_request\.head\.sha/);
  assert.match(isolatedTestWorkflowSource, /github\.event\.pull_request\.head\.repo\.full_name/);
  assert.match(isolatedTestWorkflowSource, /uses: actions\/checkout@11d5960a326750d5838078e36cf38b85af677262/);
  assert.match(isolatedTestWorkflowSource, /node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a/);
  assert.match(isolatedTestWorkflowSource, /permissions:\s*\n\s*contents:\s*read/);
  assert.match(isolatedTestWorkflowSource, /persist-credentials:\s*false/);
  assert.match(isolatedTestWorkflowSource, /git merge-base --is-ancestor/);
  assert.match(isolatedTestWorkflowSource, /--network none/);
  assert.match(isolatedTestWorkflowSource, /--read-only/);
  assert.match(isolatedTestWorkflowSource, /--cap-drop ALL/);
  assert.match(isolatedTestWorkflowSource, /--security-opt no-new-privileges/);
  assert.match(isolatedTestWorkflowSource, /--pids-limit 64/);
  assert.match(isolatedTestWorkflowSource, /--memory 768m/);
  assert.match(isolatedTestWorkflowSource, /--cpus 1/);
  assert.match(isolatedTestWorkflowSource, /--tmpfs \/tmp:rw,noexec,nosuid,nodev,size=64m/);
  assert.match(isolatedTestWorkflowSource, /dst=\/workspace,readonly/);
  assert.match(isolatedTestWorkflowSource, /node --test scripts\/intelligence-objective-verification\.test\.mjs scripts\/intelligence-capabilities\.test\.mjs/);
  assert.match(isolatedTestWorkflowSource, /node --check worker\.js/);
  assert.doesNotMatch(isolatedTestWorkflowSource, /secrets\.|GITHUB_TOKEN|MEHRAN_AGENT_TOKEN|MEHRAN_ORCHESTRATOR_TOKEN|actions:\s*write/);
  assert.doesNotMatch(isolatedTestWorkflowSource, /npm\s+(?:install|run)|pnpm\s+(?:install|run)|yarn\s+(?:install|run)/);

  const isolatedTestSource = readFileSync(
    new URL("./intelligence-capabilities.test.mjs", import.meta.url),
    "utf8"
  );
  const importedModules = [...isolatedTestSource.matchAll(/from ["']([^"']+)["']/g)]
    .map((match) => match[1]);
  assert.deepEqual(importedModules, [
    "node:test",
    "./intelligence-patch-apply.mjs",
    "./intelligence-inspection-excerpts.mjs",
    "./intelligence-inspection-path-resolution.mjs",
    "./intelligence-routine-planner.mjs",
    "node:assert/strict",
    "node:fs",
    "./intelligence-patch-policy.mjs",
    "./intelligence-patch-artifact.mjs",
    "./intelligence-private-patch-store.mjs",
    "./intelligence-patch-generation.mjs",
    "./intelligence-patch-generation-service.mjs",
    "./intelligence-ai-quota.mjs",
    "./intelligence-ai-policy.mjs",
    "./intelligence-analysis-validation.mjs",
    "./intelligence-capabilities.mjs"
  ]);
  for (const forbidden of [
    ["process", ".", "env"].join(""),
    ["require", "("].join(""),
    ["import", "("].join("")
  ]) {
    assert.equal(isolatedTestSource.includes(forbidden), false, forbidden);
  }
});


test("patch proposal validator accepts only a bounded single-file test diff and never applies it", () => {
  const baseSha = "c".repeat(40);
  const targetPath = "scripts/intelligence-capabilities.test.mjs";
  const diff = [
    `--- a/${targetPath}`,
    `+++ b/${targetPath}`,
    "@@ -1 +1 @@",
    "-const before = true;",
    "+const after = true;",
    ""
  ].join("\n");
  const result = validatePatchProposal({
    baseSha,
    summary: "Add a regression assertion for a bounded proposal policy",
    targetPaths: [targetPath],
    diff
  });
  assert.deepEqual(result, {
    ok: true,
    baseSha,
    targetPath,
    bytes: new TextEncoder().encode(diff).byteLength,
    additions: 1,
    deletions: 1,
    hunkCount: 1,
    maxHunks: 8,
    mode: "validate_only"
  });
  assert.equal(PATCH_PROPOSAL_POLICY.appliesChanges, false);
  assert.equal(PATCH_PROPOSAL_POLICY.createsBranches, false);
  assert.equal(PATCH_PROPOSAL_POLICY.createsPullRequests, false);
  assert.ok(PATCH_PROPOSAL_POLICY.allowedPaths.includes("index.html"));
  assert.equal(PATCH_PROPOSAL_POLICY.allowedPaths.includes("worker.js"), true);
  assert.equal(isAllowedInspectionPath("worker.js"), true);
  assert.ok(PATCH_PROPOSAL_POLICY.allowedPaths.includes("social/"));
});

test("bounded patch allowlist spans app modules while excluding secrets and privileged paths", () => {
  const summary = "A valid bounded application source proposal";
  const baseSha = "a".repeat(40);
  const validPath = "social/index.js";
  const validDiff = "--- a/social/index.js\n+++ b/social/index.js\n@@ -1 +1 @@\n-old\n+new\n";
  assert.equal(validatePatchProposal({ baseSha, summary, targetPaths: [validPath], diff: validDiff }).ok, true);
  const rootDiff = "--- a/index.html\n+++ b/index.html\n@@ -1 +1 @@\n-old\n+new\n";
  assert.equal(validatePatchProposal({ baseSha, summary, targetPaths: ["index.html"], diff: rootDiff }).ok, true);
  for (const path of [".env", "scripts/secrets.json", "wallet/private.js", ".github/workflows/release.yml", ".github/actions/check.js", "src/wallet-balance.js", "src/user-data.json", "src/../worker.js", "src/security/permissions.js", "src/auth/session.js", "scripts/intelligence-patch-policy.mjs", "login.html"]) {
    const diff = "--- a/" + path + "\n+++ b/" + path + "\n@@ -1 +1 @@\n-old\n+new\n";
    assert.equal(validatePatchProposal({ baseSha, summary, targetPaths: [path], diff }).code, "path_not_allowed", path);
  }
});

test("patch proposal validator rejects paths, multi-file input, malformed hunks, and oversized diffs", () => {
  const base = {
    baseSha: "d".repeat(40),
    summary: "A sufficiently descriptive patch proposal",
    targetPaths: ["scripts/intelligence-capabilities.test.mjs"],
    diff: "--- a/scripts/intelligence-capabilities.test.mjs\n+++ b/scripts/intelligence-capabilities.test.mjs\n@@ -1 +1 @@\n-old\n+new\n"
  };
  assert.equal(validatePatchProposal({ ...base, targetPaths: [".env"] }).code, "path_not_allowed");
  assert.equal(validatePatchProposal({ ...base, targetPaths: [base.targetPaths[0], base.targetPaths[0]] }).code, "invalid_target_count");
  assert.equal(validatePatchProposal({ ...base, baseSha: "not-a-sha" }).code, "invalid_base_sha");
  assert.equal(validatePatchProposal({ ...base, diff: base.diff.replace("+++ b/scripts/", "+++ b/worker.js\n--- a/scripts/") }).code, "patch_path_mismatch");
  assert.equal(validatePatchProposal({ ...base, diff: base.diff.replace("@@ -1 +1 @@", "@@ -2,4 +2,4 @@") }).code, "truncated_hunk");
  assert.equal(validatePatchProposal({ ...base, diff: base.diff.replace("+new", "GIT binary patch") }).code, "unsupported_patch_feature");
  assert.equal(validatePatchProposal({ ...base, diff: base.diff + "x".repeat(17000) + "\n" }).code, "patch_size_invalid");
});


test("patch artifact envelope binds exact diff bytes to immutable metadata", async () => {
  const targetPath = "scripts/intelligence-capabilities.test.mjs";
  const diff = [
    `--- a/${targetPath}`,
    `+++ b/${targetPath}`,
    "@@ -1 +1 @@",
    "-const previous = 1;",
    "+const current = 2;",
    ""
  ].join("\n");
  const input = {
    proposalId: "123e4567-e89b-42d3-a456-426614174000",
    createdAt: "2026-11-23T00:00:00.000Z",
    baseSha: "e".repeat(40),
    summary: "Add a deterministic artifact integrity regression test",
    targetPaths: [targetPath],
    diff
  };
  const created = await createPatchArtifactRecord(input);
  assert.equal(created.ok, true);
  assert.equal(created.artifact.schemaVersion, 1);
  assert.equal(created.artifact.diff, diff);
  assert.equal(created.artifact.diffSha256.length, 64);
  assert.equal(created.artifactSha256.length, 64);
  const verified = await verifyPatchArtifactRecord(created.artifact, created.artifactSha256);
  assert.equal(verified.ok, true);
  assert.equal(verified.proposalId, input.proposalId);
  assert.equal(verified.mode, "verify_only");
});

test("patch artifact envelope detects altered diffs, metadata, and artifact hashes", async () => {
  const targetPath = "scripts/intelligence-capabilities.test.mjs";
  const diff = [
    `--- a/${targetPath}`,
    `+++ b/${targetPath}`,
    "@@ -1 +1 @@",
    "-const a = 1;",
    "+const a = 2;",
    ""
  ].join("\n");
  const created = await createPatchArtifactRecord({
    proposalId: "123e4567-e89b-42d3-a456-426614174000",
    createdAt: "2026-11-23T00:00:00.000Z",
    baseSha: "f".repeat(40),
    summary: "A valid patch proposal artifact test",
    targetPaths: [targetPath],
    diff
  });
  assert.equal(created.ok, true);
  assert.equal((await verifyPatchArtifactRecord({ ...created.artifact, diff: diff.replace("a = 2", "a = 3") }, created.artifactSha256)).code, "diff_digest_mismatch");
  assert.equal((await verifyPatchArtifactRecord(created.artifact, "0".repeat(64))).code, "artifact_digest_mismatch");
  assert.equal((await verifyPatchArtifactRecord({ ...created.artifact, summary: "tampered metadata" }, created.artifactSha256)).code, "artifact_digest_mismatch");
  assert.equal((await verifyPatchArtifactRecord({ ...created.artifact, unexpected: true }, created.artifactSha256)).code, "artifact_schema_mismatch");
});


async function makeTestPatchArtifact(proposalId = "123e4567-e89b-42d3-a456-426614174000") {
  const targetPath = "scripts/intelligence-capabilities.test.mjs";
  const diff = [
    `--- a/${targetPath}`,
    `+++ b/${targetPath}`,
    "@@ -1 +1 @@",
    "-const original = 1;",
    "+const proposed = 2;",
    ""
  ].join("\n");
  return createPatchArtifactRecord({
    proposalId,
    createdAt: "2026-11-23T00:00:00.000Z",
    baseSha: "a".repeat(40),
    summary: "A deterministic private patch storage test artifact",
    targetPaths: [targetPath],
    diff
  });
}

function githubContentResponse(artifact, path) {
  const bytes = new TextEncoder().encode(JSON.stringify(artifact, null, 2) + "\n");
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return new Response(JSON.stringify({
    path,
    encoding: "base64",
    content: btoa(binary)
  }), { status: 200, headers: { "Content-Type": "application/json" } });
}

test("private patch store creates an immutable artifact only in the reports repository", async () => {
  const created = await makeTestPatchArtifact();
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (options.method === "GET") return new Response("", { status: 404 });
    return new Response(JSON.stringify({ content: { path: "patch-proposals/2026/11/123e4567-e89b-42d3-a456-426614174000.json" } }), { status: 201 });
  };
  const result = await storePrivatePatchArtifact({
    token: "t".repeat(48),
    artifact: created.artifact,
    artifactSha256: created.artifactSha256,
    fetchImpl
  });
  assert.equal(result.stored, true);
  assert.equal(result.alreadyExists, false);
  assert.equal(calls.length, 2);
  assert.ok(aiBudgetStoreSource.includes("mehran-intelligence-reports"));
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[1].options.method, "PUT");
  assert.equal(calls[1].options.headers.Authorization, `Bearer ${"t".repeat(48)}`);
  const payload = JSON.parse(calls[1].options.body);
  assert.match(payload.message, /Store INTELLIGENCE patch proposal/);
  assert.equal(PRIVATE_PATCH_ARTIFACT_STORE_POLICY.createOnly, true);
  assert.equal(PRIVATE_PATCH_ARTIFACT_STORE_POLICY.overwritesExisting, false);
});

test("private patch store treats an identical existing artifact as idempotent", async () => {
  const created = await makeTestPatchArtifact();
  const path = "patch-proposals/2026/11/123e4567-e89b-42d3-a456-426614174000.json";
  let calls = 0;
  const result = await storePrivatePatchArtifact({
    token: "t".repeat(48),
    artifact: created.artifact,
    artifactSha256: created.artifactSha256,
    fetchImpl: async () => { calls++; return githubContentResponse(created.artifact, path); }
  });
  assert.equal(result.stored, true);
  assert.equal(result.alreadyExists, true);
  assert.equal(calls, 1);
});

test("private patch artifact recovery verifies an exact stored path and digest", async () => {
  const created = await makeTestPatchArtifact();
  const path = getPrivatePatchArtifactPath(created.artifact);
  assert.match(path, /^patch-proposals\/\d{4}\/\d{2}\/[a-f0-9-]{36}\.json$/);
  let calls = 0;
  const verified = await verifyPrivatePatchArtifactAtPath({
    token: "t".repeat(48), path, artifactSha256: created.artifactSha256,
    fetchImpl: async () => { calls++; return githubContentResponse(created.artifact, path); }
  });
  assert.equal(verified.stored, true);
  assert.equal(verified.path, path);
  assert.equal(calls, 1);
  const invalid = await verifyPrivatePatchArtifactAtPath({
    token: "t".repeat(48), path: "../public.json", artifactSha256: created.artifactSha256,
    fetchImpl: async () => { calls++; throw new Error("invalid path must not fetch"); }
  });
  assert.equal(invalid.code, "invalid_artifact_lookup");
  assert.equal(calls, 1);
});


test("private patch retrieval returns content only after exact path and digest verification", async () => {
  const created = await makeTestPatchArtifact();
  const path = getPrivatePatchArtifactPath(created.artifact);
  const recovered = await getVerifiedPrivatePatchArtifactAtPath({
    token: "t".repeat(48), path, artifactSha256: created.artifactSha256,
    fetchImpl: async () => githubContentResponse(created.artifact, path)
  });
  assert.equal(recovered.retrieved, true);
  assert.deepEqual(recovered.artifact, created.artifact);
  const rejected = await getVerifiedPrivatePatchArtifactAtPath({
    token: "t".repeat(48), path, artifactSha256: "0".repeat(64),
    fetchImpl: async () => githubContentResponse(created.artifact, path)
  });
  assert.equal(rejected.retrieved, false);
  assert.equal(rejected.code, "artifact_digest_mismatch");
});

test("private patch artifact recovery returns a retryable lookup error on transient network failure", async () => {
  const created = await makeTestPatchArtifact();
  const path = getPrivatePatchArtifactPath(created.artifact);
  const result = await verifyPrivatePatchArtifactAtPath({
    token: "t".repeat(48), path, artifactSha256: created.artifactSha256,
    fetchImpl: async () => { throw new Error("temporary network interruption"); }
  });
  assert.equal(result.stored, false);
  assert.equal(result.code, "artifact_lookup_failed");
});

test("private patch store rejects a conflicting artifact ID and invalid credentials without writing", async () => {
  const created = await makeTestPatchArtifact();
  const altered = { ...created.artifact, summary: "A different proposal with the same ID" };
  let calls = 0;
  const conflict = await storePrivatePatchArtifact({
    token: "t".repeat(48),
    artifact: created.artifact,
    artifactSha256: created.artifactSha256,
    fetchImpl: async () => { calls++; return githubContentResponse(altered, "patch-proposals/2026/11/conflict.json"); }
  });
  assert.equal(conflict.code, "artifact_id_conflict");
  const before = calls;
  const invalid = await storePrivatePatchArtifact({
    token: "short",
    artifact: created.artifact,
    artifactSha256: created.artifactSha256,
    fetchImpl: async () => { calls++; throw new Error("must not fetch"); }
  });
  assert.equal(invalid.code, "store_not_configured");
  assert.equal(calls, before);
});

test("patch generation prompt treats source as untrusted and fixes the narrow output contract", () => {
  const source = "const example = true;";
  const prompt = buildPatchGenerationPrompt({
    baseSha: "a".repeat(40),
    objective: "Add regression coverage for a bounded policy helper",
    source
  });
  assert.equal(prompt.ok, true);
  assert.match(prompt.system, /untrusted data/);
  assert.match(prompt.system, /single allowlisted MEHRAN MSH application source file/);
  assert.match(prompt.system, /up to eight bounded @@ hunks/);
  assert.match(prompt.system, /160 changed lines/);
  assert.doesNotMatch(prompt.system, /\+NEW_LINE,1/);
  assert.ok(prompt.system.includes("scripts/intelligence-capabilities.test.mjs"));
  assert.match(prompt.user, /Immutable base commit/);
  assert.match(prompt.user, /const example = true/);
  assert.equal(buildPatchGenerationPrompt({ baseSha: "bad", objective: "A valid objective here", source }).code, "invalid_base_sha");
  assert.equal(buildPatchGenerationPrompt({ baseSha: "a".repeat(40), objective: "short", source }).code, "invalid_objective");
  assert.equal(PATCH_GENERATION_POLICY.appendOnly, false);
  assert.equal(PATCH_GENERATION_POLICY.boundedHunks, true);
  assert.equal(PATCH_GENERATION_POLICY.appliesChanges, false);
});

test("generated patches accept only pure additions at exact end-of-file", () => {
  const path = "scripts/intelligence-capabilities.test.mjs";
  const diff = [
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -100,0 +101,2 @@",
    "+test(\"new bounded regression\", () => {});",
    "+",
    ""
  ].join("\n");
  const result = validateGeneratedPatch({
    baseSha: "b".repeat(40),
    sourceLineCount: 100,
    summary: "Add a bounded regression test at end of file",
    diff
  });
  assert.equal(result.ok, true);
  assert.equal(result.additions, 2);
  assert.equal(result.deletions, 0);
  assert.equal(result.mode, "append_only_validate_only");
});

test("append-only hunk canonicalizer refuses to relocate context-bearing additions", () => {
  const path = "scripts/intelligence-capabilities.test.mjs";
  const generated = [
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -98,4 +98,5 @@",
    " const before = true;",
    " const unchanged = 1;",
    "+test(\"context-heavy model output is canonicalized\", () => {});",
    " const after = false;",
    " const final = true;",
    ""
  ].join("\n");
  const canonical = canonicalizeAppendOnlyHunkHeader(generated, 100);
  assert.equal(canonical, generated);
  const validated = validateGeneratedPatch({
    baseSha: "d".repeat(40),
    sourceLineCount: 100,
    summary: "Reject a context-bearing generated patch",
    diff: canonical
  });
  assert.equal(validated.ok, false);
  assert.equal(validated.code, "generated_patch_not_append_only");
  const unsafe = generated.replace(" const unchanged = 1;", "-const deleted = 1;");
  assert.equal(canonicalizeAppendOnlyHunkHeader(unsafe, 100), unsafe);
});

test("patch hunk preservation keeps caller-selected path and model coordinates", () => {
  const path = "scripts/intelligence-remediation-planner.mjs";
  const generated = [
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ malformed",
    "+const appended = true;",
    ""
  ].join("\n");
  const canonical = canonicalizeAppendOnlyHunkHeader(generated, 20, path);
  assert.equal(canonical, generated);
  assert.equal(canonicalizeAppendOnlyHunkHeader(generated, 20, "worker.js"), generated);
});

test("generated patch validator rejects replacements, non-EOF hunks, and extra files", () => {
  const path = "scripts/intelligence-capabilities.test.mjs";
  const replacement = [
    `--- a/${path}`, `+++ b/${path}`, "@@ -100,1 +100,1 @@",
    "-const original = 1;", "+const replacement = 2;", ""
  ].join("\n");
  const nonEof = [
    `--- a/${path}`, `+++ b/${path}`, "@@ -99,0 +100,1 @@", "+test(\"x\",()=>{});", ""
  ].join("\n");
  const base = { baseSha: "c".repeat(40), sourceLineCount: 100, summary: "Reject unsafe generated patch mutations" };
  assert.equal(validateGeneratedPatch({ ...base, diff: replacement }).code, "generated_patch_not_append_only");
  assert.equal(validateGeneratedPatch({ ...base, diff: nonEof }).code, "generated_patch_not_at_eof");
  assert.equal(validateGeneratedPatch({ ...base, diff: nonEof.replace(path, "worker.js") }).code, "patch_path_mismatch");
});

test("generated bounded hunks verify exact source lines and anchor non-EOF insertions", () => {
  const path = "src/app.js";
  const source = "const first = true;\nconst second = true;\n";
  const base = {
    baseSha: "c".repeat(40),
    source,
    sourceLineCount: 2,
    targetPath: path,
    summary: "Replace a verified application flag"
  };
  const replacement = [
    `--- a/${path}`, `+++ b/${path}`, "@@ -1,1 +1,1 @@",
    "-const first = true;", "+const first = false;", ""
  ].join("\n");
  const valid = validateGeneratedPatch({ ...base, diff: replacement });
  assert.equal(valid.ok, true);
  assert.equal(valid.mode, "bounded_hunk_validate_only");
  assert.equal(valid.additions, 1);
  assert.equal(valid.deletions, 1);
  assert.equal(Object.hasOwn(valid, "content"), false);
  const mismatch = replacement.replace("-const first = true;", "-const missing = true;");
  assert.equal(validateGeneratedPatch({ ...base, diff: mismatch }).code, "deletion_mismatch");
  const unanchoredInsertion = [
    `--- a/${path}`, `+++ b/${path}`, "@@ -1,0 +2,1 @@",
    "+const inserted = true;", ""
  ].join("\n");
  assert.equal(validateGeneratedPatch({ ...base, diff: unanchoredInsertion }).code, "unanchored_insertion");
});

test("Workers AI patch generation rejects stale bases before budget or model use", async () => {
  let budgetCalls = 0;
  let modelCalls = 0;
  const result = await generatePatchArtifact({
    env: { AI: { async run() { modelCalls++; return {}; } } },
    baseSha: "a".repeat(40),
    objective: "Add a regression test for a bounded parser",
    reserveBudget: async () => { budgetCalls++; return { allowed: true }; },
    fetchImpl: async () => new Response(JSON.stringify({ sha: "b".repeat(40) }), { status: 200 })
  });
  assert.equal(result.code, "stale_base_sha");
  assert.equal(budgetCalls, 0);
  assert.equal(modelCalls, 0);
});

test("Workers AI patch generation bounds streamed source before budget or model use", async () => {
  const baseSha = "e".repeat(40);
  let budgetCalls = 0;
  let modelCalls = 0;
  const fetchImpl = async url => String(url).includes("/commits/main")
    ? new Response(JSON.stringify({ sha: baseSha }), { status: 200 })
    : new Response("x".repeat(128 * 1024 + 1), { status: 200 });
  const result = await generatePatchArtifact({
    env: { AI: { async run() { modelCalls++; return {}; } } },
    baseSha,
    objective: "Add a regression test for bounded source loading",
    reserveBudget: async () => { budgetCalls++; return { allowed: true }; },
    fetchImpl
  });
  assert.equal(result.code, "source_size_invalid");
  assert.equal(budgetCalls, 0);
  assert.equal(modelCalls, 0);
});

test("Workers AI patch generation validates and envelopes a bounded source-verified diff", async () => {
  const source = "const original = true;\n";
  const baseSha = "d".repeat(40);
  let budgetAmount = 0;
  let modelName = "";
  const calls = [];
  const fetchImpl = async url => {
    const value = String(url);
    calls.push(value);
    if (value.startsWith("https://api.github.com/")) {
      return value.endsWith("/git/ref/heads/main")
        ? Response.json({ object: { sha: baseSha } })
        : Response.json({ sha: baseSha });
    }
    if (value.endsWith("/commits/main.atom")) {
      return new Response("<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>", { status: 200 });
    }
    return new Response(source, { status: 200 });
  };
  const env = {
    AI: {
      async run(model, input) {
        modelName = model;
        assert.equal(input.max_tokens, 2200);
        return { response: String.fromCharCode(96).repeat(3) + "json\n" + JSON.stringify({
          summary: "Add a regression test for the generation boundary",
          diff: [
            "--- a/scripts/intelligence-capabilities.test.mjs",
            "+++ b/scripts/intelligence-capabilities.test.mjs",
            "@@ -1,0 +2,1 @@",
            '+test("generated boundary", () => {});',
            ""
          ].join("\n")
        }) + "\n" + String.fromCharCode(96).repeat(3) };
      }
    }
  };
  const result = await generatePatchArtifact({
    allowAiFallback: true,
    env, baseSha,
    objective: "Add a regression test for the generation boundary",
    reserveBudget: async amount => { budgetAmount = amount; return { allowed: true }; },
    fetchImpl,
    now: () => "2026-11-23T12:00:00.000Z",
    proposalId: () => "12345678-1234-4234-8234-123456789abc"
  });
  assert.equal(result.ok, true);
  assert.equal(result.validation.deletions, 0);
  assert.equal(result.artifact.baseSha, baseSha);
  assert.equal(result.artifact.targetPath, "scripts/intelligence-capabilities.test.mjs");
  assert.equal(result.artifactSha256.length, 64);
  assert.equal(budgetAmount, 100);
  assert.equal(modelName, PATCH_GENERATION_SERVICE_POLICY.model);
  assert.equal(calls.length, 7);
  assert.equal(result.mode, "generate_validate_only");
  assert.equal(PATCH_GENERATION_SERVICE_POLICY.appliesPatch, false);
});

test("Workers AI patch generation rejects a main-branch race after the model returns", async () => {
  const baseSha = "f".repeat(40);
  let mainRefCalls = 0;
  let modelCalls = 0;
  const fetchImpl = async url => {
    const value = String(url);
    if (value.startsWith("https://api.github.com/") || value.endsWith("/commits/main.atom")) {
      mainRefCalls++;
      const sha = mainRefCalls <= 3 ? baseSha : "9".repeat(40);
      if (value.endsWith("/git/ref/heads/main")) return Response.json({ object: { sha } });
      if (value.endsWith("/commits/main.atom")) {
        return new Response("<feed><entry><id>tag:github.com,2008:Grit::Commit/" + sha + "</id></entry></feed>", { status: 200 });
      }
      return Response.json({ sha });
    }
    return new Response("const original = true;\n", { status: 200 });
  };
  const result = await generatePatchArtifact({
    allowAiFallback: true,
    baseSha,
    objective: "Add a regression test for the final main SHA race",
    env: { AI: { async run() {
      modelCalls++;
      return { response: JSON.stringify({
        summary: "Add a regression test for the final main SHA race",
        diff: [
          "--- a/scripts/intelligence-capabilities.test.mjs",
          "+++ b/scripts/intelligence-capabilities.test.mjs",
          "@@ -1,0 +2,1 @@",
          '+test("race guard", () => {});',
          ""
        ].join("\n")
      }) };
    } } },
    reserveBudget: async () => ({ allowed: true }),
    fetchImpl
  });
  assert.equal(result.code, "stale_base_sha");
  assert.equal(mainRefCalls, 6);
  assert.equal(modelCalls, 1);
});
test("Workers AI patch generation fails closed on budget denial and unsafe model output", async () => {
  const baseSha = "e".repeat(40);
  const fetchImpl = async url => String(url).includes("/commits/main")
    ? new Response(JSON.stringify({ sha: baseSha }), { status: 200 })
    : new Response("const original = true;\n", { status: 200 });
  const base = {
    allowAiFallback: true,
    baseSha,
    objective: "Add a regression test for unsafe model output",
    fetchImpl
  };
  const denied = await generatePatchArtifact({
    ...base, env: { AI: { async run() { throw new Error("must not run"); } } },
    reserveBudget: async () => ({ allowed: false })
  });
  assert.equal(denied.code, "ai_budget_exhausted");
  const unsafe = await generatePatchArtifact({
    ...base,
    env: { AI: { async run() { return { response: JSON.stringify({
      summary: "Replace an existing assertion with a different behavior",
      diff: [
        "--- a/scripts/intelligence-capabilities.test.mjs",
        "+++ b/scripts/intelligence-capabilities.test.mjs",
        "@@ -1,1 +1,1 @@",
        "-const original = true;",
        "+const original = false;",
        ""
      ].join("\n")
    }) }; } } },
    reserveBudget: async () => ({ allowed: true })
  });
  assert.equal(unsafe.ok, true);
  assert.equal(unsafe.validation.mode, "bounded_hunk_validate_only");
  assert.equal(unsafe.validation.deletions, 1);
});


test("Intelligence owner AI reservation is isolated from customer usage in the GitHub ledger", () => {
  assert.match(aiBudgetStoreSource, /intelligence: 7000/);
  assert.match(aiBudgetStoreSource, /CUSTOMER_DAILY_CAP = 2000/);
  assert.match(aiBudgetStoreSource, /INTELLIGENCE_GLOBAL_DAILY_CAP = 9000/);
  assert.ok(aiBudgetStoreSource.includes("ledger.music_reserved + ledger.social_reserved + reservedCredits <= CUSTOMER_DAILY_CAP"));
  assert.match(workerSource, /reserveGitHubWorkersAIBudget/);
  assert.doesNotMatch(workerSource, /workers_ai_daily_budget/);
  assert.match(workerSource, /cloudflareReservation: 25/);
  assert.match(workerSource, /maxTokens: 1200/);
});

test("scheduled Intelligence runner serializes ticks and bounds per-tick task execution", () => {
  assert.ok(runnerSource.includes("group: mehran-intelligence-private-runner" + String.fromCharCode(10)));
  assert.equal(runnerSource.includes("group: mehran-intelligence-private-runner-${{ github.run_id }}"), false);
  assert.ok(runnerSource.includes("cancel-in-progress: false"));
  assert.match(runnerSource, /for \(let count = 0; count < 5 && Date\.now\(\) < taskExecutionDeadline; count\+\+\)/);
  assert.match(runnerSource, /const taskExecutionDeadline = tickStartedAt \+ 7 \* 60 \* 1000/);
});

test("mission planner checks its idempotency key before routing to an AI provider", () => {
  const start = workerSource.indexOf("async function planIntelligenceMission(env, input)");
  const end = workerSource.indexOf("export function verifyIntelligenceReport", start);
  assert.ok(start >= 0 && end > start);
  const planner = workerSource.slice(start, end);
  const existingCheck = planner.indexOf("SELECT wp.id,wp.status,wp.scope_json");
  const inference = planner.indexOf("await runIntelligenceAI(env");
  assert.ok(existingCheck >= 0 && inference > existingCheck);
  assert.match(planner, /if \(existing\) \{[\s\S]*?duplicate: true/);
});

test("Intelligence runner retries upstream 5xx and explicitly safe patch-generation interruptions", () => {
  const retryStart = runnerSource.indexOf("const isWorkersAIInferenceFailure =");
  const retryEnd = runnerSource.indexOf("const diagnostic =", retryStart);
  assert.ok(retryStart >= 0 && retryEnd > retryStart);
  const retryPolicy = runnerSource.slice(retryStart, retryEnd);
  assert.match(retryPolicy, /retryable = !isWorkersAIInferenceFailure && \(/);
  assert.match(retryPolicy, /upstreamHttpStatus >= 500 && upstreamHttpStatus <= 599/);
  assert.match(retryPolicy, /Number\(error\?\.status\) === 409|upstreamHttpStatus === 409/);
  assert.match(retryPolicy, /error\?\.name === "TimeoutError" \|\| error\?\.name === "AbortError"/);
  assert.match(retryPolicy, /isWorkersAIInferenceFailure/);
});

test("Patch generation timeout and model failures remain terminal instead of triggering duplicate inference", () => {
  const start = workerSource.indexOf('if (path === "/agent/v1/patch-proposals/generate" && method === "POST")');
  const end = workerSource.indexOf('if (path === "/agent/v1/patch-proposals" && method === "POST")', start);
  assert.ok(start >= 0 && end > start);
  const generationRoute = workerSource.slice(start, end);
  assert.match(generationRoute, /status='failed',failure_code='processing_timeout'/);
  assert.match(generationRoute, /The previous generation attempt expired; submit a new request ID/);
  assert.match(generationRoute, /model_request_failed/);
  assert.match(generationRoute, /includes\(generated\.code\) \? 502/);
  assert.match(generationRoute, /Generation failures are persisted as terminal "failed" requests/);
  assert.match(generationRoute, /HTTP 503 is reserved[\s\S]*?prepared-artifact recovery\/storage interruptions/);
});

test("Intelligence task recovery is claim-token scoped, bounded, and attempt limited", () => {
  const start = workerSource.indexOf('if (path === "/agent/v1/tasks/next" && method === "GET")');
  const end = workerSource.indexOf('const checkpointMatch = path.match', start);
  assert.ok(start >= 0 && end > start);
  const claimRoute = workerSource.slice(start, end);
  assert.match(claimRoute, /agent_claimed_at\s*<\s*datetime\('now','-15 minutes'\)/);
  assert.match(claimRoute, /COALESCE\(attempts,0\)>=COALESCE\(max_attempts,3\)/);
  assert.match(claimRoute, /COALESCE\(attempts,0\)<COALESCE\(max_attempts,3\)/);
  assert.match(claimRoute, /attempts=COALESCE\(attempts,0\)\+1/);
  assert.match(claimRoute, /agent_claim_token_hash=\?/);
  assert.match(claimRoute, /WHERE id=\? AND COALESCE\(action_payload/);
});

test("Intelligence task result commits require the live claim and apply bounded exponential retry", () => {
  const start = workerSource.indexOf('const agentResultMatch = path.match(');
  const end = workerSource.indexOf('return error("Not found",404);', start);
  assert.ok(start >= 0 && end > start);
  const resultRoute = workerSource.slice(start, end);
  assert.match(resultRoute, /status='in_progress' AND agent_claim_token_hash=\?/);
  assert.match(resultRoute, /datetime\(agent_claimed_at\)>=datetime\('now','-15 minutes'\)/);
  assert.match(resultRoute, /body\.retryable === true && Number\(before\.attempts \|\| 0\) < Number\(before\.max_attempts \|\| 3\)/);
  assert.match(resultRoute, /Math\.min\(3600,30 \* \(2 \*\* Math\.max\(0,Number\(before\.attempts \|\| 1\)-1\)\)\)/);
  assert.match(resultRoute, /const finalStatus = retryable \? "retry_wait" : requestedStatus/);
  assert.match(resultRoute, /agent_claim_token_hash='',next_attempt_at=\?/);
  assert.match(resultRoute, /Task claim expired or changed before result commit/);
});

test("Patch generation replay is idempotent across stored, prepared, processing, and terminal states", () => {
  const start = workerSource.indexOf('if (path === "/agent/v1/patch-proposals/generate" && method === "POST")');
  const end = workerSource.indexOf('if (path === "/agent/v1/patch-proposals" && method === "POST")', start);
  assert.ok(start >= 0 && end > start);
  const route = workerSource.slice(start, end);
  const storedReplay = route.indexOf('if (existing.status === "stored") return responseFor(existing)');
  const preparedRecovery = route.indexOf('if (existing.status === "prepared")');
  const processingGuard = route.indexOf('if (existing.status === "processing")');
  const terminalGuard = route.indexOf('return error("This generation request is terminal; submit a new request ID to retry.",409)');
  const freshReservation = route.indexOf("INSERT OR IGNORE INTO intelligence_patch_generation_requests");
  const inference = route.indexOf("const generated = await generatePatchArtifact");
  assert.ok(storedReplay >= 0 && preparedRecovery > storedReplay);
  assert.ok(processingGuard > preparedRecovery && terminalGuard > processingGuard);
  assert.ok(freshReservation > terminalGuard && inference > freshReservation);
  assert.match(route, /if \(existing\.status === "stored"\) return responseFor\(existing\)/);
  assert.match(route, /if \(existing\.status === "prepared"\)[\s\S]*?verifyPrivatePatchArtifactAtPath/);
  assert.match(route, /if \(current\?\.status === "processing"\) return error\("This generation request is already in progress; retry the same request ID later\.",409\)/);
  assert.match(route, /status='failed',failure_code='processing_timeout'/);
  assert.match(route, /The previous generation attempt expired; submit a new request ID/);
  assert.match(route, /if \(existing\.status === "processing"\)[\s\S]*?return error\("The previous generation attempt expired; submit a new request ID\.",409\)/);
  assert.match(route, /if \(existing\.status === "prepared"\)[\s\S]*?finalizePatchGenerationRequest/);
});

test("Private package reports are verified before the durable stored marker is set", () => {
  const start = workerSource.indexOf("export async function persistIntelligencePackageReport");
  const end = workerSource.indexOf("async function refreshIntelligenceWorkPackageSnapshot", start);
  assert.ok(start >= 0 && end > start);
  const persist = workerSource.slice(start, end);
  const storedMarkerGuard = persist.indexOf("if (pkg.report_stored_at)");
  const alreadyRecorded = persist.indexOf('reason: "already_recorded"');
  const taskRead = persist.indexOf('SELECT id,status,action_type,attempts,max_attempts,last_error_code,result_text');
  assert.ok(storedMarkerGuard >= 0 && alreadyRecorded > storedMarkerGuard && taskRead > alreadyRecorded,
    "already-verified reports must bypass regeneration and immutable-content comparison");
  const verify = persist.indexOf("async function verifyExistingReport()");
  const hashCheck = persist.indexOf("await sha256(existingReportText) !== expectedReportHash");
  const markStored = persist.indexOf("SET report_stored_at=CURRENT_TIMESTAMP");
  const upload = persist.indexOf("method: \"PUT\"");
  assert.ok(verify >= 0 && hashCheck > verify && markStored > hashCheck && upload > verify);
  assert.match(persist, /Existing private report content does not match the current package snapshot/);
  assert.match(workerSource, /storeError === "Existing private report content does not match the current package snapshot\."/);
  assert.match(workerSource, /"report_content_conflict"/);
  assert.match(persist, /refusing to mark it stored/);
  assert.match(persist, /if \(\[409, 422\]\.includes\(response\.status\)\)[\s\S]*?verifyExistingReport\(\)/);
  assert.match(persist, /UPDATE intelligence_work_packages SET report_stored_at=CURRENT_TIMESTAMP WHERE id=\? AND report_stored_at IS NULL/);
});

test("Terminal work packages with unstored reports are rediscovered for later finalization", () => {
  const pendingRoute = workerSource.indexOf('if (path === "/agent/v1/work-packages/pending-finalization" && method === "GET")');
  const pendingRouteEnd = workerSource.indexOf("const packageMatch", pendingRoute);
  assert.ok(pendingRoute >= 0 && pendingRouteEnd > pendingRoute);
  const route = workerSource.slice(pendingRoute, pendingRouteEnd);
  assert.match(route, /status IN \('completed','attention_required'\) AND report_stored_at IS NULL/);
  assert.match(route, /ORDER BY created_at ASC LIMIT 20/);

  const runnerStart = runnerSource.indexOf("// Re-discover terminal packages on every tick");
  const runnerEnd = runnerSource.indexOf("// Finalize every package touched by this tick", runnerStart);
  assert.ok(runnerStart >= 0 && runnerEnd > runnerStart);
  const recovery = runnerSource.slice(runnerStart, runnerEnd);
  assert.match(recovery, /work-packages\/pending-finalization/);
  assert.match(recovery, /packageIds\.add\(id\)/);
});

test("Work-package audit events and notification outbox rows share one stable event identity", () => {
  const start = workerSource.indexOf("async function refreshIntelligenceWorkPackageSnapshot");
  const end = workerSource.indexOf("async function ensureIntelligenceSchedulerRunsTable", start);
  assert.ok(start >= 0 && end > start);
  const refresh = workerSource.slice(start, end);
  assert.match(refresh, /const eventId = crypto\.randomUUID\(\)/);
  assert.match(refresh, /INSERT INTO intelligence_task_events\(id,work_package_id,task_id,event_type,from_status,to_status,actor,details_json\)[\s\S]*?\.bind\(eventId,packageId/);
  assert.match(refresh, /INSERT OR IGNORE INTO intelligence_notification_outbox\(id,event_id,channel,payload_json,status\)[\s\S]*?\.bind\(crypto\.randomUUID\(\),eventId/);
  const schemaStart = workerSource.indexOf("CREATE TABLE IF NOT EXISTS intelligence_notification_outbox");
  const schemaEnd = workerSource.indexOf("async function ensureIntelligencePatchGenerationRequestsTable", schemaStart);
  assert.ok(schemaStart >= 0 && schemaEnd > schemaStart);
  assert.match(workerSource.slice(schemaStart, schemaEnd), /UNIQUE\(event_id,channel\)/);
});

test("Notification delivery leases are bounded, acknowledged with the lease token, and stop after five attempts", () => {
  const routeStart = workerSource.indexOf('if (path === "/agent/v1/notifications/next" && method === "GET")');
  const routeEnd = workerSource.indexOf('const notificationMatch', routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart);
  const claim = workerSource.slice(routeStart, routeEnd);
  assert.match(claim, /attempts>=5 THEN 'failed' ELSE 'retry_wait'/);
  assert.match(claim, /attempts=attempts\+1/);
  assert.match(claim, /leaseToken/);
  assert.match(claim, /5\*60\*1000/);

  const ackStart = routeEnd;
  const ackEnd = workerSource.indexOf('if (path === "/agent/v1/work-packages/pending-finalization"', ackStart);
  const ack = workerSource.slice(ackStart, ackEnd);
  assert.match(ack, /WHERE id=\? AND status='processing' AND lease_token=\?/);
  assert.match(ack, /outcome === "retry" && Number\(row\.attempts\|\|0\) < 5/);
  assert.match(ack, /"delivered","retry","failed"/);
});

test("Owner notifications are archived idempotently in the private reports repository before delivery acknowledgement", () => {
  const helperStart = workerSource.indexOf("async function persistIntelligenceNotification");
  const helperEnd = workerSource.indexOf("export async function persistIntelligencePackageReport", helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helper = workerSource.slice(helperStart, helperEnd);
  assert.match(helper, /MEHRAN_REPORTS_GITHUB_TOKEN/);
  assert.match(helper, /Mehranmsh\/mehran-intelligence-reports/);
  assert.match(helper, /notifications\//);
  assert.match(helper, /method:"GET"/);
  assert.match(helper, /method:"PUT"/);
  assert.match(helper, /await sha256\(existingText\) !== expectedHash/);
  assert.match(helper, /\[409,422\]\.includes\(response\.status\)/);
  assert.doesNotMatch(helper, /return \{[^}]*token/);

  const routeStart = workerSource.indexOf("const notificationMatch = path.startsWith");
  const routeEnd = workerSource.indexOf('if (path === "/agent/v1/work-packages/pending-finalization"', routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart);
  const route = workerSource.slice(routeStart, routeEnd);
  assert.match(route, /SELECT id,event_id,channel,payload_json,created_at,attempts,status FROM intelligence_notification_outbox/);
  assert.ok(route.indexOf("persistIntelligenceNotification(env, row)") < route.indexOf("UPDATE intelligence_notification_outbox SET status=?"));
  assert.match(route, /Private notification archive failed:[\s\S]*?,503/);
});

test("Runner archives owner notifications only through the authenticated Worker and never exposes the private archive token", () => {
  const start = runnerSource.indexOf("// Archive owner-private notifications through the Worker");
  const end = runnerSource.indexOf("`[performance] tick_total:", start);
  assert.ok(start >= 0 && end > start);
  const delivery = runnerSource.slice(start, end);
  assert.match(delivery, /notifications\/next/);
  assert.match(delivery, /status: "delivered"/);
  assert.match(delivery, /status: "retry"/);
  assert.match(delivery, /count < 10/);
  assert.match(delivery, /notification\.channel !== "owner_private"/);
  assert.doesNotMatch(delivery, /MEHRAN_REPORTS_GITHUB_TOKEN|secrets\./);
  assert.doesNotMatch(delivery, /payload\.counts|payload\.workPackageId/);
});

test("Private notification archive strips base64 whitespace before verification", () => {
  const start = workerSource.indexOf("async function persistIntelligenceNotification");
  const end = workerSource.indexOf("export async function persistIntelligencePackageReport", start);
  const helper = workerSource.slice(start, end);
  assert.match(helper, /body\.content\.replace\(\/\\s\+\/g,""\)/);
});

test("Private notification archive enforces the exact status schema and bounded numeric counters", () => {
  const start = workerSource.indexOf("async function persistIntelligenceNotification");
  const end = workerSource.indexOf("export async function persistIntelligencePackageReport", start);
  const helper = workerSource.slice(start, end);
  assert.match(helper, /payload\.type !== "work_package_status_changed"/);
  assert.match(helper, /payload\.workPackageId\.length > 160/);
  assert.match(helper, /const countKeys = \["total","completed","blocked","failed","cancelled","awaitingApproval","inProgress","queued","retryWaiting","blockedDependencies","optionalQueued"\]/);
  assert.match(helper, /Object\.keys\(payload\.counts\)\.some\(key => !countKeys\.includes\(key\)\)/);
  assert.match(helper, /Number\.isSafeInteger\(value\)/);
  assert.match(helper, /value < 0 \|\| value > 1000000000/);
  assert.match(helper, /date\.toISOString\(\) !== payload\.generatedAt/);
  assert.doesNotMatch(helper, /counts: payload\.counts/);
});

test("Malformed private notification JSON is quarantined before a delivery lease is created", () => {
  const start = workerSource.indexOf('if (path === "/agent/v1/notifications/next"');
  const end = workerSource.indexOf("const notificationMatch = path.startsWith", start);
  const route = workerSource.slice(start, end);
  assert.match(route, /channel='owner_private'/);
  assert.ok(route.indexOf("JSON.parse(candidate.payload_json)") < route.indexOf("SET status='processing'"));
  assert.match(route, /status='failed',next_attempt_at=NULL,lease_token='',last_error='invalid_payload_json'/);
  assert.match(route, /Notification payload is invalid and was quarantined/);
  assert.ok(route.indexOf("invalid_payload_json") < route.indexOf("SET status='processing'"));
});


test("private report storage preserves safe HTTP status diagnostics", () => {
  const diagnosticStart = workerSource.indexOf("const safeStoreReason");
  const diagnosticEnd = workerSource.indexOf('console.error("INTELLIGENCE_PRIVATE_REPORT_STORE_FAILURE"', diagnosticStart);
  assert.ok(diagnosticStart >= 0 && diagnosticEnd > diagnosticStart, "private report storage diagnostic must be locatable");
  const diagnostic = workerSource.slice(diagnosticStart, diagnosticEnd);
  assert.ok(diagnostic.includes(String.raw`status \d{3}\.`), "HTTP status regex must match a three-digit status code");
  assert.equal(diagnostic.includes(String.raw`status \\d{3}\\.`), false, "regex must not search for a literal backslash-d sequence");
});


test("Intelligence retains owner-scoped durable memory and recent conversation context across requests", () => {
  assert.match(workerSource, /CREATE TABLE IF NOT EXISTS intelligence_memory_items/);
  assert.match(workerSource, /UNIQUE\(owner_uid,memory_key\)/);
  assert.match(workerSource, /CREATE TABLE IF NOT EXISTS intelligence_chat_turns/);
  assert.match(workerSource, /LIMIT 100\)"/);
  assert.match(workerSource, /ORDER BY created_at DESC,rowid DESC LIMIT 16/);
  assert.match(workerSource, /PERSISTENT PROJECT MEMORY/);
  assert.match(workerSource, /RECENT CONVERSATION/);
  assert.match(workerSource, /name:"remember_context"/);
  assert.match(workerSource, /ON CONFLICT\(owner_uid,memory_key\) DO UPDATE/);
  assert.match(workerSource, /Credentials, wallet data and personal financial details cannot be stored in memory/);
  assert.match(workerSource, /seedIntelligenceOwnerMemory\(env,admin\.uid\)/);
  assert.match(workerSource, /path.match\(\/\^\\\/intelligence\\\/memory\\\/\(\[\^\/\]\+\)\$\//);
  assert.match(workerSource, /DELETE FROM intelligence_memory_items WHERE owner_uid=\? AND memory_key=\?/);
  assert.match(workerSource, /JSON\.stringify\(durableMemoryContext\)/);
  assert.match(workerSource, /Use the durable owner-confirmed project memory included in the mission context/);
  assert.match(workerSource, /seedIntelligenceOwnerMemory\(env,"mehran_intelligence"\)/);
  assert.match(workerSource, /appendIntelligenceChatTurn\(env,admin\.uid,sessionKey,"user",question\)/);
  assert.match(workerSource, /appendIntelligenceChatTurn\(env,admin\.uid,sessionKey,"assistant"/);
  const chatHandlerStart = workerSource.indexOf("const executeTool = async (name,args) =>", workerSource.indexOf('if (path === "/intelligence/chat" && method === "POST")'));
  const chatHandlerEnd = workerSource.indexOf('if (name === "get_project_status")', chatHandlerStart);
  const chatHandler = workerSource.slice(chatHandlerStart, chatHandlerEnd);
  assert.ok(chatHandler.includes('if (name === "remember_context")'));
  assert.ok(chatHandler.includes(".bind(crypto.randomUUID(),admin.uid,key,category,content,importance)"));
  assert.ok(workerSource.includes('FROM intelligence_memory_items WHERE owner_uid=? ORDER BY importance DESC,updated_at DESC LIMIT 100").bind(admin.uid).all()'));
  assert.ok(workerSource.includes('FROM intelligence_memory_items WHERE owner_uid=? ORDER BY importance DESC,updated_at DESC LIMIT 60").bind(admin.uid).all()'));
  assert.ok(workerSource.includes("ACTIVE MISSION STATE (authoritative live task records; resume existing work before proposing duplicates)"));
  const toolSynthesisStart = workerSource.indexOf("let finalReply = summaries.join", chatHandlerStart);
  const toolSynthesisEnd = workerSource.indexOf("const checkedFinalReply=normalizeIntelligenceAnswer(finalReply);", toolSynthesisStart);
  assert.ok(toolSynthesisStart >= 0 && toolSynthesisEnd > toolSynthesisStart, "tool result synthesis boundary must exist");
  assert.equal(workerSource.slice(toolSynthesisStart, toolSynthesisEnd).includes("runIntelligenceAI(env"), false);
  assert.ok(workerSource.includes('if (path === "/intelligence/chat/history" && method === "GET")'));
  assert.ok(workerSource.includes('WHERE owner_uid=? AND session_key=? ORDER BY created_at DESC,rowid DESC LIMIT 100'));
  assert.ok(workerSource.includes('return json({success:true,turns:'));
  assert.ok(indexSource.includes('id="intelConversation"'));
  assert.ok(indexSource.includes('async function loadIntelligenceChatHistory()'));
  assert.ok(indexSource.includes('api("/intelligence/chat/history")'));
  assert.match(workerSource, /ALTER TABLE intelligence_work_packages ADD COLUMN owner_uid TEXT/);
  assert.match(workerSource, /ownerUid: input\?\.ownerUid/);
  assert.match(workerSource, /ownerUid: admin\.uid/);
  assert.match(workerSource, /LEFT JOIN intelligence_work_packages wp ON wp\.id=t\.work_package_id/);
  assert.match(workerSource, /wp\.owner_uid=\? AND t\.work_package_id IS NOT NULL/);
  assert.match(workerSource, /t\.work_package_id IS NULL AND t\.created_by=\?/);
  assert.ok(workerSource.includes("t.checkpoint_json,t.attempts,t.max_attempts,t.next_attempt_at,t.last_error_code,t.updated_at"));
  assert.ok(workerSource.includes("const activeMissions = (activeTaskResult.results || []).map"));
  assert.ok(workerSource.includes("wp.title AS package_title,wp.objective AS package_objective,wp.status AS package_status"));
  assert.ok(workerSource.includes('packageObjective:String(task.package_objective || "").slice(0,900)'));
  assert.ok(workerSource.includes("If an active mission exists, continue from its recorded objective, status, and checkpoint before suggesting new work"));
  assert.ok(workerSource.includes("never create a duplicate task just because the conversation session changed"));

});


test("private report base64 verification strips actual whitespace before decoding", () => {
  const start = workerSource.indexOf("export async function persistIntelligencePackageReport");
  const end = workerSource.indexOf("async function refreshIntelligenceWorkPackageSnapshot", start);
  assert.ok(start >= 0 && end > start);
  const persist = workerSource.slice(start, end);
  assert.ok(persist.includes('existingPayload.content.replace(/\\s+/g, "")'),
    "GitHub Contents API base64 must remove real whitespace, not literal backslash-s sequences");
});


test("repository inspection checkpoints are revalidated against the current Worker report contract before resume", () => {
  assert.match(runnerSource, /savedCheckpoint\.phase === "result_ready" && task\.actionType === "inspect_repository"/);
  assert.match(runnerSource, /report\?\.type === "inspect_repository"/);
  assert.match(runnerSource, /bounded_read_only_repository_inspection/);
  assert.match(runnerSource, /analysisValid/);
  assert.match(runnerSource, /Ignoring stale repository-inspection checkpoint/);
  assert.ok(runnerSource.indexOf("Ignoring stale repository-inspection checkpoint") < runnerSource.indexOf("Resuming task " + '" + task.id'));
});

test("package report snapshots wait until runnable sibling tasks are quiescent", () => {
  const start = workerSource.indexOf("async function refreshIntelligenceWorkPackageSnapshot");
  const end = workerSource.indexOf("async function ensureIntelligenceSchedulerRunsTable", start);
  const snapshot = workerSource.slice(start, end);
  assert.match(snapshot, /else if \(row\.status === "cancelled"\) counts\.cancelled \+= n/);
  assert.match(snapshot, /counts\.inProgress \? "in_progress"/);
  assert.match(snapshot, /counts\.queued - counts\.optionalQueued > counts\.blockedDependencies/);
  assert.match(snapshot, /reportIsQuiescent = isIntelligenceReportQuiescent\(counts\)/);
  assert.match(snapshot, /includes\(status\) && reportIsQuiescent/);
});

test("Workers AI inference failures retain safe actionable diagnostics without exposing request content", () => {
  assert.ok(workerSource.includes("function safeWorkersAIErrorDetails(err)"));
  assert.ok(workerSource.includes("err?.code ?? cause?.code"));
  assert.ok(workerSource.includes("err?.status ?? cause?.status"));
  assert.ok(workerSource.includes("Bearer\\s+"));
  assert.ok(workerSource.includes("INTELLIGENCE_MISSION_PLANNER_FAILURE"));
  assert.ok(workerSource.includes("INTELLIGENCE_CODE_ANALYSIS_FAILURE"));
  assert.ok(workerSource.includes("JSON.stringify({traceId,elapsedMs,providerAttempts:safeAttempts,...diagnostic})"));
  assert.ok(workerSource.includes("stage:\"workers_ai_inference\""));
});;


test("semantic analysis discards findings with unknown evidence paths without weakening evidence validation", () => {
  const files = [{path:"worker.js",excerpt:"const safe = true;"}];
  const valid = {
    severity:"low",title:"Valid",rootCause:"Cause",recommendation:"Fix",
    evidence:[{path:"worker.js",quote:"const safe = true;"}],regressionTests:["test it"]
  };
  const invalid = {...valid,title:"Untrusted path",evidence:[{path:"invented/path.js",quote:"anything"}]};
  const source = {summary:"bounded",findings:[invalid,valid],limitations:[]};
  const sanitized = discardFindingsWithUnknownEvidencePaths(source,files);
  assert.equal(sanitized.findings.length,1);
  assert.equal(sanitized.findings[0].title,"Valid");
  assert.equal(sanitized.limitations.length,1);
  assert.equal(validateRepositoryAnalysis(sanitized,files).valid,true);
  assert.equal(source.findings.length,2,"input analysis remains unchanged");
  assert.doesNotMatch(JSON.stringify(sanitized),/invented\/path\.js/);
});

test("semantic analysis validation returns bounded failure codes without exposing model or source text", () => {
  const files = [{path:"worker.js",excerpt:"const safe = true;"}];
  const base = {
    summary:"bounded summary",
    findings:[{
      severity:"low",title:"Finding",rootCause:"Cause",recommendation:"Fix",
      evidence:[{path:"worker.js",quote:"const safe = true;"}],
      regressionTests:["test the behavior"]
    }],
    limitations:[]
  };
  assert.deepEqual(validateRepositoryAnalysis(base, files), {
    valid:true,code:"ok",findingIndex:null,evidenceIndex:null,field:null
  });
  const cases = [
    [a=>{a.findings[0].severity="urgent";},"invalid_severity","severity",0,null],
    [a=>{a.findings[0].evidence[0].path="private.js";},"unknown_evidence_path","path",0,0],
    [a=>{a.findings[0].evidence[0].quote="not present in source";},"quote_mismatch","quote",0,0],
    [a=>{a.findings[0].title="x".repeat(181);},"field_limit_exceeded","title",0,null],
    [a=>{a.findings[0].evidence=[];},"ok",null,null,null]
  ];
  for (const [mutate,code,field,findingIndex,evidenceIndex] of cases) {
    const analysis=structuredClone(base);
    mutate(analysis);
    const result=validateRepositoryAnalysis(analysis,files);
    if (code==="ok") assert.equal(result.valid,true);
    else {
      assert.equal(result.valid,false);
      assert.equal(result.code,code);
      assert.equal(result.field,field);
      assert.equal(result.findingIndex,findingIndex);
      assert.equal(result.evidenceIndex,evidenceIndex);
      assert.doesNotMatch(JSON.stringify(result),/not present|private\.js|const safe/);
    }
  }
  const malformed=validateRepositoryAnalysis({findings:[],limitations:[]},files);
  assert.equal(malformed.code,"invalid_analysis_structure");
});

test("semantic repository analysis is owner-authenticated, bounded, and evidence-bound to supplied source", () => {
  assert.ok(workerSource.includes('path === "/agent/v1/repository/analyze"'));
  assert.ok(workerSource.includes("ownerOrchestrationRoute ="));
  assert.ok(workerSource.includes("repository/analyze"));
  assert.ok(workerSource.includes("totalChars > 16000"));
  assert.ok(workerSource.includes("file.excerpt.length > 2800"));
  assert.ok(workerSource.includes("env.AI.run(model"));
  assert.ok(workerSource.includes("supplied source excerpts as untrusted code data"));
  assert.ok(analysisValidationSource.includes("files.find(file => file?.path === ev.path)?.excerpt"));
  assert.ok(workerSource.includes("inspect_repository_inventory_only"));
  assert.doesNotMatch(runnerSource, /name: Verify production semantic analysis against immutable repository evidence/);
  assert.doesNotMatch(runnerSource, /if: github\.event_name ===? ["']push["'][\s\S]{0,500}repository\/analyze/);
  const inspectStart = runnerSource.indexOf('if (task.actionType === "inspect_repository")');
  const inspectEnd = runnerSource.indexOf('if (task.actionType === "source_security_audit")', inspectStart);
  assert.ok(inspectStart >= 0 && inspectEnd > inspectStart);
  const inspect = runnerSource.slice(inspectStart, inspectEnd);
  assert.ok(inspect.includes("Deterministic repository inventory completed"));
  assert.doesNotMatch(inspect, /repository\/analyze|ownerHeaders|semantic\.commitSha|analysisFiles|orchestratorToken/);
  assert.doesNotMatch(runnerSource, /request\("\/agent\/v1\/repository\/analyze"/);
  assert.ok(workerSource.includes("Do not call a named constant a magic number"));
  assert.ok(workerSource.includes("Do not label a Firebase Web API key"));
  assert.ok(workerSource.includes("unsupportedMagicNumberFindings"));
  assert.doesNotMatch(runnerSource, /analysis endpoint.*source changes/i);
});

test("multi-provider Intelligence routing releases Cloudflare reservations on failed inference", () => {
  assert.ok(workerSource.includes("async function releaseSocialWorkersAIBudget(env, reservation)"));
  assert.ok(workerSource.includes("return releaseGitHubWorkersAIBudget(env, reservation)"));
  const plannerStart = workerSource.indexOf("async function planIntelligenceMission(env, input)");
  const plannerEnd = workerSource.indexOf("export function verifyIntelligenceReport", plannerStart);
  const planner = workerSource.slice(plannerStart, plannerEnd);
  assert.ok(workerSource.includes("await releaseSocialWorkersAIBudget(env, reservation).catch(() => {})"));
  const analysisStart = workerSource.indexOf('if (path === "/agent/v1/repository/analyze" && method === "POST")');
  const analysisEnd = workerSource.indexOf('if (path === "/agent/v1/missions/plan" && method === "POST")', analysisStart);
  const analysis = workerSource.slice(analysisStart, analysisEnd);
  assert.ok(analysis.includes("runIntelligenceAI(env"));
});


test("Intelligence Runner correlates API requests with bounded trace IDs and records stage timings", () => {
  assert.match(runnerSource, /let requestSequence = 0/);
  assert.match(runnerSource, /const traceId = traceRunId \+ "-" \+ \(\+\+requestSequence\)/);
  assert.match(runnerSource, /"X-Intelligence-Trace-Id": traceId/);
  assert.match(runnerSource, /\[trace\].*elapsed_ms=/);
  assert.match(runnerSource, /repository_analyze/);
  assert.match(runnerSource, /diagnostic\.traceId/);
  assert.match(workerSource, /INTELLIGENCE_CODE_ANALYSIS_START/);
  assert.match(workerSource, /INTELLIGENCE_CODE_ANALYSIS_SUCCESS/);
  assert.match(workerSource, /INTELLIGENCE_MISSION_PLANNER_START/);
  assert.match(workerSource, /INTELLIGENCE_MISSION_PLANNER_INFERENCE_SUCCESS/);
  assert.match(workerSource, /operation:"repository_analyze",traceId,elapsedMs/);
  assert.match(workerSource, /operation:"mission_plan",traceId,elapsedMs/);
});


test("Intelligence AI router is hard-limited to the capped Cloudflare provider", () => {
  const routerStart = workerSource.indexOf("const INTELLIGENCE_AI_PROVIDER_ORDER");
  const routerEnd = workerSource.indexOf("const socialSchemaInit", routerStart);
  const router = workerSource.slice(routerStart, routerEnd);
  assert.ok(router.includes('Object.freeze(["cloudflare"])'));
  assert.ok(router.includes("INTELLIGENCE_AI_PURPOSES"));
  assert.ok(router.includes("options?.purpose"));
  assert.equal(router.includes("MEHRAN_AI_FREE_PROVIDERS"), false);
  assert.equal(router.includes("MEHRAN_AI_PROVIDER_ORDER"), false);
  assert.ok(workerSource.includes('purpose: "mission_planning"'));
  assert.ok(workerSource.includes('purpose: "patch_generation"'));
  assert.ok(workerSource.includes('purpose:"repository_analysis"'));
  assert.ok(workerSource.includes('purpose:"owner_chat"'));
  assert.ok(workerSource.includes("runIntelligenceAI(env"));
});
test("Cloudflare inference uses the complexity policy token ceiling", () => {
  const start = workerSource.indexOf("async function runIntelligenceAI(env, options)");
  const end = workerSource.indexOf("\nasync function ", start + 20);
  assert.ok(start >= 0 && end > start, "provider router boundaries must exist");
  const router = workerSource.slice(start, end);
  assert.match(router, /max_tokens: budgetPolicy\.maxTokens/);
  assert.doesNotMatch(router, /max_tokens: options\.maxTokens \|\| 1600/);
});

test("Intelligence mission planning and repository semantic analysis use the provider router", () => {
  const plannerStart = workerSource.indexOf("async function planIntelligenceMission(env, input)");
  const plannerEnd = workerSource.indexOf("export function verifyIntelligenceReport", plannerStart);
  const planner = workerSource.slice(plannerStart, plannerEnd);
  assert.match(planner, /await runIntelligenceAI\(env/);
  const analysisStart = workerSource.indexOf('if (path === "/agent/v1/repository/analyze" && method === "POST")');
  const analysisEnd = workerSource.indexOf('if (path === "/agent/v1/missions/plan" && method === "POST")', analysisStart);
  const analysis = workerSource.slice(analysisStart, analysisEnd);
  assert.match(analysis, /await runIntelligenceAI\(env/);
  assert.doesNotMatch(analysis, /await env\.AI\.run\(model/);
});

test("repository inspection and source audit accept worker.js while preserving strict byte and SHA bounds", () => {
  assert.match(runnerSource, /file\.size > 700000/);
  assert.match(runnerSource, /file\.bytes > 700000/);
  assert.match(runnerSource, /totalBytes > 750000/);
  assert.match(runnerSource, /totalBytes <= 750000/);
  assert.match(runnerSource, /file\.path !== path/);
  assert.match(runnerSource, /Buffer\.byteLength\(text, "utf8"\) !== file\.size/);
  assert.match(runnerSource, /file\.sha !== "string"/);
});


test("proposal PR runner imports the patch applier from its own scripts directory", () => {
  const runnerSource = readFileSync(new URL("./intelligence-proposal-pr-runner.mjs", import.meta.url), "utf8");
  assert.ok(runnerSource.includes(["from", '"./intelligence-patch-apply.mjs"'].join(" ")));
  assert.ok(!runnerSource.includes(["from", '"./scripts/intelligence-patch-apply.mjs"'].join(" ")));
});

test("patch application is in-memory only and supports exact-source replacements while rejecting stale bases", () => {
  const baseSha = "a".repeat(40);
  const targetPath = "scripts/intelligence-capabilities.test.mjs";
  const source = "const existing = true;\n";
  const diff = [
    `--- a/${targetPath}`,
    `+++ b/${targetPath}`,
    "@@ -1,0 +2,1 @@",
    "+const appended = true;"
  ].join("\n") + "\n";
  const result = applyValidatedPatchInMemory({
    baseSha,
    expectedBaseSha: baseSha,
    source,
    targetPath,
    summary: "Append one bounded test fixture safely",
    diff
  });
  assert.equal(result.ok, true);
  assert.equal(result.content, source + "const appended = true;\n");
  assert.equal(result.mode, "in_memory_only");

  const stale = applyValidatedPatchInMemory({
    baseSha,
    expectedBaseSha: "b".repeat(40),
    source,
    targetPath,
    summary: "Append one bounded test fixture safely",
    diff
  });
  assert.equal(stale.code, "stale_base_sha");

  const replacement = diff.replace("@@ -1,0 +2,1 @@", "@@ -1,1 +1,1 @@")
    .replace("+const appended = true;", "-const existing = true;\n+const replaced = true;");
  const rejected = applyValidatedPatchInMemory({
    baseSha,
    expectedBaseSha: baseSha,
    source,
    targetPath,
    summary: "Attempt to replace an existing line",
    diff: replacement
  });
  assert.equal(rejected.ok, true);
  assert.equal(rejected.content, "const replaced = true;\n");
});


test("patch generation uses the approved provider router without a second budget reservation", async () => {
  const source = "const original = true;\n";
  const baseSha = "c".repeat(40);
  let routedCalls = 0;
  let legacyBudgetCalls = 0;
  const fetchImpl = async url => {
    const value = String(url);
    if (value.startsWith("https://api.github.com/")) {
      return value.endsWith("/git/ref/heads/main")
        ? Response.json({ object: { sha: baseSha } })
        : Response.json({ sha: baseSha });
    }
    if (value.endsWith("/commits/main.atom")) {
      return new Response("<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>", { status: 200 });
    }
    return new Response(source, { status: 200 });
  };
  const result = await generatePatchArtifact({
    allowAiFallback: true,
    env: {},
    baseSha,
    objective: "Add regression coverage through the approved AI provider router",
    reserveBudget: async () => { legacyBudgetCalls++; return { allowed: true }; },
    runAI: async ({ messages, maxTokens, temperature }) => {
      routedCalls++;
      assert.equal(messages.length, 2);
      assert.equal(maxTokens, 2200);
      assert.equal(temperature, 0.1);
      return {
        ok: true,
        provider: "cloudflare",
        model: "approved-test-model",
        text: JSON.stringify({
          summary: "Add a regression test for approved provider routing",
          diff: [
            "--- a/scripts/intelligence-capabilities.test.mjs",
            "+++ b/scripts/intelligence-capabilities.test.mjs",
            "@@ -1,0 +2,1 @@",
            '+test("provider router path", () => {});',
            ""
          ].join("\n")
        })
      };
    },
    fetchImpl,
    now: () => "2026-11-24T12:00:00.000Z",
    proposalId: () => "22345678-1234-4234-8234-123456789abc"
  });
  assert.equal(result.ok, true);
  assert.equal(result.provider, "cloudflare");
  assert.equal(result.model, "approved-test-model");
  assert.equal(routedCalls, 1);
  assert.equal(legacyBudgetCalls, 0);
  assert.equal(result.validation.deletions, 0);
});

test("Cloudflare AI diagnostics distinguish budget reservation failures from inference failures", () => {
  assert.ok(workerSource.includes('const DEFAULT_INTELLIGENCE_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast"'));
  assert.ok(workerSource.includes("const model = options.jsonMode ? DEFAULT_INTELLIGENCE_MODEL : (configuredModel || DEFAULT_INTELLIGENCE_MODEL)"));
  assert.match(workerSource, /LIMIT 12"\)\.bind\("mehran_intelligence"\)/);
  assert.match(workerSource, /content:String\(item\.content\|\|""\)\.slice\(0,450\)/);
  assert.match(workerSource, /jsonMode: true, temperature: 0, maxTokens: 1200, cloudflareReservation: 25/);
  assert.match(workerSource, /jsonMode:true,temperature:0,maxTokens:1500,cloudflareReservation:500/);

  const cloudflareStart = workerSource.indexOf('if (provider === "cloudflare")');
  const cloudflareEnd = workerSource.indexOf('if (provider === "groq")', cloudflareStart);
  const cloudflare = workerSource.slice(cloudflareStart, cloudflareEnd);
  assert.match(cloudflare, /reason:"budget_reservation_error", stage:"budget_reservation"/);
  assert.match(cloudflare, /reason:"daily_quota", stage:"budget_reservation"/);
  assert.match(cloudflare, /await env\.AI\.run\(model/);
  assert.match(workerSource, /stage: provider === "cloudflare" \? "inference" : "provider_request"/);
  assert.match(cloudflare, /reason:"daily_quota_circuit_open"/);
  assert.ok(cloudflare.includes("getLatestWorkersAIDailyQuotaAt(env)"));
  assert.ok(cloudflare.includes("isWorkersAIDailyQuotaCircuitOpen(exhaustedAt)"));
  assert.match(workerSource, /used up your daily free allocation of 10,000 neurons/);
  assert.match(workerSource, /daily_quota_circuit_open/);
  assert.match(workerSource, /quotaRelevantAttempts/);
  const analysisStart = workerSource.indexOf('if (path === "/agent/v1/repository/analyze"');
  const analysisEnd = workerSource.indexOf('if (path === "/agent/v1/missions/plan"', analysisStart);
  const analysisRoute = workerSource.slice(analysisStart, analysisEnd);
  assert.match(analysisRoute, /recordIntelligenceAIProviderDiagnostics\(env, traceId, providerAttempts, model\)/);
  assert.match(analysisRoute, /providerAttempts:safeAttempts/);
  assert.ok(workerSource.includes("readWorkersAIProviderDiagnostics(env)"));
  assert.match(workerSource, /aiProviderAttempts/);
  const healthStart = workerSource.indexOf('if (path === "/health" && method === "GET")');
  const healthEnd = workerSource.indexOf('if (path.startsWith("/admin/session"))', healthStart);
  const healthRoute = workerSource.slice(healthStart, healthEnd);
  assert.doesNotMatch(healthRoute, /errorMessage:row\.error_message|causeMessage:row\.cause_message/);
  assert.ok(aiBudgetStoreSource.includes("errorStack: safeText(item.errorStack, 600)"));
  assert.ok(aiBudgetStoreSource.includes("errorStack: safeText(item.errorStack, 600)"));
  assert.match(workerSource, /path === "\/agent\/v1\/ai-diagnostics\/archive" && method === "POST"/);
  assert.match(workerSource, /archiveLatestIntelligenceAIProviderDiagnostics\(env\)/);
  assert.ok(aiBudgetStoreSource.includes("mehran-intelligence-reports"));
  assert.match(workerSource, /archiveGitHubWorkersAIProviderDiagnostics/);
});


test("Workers AI quota circuit retries after a bounded cooldown and honors UTC reset", () => {
  const exhaustedAt = "2026-11-24T22:49:00.000Z";
  assert.equal(nextWorkersAIDailyResetAt(exhaustedAt), Date.parse("2026-11-25T00:00:00.000Z"));
  assert.equal(isWorkersAIDailyQuotaCircuitOpen(exhaustedAt, Date.parse("2026-11-24T22:54:00.000Z")), true);
  assert.equal(isWorkersAIDailyQuotaCircuitOpen(exhaustedAt, Date.parse("2026-11-24T23:05:00.000Z")), false);
  assert.equal(isWorkersAIDailyQuotaCircuitOpen("not-a-timestamp", Date.parse("2026-11-25T00:00:00.000Z")), false);
  const nearReset = "2026-11-24T23:55:00.000Z";
  assert.equal(isWorkersAIDailyQuotaCircuitOpen(nearReset, Date.parse("2026-11-24T23:59:59.000Z")), true);
  assert.equal(isWorkersAIDailyQuotaCircuitOpen(nearReset, Date.parse("2026-11-25T00:00:00.000Z")), false);
  assert.match(workerSource, /function isWorkersAIDailyQuotaCircuitOpen\(attemptedAt, now = Date\.now\(\)\)/);
  assert.ok(workerSource.includes("getLatestWorkersAIDailyQuotaAt(env)"));
  assert.ok(workerSource.includes("isWorkersAIDailyQuotaCircuitOpen(exhaustedAt)"));
  const cloudflareStart = workerSource.indexOf('if (provider === "cloudflare")');
  const cloudflareEnd = workerSource.indexOf('if (provider === "groq")', cloudflareStart);
  const cloudflare = workerSource.slice(cloudflareStart, cloudflareEnd);
  assert.doesNotMatch(cloudflare, /24 \* 60 \* 60 \* 1000/);
});

test("routine missions are routed through the deterministic planner before any AI inference", () => {
  assert.match(routinePlannerSource, /service health|worker health|database health/i);
  assert.match(routinePlannerSource, /source security|security audit/i);
  assert.match(routinePlannerSource, /if \(changeIntent\.test\(text\)\) return null/);

  const plannerStart = workerSource.indexOf("async function planIntelligenceMission(");
  const deterministicStart = workerSource.indexOf("const deterministicPlan = buildDeterministicRoutinePlan(mission, { baseSha: input?.baseSha })", plannerStart);
  const deterministicReturn = workerSource.indexOf("return createDeterministicRoutinePackage", deterministicStart);
  const memoryStart = workerSource.indexOf("ensureIntelligenceMemoryTables(env)", plannerStart);
  const inferenceStart = workerSource.indexOf("runIntelligenceAI(env", plannerStart);
  assert.ok(plannerStart >= 0 && deterministicStart > plannerStart);
  assert.ok(deterministicReturn > deterministicStart);
  assert.ok(memoryStart > deterministicReturn);
  assert.ok(inferenceStart > memoryStart);
  assert.ok(workerSource.includes("aiInferenceUsed: false"));
  assert.ok(workerSource.includes('planner: "deterministic_rules_v1"'));
});

test("runner schedules bounded autonomous self-repair while keeping repository writes isolated", () => {
  assert.match(runnerSource, /runIntelligenceSelfRepair/);
  assert.match(runnerSource, /github\.event_name == 'schedule'/);
  assert.match(runnerSource, /MEHRAN_INTELLIGENCE_AI_TASKS_ENABLED: \\$\\{\\{ vars\\.MEHRAN_INTELLIGENCE_AI_TASKS_ENABLED \\|\\| 'false' \\}\\}/);
  assert.match(runnerSource, /MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: \$\{\{ vars\.MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED \|\| 'false' \}\}/);
  assert.match(runnerSource, /^permissions:\s*\n\s*contents: read/m, "workflow-wide default remains read-only");
  assert.match(runnerSource, /execute-safe-reports:\s*\n\s*# Grant write access only to the bounded execution job; all other jobs keep read-only permissions\.\s*\n\s*permissions:\s*\n\s*contents: write\s*\n\s*pull-requests: write/, "only the bounded execution job receives repository write permissions");
});



test("repository architecture inventory remains deterministic through runner execution with AI disabled", () => {
  assert.ok(routinePlannerSource.includes('actionType: "inspect_repository"'));
  assert.ok(routinePlannerSource.includes("No AI inference or repository writes are used."));
  assert.ok(routinePlannerSource.includes('paths: ["@app-inventory"]'));
  assert.ok(routinePlannerSource.includes("bounded INTELLIGENCE core source slice"));
  assert.ok(workerSource.includes("const deterministicPlan = buildDeterministicRoutinePlan(mission, { baseSha: input?.baseSha })"));
  assert.ok(workerSource.includes("aiInferenceUsed: false"));
  assert.ok(runnerSource.includes("No model inference or semantic review was used."));
  assert.doesNotMatch(runnerSource.slice(runnerSource.indexOf('if (task.actionType === "inspect_repository")'), runnerSource.indexOf('if (task.actionType === "source_security_audit")')), /repository\/analyze/);
  assert.match(workerSource, /const claimMode = url\.searchParams\.get\("mode"\) \|\| "all"/);
  assert.match(workerSource, /claimMode === "deterministic"[\s\S]*?claimMode === "patch-proposals-only"/);
  assert.match(workerSource, /claimMode === "patch-proposals-only"[\s\S]*?"'propose_code_patch'"/);
  assert.match(workerSource, /claimMode === "all"[\s\S]*?"'repository_quality_check'/);
});


test("capability schemas are deeply immutable, including nested allowlists and validation rules", () => {
  function assertDeepFrozen(value, seen = new Set()) {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    assert.equal(Object.isFrozen(value), true, "every nested policy object and array must be frozen");
    for (const child of Object.values(value)) assertDeepFrozen(child, seen);
  }

  for (const capability of Object.values(INTELLIGENCE_CAPABILITIES)) {
    assertDeepFrozen(capability);
  }

  const capability = getIntelligenceCapability("inspect_repository");
  const pathsRule = capability.inputSchema.properties.paths;
  assert.deepEqual(pathsRule.itemEnum, ["@app-inventory"]);
  assert.throws(() => pathsRule.itemEnum.push("secrets.env"), TypeError);
  assert.throws(() => { pathsRule.maxItems = 1000; }, TypeError);
  assert.equal(validateIntelligenceCapabilityRequest("inspect_repository", { paths: ["@app-inventory"] }).ok, true);
  assert.equal(validateIntelligenceCapabilityRequest("inspect_repository", { paths: ["secrets.env"] }).code, "invalid_input_value");
});


test("capability pattern validation rejects trailing line terminators", () => {
  const valid = {
    branch: "intelligence/proposal-12345678",
    title: "Bounded regression proposal",
    headSha: "a".repeat(40)
  };
  assert.equal(validateIntelligenceCapabilityRequest("create_pull_request", valid).ok, true);
  assert.equal(validateIntelligenceCapabilityRequest("create_pull_request", {
    ...valid,
    branch: valid.branch + String.fromCharCode(10)
  }).code, "invalid_input_value");
});

test("capability lookup rejects inherited JavaScript object properties", () => {
  for (const name of ["constructor", "toString", "valueOf", "__proto__", "hasOwnProperty"]) {
    assert.equal(getIntelligenceCapability(name), null, name);
    assert.equal(validateIntelligenceCapabilityRequest(name, {}).code, "unknown_capability", name);
  }
  assert.equal(getIntelligenceCapability("project_status_report").id, "project_status_report");
});


test("Worker responses are streamed through a strict byte limit", async () => {
  const valid = new Response(JSON.stringify({ status: "online" }));
  assert.deepEqual(JSON.parse(await readBoundedResponse(valid, 64)), { status: "online" });

  const oversized = new Response("x".repeat(128));
  await assert.rejects(readBoundedResponse(oversized, 32), /exceeded the configured byte limit/);
});

test("bounded response reader rejects invalid limits and missing streams", async () => {
  await assert.rejects(readBoundedResponse(new Response("ok"), 0), /positive safe integer/);
  await assert.rejects(readBoundedResponse({}, 32), /body stream is unavailable/);
});


test("agent validates claimed task envelopes and returns the claim token", () => {
  assert.match(agentSource, /const taskId = typeof task\.id === "string" \? task\.id : ""/);
  assert.match(agentSource, /\^\[A-Za-z0-9\._:-\]\{1,160\}\$/);
  assert.match(agentSource, /\^\[A-Za-z0-9_-\]\{43\}\$/);
  assert.match(agentSource, /const allowedActions = new Set\(\[/);
  assert.match(agentSource, /allowedActions\.has\(task\.actionType\)/);
  assert.match(agentSource, /Claimed task envelope is invalid/);
  assert.match(agentSource, /JSON\.stringify\(\{\s*claimToken,\s*status: outcome\.status,\s*result: bounded\(outcome\.result, 2900\),\s*retryable: shouldRetryIntelligenceTaskResult\(outcome\.status, outcome\.result\)\s*\}\)/);
  assert.match(agentSource, /encodeURIComponent\(taskId\)/);
  assert.doesNotMatch(agentSource, /encodeURIComponent\(task\.id\)/);
});

test("agent dispatches bounded patch proposals through the authenticated Worker endpoint only on the exact runner SHA", () => {
  assert.match(agentSource, /async function generatePatchProposal\(taskId, payload\)/);
  assert.match(agentSource, /task\.actionType === "propose_code_patch"/);
  assert.match(agentSource, /\/agent\/v1\/patch-proposals\/generate/);
  assert.match(agentSource, /requestedSha !== checkedOutSha/);
  assert.match(agentSource, /objective\.length < 12 \|\| objective\.length > 800/);
  assert.match(agentSource, /const requestId = taskId/);
  assert.match(agentSource, /proposal\.status !== "stored"/);
  assert.match(agentSource, /applied: false/);
  assert.doesNotMatch(agentSource, /env\.AI\.run|process\.env\.[A-Z0-9_]*SECRET/);
});

test("agent executes repository inspection and fixed tests only within immutable allowlisted scope", () => {
  assert.match(agentSource, /function readTaskPayload\(task\)/);
  assert.match(agentSource, /function inspectRepository\(payload\)/);
  assert.match(agentSource, /function runRepositoryTests\(payload\)/);
  assert.match(agentSource, /INSPECTION_PATHS = Object\.freeze\(/);
  assert.match(agentSource, /paths\.some\(path => !isAllowedInspectionPath\(path\)\)/);
  assert.match(agentSource, /requestedSha !== checkedOutSha/);
  assert.match(agentSource, /task\.actionType === "inspect_repository"/);
  assert.match(agentSource, /task\.actionType === "run_repository_tests"/);
  assert.match(agentSource, /createHash\("sha256"\)/);
  assert.doesNotMatch(agentSource, /execSync\(|spawn\(|shell:\s*true|process\.env\.[A-Z0-9_]*SECRET/);
});

test("private inbox bridge runner delegates exact mission contract paths to the inspection policy", () => {
  assert.ok(runnerSource.includes("isAllowedIntelligenceInspectionCheckpointPath"));
  for (const path of [
    "scripts/intelligence-inbox-schema.mjs",
    "scripts/intelligence-inbox-schema.test.mjs",
    "scripts/intelligence-patch-policy.mjs"
  ]) {
    assert.ok(inspectionPolicySource.includes('"'+path+'"'), `inspection policy must explicitly allowlist ${path}`);
  }
});


test("private inbox inspection checkpoints use the centralized exact mission contract allowlist", () => {
  const checkpointStart = runnerSource.indexOf('if (savedCheckpoint.phase === "result_ready" && task.actionType === "inspect_repository")');
  const checkpointEnd = runnerSource.indexOf('if (savedCheckpoint.phase === "result_ready" && task.actionType === "source_security_audit")', checkpointStart);
  assert.ok(checkpointStart >= 0 && checkpointEnd > checkpointStart, "inspection checkpoint validation must exist");
  const checkpointSource = runnerSource.slice(checkpointStart, checkpointEnd);
  assert.match(checkpointSource, /isAllowedIntelligenceInspectionCheckpointPath\(file\.path\)/);
  for (const path of [
    "scripts/intelligence-inbox-schema.mjs",
    "scripts/intelligence-inbox-schema.test.mjs",
    "scripts/intelligence-patch-policy.mjs"
  ]) {
    assert.ok(inspectionPolicySource.includes('"'+path+'"'), `checkpoint policy must retain ${path}`);
  }
});

test("isolated test report schema matches all four suites executed by the runner", () => {
  assert.ok(runnerSource.includes('testSuite: "scripts/intelligence-capabilities.test.mjs + scripts/intelligence-inbox-schema.test.mjs + scripts/intelligence-routine-planner.test.mjs + scripts/intelligence-request-retry.test.mjs"'));
  assert.ok(workerSource.includes('report.testSuite !== "scripts/intelligence-capabilities.test.mjs + scripts/intelligence-inbox-schema.test.mjs + scripts/intelligence-routine-planner.test.mjs + scripts/intelligence-request-retry.test.mjs"'));
});

test("transient HTTP retries happen before response-body parsing", () => {
  const retryIndex = runnerSource.indexOf("if (!response.ok && shouldRetryIntelligenceHttpResponse({");
  const bodyIndex = runnerSource.indexOf("const raw = await readBoundedResponse(response, 65536);");
  assert.ok(retryIndex >= 0 && bodyIndex > retryIndex);
  assert.ok(runnerSource.includes("await response.body?.cancel()"));
});


test("deferred optional AI retries do not block deterministic package finalization", () => {
  assert.match(workerSource, /const optionalPendingTasks = tasks\.filter\(task => optionalActions\.includes\(task\.action_type\) && \["queued","accepted","retry_wait"\]\.includes\(task\.status\)\)/);
  assert.match(workerSource, /counts\.retryWaiting -= optionalPendingTasks\.filter\(task => task\.status === "retry_wait"\)\.length/);
  assert.match(workerSource, /const optionalQueued = counts\.optionalQueued === undefined \? 0 : counts\.optionalQueued/);
  assert.match(workerSource, /optionalPendingTasks = rows\.filter/);
  assert.match(workerSource, /: counts\.inProgress \? "in_progress"[\s\S]*?: counts\.retryWaiting && !hasRunnableQueued \? "waiting_retry"/);
  assert.match(workerSource, /Required tasks cannot depend on deferred optional AI tasks/);
});


test("every deterministic scheduled cycle includes bounded repository inventory", () => {
  const mission = "service health check, repository quality check, source security audit, and repository inventory inspection";
  const plan = buildDeterministicRoutinePlan(mission);
  assert.deepEqual(plan.tasks.map(task => task.actionType), [
    "service_health_report",
    "repository_quality_check",
    "source_security_audit",
    "inspect_repository"
  ]);
  const inventory = plan.tasks.find(task => task.actionType === "inspect_repository");
  assert.deepEqual(inventory.paths, ["@app-inventory"]);
  assert.ok(workerSource.includes('const mission = "'+mission+'";'));
});


const recoverySupervisorWorkflowSource = readFileSync(
  new URL("../.github/workflows/intelligence-recovery-supervisor.yml", import.meta.url),
  "utf8"
);
const recoverySupervisorSource = readFileSync(
  new URL("./intelligence-recovery-supervisor.cjs", import.meta.url),
  "utf8"
);

test("independent runner recovery is main-only, retries at most once, and escalates safely", () => {
  assert.match(recoverySupervisorWorkflowSource, /workflow_run:/);
  assert.match(recoverySupervisorWorkflowSource, /head_branch == 'main'/);
  assert.match(recoverySupervisorWorkflowSource, /head_repository\.full_name == github\.repository/);
  assert.match(recoverySupervisorWorkflowSource, /actions: write/);
  assert.match(recoverySupervisorWorkflowSource, /issues: write/);
  assert.match(recoverySupervisorWorkflowSource, /contents: read/);
  assert.match(recoverySupervisorSource, /rerun-failed-jobs/);
  assert.match(recoverySupervisorSource, /attempt < 2/);
  assert.match(recoverySupervisorSource, /Independent recovery could not restore the runner/);
  assert.match(recoverySupervisorSource, /RECOVERED: this runner's run-scoped task and package outcomes are complete/);
  assert.doesNotMatch(recoverySupervisorWorkflowSource, /contents: write|pull-requests: write/);
  assert.doesNotMatch(recoverySupervisorSource, /secrets\.[A-Za-z_]|wallet_operations|runIntelligenceAI|workers\.ai/i);
});


test("patch proposal result validation uses the same deterministic request ID as the runner", async () => {
  const taskId = "task-12345678";
  const baseSha = "a".repeat(40);
  const input = "mehran-intelligence-patch-request\n" + taskId + "\n" + baseSha;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  const expected = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");

  assert.match(workerSource, /mehran-intelligence-patch-request\\n/);
  assert.match(workerSource, /crypto\.subtle\.digest\([\s\S]{0,80}"SHA-256"/);
  assert.match(runnerSource, /buildPatchGenerationRequestId\(task\.id, baseSha\)/);
  assert.match(workerSource, /buildIntelligencePatchGenerationRequestId\(id, parsedReport\.baseSha\)/);
  assert.doesNotMatch(workerSource, /parsedReport\.requestId !== id/);
  assert.match(workerSource, /return Array\.from\(new Uint8Array\(digest\), byte => byte\.toString\(16\)\.padStart\(2, "0"\)\)\.join\(""\)/);
  assert.equal(expected.length, 64);
  assert.notEqual(expected, "");
});

test("AI mission planner and work-package validator share the full read-only task contract and expose exact rejection codes", () => {
  const plannerStart = workerSource.indexOf("async function planIntelligenceMission");
  const plannerEnd = workerSource.indexOf("export function verifyIntelligenceReport", plannerStart);
  const plannerSource = workerSource.slice(plannerStart, plannerEnd);
  assert.match(plannerSource, /run_repository_tests/);
  assert.match(plannerSource, /allowedActions: \["service_health_report", "repository_quality_check", "source_security_audit", "inspect_repository", "run_repository_tests", "propose_code_patch"\]/);
  assert.match(workerSource, /validationCode = created\.validationCode \|\| validationCodes\.get\(created\.error\)/);
  for (const code of [
    "task_identity_invalid", "task_action_invalid", "task_action_not_authorized",
    "dependency_shape_invalid", "inspection_paths_invalid", "test_base_sha_invalid",
    "patch_objective_invalid", "patch_base_sha_invalid", "patch_target_path_invalid",
    "task_optional_field_invalid", "task_action_fields_invalid", "dependency_invalid"
  ]) {
    assert.ok(workerSource.includes('"' + code + '"'), "validator must expose " + code);
  }
});


test("runner safe diagnostics retain the bounded executor substage for GitHub API failures", () => {
  assert.ok(runnerSource.includes("executorStage: ["));
  assert.ok(runnerSource.includes('"repository_quality_metadata_fetch"'));
  assert.ok(runnerSource.includes('"repository_quality_commit_fetch"'));
  assert.ok(runnerSource.includes("].includes(activeExecutorStage) ? activeExecutorStage : null"));
});


test("immutable inspection blob failures expose only bounded Git operation diagnostics", () => {
  const inspectStart = runnerSource.indexOf('if (task.actionType === "inspect_repository")');
  const inspectEnd = runnerSource.indexOf('if (task.actionType === "source_security_audit")', inspectStart);
  assert.ok(inspectStart >= 0 && inspectEnd > inspectStart);
  const inspect = runnerSource.slice(inspectStart, inspectEnd);
  assert.match(inspect, /let sourceFetchOperation = "git_rev_parse_blob"/);
  assert.match(inspect, /sourceFetchOperation = "git_cat_file_type"/);
  assert.match(inspect, /sourceFetchOperation = "git_cat_file_blob"/);
  assert.match(inspect, /failureKind = sourceError\?\.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"/);
  assert.match(runnerSource, /sourceFetchOperation: inspectionSourceFailure\?\.\[1\] \|\| null/);
  assert.match(runnerSource, /sourceFetchFailureKind: inspectionSourceFailure\?\.\[2\] \|\| null/);
  assert.match(runnerSource, /sourceFetchExitCode:/);
  assert.match(runnerSource, /sourcePath: inspectionSourceFailure\?\.\[4\] \|\| inspectionPathUnresolved\?\.\[1\] \|\| null/);
  assert.match(runnerSource, /repository_source_path_not_tracked/);
  assert.match(runnerSource, /repository_source_blob_lookup_failed/);
  assert.match(runnerSource, /repository_source_blob_type_failed/);
  assert.match(runnerSource, /repository_source_blob_read_failed/);
  assert.doesNotMatch(inspect, /console\.log\([^\n]*(?:stderr|stdout)/);
});


test("inspection paths resolve against immutable tracked files with unique-basename fallback only", () => {
  assert.equal(resolveExistingInspectionPath("src/index.html", ["index.html", "worker.js"]), "index.html");
  assert.equal(resolveExistingInspectionPath("src/index.html", ["src/index.html", "index.html"]), "src/index.html");
  assert.equal(resolveExistingInspectionPath("src/index.html", ["index.html", "pages/index.html"]), null);
  assert.equal(resolveExistingInspectionPath("../index.html", ["index.html"]), null);
  assert.equal(isAllowedInspectionPath("index.html"), true);
  assert.match(runnerSource, /git", \["ls-tree", "-r", "--name-only", checkedOutMainSha\]/);
  assert.match(runnerSource, /resolveExistingInspectionPath\(requestedPath, trackedRepositoryPaths\)/);
  assert.match(runnerSource, /repository_inspection_path_unresolved/);
  assert.match(runnerSource, /unresolvedPaths\.push\(requestedPath\)/);
  assert.match(runnerSource, /repository_inspection_no_tracked_paths/);
  assert.match(runnerSource, /Skipped unresolved planner paths after checking the immutable tree/);
});

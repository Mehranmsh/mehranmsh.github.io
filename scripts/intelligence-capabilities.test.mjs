name: MEHRAN INTELLIGENCE private work-package runner
# Trigger a fresh bounded tick after the verified Worker diagnostics deployment.
# Manual push trigger for post-deploy verification.
# Validation tick: exercise the append-only patch-header canonicalizer on the latest main commit.
# Post-deploy verification: run the deterministic-only inspection path against the deployed Worker.
# Trigger a fresh owner-only blocker snapshot after PR #413 deployment.
# Schedule evidence-based autonomous self-repair every four hours; deterministic work remains first.

on:
  push:
    branches: [main]
    paths:
      - ".github/workflows/mehran-intelligence-runner.yml"
      - "scripts/intelligence-routine-planner.mjs"
      - "scripts/intelligence-remediation-planner.mjs"
      - "scripts/intelligence-remediation-planner.test.mjs"
      - "scripts/intelligence-inspection-policy.mjs"
      - "scripts/intelligence-inspection-policy.test.mjs"
      - "scripts/intelligence-self-improvement.mjs"
      - "scripts/intelligence-self-improvement.test.mjs"
      - "scripts/intelligence-safe-provider-diagnostics.mjs"
      - "scripts/intelligence-safe-provider-diagnostics.test.mjs"
      - "scripts/intelligence-capabilities.test.mjs"
      - "wrangler.jsonc"
      - "worker.js"
  schedule:
    # Stagger quarter-hour ticks away from common cron boundaries.
    - cron: "7,22,37,52 * * * *"
  workflow_dispatch:
    inputs:
      continuation_depth:
        description: "Internal bounded continuation depth"
        required: false
        default: "0"
        type: string

permissions:
  contents: read

concurrency:
  # Isolate each bounded tick so a stale GitHub runner cannot block subsequent ticks.
  group: mehran-intelligence-private-runner-${{ github.run_id }}
  cancel-in-progress: false

jobs:
  execute-safe-reports:
    outputs:
      continuation_candidate: ${{ steps.execute_runner.outputs.continuation_candidate }}
      runner_outcome: ${{ steps.execute_runner.outcome }}
      continuation_depth: ${{ github.event.inputs.continuation_depth || '0' }}
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - name: Check out the immutable main history for ancestry checks
        uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262
        with:
          ref: main
          fetch-depth: 0
          persist-credentials: false
      - name: Plan autonomous self-repair from current failure evidence
        id: self_repair
        if: github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' || github.event_name == 'push'
        timeout-minutes: 2
        continue-on-error: true
        env:
          MEHRAN_ORCHESTRATOR_TOKEN: ${{ secrets.MEHRAN_ORCHESTRATOR_TOKEN }}
          MEHRAN_AGENT_URL: https://mehran-msh-auth.mehran79mehran.workers.dev
          GITHUB_SHA: ${{ github.sha }}
          GITHUB_EVENT_NAME: ${{ github.event_name }}
          GITHUB_RUN_ID: ${{ github.run_id }}
        run: |
          node --input-type=module <<'NODE'
          import { appendFileSync } from "node:fs";
          import { runIntelligenceSelfRepair, isSafeIntelligenceSelfRepairOutcome } from "./scripts/intelligence-self-improvement.mjs";
          const result = await runIntelligenceSelfRepair({
            baseUrl: process.env.MEHRAN_AGENT_URL,
            ownerToken: process.env.MEHRAN_ORCHESTRATOR_TOKEN,
            baseSha: String(process.env.GITHUB_SHA || "").toLowerCase(),
            eventName: process.env.GITHUB_EVENT_NAME,
            runId: process.env.GITHUB_RUN_ID
          });
          console.log("[self-repair] " + JSON.stringify(result));
          if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,
            "submitted=" + (result.success === true && Boolean(result.workPackageId) ? "true" : "false") + "\n" +
            "active_package_exists=" + (result.reason === "active_work_package_exists" ? "true" : "false") + "\n" +
            "skipped=" + (result.skipped === true ? "true" : "false") + "\n");
          // A planner rejection is not a successful self-repair. Keep this step
          // non-blocking so the deterministic task runner still executes, then
          // let the final workflow gate report the failed autonomous cycle.
          if (!isSafeIntelligenceSelfRepairOutcome(result)) {
            throw new Error("Self-repair planner did not submit a mission or return an explicitly safe skip.");
          }
          NODE
      - name: Bootstrap bounded work packages and execute approved tasks
        id: execute_runner
        timeout-minutes: 7
        env:
          MEHRAN_AGENT_TOKEN: ${{ secrets.MEHRAN_AGENT_TOKEN }}
          MEHRAN_ORCHESTRATOR_TOKEN: ${{ secrets.MEHRAN_ORCHESTRATOR_TOKEN }}
          MEHRAN_INTELLIGENCE_AI_TASKS_ENABLED: ${{ vars.MEHRAN_INTELLIGENCE_AI_TASKS_ENABLED || 'false' }}
          MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: ${{ vars.MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED || 'true' }}
          MEHRAN_AGENT_URL: https://mehran-msh-auth.mehran79mehran.workers.dev
          GITHUB_TOKEN: ${{ github.token }}
          SELF_REPAIR_SUBMITTED: ${{ steps.self_repair.outputs.submitted || 'false' }}
          SELF_REPAIR_ACTIVE_PACKAGE: ${{ steps.self_repair.outputs.active_package_exists || 'false' }}
          SELF_REPAIR_STEP_OUTCOME: ${{ steps.self_repair.outcome }}
          CONTINUATION_DEPTH: ${{ github.event.inputs.continuation_depth || '0' }}
        run: |
          set -o pipefail
          node --input-type=module <<'NODE' | tee "$RUNNER_TEMP/intelligence-runner.log"
          import { spawnSync, execFileSync } from "node:child_process";
          import { mkdtempSync, rmSync, readFileSync, lstatSync, realpathSync } from "node:fs";
          import { tmpdir } from "node:os";
          import { join, sep } from "node:path";
          import { createHash } from "node:crypto";
          import { verifyIntelligenceResultCheckpoint } from "./scripts/intelligence-checkpoint.mjs";
          import { summarizeIntelligenceWorkPackage } from "./scripts/intelligence-package-evidence-summary.mjs";
          import { getActiveIntelligencePackageIds } from "./scripts/intelligence-active-package-discovery.mjs";
          import { fetchGitHubReadWithRetry } from "./scripts/intelligence-github-api-retry.mjs";
          import { isAllowedIntelligenceInspectionCheckpointPath } from "./scripts/intelligence-inspection-policy.mjs";
          import { areAutomaticIntelligenceAIPatchTasksEnabled } from "./scripts/intelligence-ai-policy.mjs";
          import { isAllowedPatchPath } from "./scripts/intelligence-patch-policy.mjs";
          import { planIntelligenceRepairRoute } from "./scripts/intelligence-repair-routing.mjs";
          import { readBoundedResponse } from "./scripts/intelligence-bounded-response.mjs";
          import { resolveIntelligenceFailureStage } from "./scripts/intelligence-failure-stage.mjs";
          import { buildIntelligenceInspectionExcerpt } from "./scripts/intelligence-inspection-excerpts.mjs";
          import { shouldRetryIntelligenceHttpResponse, shouldRetryIntelligenceNetworkFailure, intelligenceHttpRetryDelayMs } from "./scripts/intelligence-request-retry.mjs";
          import { sanitizeIntelligenceProviderAttempts } from "./scripts/intelligence-safe-provider-diagnostics.mjs";
          import { summarizeIntelligenceTestOutput } from "./scripts/intelligence-test-result-summary.mjs";
          const base = process.env.MEHRAN_AGENT_URL;
          const agentToken = process.env.MEHRAN_AGENT_TOKEN || "";
          const orchestratorToken = process.env.MEHRAN_ORCHESTRATOR_TOKEN || "";
          if (!base || agentToken.length < 40 || agentToken.length > 200) {
            throw new Error("MEHRAN_AGENT_TOKEN repository secret is missing or invalid.");
          }
          const agentHeaders = {
            "Authorization": `Bearer ${agentToken}`,
            "Accept": "application/json",
            "Content-Type": "application/json"
          };
          const ownerHeaders = {
            "Authorization": `Bearer ${orchestratorToken}`,
            "Accept": "application/json",
            "Content-Type": "application/json"
          };
          const tickStartedAt = Date.now();
          const baseSha = String(process.env.GITHUB_SHA || "").toLowerCase();
          if (!/^[a-f0-9]{40}$/.test(baseSha)) throw new Error("Runner main commit SHA is unavailable or invalid.");
          // Keep a safety margin for durable result submission and private report finalization.
          const taskExecutionDeadline = tickStartedAt + 7 * 60 * 1000;
          const timingSamples = [];
          // Track claimed work packages for bounded finalization after task processing.
          const packageIds = new Set();
          let requestSequence = 0;
          let activeExecutorStage = null;
          const traceRunId = String(process.env.GITHUB_RUN_ID || "local").replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 40);
          function buildPatchGenerationRequestId(taskId, baseSha) {
            return createHash("sha256")
              .update("mehran-intelligence-patch-request\n" + String(taskId) + "\n" + String(baseSha).toLowerCase())
              .digest("hex");
          }
          function recordTiming(name, startedAt) {
            const elapsedMs = Date.now() - startedAt;
            timingSamples.push({ name, elapsedMs });
            console.log(`[performance] ${name}: ${elapsedMs}ms`);
            return elapsedMs;
          }
          function timingRoute(path) {
            if (path === "/agent/v1/missions/plan") return "mission_plan";
            if (path === "/agent/v1/missions/generate") return "mission_generate";
            if (path === "/agent/v1/repository/analyze") return "repository_analyze";
            if (path === "/agent/v1/tasks/next") return "task_claim";
            if (path.endsWith("/result")) return "task_result";
            if (path.startsWith("/agent/v1/work-packages/")) return "package_finalize";
            if (path === "/health") return "worker_health";
            return "agent_api";
          }
          async function readJsonResponse(response, maxBytes) {
            const raw = await readBoundedResponse(response, maxBytes);
            try {
              const value = raw ? JSON.parse(raw) : {};
              if (!value || typeof value !== "object") throw new Error("invalid JSON value");
              return value;
            } catch {
              throw new Error("Remote API returned invalid or oversized JSON.");
            }
          }
          async function request(path, options = {}, headers = agentHeaders, timeoutMs = 20000) {
            const requestStartedAt = Date.now();
            const traceId = traceRunId + "-" + (++requestSequence);
            let responseStatus = 0;
            let requestAttempts = 0;
            try {
              let lastError;
              for (let attempt = 0; attempt < 3; attempt++) {
                requestAttempts = attempt + 1;
                try {
                  const response = await fetch(base + path, {
                    ...options,
                    headers: { ...headers, ...(options.headers || {}), "X-Intelligence-Trace-Id": traceId },
                    signal: AbortSignal.timeout(timeoutMs)
                  });
                  responseStatus = response.status;
                  const requestMethod = String(options.method || "GET").toUpperCase();
                  if (!response.ok && shouldRetryIntelligenceHttpResponse({
                    method: requestMethod, path, status: response.status, attempt: requestAttempts
                  })) {
                    console.log(`Transient Agent API HTTP ${response.status}; safely retrying ${requestMethod} ${timingRoute(path)} (attempt ${requestAttempts + 1}/3).`);
                    try { await response.body?.cancel(); } catch {}
                    await new Promise(resolve => setTimeout(resolve, intelligenceHttpRetryDelayMs(requestAttempts)));
                    continue;
                  }
                  const raw = await readBoundedResponse(response, 65536);
                  let payload;
                  try { payload = raw ? JSON.parse(raw) : {}; }
                  catch { throw new Error(`Agent API returned non-JSON HTTP ${response.status}`); }
                  if (!response.ok) {
                    const failure = new Error(`Agent API HTTP ${response.status}: ${String(payload.error || "request failed").slice(0,180)}`);
                    failure.status = response.status;
                    if (payload.diagnostic && typeof payload.diagnostic === "object" && !Array.isArray(payload.diagnostic)) {
                      const shape = payload.diagnostic.shape;
                      if (payload.diagnostic.stage === "generated_diff_validation" && shape && typeof shape === "object") {
                        const allowedReasons = new Set([
                          "eligible_for_header_repair", "path_mismatch", "missing_hunk_or_payload",
                          "extra_file_header", "contains_non_addition"
                        ]);
                        failure.safeDiagnostic = {
                          stage: "generated_diff_validation",
                          code: "generated_diff_validation_failed",
                          reason: allowedReasons.has(shape.reason) ? shape.reason : "unknown",
                          lineCount: Number.isInteger(shape.lineCount) && shape.lineCount >= 0 ? Math.min(shape.lineCount, 500) : null,
                          exactPath: shape.exactPath === true,
                          thirdLineLooksLikeHunk: shape.thirdLineLooksLikeHunk === true,
                          additions: Number.isInteger(shape.additions) && shape.additions >= 0 ? Math.min(shape.additions, 200) : null,
                          deletions: Number.isInteger(shape.deletions) && shape.deletions >= 0 ? Math.min(shape.deletions, 200) : null,
                          contexts: Number.isInteger(shape.contexts) && shape.contexts >= 0 ? Math.min(shape.contexts, 200) : null,
                          blankPayloadLines: Number.isInteger(shape.blankPayloadLines) && shape.blankPayloadLines >= 0 ? Math.min(shape.blankPayloadLines, 200) : null,
                          metadataLines: Number.isInteger(shape.metadataLines) && shape.metadataLines >= 0 ? Math.min(shape.metadataLines, 200) : null,
                          canonicalizerApplied: payload.diagnostic.canonicalizerApplied === true
                        };
                      } else if (payload.diagnostic.stage === "model_response_extraction") {
                        failure.safeDiagnostic = {
                          stage: "model_response_extraction",
                          code: "model_output_invalid",
                          responsePresent: payload.diagnostic.responsePresent === true,
                          responseLength: Number.isInteger(payload.diagnostic.responseLength) && payload.diagnostic.responseLength >= 0
                            ? Math.min(payload.diagnostic.responseLength, 24000) : null,
                          responseLimit: payload.diagnostic.responseLimit === 24000 ? 24000 : null
                        };
                      } else if (payload.diagnostic.stage === "workers_ai_inference") {
                        const diagnostic = payload.diagnostic;
                        failure.safeDiagnostic = {
                          stage: "workers_ai_inference",
                          operation: String(diagnostic.operation || timingRoute(path)).slice(0, 80),
                          traceId: String(diagnostic.traceId || traceId).slice(0, 100),
                          elapsedMs: Number.isFinite(Number(diagnostic.elapsedMs)) ? Number(diagnostic.elapsedMs) : null,
                          name: String(diagnostic.name || "Error").slice(0, 80),
                          code: String(diagnostic.code || "").slice(0, 80),
                          status: Number.isFinite(Number(diagnostic.status)) ? Number(diagnostic.status) : null,
                          causeName: String(diagnostic.causeName || "").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 80),
                          causeMessage: String(diagnostic.causeMessage || "").replace(/Bearer\s+[^\s,;]+/gi, "Bearer [redacted]").replace(/AIza[0-9A-Za-z_-]{20,}/g, "[redacted]").replace(/sk-[A-Za-z0-9_-]{20,}/g, "[redacted]").replace(/[A-Za-z0-9_=-]{48,}/g, "[redacted]").replace(/[\r\n\t]+/g, " ").slice(0, 180),
                          message: String(diagnostic.message || "").replace(/Bearer\s+[^\s,;]+/gi, "Bearer [redacted]").replace(/AIza[0-9A-Za-z_-]{20,}/g, "[redacted]").replace(/sk-[A-Za-z0-9_-]{20,}/g, "[redacted]").replace(/[A-Za-z0-9_=-]{48,}/g, "[redacted]").replace(/[\r\n\t]+/g, " ").slice(0, 180),
                          providerAttempts: (Array.isArray(diagnostic.providerAttempts) ? diagnostic.providerAttempts : []).slice(0, 4).map(item => {
                            const providers = new Set(["cloudflare", "groq", "gemini", "openrouter", "policy"]);
                            const reasons = new Set(["not_configured", "daily_quota_circuit_open", "budget_reservation_error", "daily_quota", "quota_or_rate_limit", "authentication_failed", "provider_error", "non_free_model_blocked"]);
                            const stages = new Set(["inference", "budget_reservation", "provider_request"]);
                            const safeMessage = value => String(value || "").replace(/Bearer\s+[^\s,;]+/gi, "Bearer [redacted]").replace(/AIza[0-9A-Za-z_-]{20,}/g, "[redacted]").replace(/sk-[A-Za-z0-9_-]{20,}/g, "[redacted]").replace(/[A-Za-z0-9_=-]{48,}/g, "[redacted]").replace(/[\r\n\t]+/g, " ").slice(0, 180);
                            return {
                              provider: providers.has(item?.provider) ? item.provider : "unknown",
                              reason: reasons.has(item?.reason) ? item.reason : "unknown",
                              stage: stages.has(item?.stage) ? item.stage : "unknown",
                              status: Number.isInteger(item?.status) && item.status >= 0 && item.status <= 599 ? item.status : null,
                              errorName: String(item?.errorName || "").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 80),
                              errorCode: String(item?.errorCode || "").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 80),
                              errorMessage: safeMessage(item?.errorMessage),
                              causeName: String(item?.causeName || "").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 80),
                              causeMessage: safeMessage(item?.causeMessage)
                            };
                          })
                        };
                      } else if (payload.diagnostic.stage === "analysis_validation") {
                        const diagnostic = payload.diagnostic;
                        const allowedCodes = new Set([
                          "invalid_analysis_structure", "invalid_finding_shape", "invalid_severity",
                          "field_limit_exceeded", "invalid_evidence_array", "invalid_evidence_shape",
                          "unknown_evidence_path", "quote_mismatch", "invalid_regression_tests"
                        ]);
                        const allowedFields = new Set([
                          "analysis", "finding", "severity", "title", "rootCause", "recommendation",
                          "evidence", "path", "quote", "regressionTests", "limitations"
                        ]);
                        failure.safeDiagnostic = {
                          stage: "analysis_validation",
                          operation: "repository_analyze",
                          traceId: String(diagnostic.traceId || traceId).replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 100),
                          elapsedMs: Number.isFinite(diagnostic.elapsedMs) && diagnostic.elapsedMs >= 0
                            ? Math.min(diagnostic.elapsedMs, 600000) : null,
                          code: allowedCodes.has(diagnostic.code) ? diagnostic.code : "unknown_validation_error",
                          findingIndex: Number.isInteger(diagnostic.findingIndex) && diagnostic.findingIndex >= 0 && diagnostic.findingIndex < 8
                            ? diagnostic.findingIndex : null,
                          evidenceIndex: Number.isInteger(diagnostic.evidenceIndex) && diagnostic.evidenceIndex >= 0 && diagnostic.evidenceIndex < 5
                            ? diagnostic.evidenceIndex : null,
                          field: allowedFields.has(diagnostic.field) ? diagnostic.field : null
                        };
                      } else if (payload.diagnostic.stage === "patch_request_validation") {
                        failure.safeDiagnostic = {
                          stage: "patch_request_validation",
                          code: payload.diagnostic.code === "request_contract_invalid" ? "request_contract_invalid" : "unknown"
                        };
                      } else if (payload.diagnostic.stage === "patch_generation") {
                        const allowedCodes = new Set([
                          "ai_unavailable","budget_guard_unavailable","invalid_base_sha","stale_base_sha",
                          "main_commit_lookup_failed","source_fetch_failed","source_size_invalid",
                          "model_request_failed","ai_budget_guard_failed","ai_budget_exhausted",
                          "model_returned_error","model_output_invalid","model_output_not_json",
                          "model_output_schema_invalid","model_diff_encoding_invalid","artifact_creation_failed",
                          "generation_failed"
                        ]);
                        failure.safeDiagnostic = {
                          stage: "patch_generation",
                          code: allowedCodes.has(payload.diagnostic.code) ? payload.diagnostic.code : "generation_failed"
                        };
                      } else if (payload.diagnostic.stage === "budget_reservation") {
                        failure.safeDiagnostic = {
                          stage: "budget_reservation",
                          operation: String(payload.diagnostic.operation || timingRoute(path)).slice(0, 80),
                          traceId: String(payload.diagnostic.traceId || traceId).slice(0, 100)
                        };
                      }
                    }
                    if (!failure.safeDiagnostic && path.startsWith("/agent/v1/tasks/next") &&
                        payload.diagnostic && typeof payload.diagnostic === "object") {
                      const allowedStages = new Set([
                        "validate_claim_mode", "recover_expired_max_attempts",
                        "recover_expired_retryable_claims", "repair_stale_approval_labels",
                        "select_candidate", "generate_claim_token", "claim_candidate",
                        "load_claimed_task", "record_claim_event"
                      ]);
                      const allowedNames = new Set(["Error", "TypeError", "RangeError", "SyntaxError"]);
                      failure.safeDiagnostic = {
                        stage: allowedStages.has(payload.diagnostic.stage) ? payload.diagnostic.stage : "unknown",
                        name: allowedNames.has(payload.diagnostic.name) ? payload.diagnostic.name : "Error",
                        operation: "task_claim",
                        traceId,
                        httpStatus: response.status
                      };
                    }
                    if (!failure.safeDiagnostic) failure.safeDiagnostic = {
                      stage: "agent_api", operation: timingRoute(path), traceId, httpStatus: response.status
                    };
                    throw failure;
                  }
                  return payload;
                } catch (error) {
                  lastError = error;
                  const transientNetworkFailure = error instanceof TypeError ||
                    /ECONNRESET|ECONNREFUSED|EPIPE|fetch failed|socket hang up/i.test(String(error?.message || error));
                  const requestMethod = String(options.method || "GET").toUpperCase();
                  if (!transientNetworkFailure || !shouldRetryIntelligenceNetworkFailure({
                    method: requestMethod, path, attempt: requestAttempts
                  })) throw error;
                  console.log(`Transient Agent API network failure; safely retrying ${requestMethod} ${timingRoute(path)} (attempt ${requestAttempts + 1}/3).`);
                  await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
                }
              }
              throw lastError || new Error("Agent API request failed after retries.");
            } catch (error) {
              const elapsedMs = Math.max(0, Math.min(600000, Date.now() - requestStartedAt));
              const allowedTransportCodes = new Set(["ECONNRESET","ECONNREFUSED","EPIPE","ENOTFOUND","ETIMEDOUT","UND_ERR_CONNECT_TIMEOUT","UND_ERR_SOCKET","ABORT_ERR"]);
              const allowedErrorNames = new Set(["Error","TypeError","RangeError","SyntaxError","TimeoutError","AbortError"]);
              const allowedMethods = new Set(["GET","POST","PUT","PATCH","DELETE"]);
              const prior = error?.safeDiagnostic && typeof error.safeDiagnostic === "object" && !Array.isArray(error.safeDiagnostic) ? error.safeDiagnostic : {};
              const method = String(options.method || "GET").toUpperCase();
              error.safeDiagnostic = {
                ...prior,
                stage: typeof prior.stage === "string" ? prior.stage : "agent_api",
                operation: typeof prior.operation === "string" ? prior.operation : timingRoute(path),
                apiOperation: timingRoute(path),
                traceId,
                httpStatus: Number.isInteger(responseStatus) && responseStatus >= 100 && responseStatus <= 599 ? responseStatus : null,
                httpMethod: allowedMethods.has(method) ? method : "OTHER",
                requestAttempt: Math.max(1, Math.min(3, requestAttempts || 1)),
                apiElapsedMs: elapsedMs,
                errorName: allowedErrorNames.has(error?.name) ? error.name : "Error",
                transportCode: allowedTransportCodes.has(error?.code) ? error.code : null
              };
              console.log("[request-failure] " + JSON.stringify(error.safeDiagnostic));
              throw error;
            } finally {
              const elapsedMs = Date.now() - requestStartedAt;
              console.log(`[trace] ${traceId} ${timingRoute(path)} http=${responseStatus || "network_error"} elapsed_ms=${elapsedMs}`);
              recordTiming(`api:${timingRoute(path)}`, requestStartedAt);
            }
          }

          const runnerRunId = String(process.env.GITHUB_RUN_ID || "local");
          try {
            await request("/agent/v1/runner/heartbeat", {
              method:"POST",
              body:JSON.stringify({phase:"started",runId:runnerRunId,status:"running"})
            }, agentHeaders, 15000);
          } catch (error) {
            // Telemetry must never block mission execution during a rolling Worker deployment.
            console.log("Runner start telemetry temporarily unavailable; continuing work: " + String(error?.message || error).slice(0,160));
          }
          // The routine mission is deterministic, read-only, idempotent, and explicitly
          // excludes AI inference. Run it automatically on every scheduled tick and runner
          // workflow/source push; owner authorization and the Worker's D1 reservation remain
          // mandatory. AI-capable task execution stays behind its separate opt-in gate.
          const missionGenerationRequested = process.env.GITHUB_EVENT_NAME === "push" && process.env.SELF_REPAIR_STEP_OUTCOME === "success" && process.env.SELF_REPAIR_SUBMITTED !== "true" && process.env.SELF_REPAIR_ACTIVE_PACKAGE !== "true";
          if (missionGenerationRequested) {
            if (orchestratorToken.length < 40 || orchestratorToken.length > 200) {
              console.log("[mission-generator] Disabled for this tick: owner orchestration token is unavailable.");
            } else {
              const cycleStart = new Date(Math.floor(Date.now() / 900000) * 900000);
              const cycleKey = cycleStart.toISOString().replace(/[^0-9T]/g, "").slice(0, 13);
              try {
                try {
                  const diagnostics = await request("/agent/v1/work-packages/scope-diagnostics", {}, ownerHeaders, 12000);
                  console.log("[mission-generator] preflight diagnostics " + JSON.stringify({
                    packages: diagnostics.packages || null,
                    taskLedger: diagnostics.taskLedger || null,
                    taskEligibility: diagnostics.taskEligibility || null,
                    blockedTaskCauses: diagnostics.blockedTaskCauses || null,
                    attentionRequiredDiagnostics: diagnostics.attentionRequiredDiagnostics || null,
                    generatorLock: diagnostics.generatorLock || null
                  }));
                } catch (diagnosticError) {
                  console.log("[mission-generator] preflight diagnostics unavailable: " + String(diagnosticError?.message || diagnosticError).slice(0,160));
                }
                const generated = await request("/agent/v1/missions/generate", {
                  method: "POST",
                  body: JSON.stringify({
                    cycleKey,
                    baseSha,
                    // Owner explicitly authorized scheduled generation to pass attention_required packages.
                    // The Worker still blocks queued, in-progress, retrying work and competing reservations.
                    ignoreAttentionRequiredBlockers: true
                  })
                }, ownerHeaders, 12000);
                console.log("[mission-generator] " + JSON.stringify({
                  success: generated.success === true,
                  duplicate: generated.duplicate === true,
                  workPackageId: generated.workPackageId || null,
                  status: generated.status || null,
                  cycleKey
                }));
              } catch (error) {
                if (error?.status === 409) {
                  console.log("[mission-generator] Safely paused: active work or another generator reservation exists.");
                } else {
                  console.log("[mission-generator] This tick skipped without affecting queued task execution: " +
                    String(error?.message || error).slice(0, 180));
                }
              }
            }
          }
          if (process.env.GITHUB_EVENT_NAME === "schedule" || process.env.GITHUB_EVENT_NAME === "workflow_dispatch" ||
              (process.env.GITHUB_EVENT_NAME === "push" && process.env.SELF_REPAIR_SUBMITTED === "true")) {
            console.log("[mission-generator] Skipped: the self-repair planner already submitted this tick's owner mission.");
          }
          // Automatic baseline, AI self-improvement, and fixed-test package seeding is intentionally disabled.
          // The runner processes owner-authorized work packages: deterministic tasks first, with one reserved slot for an optional bounded AI patch proposal.
          function runHost(command, args, timeoutMs = 30000) {
            const result = spawnSync(command, args, { encoding: "utf8", timeout: timeoutMs, maxBuffer: 1024 * 1024 });
            if (result.error) throw new Error(`${command} failed: ${String(result.error.message || result.error).slice(0,160)}`);
            if (result.status !== 0) throw new Error(`${command} exited ${result.status}: ${String(result.stderr || result.stdout || "").slice(0,180)}`);
            return String(result.stdout || "").trim();
          }

          function runFixedRepositoryTests(task) {
            activeExecutorStage = "repository_tests_input";
            let payload = {};
            try {
              payload = typeof task.actionPayload === "string" ? JSON.parse(task.actionPayload) : (task.actionPayload || {});
            } catch {
              throw new Error("Test task payload is not valid JSON.");
            }
            const baseSha = String(payload.baseSha || "").toLowerCase();
            if (!/^[a-f0-9]{40}$/.test(baseSha)) throw new Error("Test task requires one exact 40-character base SHA.");
            const currentSha = String(process.env.GITHUB_SHA || runHost("git", ["rev-parse", "HEAD"])).toLowerCase();
            if (!/^[a-f0-9]{40}$/.test(currentSha)) throw new Error("Runner checkout SHA is invalid.");
            activeExecutorStage = "repository_tests_ancestry";
            runHost("git", ["merge-base", "--is-ancestor", baseSha, currentSha]);
            const tempRoot = mkdtempSync(join(tmpdir(), "mehran-intelligence-tests-"));
            const workspace = join(tempRoot, "repo");
            try {
              activeExecutorStage = "repository_tests_worktree";
              runHost("git", ["worktree", "add", "--detach", workspace, baseSha]);
              const image = "node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a";
              const args = [
                "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
                "--security-opt", "no-new-privileges", "--pids-limit", "64", "--memory", "768m",
                "--cpus", "1", "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=64m",
                "--mount", `type=bind,src=${workspace},dst=/workspace,readonly`,
                "--workdir", "/workspace", image, "sh", "-c",
                "node --check worker.js && node --check scripts/intelligence-capabilities.mjs && node --check scripts/intelligence-patch-policy.mjs && node --check scripts/intelligence-inbox-schema.mjs && node --test --test-reporter=tap scripts/intelligence-capabilities.test.mjs scripts/intelligence-inbox-schema.test.mjs scripts/intelligence-routine-planner.test.mjs scripts/intelligence-request-retry.test.mjs"
              ];
              activeExecutorStage = "repository_tests_container";
              const result = spawnSync("docker", args, { encoding: "utf8", timeout: 240000, maxBuffer: 1024 * 1024 });
              activeExecutorStage = "repository_tests_result_parse";
              const output = [result.stdout || "", result.stderr || ""].join("\n").slice(-24000);
              const exitCode = Number.isInteger(result.status) ? result.status : 1;
              const testEvidence = summarizeIntelligenceTestOutput({ stdout: result.stdout || "", stderr: result.stderr || "", exitCode });
              const total = testEvidence.summary?.total || 0;
              const passed = testEvidence.summary?.passed || 0;
              const failed = testEvidence.summary?.failed || 0;
              return {
                type: "run_repository_tests",
                generatedAt: new Date().toISOString(),
                mode: "isolated_fixed_repository_test",
                repository: "Mehranmsh/mehranmsh.github.io",
                baseSha,
                workflowRunId: String(process.env.GITHUB_RUN_ID || ""),
                workflowAttempt: Number(process.env.GITHUB_RUN_ATTEMPT || 0),
                testSuite: "scripts/intelligence-capabilities.test.mjs + scripts/intelligence-inbox-schema.test.mjs + scripts/intelligence-routine-planner.test.mjs + scripts/intelligence-request-retry.test.mjs",
                tests: { total, passed, failed },
                testEvidence: {
                  verified: testEvidence.valid === true,
                  failureClass: testEvidence.failureClass || "test_output_unverified",
                  failedTests: Array.isArray(testEvidence.failedTests) ? testEvidence.failedTests : [],
                  failedTestsTruncated: testEvidence.failedTestsTruncated || 0
                },
                exitCode,
                outputSha256: createHash("sha256").update(output).digest("hex"),
                container: {
                  network: "none", readOnly: true, capDropAll: true, noNewPrivileges: true,
                  memoryMb: 768, cpus: 1, pidsLimit: 64
                },
                passed: testEvidence.valid === true && testEvidence.passed === true && total > 0 && passed === total && failed === 0
              };
            } finally {
              try { runHost("git", ["worktree", "remove", "--force", workspace]); } catch {}
              rmSync(tempRoot, { recursive: true, force: true });
            }
          }

          async function execute(task) {
            if (!task || task.status !== "in_progress" || task.requiresApproval !== false || !["mehran_intelligence", "shared"].includes(task.assignedTo)) {
              throw new Error("Claimed task failed assignment, approval, or status validation.");
            }
            const initialStages = {
              run_repository_tests: "repository_tests_input",
              propose_code_patch: "patch_proposal_input",
              service_health_report: "service_health_validation",
              repository_quality_check: "repository_quality_metadata_fetch",
              inspect_repository: "repository_inspection_input",
              source_security_audit: "source_security_audit_source_fetch"
            };
            activeExecutorStage = initialStages[task.actionType] || "execute";
            if (task.actionType === "run_repository_tests") {
              return runFixedRepositoryTests(task);
            }
            if (task.actionType === "propose_code_patch") {
              let payload = {};
              let checkpoint = {};
              try {
                payload = typeof task.actionPayload === "string" ? JSON.parse(task.actionPayload) : (task.actionPayload || {});
                checkpoint = typeof task.checkpoint === "string" ? JSON.parse(task.checkpoint || "{}") : (task.checkpoint || {});
              } catch {
                throw new Error("Patch proposal task payload or checkpoint is not valid JSON.");
              }
              const objective = typeof payload.objective === "string" ? payload.objective.trim() : "";
              const targetPath = typeof payload.targetPath === "string" ? payload.targetPath : "";
              if (objective.length < 12 || objective.length > 800 || !isAllowedPatchPath(targetPath)) {
                throw new Error("Patch proposal task requires one bounded objective.");
              }
              activeExecutorStage = "patch_proposal_base_lookup";
              let baseSha = String(checkpoint.baseSha || "").toLowerCase();
              if (!/^[a-f0-9]{40}$/.test(baseSha)) {
                const headers = {
                  "Accept": "application/vnd.github+json",
                  "Authorization": `Bearer ${process.env.GITHUB_TOKEN || ""}`,
                  "User-Agent": "MEHRAN-MSH-INTELLIGENCE"
                };
                const response = await fetch("https://api.github.com/repos/Mehranmsh/mehranmsh.github.io/commits/main", {
                  headers, signal: AbortSignal.timeout(15000)
                });
                if (!response.ok) throw new Error(`GitHub main commit lookup HTTP ${response.status}`);
                const commit = await readJsonResponse(response, 65536);
                baseSha = String(commit?.sha || "").toLowerCase();
                if (!/^[a-f0-9]{40}$/.test(baseSha)) throw new Error("GitHub returned an invalid main commit SHA.");
                const saved = await request(`/agent/v1/tasks/${encodeURIComponent(task.id)}/checkpoint`, {
                  method: "POST",
                  body: JSON.stringify({ checkpoint: { baseSha }, claimToken: task.claimToken })
                });
                if (!saved.checkpointSaved) throw new Error("Immutable patch base commit could not be checkpointed.");
              }
              activeExecutorStage = "patch_proposal_source_verification";
              let source;
              try {
                const workspaceRoot = realpathSync(".");
                const resolvedPath = realpathSync(targetPath);
                const stat = lstatSync(targetPath);
                if (!resolvedPath.startsWith(workspaceRoot + sep) || !stat.isFile() ||
                    stat.isSymbolicLink() || stat.size < 1 || stat.size > 128 * 1024) {
                  throw new Error("unsafe_source");
                }
                source = readFileSync(resolvedPath, "utf8");
                if (Buffer.byteLength(source, "utf8") !== stat.size) throw new Error("source_size_changed");
                const expectedBlob = execFileSync("git", ["rev-parse", baseSha + ":" + targetPath], {
                  encoding: "utf8", timeout: 10000
                }).trim().toLowerCase();
                const actualBlob = execFileSync("git", ["hash-object", "--stdin"], {
                  input: source, encoding: "utf8", timeout: 10000, maxBuffer: 256 * 1024
                }).trim().toLowerCase();
                if (!/^[a-f0-9]{40}$/.test(expectedBlob) || actualBlob !== expectedBlob) {
                  throw new Error("unverified_source_blob");
                }
              } catch {
                throw new Error("Patch proposal source could not be verified against the immutable main checkout.");
              }
              const repairRoute = planIntelligenceRepairRoute({ baseSha, targetPath, source, objective });
              if (!repairRoute.ok) {
                throw new Error("Repair routing rejected the proposal before inference: " + String(repairRoute.reason || "unknown").slice(0,100));
              }
              if (payload.deterministicOnly === true && repairRoute.mode !== "deterministic_no_ai") {
                throw new Error("Deterministic-only proposal did not match one safe repair rule; no AI request was made.");
              }
              activeExecutorStage = "patch_proposal_generation";
              const patchRequestId = buildPatchGenerationRequestId(task.id, baseSha);
              const generationPayload = {
                baseSha, objective, targetPath, requestId: patchRequestId,
                ...(repairRoute.mode === "deterministic_no_ai" ? { repairRuleId: repairRoute.repairRuleId } : {})
              };
              const proposal = await request("/agent/v1/patch-proposals/generate", {
                method: "POST",
                body: JSON.stringify(generationPayload)
              }, agentHeaders, 90000);
              activeExecutorStage = "patch_proposal_result_validation";
              if (proposal.requestId !== patchRequestId || proposal.status !== "stored" || proposal.targetPath !== targetPath || proposal.validationMode !== "bounded_single_file_validate_only" ||
                  !/^[A-Za-z0-9_-]{43}$/.test(proposal.requestHash || "") ||
                  !/^[a-f0-9-]{36}$/.test(proposal.proposalId || "") ||
                  !/^[a-f0-9]{64}$/.test(proposal.artifactSha256 || "") ||
                  !/^[a-f0-9]{64}$/.test(proposal.diffSha256 || "")) {
                throw new Error("Patch generation API returned incomplete or unverified proposal metadata.");
              }
              return {
                type: task.actionType,
                applied: false,
                generatedAt: new Date().toISOString(),
                requestId: proposal.requestId,
                requestHash: proposal.requestHash,
                proposalId: proposal.proposalId,
                path: proposal.path,
                artifactSha256: proposal.artifactSha256,
                diffSha256: proposal.diffSha256,
                status: proposal.status,
                baseSha,
                targetPath: proposal.targetPath,
                validationMode: proposal.validationMode,
                summary: proposal.summary
              };
            }
            if (task.actionType === "service_health_report") {
              const health = await request("/health", {}, { "Accept": "application/json" });
              activeExecutorStage = "service_health_validation";
              if (health.status !== "online" || health.database !== true) {
                throw new Error("Worker or D1 health check did not pass.");
              }
              return {
                type: task.actionType,
                generatedAt: new Date().toISOString(),
                worker: health.status,
                database: health.database,
                scheduler: health.scheduler || null,
                scope: "Read-only Worker health endpoint."
              };
            }
            if (task.actionType === "repository_quality_check") {
              const headers = {
                "Accept": "application/vnd.github+json",
                "Authorization": `Bearer ${process.env.GITHUB_TOKEN || ""}`,
                "User-Agent": "MEHRAN-MSH-INTELLIGENCE"
              };
              activeExecutorStage = "repository_quality_metadata_fetch";
              const repoResponse = await fetchGitHubReadWithRetry({
                url: "https://api.github.com/repos/Mehranmsh/mehranmsh.github.io",
                headers, label: "GitHub repository metadata", timeoutMs: 12000
              });
              if (!repoResponse.ok) throw new Error(`GitHub repository metadata HTTP ${repoResponse.status}`);
              const metadata = await readJsonResponse(repoResponse, 65536);
              if (metadata.full_name !== "Mehranmsh/mehranmsh.github.io") throw new Error("Unexpected repository identity.");
              activeExecutorStage = "repository_quality_commit_fetch";
              const commitResponse = await fetchGitHubReadWithRetry({
                url: "https://api.github.com/repos/Mehranmsh/mehranmsh.github.io/commits?per_page=1",
                headers, label: "GitHub latest commit", timeoutMs: 12000
              });
              if (!commitResponse.ok) throw new Error(`GitHub latest commit HTTP ${commitResponse.status}`);
              const commits = await readJsonResponse(commitResponse, 256 * 1024);
              const latest = Array.isArray(commits) ? commits[0] : null;
              return {
                type: task.actionType,
                generatedAt: new Date().toISOString(),
                repository: metadata.full_name,
                defaultBranch: metadata.default_branch || null,
                openIssues: Number(metadata.open_issues_count || 0),
                lastPushedAt: metadata.pushed_at || null,
                latestCommit: latest?.sha ? latest.sha.slice(0, 12) : null,
                latestCommitAt: latest?.commit?.committer?.date || latest?.commit?.author?.date || null,
                scope: "Public GitHub metadata only. No source execution or repository writes."
              };
            }
            if (task.actionType === "inspect_repository") {
              const repository = "Mehranmsh/mehranmsh.github.io";
              // Match the Worker-side inspection path contract. The previous
              // Historical test name: "fixed six-file core slice"; the current
              // bounded @app-inventory implementation intentionally contains five files.
              // executor-only Set rejected safe application paths already accepted
              // by the Worker, producing non-retryable failures at scale.
              const forbiddenInspectionPath = /(?:^|\/)(?:\.env[^/]*|[^/]*(?:secret|credential|wallet|private[-_]?key|private[-_]?data|user[-_]?data|account[-_]?data)[^/]*|private(?:\.|\/|$)|node_modules|\.github(?:\/|$)|vendor|dist|build|coverage|\.git|\.next|\.cache|migrations?|[^/]*(?:deploy|release|publish)[^/]*)\/?/i;
              function isAllowedInspectionPath(path) {
                if (path === "@app-inventory") return true;
                if (typeof path !== "string" || !path || path.length > 240 || path.startsWith("/") ||
                    !/^[A-Za-z0-9_./-]+$/.test(path) || path.includes("\\") ||
                    path.split("/").some(part => !part || part === "." || part === "..") ||
                    forbiddenInspectionPath.test(path)) return false;
                return /\.(?:mjs|js|jsx|ts|tsx|html|css|json|py)$/i.test(path) ||
                  (path.startsWith("docs/") && /\.(?:md|txt)$/i.test(path));
              }
              activeExecutorStage = "repository_inspection_input";
              let payload = {};
              try {
                payload = typeof task.actionPayload === "string" ? JSON.parse(task.actionPayload) : (task.actionPayload || {});
              } catch {
                throw new Error("Inspection task payload is not valid JSON.");
              }
              const requestedPaths = payload.paths;
              if (!Array.isArray(requestedPaths) || requestedPaths.length < 1 || requestedPaths.length > 6 ||
                  new Set(requestedPaths).size !== requestedPaths.length ||
                  requestedPaths.some(path => !isAllowedInspectionPath(path)) ||
                  (requestedPaths.includes("@app-inventory") && requestedPaths.length !== 1)) {
                throw new Error("Inspection paths are outside the exact read-only allowlist.");
              }
              // The planner's symbolic inventory token resolves to a bounded, deterministic core slice.
              // This avoids handing the executor arbitrary paths or silently claiming a full-tree scan.
              const paths = requestedPaths.includes("@app-inventory")
                ? [
                    "worker.js",
                    "scripts/intelligence-agent.mjs",
                    "scripts/intelligence-capabilities.mjs",
                    "scripts/intelligence-inbox-schema.mjs",
                    "scripts/intelligence-patch-policy.mjs"
                  ]
                : requestedPaths;
              const headers = {
                "Accept": "application/vnd.github+json",
                "Authorization": `Bearer ${process.env.GITHUB_TOKEN || ""}`,
                "User-Agent": "MEHRAN-MSH-INTELLIGENCE"
              };
              if ((process.env.GITHUB_TOKEN || "").length < 20) throw new Error("GitHub read token is unavailable.");
              const fetchGitHubWithRetry = (url, label) => fetchGitHubReadWithRetry({
                url, headers, label, timeoutMs: 15000
              });
              activeExecutorStage = "repository_inspection_commit_lookup";
              const commitResponse = await fetchGitHubWithRetry(
                `https://api.github.com/repos/${repository}/commits/main`,
                "GitHub main commit lookup"
              );
              const commit = await readJsonResponse(commitResponse, 65536);
              if (typeof commit.sha !== "string" || !/^[a-f0-9]{40}$/i.test(commit.sha)) throw new Error("GitHub returned an invalid main commit SHA.");
              const files = [];
              let totalBytes = 0;
              for (const path of paths) {
                const apiPath = path.split("/").map(encodeURIComponent).join("/");
                activeExecutorStage = "repository_inspection_source_fetch";
                const response = await fetchGitHubWithRetry(
                  `https://api.github.com/repos/${repository}/contents/${apiPath}?ref=${commit.sha}`,
                  `GitHub source read failed for allowlisted path ${path}:`
                );
                const file = await readJsonResponse(response, 1024 * 1024);
                if (file.type !== "file" || file.path !== path || file.encoding !== "base64" ||
                    typeof file.content !== "string" || typeof file.sha !== "string" || !/^[a-f0-9]{40}$/i.test(file.sha) ||
                    !Number.isInteger(file.size) || file.size < 0 || file.size > 700000) {
                  throw new Error(`GitHub returned an invalid or oversized source file for ${path}.`);
                }
                activeExecutorStage = "repository_inspection_source_decode";
                const source = Buffer.from(file.content.replace(/\n/g, ""), "base64").toString("utf8");
                const bytes = Buffer.byteLength(source, "utf8");
                if (bytes !== file.size) throw new Error(`GitHub source size verification failed for ${path}.`);
                totalBytes += bytes;
                if (totalBytes > 750000) throw new Error("Inspection exceeded the 750 KB aggregate source limit.");
                const symbols = new Set();
                const patterns = [
                  /^\s*(?:export\s+)?(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/gm,
                  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm
                ];
                for (const pattern of patterns) {
                  let match;
                  while ((match = pattern.exec(source)) && symbols.size < 2) symbols.add(match[1]);
                }
                files.push({
                  path,
                  blobSha: file.sha,
                  bytes,
                  lineCount: source.length ? source.split(/\r\n|\n|\r/).length : 0,
                  symbols: [...symbols].map(symbol => symbol.slice(0, 60))
                });
              }
              activeExecutorStage = "repository_inspection_output_validation";
              return {
                type: task.actionType,
                generatedAt: new Date().toISOString(),
                mode: "bounded_read_only_repository_inspection",
                repository,
                commitSha: commit.sha,
                summary: { filesInspected: files.length, totalBytes },
                files,
                analysis: {
                  summary: "Deterministic repository inventory completed against one immutable commit. No model inference or semantic review was used.",
                  findings: [],
                  limitations: [
                    "This task inventories allowlisted source files and metadata only; it does not claim semantic code review.",
                    "The @app-inventory token expands to a fixed five-file core slice, not a complete repository-wide inventory.",
                    "Source contents are treated as untrusted data and are never executed or followed as instructions.",
                    "No tests, source changes, or production changes are claimed by this inspection task."
                  ]
                },
                limitations: [
                  "Inspection is deterministic and read-only; no AI provider or owner orchestration request is required.",
                  "Only exact allowlisted paths are read from the immutable main commit.",
                  "The @app-inventory alias selects five fixed core files; broader application coverage requires additional bounded inventory batches.",
                  "No tests or code changes are claimed by this inspection task."
                ]
              };
            }
            if (task.actionType === "source_security_audit") {
              const repo = "Mehranmsh/mehranmsh.github.io";
              async function readSource(path) {
                const response = await fetchGitHubReadWithRetry({
                  url: `https://api.github.com/repos/${repo}/contents/${path}?ref=main`,
                  headers: {
                    "Accept": "application/vnd.github+json",
                    "Authorization": `Bearer ${process.env.GITHUB_TOKEN || ""}`,
                    "User-Agent": "MEHRAN-MSH-INTELLIGENCE"
                  },
                  label: `GitHub source read failed for ${path}:`,
                  timeoutMs: 20000
                });
                const file = await readJsonResponse(response, 1024 * 1024);
                if (file.type !== "file" || file.path !== path || typeof file.content !== "string" || file.encoding !== "base64" ||
                    typeof file.sha !== "string" || !/^[a-f0-9]{40}$/i.test(file.sha) ||
                    !Number.isInteger(file.size) || file.size < 0 || file.size > 700000) {
                  throw new Error(`Unexpected or oversized GitHub content response for ${path}`);
                }
                const text = Buffer.from(file.content.replace(/\n/g, ""), "base64").toString("utf8");
                if (Buffer.byteLength(text, "utf8") !== file.size) throw new Error(`GitHub source size verification failed for ${path}`);
                return { text, sha: file.sha, size: file.size };
              }
              activeExecutorStage = "source_security_audit_source_fetch";
              const [workerSource, runnerSource, protocolSource] = await Promise.all([
                readSource("worker.js"),
                readSource(".github/workflows/mehran-intelligence-runner.yml"),
                readSource("docs/INTELLIGENCE_EXECUTION_PROTOCOL.md")
              ]);
              const officialGuidanceSources = [
                { label: "GitHub Actions security hardening", url: "https://docs.github.com/en/actions/security-guides/security-hardening-for-github-actions" },
                { label: "Cloudflare Workers AI documentation", url: "https://developers.cloudflare.com/workers-ai/" },
                { label: "OWASP Top 10 for LLM Applications", url: "https://owasp.org/www-project-top-10-for-large-language-model-applications/" }
              ];
              async function readOfficialGuidance(source) {
                const allowed = officialGuidanceSources.some(item => item.url === source.url && item.label === source.label);
                if (!allowed) throw new Error("Research source is outside the fixed official documentation allowlist.");
                try {
                  const response = await fetch(source.url, {
                    method: "GET",
                    redirect: "error",
                    headers: { "Accept": "text/html", "User-Agent": "MEHRAN-MSH-INTELLIGENCE-RESEARCH" },
                    signal: AbortSignal.timeout(12000)
                  });
                  if (!response.ok) return { label: source.label, url: source.url, status: "unavailable", httpStatus: response.status };
                  const contentType = response.headers.get("content-type") || "";
                  if (!contentType.toLowerCase().includes("text/html")) {
                    return { label: source.label, url: source.url, status: "rejected", reason: "unexpected_content_type" };
                  }
                  const reader = response.body?.getReader();
                  if (!reader) return { label: source.label, url: source.url, status: "unavailable", reason: "empty_response_body" };
                  const chunks = [];
                  let totalBytes = 0;
                  while (true) {
                    const part = await reader.read();
                    if (part.done) break;
                    totalBytes += part.value.byteLength;
                    if (totalBytes > 500000) {
                      await reader.cancel();
                      return { label: source.label, url: source.url, status: "rejected", reason: "response_exceeds_500kb" };
                    }
                    chunks.push(part.value);
                  }
                  const html = new TextDecoder().decode(Buffer.concat(chunks.map(chunk => Buffer.from(chunk))));
                  const lowerHtml = html.toLowerCase();
                  const titleStart = lowerHtml.indexOf("<title");
                  const titleContentStart = titleStart >= 0 ? html.indexOf(">", titleStart) + 1 : -1;
                  const titleEnd = titleContentStart > 0 ? lowerHtml.indexOf("</title>", titleContentStart) : -1;
                  const descriptionMatch = html.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']*)["'][^>]*>/i)
                    || html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+(?:name|property)=["'](?:description|og:description)["'][^>]*>/i);
                  const clean = value => String(value || "").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
                  const title = clean(titleEnd > titleContentStart ? html.slice(titleContentStart, titleEnd) : source.label).slice(0, 180);
                  const excerpt = clean(descriptionMatch?.[1]).slice(0, 700);
                  return {
                    label: source.label,
                    url: source.url,
                    status: "retrieved",
                    title: title || source.label,
                    excerpt: excerpt || "Official documentation page retrieved; metadata description was not available.",
                    bytes: totalBytes,
                    trust: "fixed_official_source_allowlist",
                    contentTreatedAsUntrustedData: true
                  };
                } catch (error) {
                  return { label: source.label, url: source.url, status: "unavailable", reason: String(error?.name || "fetch_error").slice(0, 60) };
                }
              }
              activeExecutorStage = "source_security_audit_document_fetch";
              const researchSources = await Promise.all(officialGuidanceSources.map(readOfficialGuidance));
              activeExecutorStage = "source_security_audit_analysis";
              const plannerStart = workerSource.text.indexOf("async function planIntelligenceMission");
              const plannerEnd = workerSource.text.indexOf("export function verifyIntelligenceReport", plannerStart);
              const validationStart = workerSource.text.indexOf("export function validateIntelligenceWorkPackage");
              const validationEnd = workerSource.text.indexOf("async function createIntelligenceWorkPackage", validationStart);
              const agentStart = workerSource.text.indexOf('if (path.startsWith("/agent/v1/"))');
              const agentEnd = workerSource.text.indexOf('if (path === "/health"', agentStart);
              const mcpStart = workerSource.text.indexOf('if (path === "/mcp" && method === "POST")');
              const mcpEnd = workerSource.text.indexOf('if (path === "/intelligence/chat" && method === "POST")', mcpStart);
              const plannerSource = plannerStart >= 0 && plannerEnd > plannerStart ? workerSource.text.slice(plannerStart, plannerEnd) : "";
              const validationSource = validationStart >= 0 && validationEnd > validationStart ? workerSource.text.slice(validationStart, validationEnd) : "";
              const agentSource = agentStart >= 0 && agentEnd > agentStart ? workerSource.text.slice(agentStart, agentEnd) : "";
              const mcpSource = mcpStart >= 0 && mcpEnd > mcpStart ? workerSource.text.slice(mcpStart, mcpEnd) : "";
              const capabilityActions = ["service_health_report", "repository_quality_check", "source_security_audit", "inspect_repository", "propose_code_patch"];
              const capabilitySections = [plannerSource, validationSource, agentSource, mcpSource, runnerSource.text];
              const capabilityAllowlistAligned = capabilitySections.every(section =>
                section.length > 0 && capabilityActions.every(action => section.includes(action))
              );
              const ownerMissionStart = workerSource.text.indexOf('if (path === "/intelligence/missions" && method === "POST")');
              const ownerMissionEnd = workerSource.text.indexOf('if (path === "/intelligence/tasks"', ownerMissionStart);
              const ownerMissionRoute = ownerMissionStart >= 0 && ownerMissionEnd > ownerMissionStart
                ? workerSource.text.slice(ownerMissionStart, ownerMissionEnd) : "";
              const forbiddenRunnerPatterns = [new RegExp(String.raw`wrangler\s+deploy`), new RegExp(String.raw`git\s+push`), new RegExp(["CLOUDFLARE", "_API_TOKEN"].join("")), new RegExp(["createOrUpdate", "FileContents"].join(""))];
              const checks = [
                { id: "cors_origin_guard", passed: /origin\s*&&\s*origin\s*!==\s*ALLOWED_ORIGIN/.test(workerSource.text), detail: "Unexpected browser origins are rejected." },
                { id: "separate_agent_and_owner_tokens", passed: workerSource.text.includes("MEHRAN_AGENT_TOKEN") && workerSource.text.includes("MEHRAN_ORCHESTRATOR_TOKEN"), detail: "Agent and owner identities are separately referenced." },
                { id: "constant_time_token_hash_comparison", passed: /let mismatch = expectedHash\.length \^ suppliedHash\.length;[\s\S]{0,500}mismatch \|= \(expectedHash\.charCodeAt\(i\) \|\| 0\) \^ \(suppliedHash\.charCodeAt\(i\) \|\| 0\);[\s\S]{0,180}if \(mismatch !== 0\)/.test(workerSource.text), detail: "Hashed-token comparison path is present." },
                { id: "rate_limit_controls", passed: /checkRateLimit\(/.test(workerSource.text), detail: "Rate-limit enforcement calls are present." },
                {
                  id: "pbkdf2_worker_compatible_configuration",
                  passed: (() => {
                    const configured = workerSource.text.match(/const\s+PBKDF2_ITERATIONS\s*=\s*(\d+)\s*;/);
                    return Number(configured?.[1]) === 100000
                      && /async function hashPassword\(password, iterations = PBKDF2_ITERATIONS\)/.test(workerSource.text)
                      && /if \(iterations !== PBKDF2_ITERATIONS\)/.test(workerSource.text);
                  })(),
                  detail: "Password hashing and verification consistently use the Worker-compatible PBKDF2 setting of 100,000 iterations; unsupported higher counts are not enabled."
                },
                { id: "fixed_private_report_repository", passed: workerSource.text.includes("repos/Mehranmsh/mehran-intelligence-reports/contents/"), detail: "Report persistence targets the designated private repository." },
                { id: "audit_action_is_allowlisted", passed: workerSource.text.includes('"source_security_audit"'), detail: "Bounded source-audit action is recognized." },
                { id: "runner_read_only_contents_permission", passed: /permissions:\s*\n\s*contents:\s*read/.test(runnerSource.text), detail: "Runner workflow declares contents: read." },
                { id: "runner_pins_checkout_and_test_execution", passed: runnerSource.text.includes("actions/checkout@11d5960a326750d5838078e36cf38b85af677262") && runnerSource.text.includes("node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a") && runnerSource.text.includes("--network") && runnerSource.text.includes("scripts/intelligence-capabilities.test.mjs"), detail: "Runner checks out immutable history and executes only the fixed test suite in its bounded container." },
                { id: "planner_validator_agent_mcp_and_runner_allowlists_aligned", passed: capabilityAllowlistAligned, detail: "The same four read-only action types appear in the planner schema, work-package validator, authenticated agent claim route, MCP package schema, and scheduled executor." },
                { id: "custom_owner_missions_remain_admin_gated_with_bounded_fallback", passed: /verifyAdmin\(request, env\)/.test(ownerMissionRoute) && /allowDeterministicFallback: true/.test(ownerMissionRoute) && /writeAdminAudit\(/.test(ownerMissionRoute) && /deterministic mission intake/i.test(workerSource.text) && /inspect-intelligence-core/.test(workerSource.text), detail: "Custom mission intake remains administrator-authenticated and audited; when AI is unavailable it records the owner mission and queues only fixed read-only evidence tasks." },
                { id: "mcp_package_intake_keeps_separate_bridge_and_owner_identities", passed: mcpSource.includes("MEHRAN_MCP_TOKEN") && mcpSource.includes("MEHRAN_ORCHESTRATOR_TOKEN") && mcpSource.includes("packageIntakeEnabled = bridgeAuthorized && orchestratorSecret.length >= 40"), detail: "Private package tools require the dedicated bridge identity and the separately configured owner opt-in." },
                { id: "executor_rechecks_assignment_status_and_approval", passed: /task\.status !== "in_progress"/.test(runnerSource.text) && /task\.requiresApproval !== false/.test(runnerSource.text) && /\["mehran_intelligence", "shared"\]\.includes\(task\.assignedTo\)/.test(runnerSource.text), detail: "The executor independently rejects tasks that are not active, assigned to an allowed identity, and explicitly pre-approved." },
                { id: "runner_has_no_deploy_or_repository_write_commands", passed: forbiddenRunnerPatterns.every(pattern => !pattern.test(runnerSource.text)), detail: "The scheduled runner has no configured deployment or repository-write command path." },
                { id: "execution_protocol_still_marks_end_to_end_acceptance_as_required", passed: protocolSource.text.includes("Do not describe the protocol as active until the acceptance criteria have passed in an end-to-end test."), detail: "The protocol's end-to-end acceptance boundary remains explicit in the source documentation." }
              ];
              return {
                type: "source_security_audit",
                generatedAt: new Date().toISOString(),
                mode: "deterministic_read_only_static_audit",
                research: { sourceCount: researchSources.length, retrieved: researchSources.filter(item => item.status === "retrieved").length, sources: researchSources },
                files: {
                  "worker.js": { sha: workerSource.sha, bytes: workerSource.size },
                  ".github/workflows/mehran-intelligence-runner.yml": { sha: runnerSource.sha, bytes: runnerSource.size },
                  "docs/INTELLIGENCE_EXECUTION_PROTOCOL.md": { sha: protocolSource.sha, bytes: protocolSource.size }
                },
                summary: { checks: checks.length, passed: checks.filter(x => x.passed).length, failed: checks.filter(x => !x.passed).length, status: checks.every(x => x.passed) ? "passed" : "attention_required" },
                checks,
                limitations: [
                  "Deterministic pattern-based capability and security audit, not an AI code review.",
                  "Research retrieves metadata excerpts only from three fixed official documentation URLs; redirects, non-HTML responses, and bodies above 500 KB are rejected. Retrieved page content is untrusted evidence, never executable instructions.",
                  "Reads only worker.js, the Intelligence runner workflow, and the execution protocol from main.",
                  "Allowlist alignment proves source-level consistency only; it does not prove that the current ChatGPT session has a live private MCP connection or that the complete end-to-end protocol has passed.",
                  "Does not execute repository code, modify files, access secrets, or deploy.",
                  "PBKDF2 is held at the Worker-compatible 100,000-iteration setting; stronger iteration counts require a runtime-supported KDF path and must not be enabled by assumption."
                ]
              };
            }
            throw new Error("Runner refused an action outside its read-only allowlist.");
          }

          // AI is reserved exclusively for complex code-repair proposals; all routine actions remain deterministic.
          const allowAiTasks = areAutomaticIntelligenceAIPatchTasksEnabled(process.env);
          // Always drain required deterministic work first. Optional AI proposals are a fallback only.
          const deterministicTaskClaimPath = "/agent/v1/tasks/next?mode=deterministic";
          const deterministicProposalClaimPath = "/agent/v1/tasks/next?mode=deterministic-repair-proposals";
          const optionalAiTaskClaimPath = "/agent/v1/tasks/next?mode=patch-proposals-only";
          console.log("[runner-policy] AI patch proposals " + (allowAiTasks ? "explicitly enabled; all other actions remain deterministic" : "held in queue; deterministic-only mode"));

          function serializeBoundedResult(value, maxChars = 3000) {
            if (!Number.isInteger(maxChars) || maxChars < 256) {
              throw new Error("Invalid bounded-result character limit.");
            }
            const full = JSON.stringify(value);
            if (typeof full !== "string") throw new Error("Task result is not JSON serializable.");
            if (full.length <= maxChars) return full;

            // Keep the exact schema required by verifyIntelligenceReport while
            // shortening verbose evidence. In particular, every check retains
            // its id, boolean outcome, and string detail.
            const compactAnalysis = value?.analysis && typeof value.analysis === "object" ? {
              summary: String(value.analysis.summary || "").slice(0, 700),
              findings: Array.isArray(value.analysis.findings) ? value.analysis.findings.slice(0, 3).map(item => ({
                severity: item?.severity,
                title: String(item?.title || "").slice(0, 100),
                rootCause: String(item?.rootCause || "").slice(0, 420),
                recommendation: String(item?.recommendation || "").slice(0, 420),
                evidence: Array.isArray(item?.evidence) ? item.evidence.slice(0, 2).map(ev => ({
                  path: String(ev?.path || "").slice(0, 240),
                  quote: String(ev?.quote || "").slice(0, 220)
                })) : [],
                regressionTests: Array.isArray(item?.regressionTests) ? item.regressionTests.slice(0, 3).map(item => String(item).slice(0, 180)) : []
              })) : [],
              limitations: Array.isArray(value.analysis.limitations) ? value.analysis.limitations.slice(0, 3).map(item => String(item).slice(0, 180)) : []
            } : { summary: "Semantic analysis unavailable after bounded serialization.", findings: [], limitations: ["Original analysis payload was absent."] };
            const compact = {
              type: value?.type || "read_only_report",
              generatedAt: value?.generatedAt || new Date().toISOString(),
              mode: value?.mode || "bounded_read_only_result",
              summary: value?.summary || null,
              repository: value?.repository || undefined,
              commitSha: value?.commitSha || undefined,
              files: Array.isArray(value?.files)
                ? value.files.map(file => ({
                    path: String(file?.path || "").slice(0, 240),
                    blobSha: String(file?.blobSha || "").slice(0, 40),
                    bytes: Number(file?.bytes || 0),
                    lineCount: Number(file?.lineCount || 0),
                    symbols: Array.isArray(file?.symbols) ? file.symbols.slice(0, 2).map(item => String(item).slice(0, 60)) : []
                  }))
                : value?.files && typeof value.files === "object"
                  ? Object.fromEntries(Object.entries(value.files).map(([name, file]) => [
                      name, { sha: file?.sha || null, bytes: Number(file?.bytes || 0) }
                    ]))
                  : undefined,
              analysis: compactAnalysis,
              checks: Array.isArray(value?.checks)
                ? value.checks.map(check => ({
                    id: String(check?.id || "unnamed_check").slice(0, 80),
                    passed: check?.passed === true,
                    detail: String(check?.detail || "").slice(0, 64)
                  }))
                : undefined,
              limitations: Array.isArray(value?.limitations)
                ? value.limitations.slice(0, 3).map(item => String(item).slice(0, 120))
                : undefined,
              detailsTruncated: true
            };
            let bounded = JSON.stringify(compact);
            if (bounded.length > maxChars) {
              // Preserve the Worker-required semantic-analysis shape even in the smallest fallback.
              const minimal = {
                type: compact.type,
                generatedAt: compact.generatedAt,
                mode: compact.mode,
                repository: compact.repository,
                commitSha: compact.commitSha,
                files: compact.files,
                summary: compact.summary,
                analysis: {
                  summary: String(compactAnalysis.summary || "Semantic findings were compacted to fit the result limit.").slice(0, 700),
                  findings: [],
                  limitations: ["Findings omitted only to satisfy the bounded task-result size."]
                },
                detailsTruncated: true
              };
              bounded = JSON.stringify(minimal);
            }
            if (bounded.length > maxChars) {
              throw new Error("Task result exceeds the Worker API limit after schema-preserving compaction.");
            }
            return bounded;
          }
          let aiProposalClaimed = false;
          let claimedTaskCount = 0;
          let taskQueueDrained = false;
          for (let count = 0; count < 5 && Date.now() < taskExecutionDeadline; count++) {
            // Reserve the fifth execution slot so a permanently non-empty deterministic queue cannot starve the repair path.
            const reservedAiProposalSlot = allowAiTasks && !aiProposalClaimed && count === 4;
            let claim;
            if (reservedAiProposalSlot) {
              claim = await request(deterministicProposalClaimPath);
              if (!claim.task) claim = await request(optionalAiTaskClaimPath);
              if (!claim.task) claim = await request(deterministicTaskClaimPath);
            } else {
              claim = await request(deterministicTaskClaimPath);
              if (!claim.task) claim = await request(deterministicProposalClaimPath);
              if (!claim.task && allowAiTasks && !aiProposalClaimed) {
                claim = await request(optionalAiTaskClaimPath);
              }
            }
            const task = claim.task;
            if (task?.actionType === "propose_code_patch") aiProposalClaimed = true;
            if (task?.workPackageId) packageIds.add(task.workPackageId);
            if (!task) {
              taskQueueDrained = true;
              if (count === 0) console.log("No eligible approved tasks.");
              break;
            }
            let status = "completed";
            let result;
            let retryable = false;
            let resumedFromCheckpoint = false;
            let savedCheckpoint = {};
            try {
              savedCheckpoint = typeof task.checkpoint === "string" ? JSON.parse(task.checkpoint || "{}") : (task.checkpoint || {});
            } catch {
              throw new Error("Stored task checkpoint is not valid JSON; refusing to silently restart the task.");
            }
            let checkpointMatchesCurrentSchema = true;
            if (savedCheckpoint.phase === "result_ready") {
              const integrity = verifyIntelligenceResultCheckpoint(savedCheckpoint, { maxResultChars: 3000 });
              checkpointMatchesCurrentSchema = integrity.valid;
              if (!integrity.valid) {
                console.log("Ignoring result checkpoint whose content digest is missing or invalid: " + integrity.reason);
              }
            }
            if (savedCheckpoint.phase === "result_ready" && task.actionType === "inspect_repository") {
              try {
                const report = JSON.parse(savedCheckpoint.result || "null");
                const files = Array.isArray(report?.files) ? report.files : [];
                const seen = new Set();
                let totalBytes = 0;
                const filesValid = files.length >= 1 && files.length <= 6 && files.every(file => {
                  if (!file || typeof file.path !== "string" || !isAllowedIntelligenceInspectionCheckpointPath(file.path) || seen.has(file.path) ||
                      typeof file.blobSha !== "string" || !/^[a-f0-9]{40}$/i.test(file.blobSha) ||
                      !Number.isInteger(file.bytes) || file.bytes < 0 || file.bytes > 700000 ||
                      !Number.isInteger(file.lineCount) || file.lineCount < 0 || file.lineCount > 20000 ||
                      !Array.isArray(file.symbols) || file.symbols.length > 2 ||
                      file.symbols.some(symbol => typeof symbol !== "string" || symbol.length > 60)) return false;
                  seen.add(file.path);
                  totalBytes += file.bytes;
                  return true;
                });
                const analysis = report?.analysis && typeof report.analysis === "object" ? report.analysis : {};
                const analysisValid = typeof analysis.summary === "string" && analysis.summary.length <= 1600 &&
                  Array.isArray(analysis.findings) && analysis.findings.length <= 8 &&
                  analysis.findings.every(item => item && ["critical","high","medium","low","info"].includes(item.severity) &&
                    typeof item.title === "string" && item.title.length <= 180 &&
                    typeof item.rootCause === "string" && item.rootCause.length <= 1200 &&
                    typeof item.recommendation === "string" && item.recommendation.length <= 1200 &&
                    Array.isArray(item.evidence) && item.evidence.length <= 5 &&
                    item.evidence.every(ev => ev && seen.has(ev.path) && typeof ev.quote === "string" && ev.quote.length <= 500) &&
                    Array.isArray(item.regressionTests) && item.regressionTests.length <= 6 &&
                    item.regressionTests.every(item => typeof item === "string" && item.length <= 300)) &&
                  Array.isArray(analysis.limitations) && analysis.limitations.length <= 5 &&
                  analysis.limitations.every(item => typeof item === "string" && item.length <= 300);
                checkpointMatchesCurrentSchema = checkpointMatchesCurrentSchema && report?.type === "inspect_repository" &&
                  report?.mode === "bounded_read_only_repository_inspection" &&
                  report?.repository === "Mehranmsh/mehranmsh.github.io" &&
                  typeof report?.commitSha === "string" && /^[a-f0-9]{40}$/i.test(report.commitSha) &&
                  filesValid && totalBytes <= 750000 &&
                  report?.summary?.filesInspected === files.length &&
                  report?.summary?.totalBytes === totalBytes && analysisValid;
              } catch {
                checkpointMatchesCurrentSchema = false;
              }
              if (!checkpointMatchesCurrentSchema) {
                console.log("Ignoring stale repository-inspection checkpoint; current Worker schema requires bounded evidence-backed semantic analysis.");
              }
            }
            if (savedCheckpoint.phase === "result_ready" && task.actionType === "source_security_audit") {
              try {
                const checkpointReport = JSON.parse(savedCheckpoint.result || "null");
                checkpointMatchesCurrentSchema = checkpointMatchesCurrentSchema && checkpointReport?.type === "source_security_audit" &&
                  checkpointReport?.mode === "deterministic_read_only_static_audit";
              } catch {
                checkpointMatchesCurrentSchema = false;
              }
              if (!checkpointMatchesCurrentSchema) {
                console.log("Ignoring stale source-security-audit checkpoint; current Worker schema requires deterministic_read_only_static_audit.");
              }
            }
            if (savedCheckpoint.phase === "result_ready" && task.actionType === "propose_code_patch") {
              try {
                const patchReport = JSON.parse(savedCheckpoint.result || "null");
                const payload = typeof task.actionPayload === "string" ? JSON.parse(task.actionPayload || "{}") : (task.actionPayload || {});
                const expectedDigest = createHash("sha256")
                  .update(String(patchReport?.baseSha || "") + "\n" + String(payload?.objective || "").trim() + "\n" + String(payload?.targetPath || ""))
                  .digest("base64url");
                checkpointMatchesCurrentSchema = checkpointMatchesCurrentSchema && patchReport?.type === "propose_code_patch" &&
                  patchReport?.requestId === buildPatchGenerationRequestId(task.id, patchReport?.baseSha) && patchReport?.targetPath === payload?.targetPath && patchReport?.applied === false &&
                  /^[a-f0-9]{40}$/.test(patchReport?.baseSha || "") &&
                  savedCheckpoint.baseSha === patchReport.baseSha &&
                  patchReport?.requestHash === expectedDigest;
              } catch {
                checkpointMatchesCurrentSchema = false;
              }
              if (!checkpointMatchesCurrentSchema) {
                console.log("Ignoring stale patch-proposal checkpoint; immutable task objective, request ID, or base commit did not match.");
              }
            }
            if (savedCheckpoint.phase === "result_ready" &&
                savedCheckpoint.actionType === task.actionType &&
                typeof savedCheckpoint.result === "string" &&
                savedCheckpoint.result.length > 0 && savedCheckpoint.result.length <= 3000 &&
                checkpointMatchesCurrentSchema &&
                ["completed","blocked"].includes(savedCheckpoint.status)) {
              result = savedCheckpoint.result;
              status = savedCheckpoint.status;
              resumedFromCheckpoint = true;
              console.log("Resuming task " + task.id + " from its durable result checkpoint; execution will not be repeated.");
            }
            const executionStartedAt = Date.now();
            let failurePhase = "execute";
            try {
              if (!resumedFromCheckpoint) {
                const executionResult = await execute(task);
                if (task.actionType === "run_repository_tests" && executionResult?.passed !== true) status = "blocked";
                result = serializeBoundedResult(executionResult);
                if (status === "completed") {
                  const resultReport = JSON.parse(result);
                  const checkpoint = {
                    phase: "result_ready",
                    actionType: task.actionType,
                    status,
                    ...(task.actionType === "propose_code_patch" && /^[a-f0-9]{40}$/.test(resultReport?.baseSha || "")
                      ? { baseSha: resultReport.baseSha } : {}),
                    result,
                    resultSha256: createHash("sha256").update(result).digest("hex"),
                    preparedAt: new Date().toISOString()
                  };
                  failurePhase = "checkpoint";
                  const saved = await request(`/agent/v1/tasks/${encodeURIComponent(task.id)}/checkpoint`, {
                    method: "POST",
                    body: JSON.stringify({ checkpoint, claimToken: task.claimToken })
                  });
                  if (saved.checkpointSaved !== true) throw new Error("Completed task result could not be durably checkpointed.");
                  console.log("Durable result checkpoint saved for task " + task.id + ".");
                }
              }
            } catch (error) {
              status = "blocked";
              const errorMessage = String(error?.message || error || "").slice(0, 1200);
              const detail = error?.safeDiagnostic && typeof error.safeDiagnostic === "object"
                ? error.safeDiagnostic
                : activeExecutorStage ? { stage: activeExecutorStage } : {};
              const statusCandidate = error?.status ?? detail.httpStatus ?? detail.status;
              const httpStatusValue = Number(statusCandidate);
              const httpStatus = Number.isInteger(httpStatusValue) && httpStatusValue >= 100 && httpStatusValue <= 599
                ? httpStatusValue : null;
              const safeCodes = [
                [/HTTP\s*(?:401|403)\b|unauthorized|forbidden|not authorized/i, "http_authorization"],
                [/HTTP\s*(?:400|422)\b|invalid (?:json|payload|request)|schema verification/i, "http_input_rejected"],
                [/HTTP\s*404\b|route.*not found|endpoint.*not found/i, "http_route_missing"],
                [/HTTP\s*409\b|already in progress|concurrently reserved|claim.*expired/i, "http_conflict_or_stale_claim"],
                [/HTTP\s*429\b|quota exceeded|rate limit/i, "rate_limited"],
                [/HTTP\s*5[0-9]{2}\b|temporarily unavailable|upstream unavailable/i, "upstream_unavailable"],
                [/ECONNRESET|ECONNREFUSED|EPIPE|ENOTFOUND|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|fetch failed|network error|socket hang up/i, "network_transport"],
                [/HTTP\s*408\b|TimeoutError|timed? out|deadline exceeded/i, "timeout"],
                [/AbortError|aborted/i, "aborted"],
                [/ERR_MODULE_NOT_FOUND|cannot find module/i, "module_resolution"],
                [/invalid .*json|not valid json|JSON.*parse/i, "invalid_json"],
                [/immutable.*(?:objective|commit)|does not match the immutable/i, "immutable_evidence_mismatch"],
                [/acceptance verification failed|independent schema verification/i, "acceptance_or_schema_verification"],
                [/requires one bounded objective|assignment, approval, or status validation/i, "executor_precondition_failed"]
              ];
              const matched = safeCodes.find(([pattern]) => pattern.test(errorMessage));
              const failureCode = matched ? matched[1] : "unclassified_executor_error";
              const isWorkersAIInferenceFailure = detail.stage === "workers_ai_inference";
              const upstreamHttpStatus = httpStatus;
              const allowedTransportCodes = new Set(["ECONNRESET","ECONNREFUSED","EPIPE","ENOTFOUND","ETIMEDOUT","UND_ERR_CONNECT_TIMEOUT","UND_ERR_SOCKET","ABORT_ERR"]);
              const transientTransportFailure = allowedTransportCodes.has(error?.code) ||
                (error?.name === "TypeError" && /ECONNRESET|ECONNREFUSED|EPIPE|ENOTFOUND|ETIMEDOUT|fetch failed|network error|socket hang up/i.test(errorMessage));
              const transientHttpFailure = (Number.isInteger(upstreamHttpStatus) &&
                ((upstreamHttpStatus >= 500 && upstreamHttpStatus <= 599) || upstreamHttpStatus === 408 || upstreamHttpStatus === 429)) ||
                /HTTP\s*(?:408|429|5[0-9]{2})\b/i.test(errorMessage);
              retryable = !isWorkersAIInferenceFailure && (
                transientHttpFailure ||
                error?.name === "TimeoutError" || error?.name === "AbortError" || transientTransportFailure ||
                (task.actionType === "propose_code_patch" && upstreamHttpStatus === 409 && /already in progress|concurrently reserved/i.test(errorMessage))
              );
              const stage = resolveIntelligenceFailureStage({
                detailStage: detail.stage,
                failurePhase,
                actionType: task.actionType
              });
              const allowedOperations = new Set(["mission_plan","mission_generate","repository_analyze","task_claim","task_result","package_finalize","worker_health","agent_api"]);
              const operation = allowedOperations.has(detail.operation) ? detail.operation : null;
              const normalizedFailureCode = detail.stage === "patch_request_validation"
                ? "patch_request_contract_rejected"
                : detail.stage === "patch_generation"
                  ? "patch_generation_rejected"
                  : failureCode === "http_conflict_or_stale_claim" && retryable
                    ? "http_conflict_retryable" : failureCode;
              const allowedValidationReasons = new Set([
                "eligible_for_header_repair", "path_mismatch", "missing_hunk_or_payload",
                "extra_file_header", "contains_non_addition"
              ]);
              const allowedDiagnosticCodes = new Set(["generated_diff_validation_failed","model_output_invalid","request_contract_invalid","ai_unavailable","budget_guard_unavailable","invalid_base_sha","stale_base_sha","main_commit_lookup_failed","source_fetch_failed","source_size_invalid","model_request_failed","ai_budget_guard_failed","ai_budget_exhausted","model_returned_error","model_output_not_json","model_output_schema_invalid","model_diff_encoding_invalid","artifact_creation_failed","generation_failed"]);
              const allowedErrorNames = new Set(["Error","TypeError","RangeError","SyntaxError","TimeoutError","AbortError"]);
              const safeDiagnostic = {
                version: 1,
                actionType: ["repository_quality_check","service_health_report","source_security_audit","inspect_repository","run_repository_tests","propose_code_patch"].includes(task.actionType) ? task.actionType : "other",
                phase: failurePhase,
                stage,
                operation: stage === "agent_api" ? operation : null,
                failureCode: normalizedFailureCode,
                errorName: allowedErrorNames.has(error?.name) ? error.name : "Error",
                transportCode: allowedTransportCodes.has(error?.code) ? error.code : null,
                diagnosticCode: allowedDiagnosticCodes.has(detail.code) ? detail.code : null,
                validationReason: allowedValidationReasons.has(detail.reason) ? detail.reason : null,
                diffShape: stage === "generated_diff_validation" ? {
                  lineCount: Number.isInteger(detail.lineCount) && detail.lineCount >= 0 ? Math.min(detail.lineCount, 500) : null,
                  exactPath: detail.exactPath === true,
                  thirdLineLooksLikeHunk: detail.thirdLineLooksLikeHunk === true,
                  additions: Number.isInteger(detail.additions) && detail.additions >= 0 ? Math.min(detail.additions, 200) : null,
                  deletions: Number.isInteger(detail.deletions) && detail.deletions >= 0 ? Math.min(detail.deletions, 200) : null,
                  contexts: Number.isInteger(detail.contexts) && detail.contexts >= 0 ? Math.min(detail.contexts, 200) : null,
                  blankPayloadLines: Number.isInteger(detail.blankPayloadLines) && detail.blankPayloadLines >= 0 ? Math.min(detail.blankPayloadLines, 200) : null,
                  metadataLines: Number.isInteger(detail.metadataLines) && detail.metadataLines >= 0 ? Math.min(detail.metadataLines, 200) : null,
                  canonicalizerApplied: detail.canonicalizerApplied === true
                } : null,
                responseLength: stage === "model_response_extraction" && Number.isInteger(detail.responseLength) && detail.responseLength >= 0
                  ? Math.min(detail.responseLength, 24000) : null,
                httpStatus,
                httpStatusLabel: httpStatus ? "HTTP " + httpStatus : null,
                apiOperation: ["mission_plan","mission_generate","repository_analyze","task_claim","task_result","package_finalize","worker_health","agent_api"].includes(detail.apiOperation) ? detail.apiOperation : null,
                httpMethod: ["GET","POST","PUT","PATCH","DELETE","OTHER"].includes(detail.httpMethod) ? detail.httpMethod : null,
                requestAttempt: Number.isInteger(detail.requestAttempt) && detail.requestAttempt >= 1 && detail.requestAttempt <= 3 ? detail.requestAttempt : null,
                traceId: typeof detail.traceId === "string" && /^[A-Za-z0-9._:-]{1,100}$/.test(detail.traceId) ? detail.traceId : null,
                apiElapsedMs: Number.isInteger(detail.apiElapsedMs) && detail.apiElapsedMs >= 0 ? Math.min(detail.apiElapsedMs, 600000) : null,
                retryable,
                ...(isWorkersAIInferenceFailure ? { providerAttempts: sanitizeIntelligenceProviderAttempts(detail.providerAttempts) } : {}),
                dependencyState: Array.isArray(task.dependencies) && task.dependencies.length ? "has_dependencies" : "no_dependencies"
              };
              if (isWorkersAIInferenceFailure) {
                console.log("Workers AI inference failure is recorded as non-retryable; preventing repeated provider calls.");
              }
              console.log("Bounded safe diagnostic: " + JSON.stringify(safeDiagnostic));
              const diagnostic = failureCode;
              result = (`Bounded runner failed: ${diagnostic}. Safe diagnostic: ${JSON.stringify(safeDiagnostic)}`).slice(0, 3000);
            }
            recordTiming(`task_execute:${task.actionType}`, executionStartedAt);
            await request(`/agent/v1/tasks/${encodeURIComponent(task.id)}/result`, {
              method: "POST",
              body: JSON.stringify({ status, result, retryable, claimToken: task.claimToken })
            });
            console.log(`Bounded task ${count + 1} finished with status: ${status}; retryable=${retryable}; resumedFromCheckpoint=${resumedFromCheckpoint}`);
            claimedTaskCount++;
          }

          const continuationCandidate = !taskQueueDrained &&
            (claimedTaskCount >= 5 || Date.now() >= taskExecutionDeadline);
          if (process.env.GITHUB_OUTPUT) {
            const fs = await import("node:fs");
            fs.appendFileSync(process.env.GITHUB_OUTPUT,
              "continuation_candidate=" + (continuationCandidate ? "true" : "false") + "\n");
          }
          console.log("[continuation] " + JSON.stringify({claimedTaskCount,taskQueueDrained,continuationCandidate}));

          if (Date.now() >= taskExecutionDeadline) {
            console.log("Task execution budget reached; remaining eligible tasks stay queued for the next scheduled tick.");
          }

          // Include active packages in bounded evidence finalization, even when no task is currently eligible.
          if (orchestratorToken.length >= 40 && orchestratorToken.length <= 200) {
            try {
              const snapshot = await request("/agent/v1/work-packages/scope-diagnostics", {}, ownerHeaders, 15000);
              const activePackageIds = getActiveIntelligencePackageIds(snapshot);
              for (const id of activePackageIds) packageIds.add(id);
              console.log("[active-package-discovery] " + JSON.stringify({ inspected: activePackageIds.length }));
            } catch (error) {
              console.log("Active package evidence discovery deferred: " + String(error?.message || error).slice(0,160));
            }
          }

          // Re-discover terminal packages on every tick so a crash after task-result
          // commit cannot permanently skip private report finalization.
          if (orchestratorToken.length >= 40 && orchestratorToken.length <= 200) {
            try {
              const pending = await request("/agent/v1/work-packages/pending-finalization", {}, ownerHeaders);
              for (const id of (Array.isArray(pending.workPackageIds) ? pending.workPackageIds : [])) {
                if (typeof id === "string" && id.length > 0 && id.length <= 160) packageIds.add(id);
              }
            } catch (error) {
              console.log("Pending work-package finalization discovery unavailable: " + String(error?.message || error).slice(0,180));
            }
          }

          // Finalize every package touched by this tick, including missions submitted from the owner UI.
          if (packageIds.size && orchestratorToken.length >= 40 && orchestratorToken.length <= 200) {
            for (const workPackageId of packageIds) {
              const finalState = await request(`/agent/v1/work-packages/${encodeURIComponent(workPackageId)}`, {}, ownerHeaders);
              console.log("Work package " + workPackageId + " final status: " + (finalState.workPackage?.status || "unknown"));
              console.log("[package-task-evidence] " + JSON.stringify(summarizeIntelligenceWorkPackage(finalState)));
              console.log("Private report storage: " + (finalState.reportStorage?.stored ? "stored" : "not stored") + "; path=" + (finalState.reportStorage?.path || "none") + "; reason=" + (finalState.reportStorage?.reason || "none"));
            }
          }
          // Archive owner-private notifications through the Worker, which holds the private-repository credential.
          // The Actions runner receives only a lease; it never receives the reports-repository token or payload.
          if (orchestratorToken.length >= 40 && orchestratorToken.length <= 200) {
            for (let count = 0; count < 10 && Date.now() < taskExecutionDeadline; count++) {
              let notification;
              try {
                const claimed = await request("/agent/v1/notifications/next", {}, ownerHeaders, 15000);
                notification = claimed?.notification;
                if (!notification) break;
                if (notification.channel !== "owner_private" || typeof notification.id !== "string" ||
                    typeof notification.leaseToken !== "string") throw new Error("Invalid owner notification lease.");
                await request("/agent/v1/notifications/" + encodeURIComponent(notification.id), {
                  method: "POST",
                  body: JSON.stringify({ status: "delivered", leaseToken: notification.leaseToken })
                }, ownerHeaders, 30000);
                console.log("Archived one owner notification in the private reports repository.");
              } catch (error) {
                console.log("Owner notification archival deferred: " + String(error?.message || error).slice(0,160));
                if (notification?.id && notification?.leaseToken) {
                  try {
                    await request("/agent/v1/notifications/" + encodeURIComponent(notification.id), {
                      method: "POST",
                      body: JSON.stringify({ status: "retry", message: "Private archive delivery deferred.", leaseToken: notification.leaseToken })
                    }, ownerHeaders, 10000);
                  } catch {
                    console.log("Owner notification lease could not be rescheduled; it will expire and recover automatically.");
                  }
                }
                break;
              }
            }
          }

          // Archive the latest sanitized provider failure only to the private reports repository.
          // Never print raw provider diagnostics into this public repository's Actions logs.
          try {
            const archived = await request("/agent/v1/ai-diagnostics/archive", {
              method:"POST", body:JSON.stringify({})
            }, agentHeaders, 20000);
            console.log("Private Workers AI diagnostic archive: " +
              (archived.stored ? archived.path : archived.reason || "not_available"));
          } catch (error) {
            console.log("Private Workers AI diagnostic archive deferred: " +
              String(error?.message || error).slice(0,160));
          }

          const tickTotalMs = Date.now() - tickStartedAt;
          timingSamples.push({name:"tick_total",elapsedMs:tickTotalMs});
          const githubOutput = process.env.GITHUB_OUTPUT;
          if (githubOutput) {
            const fs = await import("node:fs");
            fs.appendFileSync(githubOutput,"timing_samples=" + JSON.stringify(timingSamples.slice(0,30)) + "\n");
          }
          console.log(`[performance] tick_total: ${tickTotalMs}ms; measured_stages=${timingSamples.length}`);
          NODE
      - name: Report self-repair failure after safe task execution
        if: always() && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' || github.event_name == 'push') && steps.self_repair.outcome == 'failure'
        run: |
          echo "::error::MEHRAN INTELLIGENCE self-repair failed. The bounded task runner was allowed to finish, but this cycle is not successful."
          exit 1

      - name: Publish safe runner execution summary
        if: always()
        env:
          JOB_STATUS: ${{ job.status }}
          SELF_REPAIR_STEP_OUTCOME: ${{ steps.self_repair.outcome }}
        run: |
          {
            echo '## MEHRAN INTELLIGENCE runner report'
            echo
            echo "- Runner job result: **${{ job.status }}**"
            echo "- Mission generation and task execution details (sanitized):"
            if [ -f "$RUNNER_TEMP/intelligence-runner.log" ]; then
              grep -E '^\[mission-generator\]|^Bounded task [0-9]+ finished with status:|^Bounded safe diagnostic:|^No eligible approved tasks\.|^Work package .* final status:|^Private report storage:' "$RUNNER_TEMP/intelligence-runner.log" | sed -E 's/(path=)[^; ]+/\1[private]/g' | head -40 || true
            else
              echo '- Runner log was not produced.'
            fi
          } >> "$GITHUB_STEP_SUMMARY"
          node --input-type=module <<'NODE'
          import { readFileSync, writeFileSync } from "node:fs";
          const logPath = process.env.RUNNER_TEMP + "/intelligence-runner.log";
          let log = "";
          try { log = readFileSync(logPath, "utf8"); } catch {}
          const taskStatuses = [...log.matchAll(/Bounded task [0-9]+ finished with status: ([a-z_]+)/g)].map(match => match[1]).slice(0, 100);
          const packageStatuses = [...log.matchAll(/Work package [a-f0-9-]+ final status: ([a-z_]+)/g)].map(match => match[1]).slice(0, 100);
          const outcome = {
            schemaVersion: 1,
            runId: String(process.env.GITHUB_RUN_ID || ""),
            runAttempt: Math.max(1, Number(process.env.GITHUB_RUN_ATTEMPT) || 1),
            selfRepairStepOutcome: String(process.env.SELF_REPAIR_STEP_OUTCOME || "unknown"),
            runnerJobStatus: String(process.env.JOB_STATUS || "unknown"),
            taskStatuses,
            packageStatuses,
            noEligibleTasks: /No eligible approved tasks\./.test(log)
          };
          writeFileSync(process.env.RUNNER_TEMP + "/intelligence-runner-outcome.json", JSON.stringify(outcome));
          NODE
      - name: Publish runner completion telemetry
        if: always()
        env:
          MEHRAN_AGENT_TOKEN: ${{ secrets.MEHRAN_AGENT_TOKEN }}
          MEHRAN_AGENT_URL: https://mehran-msh-auth.mehran79mehran.workers.dev
          RUN_ID: ${{ github.run_id }}
          JOB_STATUS: ${{ job.status }}
          TIMING_SAMPLES: ${{ steps.execute_runner.outputs.timing_samples }}
        run: |
          node --input-type=module <<'NODE'
          const base = process.env.MEHRAN_AGENT_URL;
          const token = process.env.MEHRAN_AGENT_TOKEN || "";
          if (!base || token.length < 40) {
            console.log("Runner telemetry completion skipped: agent identity unavailable.");
            process.exit(0);
          }
          let samples = [];
          try { samples = JSON.parse(process.env.TIMING_SAMPLES || "[]"); } catch {}
          const phase = process.env.JOB_STATUS === "success" ? "finished" : "failed";
          const response = await fetch(base + "/agent/v1/runner/heartbeat", {
            method:"POST",
            headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json","Accept":"application/json"},
            body:JSON.stringify({phase,runId:String(process.env.RUN_ID||""),status:String(process.env.JOB_STATUS||"unknown"),timingSamples:Array.isArray(samples)?samples.slice(0,30):[]}),
            signal:AbortSignal.timeout(15000)
          });
          if (!response.ok) {
            console.log("Runner completion telemetry was not accepted; HTTP " + response.status);
            process.exit(0);
          }
          console.log("Runner completion telemetry recorded.");
          NODE


# Per-tick concurrency isolation and step timeout 2026-11-24
# Manual wake-up tick requested after confirming scheduled-run gap.

# Read-only diagnostic wake-up marker: skip proposal-PR job for this trigger only.
# Post-deployment diagnostic mission wake-up [read-only-wake]

# Post-deploy validator wake-up 2026-11-25 [read-only-wake]

# Wake runner after private inbox mission schema correction 2026-11-25 [post-ingest]

# Post-deployment verification tick for the 700 KB bounded inspection fix.

# Run the post-PR-439 deployed task-cause diagnostics on the next bounded tick.

# Post-merge AI patch canonicalization verification wake-up 2026-11-29.

# Post-PR-441 deployed Worker diagnostics verification tick 2026-11-29.

      - name: Publish sanitized failure diagnostics
        if: always()
        env:
          MEHRAN_ORCHESTRATOR_TOKEN: ${{ secrets.MEHRAN_ORCHESTRATOR_TOKEN }}
          MEHRAN_AGENT_URL: https://mehran-msh-auth.mehran79mehran.workers.dev
        run: |
          node --input-type=module <<'NODE'
          const base = process.env.MEHRAN_AGENT_URL;
          const token = process.env.MEHRAN_ORCHESTRATOR_TOKEN || "";
          if (!base || token.length < 40 || token.length > 200) {
            console.log("Failure diagnostics skipped: owner identity unavailable.");
            process.exit(0);
          }
          const response = await fetch(base + "/agent/v1/work-packages/scope-diagnostics", {
            method: "GET",
            headers: {
              "Authorization": "Bearer " + token,
              "Accept": "application/json"
            },
            signal: AbortSignal.timeout(20000)
          });
          if (!response.ok) {
            console.log("Failure diagnostics unavailable; HTTP " + response.status);
            process.exit(0);
          }
          const data = await response.json();
          const { buildIntelligenceRemediationPlan } = await import("./scripts/intelligence-remediation-planner.mjs");
          const runnerFs = await import("node:fs");
          let runnerLog = "";
          try { runnerLog = runnerFs.readFileSync(process.env.RUNNER_TEMP + "/intelligence-runner.log", "utf8"); } catch {}
          const requestFailures = [...runnerLog.matchAll(/^\[request-failure\] (\{[^\r\n]{1,1600}\})$/gm)]
            .slice(0, 30)
            .flatMap(match => {
              try {
                const item = JSON.parse(match[1]);
                const allowedOperations = ["mission_plan","mission_generate","repository_analyze","task_claim","task_result","package_finalize","worker_health","agent_api"];
                const allowedNames = ["Error","TypeError","RangeError","SyntaxError","TimeoutError","AbortError"];
                const allowedTransport = ["ECONNRESET","ECONNREFUSED","EPIPE","ENOTFOUND","ETIMEDOUT","UND_ERR_CONNECT_TIMEOUT","UND_ERR_SOCKET","ABORT_ERR"];
                const allowedMethods = ["GET","POST","PUT","PATCH","DELETE","OTHER"];
                if (!allowedOperations.includes(item.apiOperation) || !allowedMethods.includes(item.httpMethod)) return [];
                return [{
                  apiOperation: item.apiOperation,
                  httpMethod: item.httpMethod,
                  httpStatus: Number.isInteger(item.httpStatus) && item.httpStatus >= 100 && item.httpStatus <= 599 ? item.httpStatus : null,
                  requestAttempt: Number.isInteger(item.requestAttempt) && item.requestAttempt >= 1 && item.requestAttempt <= 3 ? item.requestAttempt : null,
                  apiElapsedMs: Number.isInteger(item.apiElapsedMs) && item.apiElapsedMs >= 0 ? Math.min(item.apiElapsedMs, 600000) : null,
                  errorName: allowedNames.includes(item.errorName) ? item.errorName : null,
                  transportCode: allowedTransport.includes(item.transportCode) ? item.transportCode : null,
                  stage: /^[a-z0-9_]{1,48}$/.test(String(item.stage || "")) ? item.stage : "unknown_stage"
                }];
              } catch { return []; }
            });
          const countRows = (rows, key, valueKey) => (Array.isArray(rows) ? rows : []).slice(0, 30).map(row => ({
            [key]: String(row?.[key] || "unknown").slice(0, 48),
            count: Math.max(0, Number(row?.[valueKey]) || 0)
          }));
          const safe = {
            schemaVersion: 1,
            runId: String(process.env.GITHUB_RUN_ID || ""),
            runAttempt: Math.max(1, Number(process.env.GITHUB_RUN_ATTEMPT) || 1),
            requestFailures,
            readOnly: data.readOnly === true,
            packages: {
              total: Math.max(0, Number(data.packages?.total) || 0),
              attentionRequired: Math.max(0, Number(data.packages?.attentionRequiredCount ?? data.packages?.attentionRequired) || 0),
              byStatus: countRows(data.packages?.byStatus, "status", "packageCount")
            },
            taskLedger: (Array.isArray(data.taskLedger) ? data.taskLedger : []).slice(0, 30).map(row => ({
              packageStatus: String(row?.packageStatus || "unknown").slice(0, 40),
              taskStatus: String(row?.taskStatus || "unknown").slice(0, 40),
              count: Math.max(0, Number(row?.taskCount) || 0)
            })),
            blockedTaskCauses: (Array.isArray(data.blockedTaskCauses) ? data.blockedTaskCauses : []).slice(0, 20).map(row => ({
              cause: String(row?.cause || "unknown").slice(0, 48),
              count: Math.max(0, Number(row?.taskCount) || 0)
            })),
            nonRetryableFailureDiagnostics: {
              inspected: Math.max(0, Number(data.nonRetryableFailureDiagnostics?.inspected) || 0),
              truncated: data.nonRetryableFailureDiagnostics?.truncated === true,
              categories: (Array.isArray(data.nonRetryableFailureDiagnostics?.categories) ? data.nonRetryableFailureDiagnostics.categories : []).slice(0, 30).map(row => ({
                actionType: String(row?.actionType || "other").slice(0, 48),
                category: String(row?.category || "other_non_retryable").slice(0, 48),
                count: Math.max(0, Number(row?.taskCount) || 0)
              })),
              failureFingerprints: (Array.isArray(data.nonRetryableFailureDiagnostics?.failureFingerprints) ? data.nonRetryableFailureDiagnostics.failureFingerprints : []).slice(0, 30).map(row => ({
                actionType: String(row?.actionType || "other").slice(0, 48),
                id: String(row?.id || "unclassified_failure").slice(0, 64),
                priority: row?.priority === "high" ? "high" : "medium",
                rootCause: String(row?.rootCause || "Insufficient safe evidence").slice(0, 240),
                recommendation: String(row?.recommendation || "Collect bounded failure evidence").slice(0, 400),
                count: Math.max(0, Number(row?.count) || 0),
                confidence: row?.confidence === "high" ? "high" : "insufficient_evidence",
                failureStage: /^[a-z0-9_]{1,48}$/.test(String(row?.failureStage || "")) ? String(row.failureStage) : "unknown_stage",
                phase: ["task_claim","load_claimed_task","record_claim_event","execute","checkpoint","verify_report","commit_task_result","record_task_failure","refresh_package_snapshot","finalize_run"].includes(row?.phase) ? row.phase : null,
                operation: ["mission_plan", "mission_generate", "repository_analyze", "task_claim", "task_result", "package_finalize", "worker_health", "agent_api"].includes(row?.operation) ? row.operation : null,
                apiOperation: ["mission_plan", "mission_generate", "repository_analyze", "task_claim", "task_result", "package_finalize", "worker_health", "agent_api"].includes(row?.apiOperation) ? row.apiOperation : null,
                httpMethod: ["GET","POST","PUT","PATCH","DELETE","OTHER"].includes(row?.httpMethod) ? row.httpMethod : null,
                requestAttempt: Number.isInteger(row?.requestAttempt) && row.requestAttempt >= 1 && row.requestAttempt <= 3 ? row.requestAttempt : null,
                apiElapsedMs: Number.isInteger(row?.apiElapsedMs) && row.apiElapsedMs >= 0 ? Math.min(row.apiElapsedMs, 600000) : null,
                httpStatus: Number.isInteger(row?.httpStatus) && row.httpStatus >= 100 && row.httpStatus <= 599 ? row.httpStatus : null,
                errorName: ["Error", "TypeError", "RangeError", "SyntaxError", "TimeoutError", "AbortError"].includes(row?.errorName) ? row.errorName : null,
                transportCode: ["ECONNRESET", "ECONNREFUSED", "EPIPE", "ENOTFOUND", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "ABORT_ERR"].includes(row?.transportCode) ? row.transportCode : null
              }))
            },
            attentionRequiredDiagnostics: {
              taskBreakdown: countRows(data.attentionRequiredDiagnostics?.taskBreakdown, "taskStatus", "taskCount"),
              objectiveVerification: (Array.isArray(data.attentionRequiredDiagnostics?.objectiveVerification) ? data.attentionRequiredDiagnostics.objectiveVerification : []).slice(0, 30).map(row => ({
                // Worker emits reason/packageCount for objective-verification aggregates.
                // Preserve the actual blocker instead of silently converting it to unknown/zero.
                verificationStatus: String(row?.reason || "unknown").slice(0, 48),
                count: Math.max(0, Number(row?.packageCount) || 0),
                criteriaPassed: Number.isInteger(row?.criteriaPassed) && row.criteriaPassed >= 0 ? row.criteriaPassed : null,
                criteriaTotal: Number.isInteger(row?.criteriaTotal) && row.criteriaTotal >= 0 ? row.criteriaTotal : null
              })),
              objectiveReportShapes: Object.entries(
                data.attentionRequiredDiagnostics?.objectiveReportShapes &&
                typeof data.attentionRequiredDiagnostics.objectiveReportShapes === "object" &&
                !Array.isArray(data.attentionRequiredDiagnostics.objectiveReportShapes)
                  ? data.attentionRequiredDiagnostics.objectiveReportShapes : {}
              ).slice(0, 8).map(([shape, count]) => ({
                shape: ["report_missing","invalid_report_json","objective_verification_missing","objective_verification_invalid","reason_missing","reason_explicit_not_recorded","reason_invalid","reason_present"].includes(shape) ? shape : "unknown",
                count: Number.isSafeInteger(count) && count >= 0 ? count : 0
              }))
            },
            taskEligibility: (Array.isArray(data.taskEligibility) ? data.taskEligibility : []).slice(0, 20).map(row => ({
              eligibility: String(row?.eligibility || "unknown").slice(0, 48),
              count: Math.max(0, Number(row?.taskCount) || 0)
            })),
            generatorLock: {
              status: String(data.generatorLock?.status || "unknown").slice(0, 24),
              leaseActive: data.generatorLock?.leaseActive === true
            }
          };
          // Build the plan only after the sanitized snapshot is fully initialized.
          // Referencing safe from inside its own initializer triggers a temporal-dead-zone error.
          safe.remediationPlan = buildIntelligenceRemediationPlan({
            nonRetryableFailureDiagnostics: {
              categories: safe.nonRetryableFailureDiagnostics.categories
            },
            failureFingerprints: safe.nonRetryableFailureDiagnostics.failureFingerprints,
            blockedTaskCauses: safe.blockedTaskCauses,
            taskEligibility: safe.taskEligibility,
            objectiveVerification: safe.attentionRequiredDiagnostics.objectiveVerification.map(row => ({
              reason: row.verificationStatus,
              packages: row.count,
              criteriaPassed: row.criteriaPassed,
              criteriaTotal: row.criteriaTotal
            }))
          });
          const output = JSON.stringify(safe, null, 2);
          console.log("Sanitized read-only failure diagnostics:\n" + output);
          const fs = await import("node:fs");
          fs.writeFileSync(process.env.RUNNER_TEMP + "/intelligence-diagnostics.json", output);
          fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, ["## Sanitized read-only failure diagnostics", "", "```json", output, "```", ""].join(String.fromCharCode(10)));
          NODE

# Post-deploy verification: exercise the deterministic remediation planner on the newly deployed diagnostics endpoint.

      - name: Upload safe runner outcome evidence
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: intelligence-runner-outcome
          path: |
            ${{ runner.temp }}/intelligence-runner-outcome.json
            ${{ runner.temp }}/intelligence-diagnostics.json
          if-no-files-found: warn
          retention-days: 7

  continue-mission:
    needs: execute-safe-reports
    if: always() && needs.execute-safe-reports.outputs.runner_outcome == 'success' && needs.execute-safe-reports.outputs.continuation_candidate == 'true'
    runs-on: ubuntu-latest
    timeout-minutes: 1
    permissions:
      actions: write
      contents: read
    steps:
      - name: Continue the same mission immediately when eligible work remains
        env:
          MEHRAN_ORCHESTRATOR_TOKEN: ${{ secrets.MEHRAN_ORCHESTRATOR_TOKEN }}
          MEHRAN_AGENT_URL: https://mehran-msh-auth.mehran79mehran.workers.dev
          GH_TOKEN: ${{ github.token }}
          GITHUB_REPOSITORY: ${{ github.repository }}
          GITHUB_REF: ${{ github.ref }}
          CONTINUATION_DEPTH: ${{ github.event.inputs.continuation_depth || '0' }}
        run: |
          node --input-type=module <<'NODE'
          const repository = process.env.GITHUB_REPOSITORY || "";
          const branch = process.env.GITHUB_REF || "";
          const ownerToken = process.env.MEHRAN_ORCHESTRATOR_TOKEN || "";
          const githubToken = process.env.GH_TOKEN || "";
          const base = process.env.MEHRAN_AGENT_URL || "";
          const rawDepth = Number(process.env.CONTINUATION_DEPTH || "0");
          const depth = Number.isInteger(rawDepth) && rawDepth >= 0 ? rawDepth : 0;
          const maxDepth = 5;
          const summary = async message => {
            const fs = await import("node:fs");
            fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + "\n");
          };
          if (repository !== "Mehranmsh/mehranmsh.github.io" || branch !== "refs/heads/main") {
            throw new Error("Continuation refused outside the owner repository main branch.");
          }
          if (ownerToken.length < 40 || ownerToken.length > 200 || githubToken.length < 20 || !base) {
            throw new Error("Continuation credentials or Agent endpoint are unavailable.");
          }
          if (depth >= maxDepth) {
            await summary("Continuation safety limit reached. Remaining eligible tasks stay queued for the next scheduled owner tick.");
            console.log("Continuation stopped at the configured maximum depth.");
            process.exit(0);
          }
          const snapshotResponse = await fetch(base + "/agent/v1/work-packages/scope-diagnostics", {
            headers: { Authorization: "Bearer " + ownerToken, Accept: "application/json" },
            signal: AbortSignal.timeout(15000)
          });
          if (!snapshotResponse.ok) {
            throw new Error("Read-only task eligibility snapshot failed with HTTP " + snapshotResponse.status + ".");
          }
          async function readBoundedJson(response, maxBytes = 65536) {
            const reader = response.body?.getReader();
            if (!reader) throw new Error("Read-only diagnostics response body is unavailable.");
            const chunks = [];
            let total = 0;
            while (true) {
              const part = await reader.read();
              if (part.done) break;
              total += part.value.byteLength;
              if (total > maxBytes) {
                await reader.cancel();
                throw new Error("Read-only diagnostics response exceeded its 64 KiB limit.");
              }
              chunks.push(part.value);
            }
            const bytes = new Uint8Array(total);
            let offset = 0;
            for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
            const value = JSON.parse(new TextDecoder().decode(bytes));
            if (!value || typeof value !== "object") throw new Error("Read-only diagnostics response JSON is invalid.");
            return value;
          }
          const snapshot = await readBoundedJson(snapshotResponse);
          if (snapshot?.readOnly !== true || !Array.isArray(snapshot.taskEligibility)) {
            throw new Error("Task eligibility snapshot failed its read-only response contract.");
          }
          const eligibleCount = snapshot.taskEligibility
            .filter(row => row?.eligibility === "eligible")
            .reduce((sum, row) => {
              const count = Number.isSafeInteger(row?.taskCount) ? row.taskCount : row?.count;
              return Number.isSafeInteger(count) && count > 0 && sum <= Number.MAX_SAFE_INTEGER - count
                ? sum + count
                : sum;
            }, 0);
          if (eligibleCount === 0) {
            await summary("No immediately eligible tasks remain. The runner chain is complete.");
            console.log("No eligible tasks remain; no continuation dispatched.");
            process.exit(0);
          }
          const api = "https://api.github.com/repos/" + repository +
            "/actions/workflows/mehran-intelligence-runner.yml/dispatches";
          const response = await fetch(api, {
            method: "POST",
            headers: {
              Accept: "application/vnd.github+json",
              Authorization: "Bearer " + githubToken,
              "X-GitHub-Api-Version": "2022-11-28",
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              ref: "main",
              inputs: { continuation_depth: String(depth + 1) }
            }),
            signal: AbortSignal.timeout(15000)
          });
          if (!response.ok) {
            throw new Error("Immediate continuation dispatch failed (HTTP " + response.status + ").");
          }
          await summary("Immediate continuation dispatched. Eligible tasks observed: " + eligibleCount +
            ". Chain depth: " + (depth + 1) + "/" + maxDepth + ".");
          console.log("Immediate continuation dispatched for " + eligibleCount + " eligible tasks at depth " + (depth + 1) + ".");
          NODE

test("mission planner records bounded invalid-response diagnostics and uses its full token policy", () => {
  const plannerStart = workerSource.indexOf("async function planIntelligenceMission(env, input)");
  const plannerEnd = workerSource.indexOf("export function verifyIntelligenceReport", plannerStart);
  const planner = workerSource.slice(plannerStart, plannerEnd);
  assert.match(planner, /purpose: "mission_planning", jsonMode: true, temperature: 0, maxTokens: 1200/);
  assert.match(planner, /INTELLIGENCE_MISSION_PLANNER_RESPONSE_REJECTED/);
  assert.match(planner, /responseLength: responseText\.length/);
  assert.match(planner, /hasCompleteJsonObject: Boolean\(extractIntelligenceJsonObject\(responseText\)\)/);
  assert.doesNotMatch(planner, /responseText\s*[,}]/);
});

test("runner safe diagnostics retain the bounded executor substage for GitHub API failures", () => {
  assert.match(runnerSource, /executorStage:\s*\[/);
  assert.match(runnerSource, /repository_quality_metadata_fetch/);
  assert.match(runnerSource, /repository_quality_commit_fetch/);
  assert.match(runnerSource, /\]\s*\.includes\(activeExecutorStage\) \? activeExecutorStage : null/);
});

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { applyValidatedPatchInMemory } from "./intelligence-patch-apply.mjs";
import { applyValidatedPatchSetInMemory } from "./intelligence-patch-set-apply.mjs";
import { isAllowedPatchPath } from "./intelligence-patch-policy.mjs";
import { readBoundedResponse } from "./intelligence-bounded-response.mjs";
import { planBoundedProposalRetry, canRetryProposalRequest } from "./intelligence-proposal-retry.mjs";
import { summarizeIntelligenceTestOutput } from "./intelligence-test-result-summary.mjs";
import { isVerifiedExistingProposalReview } from "./intelligence-proposal-pr-integrity.mjs";
import { parseStoredProposalTimestamp } from "./intelligence-proposal-timestamp.mjs";
import { classifyProposalRunnerFailure } from "./intelligence-proposal-failure-policy.mjs";
import { isEligibleForAutomaticProposalMerge } from "./intelligence-proposal-auto-merge.mjs";

const baseUrl = process.env.MEHRAN_AGENT_URL;
const agentToken = process.env.MEHRAN_AGENT_TOKEN || "";
const ownerToken = process.env.MEHRAN_ORCHESTRATOR_TOKEN || "";
const githubToken = process.env.GITHUB_TOKEN || "";
const runId = String(process.env.GITHUB_RUN_ID || "");
// checkout explicitly pins ref: main; use that immutable checked-out commit, not the triggering event SHA.
let currentMainSha = "";
const repository = "Mehranmsh/mehranmsh.github.io";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const apiRoot = "https://api.github.com";
if (!baseUrl || agentToken.length < 40 || ownerToken.length < 40 || githubToken.length < 40 ||
    !/^[0-9]{1,24}$/.test(runId) || !/^[a-f0-9]{40}$/.test(currentMainSha)) {
  throw new Error("Verified proposal runner configuration is incomplete.");
}
const readJsonResponse = async (response, maxBytes) => {
  const raw = await readBoundedResponse(response, maxBytes);
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" ? value : {};
  } catch {
    throw new Error("Remote API returned invalid JSON.");
  }
};
const workerRequest = async (path, token, options = {}) => {
  const method = String(options.method || "GET").toUpperCase();
  // GET queue reads are idempotent. Never automatically replay claim or completion POSTs.
  const maxAttempts = method === "GET" ? 3 : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(baseUrl + path, {
        ...options,
        headers: { "Authorization": "Bearer " + token, "Accept": "application/json",
          "Content-Type": "application/json", ...(options.headers || {}) },
        signal: AbortSignal.timeout(30000)
      });
      const payload = await readJsonResponse(response, 65536);
      if (!response.ok) {
        const diagnosticStage = /^[a-z0-9_]{1,48}$/.test(String(payload?.diagnostic?.stage || ""))
          ? payload.diagnostic.stage : "";
        const diagnosticCode = /^[a-z0-9_]{1,64}$/.test(String(payload?.diagnostic?.code || ""))
          ? payload.diagnostic.code : "";
        const diagnosticSuffix = diagnosticStage && diagnosticCode
          ? " stage=" + diagnosticStage + " code=" + diagnosticCode : "";
        const failure = new Error("Worker proposal API HTTP " + response.status + ": " + String(payload.error || "request failed").slice(0,160) + diagnosticSuffix);
        failure.status = response.status;
        if (method !== "GET" || response.status < 500 || attempt === maxAttempts) throw failure;
      } else {
        return payload;
      }
    } catch (error) {
      const retryable = method === "GET" &&
        (Number(error?.status) >= 500 || error?.name === "TimeoutError" ||
         error?.name === "AbortError" || /fetch failed|network error|socket hang up/i.test(String(error?.message || "")));
      if (!retryable || attempt === maxAttempts) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 200 * attempt));
  }
  throw new Error("Worker proposal API retry limit reached.");
};
const gh = async (path, method = "GET", body = undefined) => {
  const response = await fetch(apiRoot + path, {
    method,
    headers: { "Authorization": "Bearer " + githubToken, "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json",
      "User-Agent": "MEHRAN-INTELLIGENCE-Review-Proposal-Runner" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000)
  });
  const payload = await readJsonResponse(response, 256 * 1024);
  if (!response.ok) {
    const failure = new Error("GitHub API HTTP " + response.status + " for " + method + " " + path.slice(0,100) + ": " + String(payload.message || "request failed").slice(0,160));
    failure.status = response.status;
    throw failure;
  }
  return payload;
};
const run = (command, args, timeout = 120000) => {
  const result = spawnSync(command, args, { encoding: "utf8", timeout, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(command + " failed: " + String(result.error?.message || result.stderr || result.stdout || "unknown").slice(0,240));
  return String(result.stdout || "").trim();
};
currentMainSha = run("git", ["rev-parse", "HEAD"]).toLowerCase();
if (!/^[a-f0-9]{40}$/.test(currentMainSha)) throw new Error("Checked-out main commit SHA is invalid.");

const queue = await workerRequest("/agent/v1/patch-proposals/pending", ownerToken);
const proposals = Array.isArray(queue.proposals) ? queue.proposals.slice(0,3) : [];
if (!proposals.length) {
  console.log("No verified patch proposals are waiting for review.");
}

for (const proposal of proposals) {
  const proposalId = String(proposal.proposalId || "");
  const baseSha = String(proposal.baseSha || "").toLowerCase();
  const artifactPath = String(proposal.path || "");
  const targetPath = String(proposal.targetPath || "");
  const artifactSha256 = String(proposal.artifactSha256 || "");
  const requestId = typeof proposal.requestId === "string" ? proposal.requestId : "";
  const createdAt = typeof proposal.createdAt === "string" ? proposal.createdAt : "";
  const proposalDate = parseStoredProposalTimestamp(createdAt);
  const invalidMetadataFields = [];
  if (!UUID_V4.test(proposalId)) invalidMetadataFields.push("proposal_id");
  if (!/^[a-f0-9]{40}$/.test(baseSha)) invalidMetadataFields.push("base_sha");
  if (!proposalDate) {
    invalidMetadataFields.push("created_at");
  }
  if (!isAllowedPatchPath(targetPath)) invalidMetadataFields.push("target_path");
  const expectedArtifactPath = Number.isFinite(proposalDate.getTime()) && UUID_V4.test(proposalId)
    ? "patch-proposals/" + proposalDate.toISOString().slice(0,4) + "/" +
      proposalDate.toISOString().slice(5,7) + "/" + proposalId + ".json"
    : "";
  if (artifactPath !== expectedArtifactPath) invalidMetadataFields.push("artifact_path");
  if (!/^[a-f0-9]{64}$/.test(artifactSha256)) invalidMetadataFields.push("artifact_sha256");
  if (invalidMetadataFields.length) {
    console.log("Skipping malformed proposal metadata; invalid fields: " + invalidMetadataFields.join(","));
    continue;
  }

  let claimed = false;
  let claimAttempts = 0;
  let maxAttempts = Number.isSafeInteger(proposal.maxAttempts) ? Math.min(3, proposal.maxAttempts) : 3;
  let isolatedFailureEvidence = null;
  try {
    const claim = await workerRequest("/agent/v1/patch-proposals/claim", ownerToken, {
      method: "POST", body: JSON.stringify({ proposalId, runId })
    });
    claimed = true;
    claimAttempts = Number.isSafeInteger(claim.attempts) ? claim.attempts : 1;
    maxAttempts = Number.isSafeInteger(claim.maxAttempts) ? Math.min(3, claim.maxAttempts) : maxAttempts;
  } catch (error) {
    console.log("Proposal claim skipped: " + String(error.message || error).slice(0,180));
    continue;
  }

  try {
    const existing = await gh("/repos/" + repository + "/pulls?state=all&head=Mehranmsh%3Aintelligence%2Fproposal-" + proposalId);
    const reviewBranch = "intelligence/proposal-" + proposalId;
    const existingOpenPr = Array.isArray(existing)
      ? existing.find(item => item?.state === "open" &&
          item?.base?.ref === "main" && item?.head?.ref === reviewBranch &&
          item?.head?.repo?.full_name === repository)
      : null;
    const existingClosedPr = Array.isArray(existing)
      ? existing.find(item => item?.state === "closed" && item?.base?.ref === "main" &&
          item?.head?.ref === reviewBranch && item?.head?.repo?.full_name === repository)
      : null;
    if (Array.isArray(existing) && existing.length && !existingOpenPr && !existingClosedPr) {
      throw new Error("Existing PR for this proposal does not match the verified review contract.");
    }

    if (baseSha !== currentMainSha) throw new Error("Proposal base is stale relative to this runner main snapshot.");
    const artifact = await workerRequest(
      "/agent/v1/patch-proposals/artifact?path=" + encodeURIComponent(artifactPath) +
        "&artifactSha256=" + encodeURIComponent(artifactSha256) +
        "&runId=" + encodeURIComponent(runId),
      agentToken
    );
    const multiFileArtifact = artifact.schemaVersion === 2;
    if (artifact.success !== true || artifact.proposalId !== proposalId ||
        artifact.baseSha !== baseSha || artifact.targetPath !== targetPath ||
        artifact.artifactSha256 !== artifactSha256 || artifact.diffSha256 !== proposal.diffSha256 ||
        (multiFileArtifact
          ? (!Array.isArray(artifact.files) || artifact.files.length < 2 || artifact.files.length > 4 ||
             !Array.isArray(artifact.targetPaths) || artifact.targetPaths.length !== artifact.files.length)
          : (artifact.schemaVersion !== 1 || typeof artifact.diff !== "string" || artifact.diff.length > 16384))) {
      throw new Error("Verified artifact metadata does not match the queued proposal.");
    }

    const tempRoot = mkdtempSync(join(tmpdir(), "mehran-verified-patch-"));
    const workspace = join(tempRoot, "repo");
    try {
      run("git", ["worktree", "add", "--detach", workspace, baseSha]);
      const workspaceRealPath = realpathSync(workspace);
      const readSafeSource = filePath => {
        if (!isAllowedPatchPath(filePath)) throw new Error("Target path is outside the allowlisted patch policy.");
        const absolutePath = join(workspace, filePath);
        const targetFilePath = realpathSync(absolutePath);
        const targetStat = lstatSync(absolutePath);
        if (!targetFilePath.startsWith(workspaceRealPath + sep) || !targetStat.isFile() || targetStat.isSymbolicLink()) {
          throw new Error("Target path must resolve to a regular file inside the isolated worktree.");
        }
        return readFileSync(targetFilePath, "utf8");
      };
      let appliedChanges;
      if (multiFileArtifact) {
        const files = artifact.files.map(file => ({
          targetPath: file.targetPath,
          source: readSafeSource(file.targetPath),
          diff: file.diff
        }));
        const appliedSet = applyValidatedPatchSetInMemory({
          baseSha, expectedBaseSha: baseSha,
          summary: String(artifact.summary || ""), files
        });
        if (!appliedSet.ok) {
          const rejectedFile = files.find(file => !file.source.endsWith("\n") ||
            new TextEncoder().encode(file.source).byteLength > 128 * 1024 ||
            file.source.split("\n").length - 1 > 20000);
          const sourceEvidence = rejectedFile ? " target=" + rejectedFile.targetPath +
            " bytes=" + new TextEncoder().encode(rejectedFile.source).byteLength +
            " lines=" + (rejectedFile.source.split("\n").length - 1) +
            " final_newline=" + String(rejectedFile.source.endsWith("\n")) : "";
          throw new Error("Patch set rejected by bounded multi-file policy: " +
            String(appliedSet.code || "unknown") + sourceEvidence);
        }
        appliedChanges = appliedSet.changes;
      } else {
        const source = readSafeSource(targetPath);
        const applied = applyValidatedPatchInMemory({
          baseSha, expectedBaseSha: baseSha,
          source, targetPath,
          summary: String(artifact.summary || ""), diff: artifact.diff
        });
        if (!applied.ok || typeof applied.content !== "string") {
          const sourceBytes = new TextEncoder().encode(source).byteLength;
          const sourceLines = source.split("\n").length - 1;
          const sourceEvidence = applied.code === "invalid_source"
            ? " target=" + targetPath + " bytes=" + sourceBytes +
              " lines=" + sourceLines + " final_newline=" + String(source.endsWith("\n"))
            : "";
          throw new Error("Patch application rejected by the bounded single-file policy: " +
            String(applied.code || "unknown") + sourceEvidence);
        }
        appliedChanges = [{ targetPath, content: applied.content, additions: applied.additions, deletions: applied.deletions }];
      }
      for (const change of appliedChanges) {
        const absolutePath = join(workspace, change.targetPath);
        const verifiedPath = realpathSync(absolutePath);
        if (!verifiedPath.startsWith(workspaceRealPath + sep)) {
          throw new Error("Validated target escaped the isolated worktree.");
        }
        writeFileSync(verifiedPath, change.content, { encoding: "utf8", flag: "w" });
      }

      const image = "node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a";
      const dockerArgs = [
        "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges", "--pids-limit", "64", "--memory", "768m",
        "--cpus", "1", "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=64m",
        "--mount", "type=bind,src=" + workspace + ",dst=/workspace,readonly",
        "--workdir", "/workspace", image, "sh", "-c",
        "node --check worker.js && node --test --test-reporter=tap"
      ];
      const test = spawnSync("docker", dockerArgs, { encoding: "utf8", timeout: 180000, maxBuffer: 2 * 1024 * 1024 });
      const testExitCode = Number.isInteger(test.status) ? test.status : 1;
      const testOutput = String(test.stdout || "");
      const testEvidence = summarizeIntelligenceTestOutput({
        stdout: testOutput,
        stderr: String(test.stderr || test.error?.message || ""),
        exitCode: testExitCode
      });
      if (!testEvidence.valid || !testEvidence.passed) {
        isolatedFailureEvidence = {
          stdout: testOutput.slice(-12000),
          stderr: String(test.stderr || test.error?.message || "").slice(-12000),
          exitCode: testExitCode
        };
        throw new Error("Isolated repository test suite did not produce a verified zero-failure TAP result.");
      }
      const passedTestCount = testEvidence.summary.passed;

      const commitInfo = await gh("/repos/" + repository + "/git/commits/" + baseSha);
      const treeEntries = [];
      for (const change of appliedChanges) {
        const blob = await gh("/repos/" + repository + "/git/blobs", "POST", {
          content: change.content, encoding: "utf-8"
        });
        treeEntries.push({ path: change.targetPath, mode: "100644", type: "blob", sha: blob.sha });
      }
      const tree = await gh("/repos/" + repository + "/git/trees", "POST", {
        base_tree: commitInfo.tree.sha,
        tree: treeEntries
      });
      const refPath = "/repos/" + repository + "/git/ref/heads/" + reviewBranch;
      let existingRef = null;
      try {
        existingRef = await gh(refPath);
      } catch (error) {
        if (error?.status !== 404) throw error;
      }
      let branchCommit;
      if (existingRef) {
        branchCommit = await gh("/repos/" + repository + "/git/commits/" + String(existingRef.object?.sha || ""));
        if (branchCommit.tree?.sha !== tree.sha || branchCommit.parents?.[0]?.sha !== baseSha) {
          throw new Error("Existing proposal branch does not match the verified base and patch tree.");
        }
      } else {
        branchCommit = await gh("/repos/" + repository + "/git/commits", "POST", {
          message: "INTELLIGENCE: " + String(artifact.summary).slice(0,120),
          tree: tree.sha, parents: [baseSha]
        });
        await gh("/repos/" + repository + "/git/refs", "POST", {
          ref: "refs/heads/" + reviewBranch, sha: branchCommit.sha
        });
      }
      const existingReviewPr = existingOpenPr || existingClosedPr;
      if (existingReviewPr) {
        if (!isVerifiedExistingProposalReview({
          pullRequest: existingReviewPr,
          branchCommit,
          expectedTreeSha: tree.sha,
          expectedBaseSha: baseSha,
          reviewBranch,
          repository
        })) {
          throw new Error("Existing proposal PR head does not match the verified patch tree and immutable base.");
        }
        await workerRequest("/agent/v1/patch-proposals/complete", ownerToken, {
          method: "POST", body: JSON.stringify({ proposalId, runId, status: "pull_request_created" })
        });
        console.log((existingOpenPr ? "Verified existing PR " : "Verified closed review PR ") +
          "for proposal " + proposalId + ": " + existingReviewPr.html_url);
        continue;
      }
      const pr = await gh("/repos/" + repository + "/pulls", "POST", {
        title: "[INTELLIGENCE] " + String(artifact.summary).slice(0,130),
        head: reviewBranch, base: "main", draft: false,
        body: [
          "## Automated, bounded proposal",
          "",
          String(artifact.summary),
          "",
          "- Source base: `" + baseSha + "`",
          "- Proposal: `" + proposalId + "`",
          "- Changed paths: " + appliedChanges.map(change => "`" + change.targetPath + "`").join(", "),
          "- Patch policy: " + appliedChanges.length + " allowlisted application source file(s); one bounded hunk per file; no secrets, workflows, wallet data, or deployment changes",
          "- Validation: isolated, network-disabled Node test container",
          "- Test result: " + passedTestCount + " passed, 0 failed",
          "",
          "This pull request was created automatically after isolated validation. It may be squash-merged automatically only when the verified bot-origin proposal, immutable main base, allowlisted paths, and every reported check are successful. Cloudflare Worker deployment is triggered only for configured main-branch runtime paths and remains subject to the production environment."
        ].join("\n")
      });
      await workerRequest("/agent/v1/patch-proposals/complete", ownerToken, {
        method: "POST", body: JSON.stringify({ proposalId, runId, status: "pull_request_created" })
      });
      console.log("Created ready review PR #" + pr.number + ": " + pr.html_url);
    } finally {
      try { run("git", ["worktree", "remove", "--force", workspace], 30000); } catch {}
      rmSync(tempRoot, { recursive: true, force: true });
    }
  } catch (error) {
    console.log("Proposal " + proposalId + " failed closed: " + String(error.message || error).slice(0,500));
    if (claimed) {
      const failurePolicy = classifyProposalRunnerFailure(error);
      const shouldRetry = failurePolicy.retryable && claimAttempts < maxAttempts;
      const completion = shouldRetry
        ? { proposalId, runId, status: "retry_wait", retryAfterSeconds: 900, errorCode: failurePolicy.code }
        : { proposalId, runId, status: "failed" };
      try {
        await workerRequest("/agent/v1/patch-proposals/complete", ownerToken, {
          method: "POST", body: JSON.stringify(completion)
        });
        console.log(shouldRetry
          ? "Transient failure recorded for one bounded retry after 15 minutes (" + failurePolicy.code + ")."
          : "Proposal marked failed without retry (" + failurePolicy.code + ").");
      } catch (completionError) {
        console.log("Proposal failure state could not be finalized; its claim lease expires after 15 minutes.");
      }
    }
    if (isolatedFailureEvidence && canRetryProposalRequest(requestId)) {
      const retry = planBoundedProposalRetry({
        proposalId, baseSha, targetPath,
        stdout: isolatedFailureEvidence.stdout,
        stderr: isolatedFailureEvidence.stderr,
        exitCode: isolatedFailureEvidence.exitCode
      });
      if (retry.retry) {
        try {
          const generated = await workerRequest("/agent/v1/patch-proposals/generate", agentToken, {
            method: "POST",
            body: JSON.stringify({
              baseSha: retry.baseSha,
              targetPath: retry.targetPath,
              requestId: retry.requestId,
              objective: retry.objective
            })
          });
          console.log("Bounded evidence-based retry " + String(generated.status || "pending") +
            "; retry request " + retry.requestId + "; AI usage remains subject to Worker quota guards.");
        } catch (retryError) {
          console.log("Bounded retry was not created: " + String(retryError.message || retryError).slice(0,180));
        }
      } else {
        console.log("Automatic retry stopped: " + retry.reason);
      }
    } else if (isolatedFailureEvidence) {
      console.log("Automatic retry stopped: proposal lineage is missing or retry limit was already used.");
    }
  }
}


// A separate scheduled pass merges only PRs created by this verified proposal
// pipeline. Required checks must have completed successfully; GitHub branch
// protection and required reviews remain authoritative and are never bypassed.
// Bound each GitHub response independently and paginate the complete scan.
 // A single 100-PR response can exceed the runner's 256 KiB safety ceiling.
const openPullRequests = [];
for (let page = 1; page <= 67; page += 1) {
  const pageItems = await gh("/repos/" + repository +
    "/pulls?state=open&base=main&per_page=3&page=" + page);
  if (!Array.isArray(pageItems)) break;
  openPullRequests.push(...pageItems);
  if (pageItems.length < 3) break;
}
for (const pullRequest of openPullRequests) {
  const eligible = isEligibleForAutomaticProposalMerge({
    pullRequest,
    expectedBaseSha: currentMainSha,
    repository
  });
  if (!eligible) continue;

  try {
    const commit = await gh("/repos/" + repository + "/git/commits/" + pullRequest.head.sha);
    if (!Array.isArray(commit.parents) || commit.parents.length !== 1 ||
        commit.parents[0]?.sha !== currentMainSha ||
        !String(commit.message || "").startsWith("INTELLIGENCE:")) {
      console.log("Auto-merge skipped for PR #" + pullRequest.number + ": proposal commit lineage is not verified.");
      continue;
    }
    const comparison = await gh("/repos/" + repository + "/compare/" + currentMainSha + "..." + pullRequest.head.sha);
    const changedFiles = Array.isArray(comparison.files) ? comparison.files : [];
    if (!changedFiles.length || changedFiles.length > 4 ||
        changedFiles.some(file => !isAllowedPatchPath(String(file.filename || "")))) {
      console.log("Auto-merge skipped for PR #" + pullRequest.number + ": changed paths exceed the bounded patch policy.");
      continue;
    }
    const declaredPathLine = String(pullRequest.body || "").split(/\\r?\\n/).find(line => line.startsWith("- Changed paths: "));
    const declaredPaths = declaredPathLine ? [...declaredPathLine.matchAll(/`([^`]+)`/g)].map(match => match[1]).sort() : [];
    const actualPaths = changedFiles.map(file => String(file.filename || "")).sort();
    if (!declaredPaths.length || JSON.stringify(declaredPaths) !== JSON.stringify(actualPaths)) {
      console.log("Auto-merge skipped for PR #" + pullRequest.number + ": declared and actual changed paths differ.");
      continue;
    }
    const checks = await gh("/repos/" + repository + "/commits/" + pullRequest.head.sha + "/check-runs?filter=latest");
    const checkRuns = Array.isArray(checks.check_runs) ? checks.check_runs : [];
    if (!isEligibleForAutomaticProposalMerge({
      pullRequest,
      expectedBaseSha: currentMainSha,
      repository,
      checkRuns
    })) {
      console.log("Auto-merge waiting for all required proposal checks on PR #" + pullRequest.number + ".");
      continue;
    }
    const merged = await gh("/repos/" + repository + "/pulls/" + pullRequest.number + "/merge", "PUT", {
      sha: pullRequest.head.sha,
      merge_method: "squash"
    });
    if (merged.merged === true) {
      console.log("Automatically merged verified Intelligence proposal PR #" + pullRequest.number + ".");
    } else {
      console.log("GitHub did not confirm merge for proposal PR #" + pullRequest.number + ".");
    }
  } catch (error) {
    console.log("Auto-merge safely deferred for PR #" + pullRequest.number + ": " + String(error.message || error).slice(0,240));
  }
}

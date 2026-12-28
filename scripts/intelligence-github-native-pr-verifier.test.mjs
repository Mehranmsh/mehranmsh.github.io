import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const verifier = readFileSync(".github/workflows/intelligence-github-native-pr-verifier.yml", "utf8");
const dispatcher = readFileSync(".github/workflows/intelligence-github-native-bounded-repair.yml", "utf8");
const autonomy = readFileSync(".github/workflows/intelligence-github-native.yml", "utf8");
const rules = readFileSync(".github/workflows/quality-checks.yml", "utf8");

test("verifier is dispatched once for an exact PR SHA and auto-merge requires explicit opt-in", () => {
  assert.doesNotMatch(verifier, /pull_request:/);
  assert.match(verifier, /workflow_dispatch:/);
  assert.match(verifier, /confirm_auto_merge:[\s\S]*default: false[\s\S]*type: boolean/);
  assert.match(verifier, /if: success\(\) && inputs\.confirm_auto_merge == true/);
  assert.match(verifier, /DISPATCH_PR_NUMBER:\s*\$\{\{\s*inputs\.pr_number\s*\}\}/);
  assert.match(verifier, /DISPATCH_EXPECTED_HEAD_SHA:\s*\$\{\{\s*inputs\.expected_head_sha\s*\}\}/);
  assert.match(verifier, /Number\(process\.env\.DISPATCH_PR_NUMBER\)/);
  assert.match(verifier, /String\(process\.env\.DISPATCH_EXPECTED_HEAD_SHA\s*\|\|\s*""\)\.trim\(\)\.toLowerCase\(\)/);
  assert.doesNotMatch(verifier, /context\.payload\.inputs/);
  assert.doesNotMatch(verifier, /core\.getInput\("pr_number"\)/);
  assert.match(verifier, /checks: write/);
  assert.match(verifier, /pull-requests: write/);
  assert.match(verifier, /contents: read/);
  assert.match(verifier, /jobs:[\s\S]*permissions:[\s\S]*contents: write/);
});

test("verifier validates and revalidates complete PR identity and changed paths", () => {
  assert.ok(verifier.includes('pr.state !== "open"'));
  assert.ok(verifier.includes('pr.user?.login !== "github-actions[bot]" && pr.user?.login !== owner'));
  assert.match(verifier, /repair_pr_author_not_trusted/);
  assert.ok(verifier.includes('pr.base?.ref !== "main"'));
  assert.ok(verifier.includes("pr.head?.repo?.full_name"));
  assert.match(verifier, /github-native-/);
  assert.ok(verifier.includes('String(pr.head?.sha || "").toLowerCase() !== expectedSha'));
  assert.ok(verifier.includes("github.rest.pulls.listFiles"));
  assert.match(verifier, /expected_changed_paths/);
  assert.ok(verifier.includes('"instrument-sampler.js"') && verifier.includes('"worker.js"'));
  assert.match(verifier, /forbiddenPatchPath/);
  assert.match(verifier, /expected_head_repository/);
  assert.match(verifier, /PR identity or changed paths altered during verification/);
  assert.ok(verifier.includes("ref: ${{ steps.create_check.outputs.expected_head_sha }}"));
  assert.match(verifier, /persist-credentials: false/);
  assert.ok(verifier.includes('gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}"'));
  assert.ok(verifier.includes('gh api --paginate --slurp "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}/files?per_page=100"'));
  assert.ok(verifier.includes("p.head?.sha !== process.env.EXPECTED_HEAD_SHA"));
  assert.ok(verifier.includes("file.filename"));
  assert.doesNotMatch(verifier, /gh pr view --json/);
});

test("verifier emits the required check from the configured GitHub Actions integration", () => {
  assert.match(verifier, /name: "JavaScript, HTML, and Worker smoke tests"/);
  assert.match(verifier, /checks\.create/);
  assert.match(verifier, /check\.app\?\.id/);
  assert.match(verifier, /CHECK_APP_ID.*15368/s);
  assert.match(verifier, /checks\.update/);
  assert.match(verifier, /status: "completed", conclusion/);
});

test("verifier runs isolated full-SHA tests and merges only after exact identity revalidation", () => {
  assert.match(verifier, /--network none --read-only --cap-drop ALL/);
  assert.match(verifier, /node --test --test-reporter=tap/);
  assert.match(verifier, /Record successful exact-SHA verification/);
  assert.ok(verifier.includes("p.head?.sha !== process.env.EXPECTED_HEAD_SHA"));
  assert.match(verifier, /github\.rest\.pulls\.merge/);
  assert.match(verifier, /sha: expectedSha, merge_method: "squash"/);
});
test("bounded repair restores hourly and relevant-push automation while preserving guarded single-run execution", () => {
  assert.match(dispatcher, /^\s*schedule:/m);
  assert.match(dispatcher, /cron:\s*"47 \\* \\* \\* \\*"/);
  assert.match(dispatcher, /^\s*push:/m);
  assert.match(dispatcher, /branches:\s*\[main\]/);
  assert.match(dispatcher, /paths:[\s\S]*scripts\/intelligence-github-native-\\*\.mjs/);
  assert.match(dispatcher, /workflow_dispatch:[\s\S]*confirm_bounded_repair:[\s\S]*default: false/);
  assert.ok(dispatcher.includes("if: (github.ref == 'refs/heads/main' && (github.event_name == 'schedule' || github.event_name == 'push')) || (github.event_name == 'workflow_dispatch' && inputs.confirm_bounded_repair == true)"));
  assert.match(dispatcher, /concurrency:[\s\S]*group: mehran-intelligence-state-writer[\s\S]*cancel-in-progress: false/);
  assert.match(autonomy, /concurrency:[\s\S]*group: mehran-intelligence-diagnostic-repair[\s\S]*cancel-in-progress: false/);
  assert.match(dispatcher, /Drain all eligible repair missions and open verified PRs/);
  assert.ok(dispatcher.includes("gh workflow run intelligence-github-native-pr-verifier.yml"));
  assert.match(dispatcher, /MEHRAN_GITHUB_NATIVE_AUTO_MERGE_ENABLED: "false"/);
});

test("bounded repair dispatches the verifier from durable checkpoint SHA, not a mutable PR head", () => {
  assert.match(dispatcher, /actions: write/);
  assert.ok(dispatcher.includes("gh workflow run intelligence-github-native-pr-verifier.yml"));
  assert.match(dispatcher, /branch_commit_sha/);
  assert.match(dispatcher, /EXPECTED_TARGET_PATHS/);
  assert.match(dispatcher, /isAllowedPatchPath/);
  assert.match(dispatcher, /headRefOid,files/);
  assert.ok(dispatcher.includes("actualPaths.length !== expectedPaths.length"));
  assert.match(dispatcher, /repair PR differs from the durable mission checkpoint or target paths/);
  assert.match(dispatcher, /MEHRAN_GITHUB_NATIVE_AUTO_MERGE_ENABLED: "false"/);
});
test("quality workflow tests the verifier and includes verifier workflow changes", () => {
  assert.match(rules, /intelligence-github-native-pr-verifier\.yml/);
  assert.match(rules, /intelligence-github-native-pr-verifier\.test\.mjs/);
});


test("verifier accepts the runner's full bounded path batch and paginates every changed-file lookup", () => {
  assert.ok(verifier.includes("changedPaths.length > 240"));
  assert.match(verifier, /for \(let page = 1; page <= 3; page \+= 1\)/);
  assert.match(verifier, /per_page: 100, page/);
  assert.match(verifier, /inputs\.confirm_auto_merge == true/);
  assert.doesNotMatch(verifier, /changedPaths\.length > 4/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const verifier = readFileSync(".github/workflows/intelligence-github-native-pr-verifier.yml", "utf8");
const dispatcher = readFileSync(".github/workflows/intelligence-github-native-bounded-repair.yml", "utf8");
const rules = readFileSync(".github/workflows/quality-checks.yml", "utf8");

test("bounded repair verifier is manually dispatched with narrow write permissions", () => {
  assert.match(verifier, /workflow_dispatch:/);
  assert.match(verifier, /checks: write/);
  assert.match(verifier, /pull-requests: write/);
  assert.match(verifier, /contents: read/);
  assert.doesNotMatch(verifier, /contents: write/);
});

test("verifier validates PR identity and immutable allowlisted head SHA before checkout", () => {
  assert.match(verifier, /pr\.state !== "open"/);
  assert.match(verifier, /pr\.base\?\.ref !== "main"/);
  assert.match(verifier, /pr\.head\?\.repo\?\.full_name/);
  assert.match(verifier, /intelligence\\\/github-native-/);
  assert.match(verifier, /pr\.head\?\.sha.*expectedSha/);
  assert.match(verifier, /ref: \$\{\{ steps\.create_check\.outputs\.expected_head_sha \}\}/);
  assert.match(verifier, /persist-credentials: false/);
});

test("verifier emits the exact required check from the configured GitHub Actions integration", () => {
  assert.match(verifier, /name: "JavaScript, HTML, and Worker smoke tests"/);
  assert.match(verifier, /checks\.create/);
  assert.match(verifier, /check\.app\?\.id/);
  assert.match(verifier, /CHECK_APP_ID.*15368/s);
  assert.match(verifier, /checks\.update/);
  assert.match(verifier, /status: "completed", conclusion/);
});

test("verifier runs isolated full-SHA tests and queues auto-merge only after success", () => {
  assert.match(verifier, /--network none --read-only --cap-drop ALL/);
  assert.match(verifier, /node --test --test-reporter=tap/);
  assert.match(verifier, /if: success\(\)[\s\S]*gh pr merge/);
  assert.match(verifier, /--auto --squash --delete-branch/);
  assert.match(verifier, /p\.headRefOid !== process\.env\.EXPECTED_HEAD_SHA/);
});

test("bounded repair dispatches the verifier but never enables its own auto-merge", () => {
  assert.match(dispatcher, /actions: write/);
  assert.match(dispatcher, /gh workflow run intelligence-github-native-pr-verifier\.yml/);
  assert.match(dispatcher, /expected_head_sha=/);
  assert.match(dispatcher, /MEHRAN_GITHUB_NATIVE_AUTO_MERGE_ENABLED: "false"/);
});

test("quality workflow runs verifier policy tests and includes verifier workflow changes", () => {
  assert.match(rules, /intelligence-github-native-pr-verifier\.yml/);
  assert.match(rules, /intelligence-github-native-pr-verifier\.test\.mjs/);
});

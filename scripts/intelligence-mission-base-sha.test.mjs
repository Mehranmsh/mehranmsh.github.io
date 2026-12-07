import test from "node:test";
import assert from "node:assert/strict";
import { bindTrustedIntelligenceMissionBaseSha } from "./intelligence-mission-base-sha.mjs";

const trusted = "a".repeat(40);
const untrusted = "b".repeat(40);

test("repository test tasks receive the trusted immutable SHA when omitted or hallucinated", () => {
  assert.equal(bindTrustedIntelligenceMissionBaseSha({
    taskId: "tests", actionType: "run_repository_tests"
  }, trusted).baseSha, trusted);
  assert.equal(bindTrustedIntelligenceMissionBaseSha({
    taskId: "tests", actionType: "run_repository_tests", baseSha: untrusted
  }, trusted).baseSha, trusted);
});

test("patch proposal tasks are pinned to the trusted immutable SHA", () => {
  assert.equal(bindTrustedIntelligenceMissionBaseSha({
    taskId: "patch", actionType: "propose_code_patch", baseSha: untrusted
  }, trusted).baseSha, trusted);
});

test("non-SHA tasks cannot carry a model-injected baseSha field", () => {
  const result = bindTrustedIntelligenceMissionBaseSha({
    taskId: "inspect", actionType: "inspect_repository", baseSha: untrusted
  }, trusted);
  assert.equal(Object.hasOwn(result, "baseSha"), false);
});

test("missing or malformed trusted SHA leaves required task input absent for validation to reject", () => {
  const result = bindTrustedIntelligenceMissionBaseSha({
    taskId: "tests", actionType: "run_repository_tests", baseSha: untrusted
  }, "not-a-sha");
  assert.equal(Object.hasOwn(result, "baseSha"), false);
});

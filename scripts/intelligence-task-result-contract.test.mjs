import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildTaskResultPayload } from "./intelligence-task-result-contract.mjs";

const syntheticClaimToken = "A".repeat(43);

test("task result payload satisfies the Worker claim-token contract", () => {
  const payload = buildTaskResultPayload(
    { claimToken: syntheticClaimToken },
    { status: "completed", result: "{\"ok\":true}" }
  );
  assert.deepEqual(payload, {
    claimToken: syntheticClaimToken,
    result: "{\"ok\":true}",
    status: "completed"
  });
});

test("task result payload preserves explicit retryable status only", () => {
  const payload = buildTaskResultPayload(
    { claimToken: syntheticClaimToken },
    { status: "blocked", result: "{\"failureCode\":\"timeout\"}", retryable: true }
  );
  assert.equal(payload.retryable, true);
});

test("task result payload fails closed when the short-lived claim token is missing or malformed", () => {
  for (const claimToken of [undefined, "", "not-a-token", "A".repeat(42), "A".repeat(44)]) {
    assert.throws(
      () => buildTaskResultPayload({ claimToken }, { status: "blocked", result: "{}" }),
      /valid task claim token/
    );
  }
});

test("task result payload rejects invalid terminal states and empty results", () => {
  assert.throws(
    () => buildTaskResultPayload({ claimToken: syntheticClaimToken }, { status: "in_progress", result: "{}" }),
    /terminal task status/
  );
  assert.throws(
    () => buildTaskResultPayload({ claimToken: syntheticClaimToken }, { status: "blocked", result: " " }),
    /non-empty task result/
  );
});

test("the production runner uses the tested task-result contract helper", () => {
  const source = readFileSync(new URL("./intelligence-agent.mjs", import.meta.url), "utf8");
  assert.match(source, /import\s+\{\s*buildTaskResultPayload\s*\}\s+from\s+["']\.\/intelligence-task-result-contract\.mjs["']/);
  assert.match(source, /JSON\.stringify\(buildTaskResultPayload\(task,\s*outcome\)\)/);
});

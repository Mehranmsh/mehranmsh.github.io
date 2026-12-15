import test from "node:test";
import assert from "node:assert/strict";
import {
  isWorkersAIDailyQuotaCircuitOpen,
  nextWorkersAIDailyResetAt
} from "./intelligence-ai-quota.mjs";

test("next daily reset is midnight UTC after the quota failure date", () => {
  const attemptedAt = Date.UTC(2026, 11, 15, 12, 0);
  assert.equal(nextWorkersAIDailyResetAt(attemptedAt), Date.UTC(2026, 11, 16, 0, 0));
});

test("quota circuit stays open during the 15-minute retry cooldown", () => {
  const attemptedAt = Date.UTC(2026, 11, 15, 12, 0);
  assert.equal(isWorkersAIDailyQuotaCircuitOpen(attemptedAt, attemptedAt + 5 * 60 * 1000), true);
});

test("quota circuit closes after the cooldown even before the next UTC reset", () => {
  const attemptedAt = Date.UTC(2026, 11, 15, 12, 0);
  assert.equal(isWorkersAIDailyQuotaCircuitOpen(attemptedAt, attemptedAt + 16 * 60 * 1000), false);
});

test("midnight reset takes precedence when it occurs before the cooldown ends", () => {
  const attemptedAt = Date.UTC(2026, 11, 15, 23, 55);
  assert.equal(isWorkersAIDailyQuotaCircuitOpen(attemptedAt, Date.UTC(2026, 11, 15, 23, 59)), true);
  assert.equal(isWorkersAIDailyQuotaCircuitOpen(attemptedAt, Date.UTC(2026, 11, 16, 0, 0)), false);
});

test("invalid timestamps fail closed without opening the circuit", () => {
  assert.equal(nextWorkersAIDailyResetAt("not-a-date"), null);
  assert.equal(isWorkersAIDailyQuotaCircuitOpen("not-a-date", Date.UTC(2026, 11, 15, 12, 0)), false);
});

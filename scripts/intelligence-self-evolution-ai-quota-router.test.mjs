import test from "node:test";
import assert from "node:assert/strict";
import {
  classifySelfEvolutionWork,
  createQuotaGuardedIntelligenceAI
} from "./intelligence-self-evolution-ai-quota-router.mjs";

test("simple deterministic missions bypass AI and remain gated unless execution-eligible", () => {
  assert.deepEqual(classifySelfEvolutionWork({ executable: false, deterministic: true }), {
    lane: "manual_review", reason: "mission_not_execution_eligible"
  });
  assert.deepEqual(classifySelfEvolutionWork({ executable: true, deterministic: true }), {
    lane: "deterministic", reason: "simple_or_deterministic_work_bypasses_ai"
  });
  assert.deepEqual(classifySelfEvolutionWork({ executable: true, complexity: "simple" }).lane, "deterministic");
  assert.equal(classifySelfEvolutionWork({ executable: true, requiresAI: false }).lane, "manual_review");
});

test("complex mission is routed to AI only when explicitly marked execution-eligible", () => {
  assert.equal(classifySelfEvolutionWork({ executable: false, requiresAI: true }).lane, "manual_review");
  assert.equal(classifySelfEvolutionWork({ executable: true, requiresAI: true }).lane, "ai_assisted");
  assert.equal(classifySelfEvolutionWork({ executable: true, complexity: "complex" }).lane, "ai_assisted");
});

test("quota is reserved before model inference", async () => {
  const order = [];
  const runAI = createQuotaGuardedIntelligenceAI({
    env: {},
    reserveBudget: async (_env, credits, product) => {
      order.push(["reserve", credits, product]);
      return { allowed: true, reservationId: "reservation", dayKey: "2026-12-12" };
    },
    releaseBudget: async () => { order.push(["release"]); },
    runAI: async () => { order.push(["infer"]); return { ok: true, text: "valid" }; }
  });
  const result = await runAI({ prompt: "complex" });
  assert.equal(result.ok, true);
  assert.equal(result.quotaReserved, true);
  assert.deepEqual(order, [["reserve", 100, "intelligence"], ["infer"]]);
});

test("exhausted quota never calls the model", async () => {
  let called = false;
  const runAI = createQuotaGuardedIntelligenceAI({
    env: {},
    reserveBudget: async () => ({ allowed: false, dayKey: "2026-12-12", productReservedCredits: 4500 }),
    runAI: async () => { called = true; return { ok: true }; }
  });
  const result = await runAI({});
  assert.equal(result.code, "ai_budget_exhausted");
  assert.equal(called, false);
});

test("failed inference releases its reservation", async () => {
  let released = false;
  const runAI = createQuotaGuardedIntelligenceAI({
    env: {},
    reserveBudget: async () => ({ allowed: true, reservationId: "reservation", dayKey: "2026-12-12" }),
    releaseBudget: async () => { released = true; return true; },
    runAI: async () => { throw new Error("provider down"); }
  });
  const result = await runAI({});
  assert.equal(result.code, "model_request_failed");
  assert.equal(released, true);
});

test("successful inference keeps reservation counted and reports quota use", async () => {
  let released = false;
  const runAI = createQuotaGuardedIntelligenceAI({
    env: {},
    reserveBudget: async () => ({ allowed: true, reservationId: "reservation", dayKey: "2026-12-12" }),
    releaseBudget: async () => { released = true; },
    runAI: async () => ({ ok: true, text: "done" })
  });
  const result = await runAI({});
  assert.equal(result.quotaReserved, true);
  assert.equal(released, false);
});

test("non-ok inference releases quota and preserves provider error code", async () => {
  let released = false;
  const runAI = createQuotaGuardedIntelligenceAI({
    env: {},
    reserveBudget: async () => ({ allowed: true, reservationId: "reservation", dayKey: "2026-12-12" }),
    releaseBudget: async () => { released = true; },
    runAI: async () => ({ ok: false, code: "provider_unavailable" })
  });
  const result = await runAI({});
  assert.equal(result.code, "provider_unavailable");
  assert.equal(result.quotaReservationReleased, true);
  assert.equal(released, true);
});

test("multi-file inference reserves the higher bounded credit amount", async () => {
  const reservations = [];
  const runAI = createQuotaGuardedIntelligenceAI({
    env: {},
    reserveBudget: async (_env, credits, product) => {
      reservations.push({ credits, product });
      return { allowed: true, reservationId: "reservation", dayKey: "2026-12-12" };
    },
    runAI: async () => ({ ok: true, text: "valid" })
  });
  const result = await runAI({ maxTokens: 4500 });
  assert.equal(result.ok, true);
  assert.equal(result.quotaReservedCredits, 180);
  assert.deepEqual(reservations, [{ credits: 180, product: "intelligence" }]);
});

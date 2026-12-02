import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { auditApplicationSurface } from "./intelligence-application-surface-audit.mjs";

const source = readFileSync("index.html", "utf8");

test("application surface audit recognizes the embedded Social, NEXUS, and AI pages", () => {
  const result = auditApplicationSurface(source);
  assert.equal(result.status, "completed");
  assert.equal(result.modules.social.sectionPresent, true);
  assert.equal(result.modules.nexus.sectionPresent, true);
  assert.equal(result.modules.ai.sectionPresent, true);
});

test("Social navigation and assistant send controls retain their source-level handler wiring", () => {
  const result = auditApplicationSurface(source);
  assert.equal(result.modules.social.navigationWired, true);
  assert.equal(result.modules.social.assistantComposerWired, true);
  assert.equal(result.modules.social.assessment, "static_ui_and_handler_wiring_present_runtime_unverified");
});

test("NEXUS audit exposes the current unconnected catalog backend instead of claiming functional search", () => {
  const result = auditApplicationSurface(source);
  assert.equal(result.modules.nexus.searchControlsPresent, true);
  assert.equal(result.modules.nexus.searchBackendPending, true);
  assert.equal(result.modules.nexus.categoryBackendPending, true);
  assert.equal(result.modules.nexus.assessment, "ui_present_catalog_backend_not_connected");
});

test("AI audit distinguishes a wired composer from verified provider availability", () => {
  const result = auditApplicationSurface(source);
  assert.equal(result.modules.ai.composerPresent, true);
  assert.equal(result.modules.ai.sendHandlerWired, true);
  assert.equal(result.modules.ai.assessment, "static_ui_and_handler_wiring_present_provider_runtime_unverified");
});

test("application surface audit rejects missing, empty, and oversized source", () => {
  assert.equal(auditApplicationSurface(null).status, "blocked");
  assert.equal(auditApplicationSurface("").status, "blocked");
  assert.equal(auditApplicationSurface("x".repeat(2_000_001)).status, "blocked");
});

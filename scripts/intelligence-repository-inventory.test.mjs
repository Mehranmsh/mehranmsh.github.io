import test from "node:test";
import assert from "node:assert/strict";
import { filterRepositoryInventoryPaths, getRepositoryModuleKey } from "./intelligence-repository-inventory.mjs";
import { isAllowedInspectionPath } from "./intelligence-patch-policy.mjs";

test("dynamic inventory includes application modules and root entry points", () => {
  const paths = filterRepositoryInventoryPaths([
    "index.html", "worker.js", "social/feed.js", "music-studio/mixer.ts",
    "nexus/catalog.jsx", "src/core/auth.mjs", "engine/render.py"
  ]);
  assert.deepEqual(paths, [
    "engine/render.py", "index.html", "music-studio/mixer.ts", "nexus/catalog.jsx",
    "social/feed.js", "src/core/auth.mjs", "worker.js"
  ]);
});

test("dynamic inventory excludes secrets and generated output while including safe workflow definitions", () => {
  const paths = filterRepositoryInventoryPaths([
    "src/app.js", ".env.production", "config/api-secret.json", "wallet/private-key.js",
    "users/user-data.json", "node_modules/pkg/index.js", "dist/app.js",
    ".github/workflows/deploy.yml", ".github/workflows/intelligence-checks.yaml",
    ".github/workflows/private-wallet.yml", ".github/secrets.yml",
    "coverage/report.json", "docs/readme.md"
  ]);
  assert.deepEqual(paths, [
    ".github/workflows/deploy.yml", ".github/workflows/intelligence-checks.yaml", "src/app.js"
  ]);
});

test("inventory module keys group root files and module directories deterministically", () => {
  assert.equal(getRepositoryModuleKey("index.html"), "root");
  assert.equal(getRepositoryModuleKey("music-studio/mixer.ts"), "music-studio");
});

test("inventory marker is accepted while private and sensitive paths remain blocked", () => {
  assert.equal(isAllowedInspectionPath("@app-inventory"), true);
  assert.equal(isAllowedInspectionPath("private-key.js"), false);
  assert.equal(isAllowedInspectionPath("config/api-secret.json"), false);
  assert.equal(isAllowedInspectionPath(".github/workflows/runner.yml"), false);
});

test("workflow inventory allowlist is limited to direct workflow YAML files", () => {
  const paths = filterRepositoryInventoryPaths([
    ".github/workflows/check.yml",
    ".github/workflows/nested/check.yml",
    ".github/config.yml",
    ".github/workflows/private-wallet.yml"
  ]);
  assert.deepEqual(paths, [".github/workflows/check.yml"]);
});

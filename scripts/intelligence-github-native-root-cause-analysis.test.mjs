import test from "node:test";
import assert from "node:assert/strict";
import { isSupportedGithubNativeRootCauseTestPath } from "./intelligence-github-native-root-cause-analysis.mjs";

test("supports JavaScript and TypeScript root-cause test targets", () => {
  for (const path of [
    "scripts/runtime.test.mjs",
    "scripts/runtime.test.js",
    "scripts/runtime.test.cjs",
    "scripts/runtime.test.ts",
    "scripts/runtime.test.ts"
  ]) assert.equal(isSupportedGithubNativeRootCauseTestPath(path), true, path);
});

test("continues to reject unsafe and unsupported root-cause test targets", () => {
  for (const path of [
    "../scripts/runtime.test.ts",
    "/scripts/runtime.test.ts",
    "scripts/runtime.ts",
    "src/runtime.test.ts",
    "scripts/runtime.spec.ts",
    "scripts/runtime.test.jsx",
    "scripts/runtime.test.tsx"
  ]) assert.equal(isSupportedGithubNativeRootCauseTestPath(path), false, path);
});

import test from "node:test";
import assert from "node:assert/strict";
import { isSupportedGithubNativeRootCauseTestPath } from "./intelligence-github-native-root-cause-analysis.mjs";

test("supports repository test paths across JavaScript, TypeScript, JSX, and Python", () => {
  for (const path of [
    "scripts/runtime.test.mjs",
    "scripts/runtime.test.js",
    "scripts/runtime.test.cjs",
    "scripts/runtime.test.ts",
    "scripts/runtime.test.jsx",
    "scripts/runtime.test.tsx",
    "scripts/runtime.test.mts",
    "scripts/runtime.test.cts",
    "scripts/runtime.spec.tsx",
    "scripts/test-runtime.mjs",
    "scripts/test_runtime.py",
    "src/components/Panel.test.tsx",
    "src/components/__tests__/Panel.tsx",
    "scripts/tests/test_parser.jsx",
    "ai-singer/tests/test_studio_midi_parser.js",
    "ai-singer/tests/test_model_loader.py",
    "engine/tests/runtime.test.cjs"
  ]) assert.equal(isSupportedGithubNativeRootCauseTestPath(path), true, path);
});

test("continues to reject unsafe and non-test root-cause targets", () => {
  for (const path of [
    "../scripts/runtime.test.ts",
    "/scripts/runtime.test.ts",
    "scripts/runtime.ts",
    "src/runtime.tsx",
    "docs/runtime.test.md",
    "ai-singer/tests/not_a_test.py",
    "scripts/tests/fixture.py",
    ".github/workflows/test.yml",
    "scripts/runtime.test.json"
  ]) assert.equal(isSupportedGithubNativeRootCauseTestPath(path), false, path);
});


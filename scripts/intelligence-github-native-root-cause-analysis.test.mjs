import test from "node:test";
import assert from "node:assert/strict";
import { isSupportedGithubNativeRootCauseTestPath } from "./intelligence-github-native-root-cause-analysis.mjs";

test("supports runnable repository test paths across JavaScript, TypeScript, and Python", () => {
  for (const path of [
    "scripts/runtime.test.mjs",
    "scripts/runtime.test.js",
    "scripts/runtime.test.cjs",
    "scripts/runtime.test.ts",
                    "scripts/runtime.spec.ts",
    "scripts/test-runtime.mjs",
    "scripts/test_runtime.py",
    "src/components/Panel.test.ts",
    "src/components/__tests__/Panel.ts",
    "scripts/tests/test_parser.js",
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
    "scripts/runtime.test.json",
    "scripts/runtime.test.jsx",
    "scripts/runtime.test.tsx",
    "scripts/runtime.test.mts",
    "scripts/runtime.test.cts",
    "unknown/test_server.py"
  ]) assert.equal(isSupportedGithubNativeRootCauseTestPath(path), false, path);
});


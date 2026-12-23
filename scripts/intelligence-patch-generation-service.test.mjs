import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { canonicalizeAppendOnlyHunkHeader, extractPatchModelText, generatePatchArtifact, generateCreateFileArtifact, inspectGeneratedDiffShape, normalizeGeneratedDiff, validateGeneratedTestContent, buildNewTestFilePrompt, ensureStaticSourceReadContract, testAuthoringSourcePath, MAX_TEST_AUTHORING_SOURCE_BYTES } from "./intelligence-patch-generation-service.mjs";
import { buildPatchGenerationPrompt, MAX_PATCH_GENERATION_INPUT_CHARS, PATCH_GENERATION_POLICY } from "./intelligence-patch-generation.mjs";
import { planIntelligenceAIBudget } from "./intelligence-ai-budget-policy.mjs";

const baseSha = "a".repeat(40);
const currentSha = "b".repeat(40);
const env = { AI: { run: async () => { throw new Error("AI must not run in lookup tests"); } } };

test("test-authoring source mapping supports Python targets and preserves JavaScript mappings", () => {
  assert.equal(testAuthoringSourcePath("scripts/example.test.mjs"), "scripts/example.mjs");
  assert.equal(testAuthoringSourcePath("scripts/example.spec.cjs"), "scripts/example.cjs");
  assert.equal(testAuthoringSourcePath("scripts/example.test.js"), "scripts/example.js");
  assert.equal(testAuthoringSourcePath("scripts/test_import_vocalset.py"), "scripts/import-vocalset.py");
  assert.equal(testAuthoringSourcePath("scripts/test_import_additional_instruments.py"), "scripts/import-additional-instruments.py");
  assert.equal(testAuthoringSourcePath("scripts/test_example_2.py"), "scripts/example-2.py");
  assert.equal(testAuthoringSourcePath("scripts/test_Invalid-name.py"), null);
  assert.equal(testAuthoringSourcePath("src/test_example.py"), null);
  assert.equal(testAuthoringSourcePath("scripts/example.py"), null);
});

test("Python test authoring accepts bounded source files above the general patch limit", () => {
  const source = Array.from({ length: 7000 }, (_, index) =>
    "def contract_" + index + "():\n    return " + index
  ).join("\n");
  assert.ok(source.length > 128 * 1024);
  assert.ok(source.length < MAX_TEST_AUTHORING_SOURCE_BYTES);
  const prompt = buildNewTestFilePrompt({
    baseSha,
    objective: "Add focused tests for the visible source contract.",
    source,
    sourcePath: "scripts/browser-smoke.py",
    targetPath: "scripts/test_browser_smoke.py"
  });
  assert.equal(prompt.ok, true);
  assert.equal(prompt.sourceContextTruncated, true);
  assert.match(prompt.system, /Python 3 tests using only the standard-library unittest framework/);
});

test("Python test-authoring prompts request offline unittest tests and static source reads", () => {
  const prompt = buildNewTestFilePrompt({
    baseSha,
    objective: "Add focused tests for the visible source contract.",
    source: "def load_items():\n    return []\n",
    sourcePath: "scripts/import-vocalset.py",
    targetPath: "scripts/test_import_vocalset.py"
  });
  assert.equal(prompt.ok, true);
  assert.match(prompt.system, /Python 3 tests using only the standard-library unittest framework/);
  assert.match(prompt.system, /Do NOT import or execute the implementation module/);
  assert.match(prompt.system, /pathlib\.Path\(__file__\)\.with_name\("import-vocalset\.py"\)/);
  assert.doesNotMatch(prompt.system, /Write complete, executable Node\.js tests/);
  assert.match(prompt.user, /New test target: scripts\/test_import_vocalset\.py/);
  assert.match(prompt.user, /Implementation source path in repository: scripts\/import-vocalset\.py/);
});

test("Workers AI JSON Mode object responses are normalized into JSON text", () => {
  const payload = { summary: "Add a regression test", diff: "--- a/file\n+++ b/file\n" };
  assert.equal(extractPatchModelText({ response: payload }), JSON.stringify(payload));
});

test("accepts a raw unified diff when the model omits its JSON envelope", async () => {
  const raw = [
    "```diff",
    "--- a/scripts/example.test.mjs",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,2 @@",
    '+import test from "node:test";',
    '+test("raw diff", () => {});',
    "```"
  ].join("\n");
  const parsed = (await import("./intelligence-patch-generation-service.mjs")).parseSingleFileModelOutput(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.generated.summary, "Generated bounded patch");
  assert.ok(parsed.generated.diff.startsWith("--- a/scripts/example.test.mjs\n+++ b/scripts/example.test.mjs\n"));
  assert.ok(parsed.generated.diff.endsWith("\n"));
});

test("extracts a unified diff embedded in a malformed JSON envelope", async () => {
  const raw = [
    '{"summary":"Generated test","diff":"--- a/scripts/example.test.mjs',
    '+++ b/scripts/example.test.mjs',
    '@@ -0,0 +1,2 @@',
    '+import test from "node:test";',
    '+test("raw diff", () => {});",}'
  ].join("\n");
  const parsed = (await import("./intelligence-patch-generation-service.mjs")).parseSingleFileModelOutput(raw);
  assert.equal(parsed.ok, true);
  assert.ok(parsed.generated.diff.startsWith("--- a/scripts/example.test.mjs\n+++ b/scripts/example.test.mjs\n"));
  assert.ok(parsed.generated.diff.includes('+test("raw diff", () => {});'));
});

test("bounded model response extraction accepts compact JSON inside a bounded oversized envelope", async () => {
  const payload = {
    summary: "Add a bounded test",
    diff: "--- a/scripts/example.test.mjs\n+++ b/scripts/example.test.mjs\n@@ -0,0 +1,1 @@\n+test(\\\"bounded\\\", () => {});\n"
  };
  const raw = "provider preamble ".repeat(1800) + JSON.stringify(payload) + " provider footer";
  const parsed = (await import("./intelligence-patch-generation-service.mjs")).parseSingleFileModelOutput(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.generated.summary, payload.summary);
  assert.equal(parsed.generated.diff, payload.diff);
});

test("bounded model response extraction rejects responses beyond the hard ceiling", async () => {
  const parsed = (await import("./intelligence-patch-generation-service.mjs")).parseSingleFileModelOutput("x".repeat(128 * 1024 + 1));
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, "model_output_invalid");
  assert.equal(parsed.diagnostic.responseLimit, 128 * 1024);
});

test("patch model response extraction preserves text and output_text fallbacks", () => {
  assert.equal(extractPatchModelText({ response: '{"summary":"ok"}' }), '{"summary":"ok"}');
  assert.equal(extractPatchModelText({ output_text: '{"summary":"fallback"}' }), '{"summary":"fallback"}');
  assert.equal(extractPatchModelText({ response: ["not", "an", "object"] }), "");
  assert.equal(extractPatchModelText(null), "");
});

test("patch generation preserves only safe structural diagnostics for empty model output", async () => {
  const result = await generatePatchArtifact({
    env,
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    allowAiFallback: true,
    runAI: async () => ({
      ok: false,
      code: "model_output_invalid",
      diagnostic: {
        stage: "worker_response_extraction",
        resultType: "object",
        resultKeys: ["response"],
        responseType: "undefined",
        responseLength: null
      }
    }),
    fetchImpl: async url => {
      if (String(url).includes("/commits/main")) return Response.json({ sha: baseSha });
      if (String(url).includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${baseSha}</id></entry></feed>`,
        { status: 200 }
      );
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "model_output_invalid");
  assert.equal(result.diagnostic.stage, "worker_response_extraction");
  assert.deepEqual(result.diagnostic.resultKeys, ["response"]);
  assert.equal(Object.hasOwn(result.diagnostic, "raw"), false);
  assert.equal(Object.hasOwn(result.diagnostic, "prompt"), false);
});


test("patch generation verifies the immutable base using concurrent independent GitHub refs", async () => {
  let calls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    reserveBudget: async () => ({ allowed: true }),
    fetchImpl: async url => {
      calls++;
      if (String(url).includes("/commits/main")) return new Response("temporary upstream failure", { status: 502 });
      if (String(url).includes("/git/ref/heads/main")) return Response.json({ object: { sha: currentSha } });
      return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${currentSha}</id></entry></feed>`,
        { status: 200 }
      );
    }
  });
  assert.equal(calls, 3);
  assert.deepEqual(result, { ok: false, code: "stale_base_sha" });
});

test("patch generation bounds repeated failures across all independent GitHub refs", async () => {
  let calls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    reserveBudget: async () => ({ allowed: true }),
    fetchImpl: async () => {
      calls++;
      return new Response("temporary upstream failure", { status: 502 });
    }
  });
  assert.equal(calls, 6);
  assert.deepEqual(result, { ok: false, code: "main_commit_lookup_failed" });
});

test("patch generation retries independent ref lookups after network failures and fails closed", async () => {
  let calls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    reserveBudget: async () => ({ allowed: true }),
    fetchImpl: async () => {
      calls++;
      throw new Error("temporary network failure");
    }
  });
  assert.equal(calls, 6);
  assert.deepEqual(result, { ok: false, code: "main_commit_lookup_failed" });
});

test("patch generation accepts the independent Atom ref when REST endpoints fail", async () => {
  let calls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    reserveBudget: async () => ({ allowed: true }),
    fetchImpl: async url => {
      calls++;
      if (String(url).includes("api.github.com")) {
        return new Response("temporary upstream failure", { status: 502 });
      }
      return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${currentSha}</id></entry></feed>`,
        { status: 200 }
      );
    }
  });
  assert.equal(calls, 3);
  assert.deepEqual(result, { ok: false, code: "stale_base_sha" });
});

test("patch generation fails closed when independent GitHub refs disagree", async () => {
  let calls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    reserveBudget: async () => ({ allowed: true }),
    fetchImpl: async url => {
      calls++;
      if (String(url).includes("/commits/main")) return Response.json({ sha: currentSha });
      if (String(url).includes("/git/ref/heads/main")) return Response.json({ object: { sha: "c".repeat(40) } });
      return new Response("<feed></feed>", { status: 200 });
    }
  });
  assert.equal(calls, 6);
  assert.deepEqual(result, { ok: false, code: "main_commit_lookup_failed" });
});


test("patch prompt binds a selected app source path to one bounded unified diff hunk", () => {
  const source = "const first = 1;\nconst second = 2;\n";
  const prompt = buildPatchGenerationPrompt({
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    source,
    targetPath: "src/app.js"
  });
  assert.equal(prompt.ok, true);
  const budget = planIntelligenceAIBudget({ operation: "patch_proposal", messages: [
    { role: "system", content: prompt.system }, { role: "user", content: prompt.user }
  ] });
  assert.equal(budget.inferenceAllowed, true);
  assert.equal(budget.complexityReason, "evidence_backed_bounded_code_repair");
  assert.match(prompt.user, /Target path: src\/app\.js/);
  assert.match(prompt.user, /Repair classification: evidence-backed bounded code repair/);
  assert.match(prompt.system, /exactly one bounded @@ hunk/);
  assert.match(prompt.system, /bounded @@ hunk/);
  assert.match(prompt.system, /exact unchanged context lines/);
  assert.doesNotMatch(prompt.system, /at most two context lines/);
  assert.equal(PATCH_GENERATION_POLICY.appendOnly, false);
  assert.equal(PATCH_GENERATION_POLICY.boundedHunks, true);
  assert.match(prompt.system, /may add, delete, or replace existing lines/);
  assert.match(prompt.system, /every context and deleted line must match the immutable source/);
  assert.match(prompt.system, /original file line numbers from the supplied excerpts/);
  assert.match(prompt.system, /fully contained within one supplied original line range/);
  assert.match(prompt.system, /160 changed lines/);
});

test("generated test contract rejects a non-callable named assert import", () => {
  const result = validateGeneratedTestContent({
    content: 'import { test } from "node:test";\nimport { assert } from "node:assert/strict";\nimport { add } from "./example.mjs";\n',
    source: "export function add(a, b) { return a + b; }",
    sourcePath: "scripts/example.mjs",
    targetPath: "scripts/example.test.mjs"
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "generated_test_contract_invalid");
  assert.equal(result.diagnostic.reason, "callable_assert_default_import_required");
});

test("generated test contract rejects repository-prefixed source imports", () => {
  const result = validateGeneratedTestContent({
    content: 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "scripts/example.mjs";\n',
    source: "export function add(a, b) { return a + b; }",
    sourcePath: "scripts/example.mjs",
    targetPath: "scripts/example.test.mjs"
  });
  assert.equal(result.ok, false);
  assert.equal(result.diagnostic.reason, "exact_relative_source_import_required");
});

test("main SHA verification authenticates GitHub REST reads with the existing runner token", async () => {
  const token = "ghp_" + "x".repeat(36);
  const targetPath = "scripts/test_example.py";
  const sourcePath = "scripts/example.py";
  const source = "def main():\n    return 0\n";
  const diff = [
    "--- a/" + targetPath,
    "+++ b/" + targetPath,
    "@@ -0,0 +1,6 @@",
    "+import pathlib",
    "+import unittest",
    "+class TestExample(unittest.TestCase):",
    "+    def test_source_has_main(self):",
    '+        source_text = pathlib.Path(__file__).with_name("example.py").read_text(encoding="utf-8")',
    '+        self.assertIn("def main", source_text)',
    ""
  ].join("\n");
  const requests = [];
  const result = await generatePatchArtifact({
    env: { ...env, MEHRAN_RUNNER_GITHUB_TOKEN: token },
    baseSha,
    targetPath,
    objective: "Add a focused static unittest for the Python source contract.",
    allowTestAuthoring: true,
    allowAiFallback: true,
    runAI: async () => ({
      ok: true,
      text: JSON.stringify({ summary: "Add static Python source test", diff }),
      model: "test-model",
      provider: "test"
    }),
    fetchImpl: async (url, options = {}) => {
      const value = String(url);
      const headers = options.headers || {};
      requests.push({ url: value, authorization: headers.Authorization || headers.authorization || "" });
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.endsWith("/" + sourcePath)) return new Response(source, { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true, result.code);
  const apiReads = requests.filter(item => item.url.includes("api.github.com/repos/"));
  const atomReads = requests.filter(item => item.url.includes("commits/main.atom"));
  assert.equal(apiReads.length, 4);
  assert.ok(apiReads.every(item => item.authorization === "Bearer " + token));
  assert.equal(atomReads.length, 2);
  assert.ok(atomReads.every(item => item.authorization === ""));
});

test("generated Python tests are validated against the unittest and static-source contract", () => {
  const content = [
    "import pathlib",
    "import unittest",
    "",
    "class TestQualityCheck(unittest.TestCase):",
    "    def test_source_contains_main(self):",
    `        source_text = pathlib.Path(__file__).with_name("quality-check.py").read_text(encoding='utf-8')`,
    '        self.assertIn("def main", source_text)'
  ].join("\n");
  const result = validateGeneratedTestContent({
    content,
    source: "def main():\n    return 0\n",
    sourcePath: "scripts/quality-check.py",
    targetPath: "scripts/test_quality_check.py"
  });
  assert.equal(result.ok, true);
  assert.equal(result.sourceAccessMode, "static_source_read");
  assert.equal(result.testFramework, "python_unittest");
});

test("generated Python tests accept double-quoted UTF-8 source reads", () => {
  const readLine = "        source_text = pathlib.Path(__file__).with_name(" + JSON.stringify("quality-check.py") + ").read_text(encoding=" + JSON.stringify("utf-8") + ")";
  const content = [
    "import pathlib",
    "import unittest",
    "class TestQualityCheck(unittest.TestCase):",
    "    def test_source(self):",
    readLine,
    "        self.assertIn(\"def main\", source_text)"
  ].join("\n");
  const result = validateGeneratedTestContent({
    content,
    source: "def main():\n    return 0\n",
    sourcePath: "scripts/quality-check.py",
    targetPath: "scripts/test_quality_check.py"
  });
  assert.equal(result.ok, true);
  assert.equal(result.testFramework, "python_unittest");
});
test("Python test authoring retries one invalid contract and accepts a corrected source-grounded unittest", async () => {
  const targetPath = "scripts/test_import_recorded_instruments.py";
  const sourcePath = "scripts/import-recorded-instruments.py";
  const source = [
    "def midi(note):",
    "    if not note:",
    "        raise ValueError(\\"Unrecognized pitch: \\" + note)",
    "    return (int(note) + 1) * 12"
  ].join("\\n");
  const invalidDiff = [
    "--- a/" + targetPath,
    "+++ b/" + targetPath,
    "@@ -0,0 +1,4 @@",
    "+import unittest",
    "+class TestImportRecordedInstruments(unittest.TestCase):",
    "+    def test_placeholder(self):",
    "+        self.assertTrue(True)",
    ""
  ].join("\\n");
  const validDiff = [
    "--- a/" + targetPath,
    "+++ b/" + targetPath,
    "@@ -0,0 +1,8 @@",
    "+import pathlib",
    "+import unittest",
    "+",
    "+class TestImportRecordedInstruments(unittest.TestCase):",
    "+    def test_midi_source_contract(self):",
    "+        source_text = pathlib.Path(__file__).with_name(\\"import-recorded-instruments.py\\").read_text(encoding='utf-8')",
    "+        self.assertIn('raise ValueError(\\"Unrecognized pitch: \\" + note)', source_text)",
    "+        self.assertIn(\\"return (int(note) + 1) * 12\\", source_text)",
    ""
  ].join("\\n");
  let aiCalls = 0;
  const result = await generatePatchArtifact({
    env: null,
    baseSha,
    targetPath,
    objective: "Add source-grounded offline regression tests for recorded instrument pitch parsing",
    allowTestAuthoring: true,
    allowAiFallback: true,
    runAI: async () => ({
      ok: true,
      text: JSON.stringify({
        summary: "Add recorded instrument importer tests",
        diff: ++aiCalls === 1 ? invalidDiff : validDiff
      }),
      model: "test-model",
      provider: "test"
    }),
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.endsWith("/" + sourcePath)) return new Response(source, { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(aiCalls, 2);
  assert.equal(result.validation.testContentContract.correctiveRetryAttempted, true);
  assert.match(result.validation.content, /read_text\\(encoding='utf-8'\\)/);
  assert.equal(result.artifact.targetPaths[0], targetPath);
});

ort test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { canonicalizeAppendOnlyHunkHeader, extractPatchModelText, generatePatchArtifact, generateCreateFileArtifact, inspectGeneratedDiffShape, normalizeGeneratedDiff, validateGeneratedTestContent, buildNewTestFilePrompt, ensureStaticSourceReadContract, testAuthoringSourcePath, MAX_TEST_AUTHORING_SOURCE_BYTES } from "./intelligence-patch-generation-service.mjs";
import { buildPatchGenerationPrompt, MAX_PATCH_GENERATION_INPUT_CHARS, PATCH_GENERATION_POLICY } from "./intelligence-patch-generation.mjs";
import { planIntelligenceAIBudget } from "./intelligence-ai-budget-policy.mjs";

const baseSha = "a".repeat(40);
const currentSha = "b".repeat(40);
const env = { AI: { run: async () => { throw new Error("AI must not run in lookup tests"); } } };

test("test-authoring source mapping supports Python targets and preserves JavaScript mappings", () => {
  assert.equal(testAuthoringSourcePath("scripts/example.test.mjs"), "scripts/example.mjs");
  assert.equal(testAuthoringSourcePath("scripts/example.spec.cjs"), "scripts/example.cjs");
  assert.equal(testAuthoringSourcePath("scripts/example.test.js"), "scripts/example.js");
  assert.equal(testAuthoringSourcePath("scripts/test_import_vocalset.py"), "scripts/import-vocalset.py");
  assert.equal(testAuthoringSourcePath("scripts/test_import_additional_instruments.py"), "scripts/import-additional-instruments.py");
  assert.equal(testAuthoringSourcePath("scripts/test_example_2.py"), "scripts/example-2.py");
  assert.equal(testAuthoringSourcePath("scripts/test_Invalid-name.py"), null);
  assert.equal(testAuthoringSourcePath("src/test_example.py"), null);
  assert.equal(testAuthoringSourcePath("scripts/example.py"), null);
});

test("Python test authoring accepts bounded source files above the general patch limit", () => {
  const source = Array.from({ length: 7000 }, (_, index) =>
    "def contract_" + index + "():\n    return " + index
  ).join("\n");
  assert.ok(source.length > 128 * 1024);
  assert.ok(source.length < MAX_TEST_AUTHORING_SOURCE_BYTES);
  const prompt = buildNewTestFilePrompt({
    baseSha,
    objective: "Add focused tests for the visible source contract.",
    source,
    sourcePath: "scripts/browser-smoke.py",
    targetPath: "scripts/test_browser_smoke.py"
  });
  assert.equal(prompt.ok, true);
  assert.equal(prompt.sourceContextTruncated, true);
  assert.match(prompt.system, /Python 3 tests using only the standard-library unittest framework/);
});

test("Python test-authoring prompts request offline unittest tests and static source reads", () => {
  const prompt = buildNewTestFilePrompt({
    baseSha,
    objective: "Add focused tests for the visible source contract.",
    source: "def load_items():\n    return []\n",
    sourcePath: "scripts/import-vocalset.py",
    targetPath: "scripts/test_import_vocalset.py"
  });
  assert.equal(prompt.ok, true);
  assert.match(prompt.system, /Python 3 tests using only the standard-library unittest framework/);
  assert.match(prompt.system, /Do NOT import or execute the implementation module/);
  assert.match(prompt.system, /pathlib\.Path\(__file__\)\.with_name\("import-vocalset\.py"\)/);
  assert.doesNotMatch(prompt.system, /Write complete, executable Node\.js tests/);
  assert.match(prompt.user, /New test target: scripts\/test_import_vocalset\.py/);
  assert.match(prompt.user, /Implementation source path in repository: scripts\/import-vocalset\.py/);
});

test("Workers AI JSON Mode object responses are normalized into JSON text", () => {
  const payload = { summary: "Add a regression test", diff: "--- a/file\n+++ b/file\n" };
  assert.equal(extractPatchModelText({ response: payload }), JSON.stringify(payload));
});

test("accepts a raw unified diff when the model omits its JSON envelope", async () => {
  const raw = [
    "```diff",
    "--- a/scripts/example.test.mjs",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,2 @@",
    '+import test from "node:test";',
    '+test("raw diff", () => {});',
    "```"
  ].join("\n");
  const parsed = (await import("./intelligence-patch-generation-service.mjs")).parseSingleFileModelOutput(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.generated.summary, "Generated bounded patch");
  assert.ok(parsed.generated.diff.startsWith("--- a/scripts/example.test.mjs\n+++ b/scripts/example.test.mjs\n"));
  assert.ok(parsed.generated.diff.endsWith("\n"));
});

test("extracts a unified diff embedded in a malformed JSON envelope", async () => {
  const raw = [
    '{"summary":"Generated test","diff":"--- a/scripts/example.test.mjs',
    '+++ b/scripts/example.test.mjs',
    '@@ -0,0 +1,2 @@',
    '+import test from "node:test";',
    '+test("raw diff", () => {});",}'
  ].join("\n");
  const parsed = (await import("./intelligence-patch-generation-service.mjs")).parseSingleFileModelOutput(raw);
  assert.equal(parsed.ok, true);
  assert.ok(parsed.generated.diff.startsWith("--- a/scripts/example.test.mjs\n+++ b/scripts/example.test.mjs\n"));
  assert.ok(parsed.generated.diff.includes('+test("raw diff", () => {});'));
});

test("bounded model response extraction accepts compact JSON inside a bounded oversized envelope", async () => {
  const payload = {
    summary: "Add a bounded test",
    diff: "--- a/scripts/example.test.mjs\n+++ b/scripts/example.test.mjs\n@@ -0,0 +1,1 @@\n+test(\\\"bounded\\\", () => {});\n"
  };
  const raw = "provider preamble ".repeat(1800) + JSON.stringify(payload) + " provider footer";
  const parsed = (await import("./intelligence-patch-generation-service.mjs")).parseSingleFileModelOutput(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.generated.summary, payload.summary);
  assert.equal(parsed.generated.diff, payload.diff);
});

test("bounded model response extraction rejects responses beyond the hard ceiling", async () => {
  const parsed = (await import("./intelligence-patch-generation-service.mjs")).parseSingleFileModelOutput("x".repeat(128 * 1024 + 1));
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, "model_output_invalid");
  assert.equal(parsed.diagnostic.responseLimit, 128 * 1024);
});

test("patch model response extraction preserves text and output_text fallbacks", () => {
  assert.equal(extractPatchModelText({ response: '{"summary":"ok"}' }), '{"summary":"ok"}');
  assert.equal(extractPatchModelText({ output_text: '{"summary":"fallback"}' }), '{"summary":"fallback"}');
  assert.equal(extractPatchModelText({ response: ["not", "an", "object"] }), "");
  assert.equal(extractPatchModelText(null), "");
});

test("patch generation preserves only safe structural diagnostics for empty model output", async () => {
  const result = await generatePatchArtifact({
    env,
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    allowAiFallback: true,
    runAI: async () => ({
      ok: false,
      code: "model_output_invalid",
      diagnostic: {
        stage: "worker_response_extraction",
        resultType: "object",
        resultKeys: ["response"],
        responseType: "undefined",
        responseLength: null
      }
    }),
    fetchImpl: async url => {
      if (String(url).includes("/commits/main")) return Response.json({ sha: baseSha });
      if (String(url).includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${baseSha}</id></entry></feed>`,
        { status: 200 }
      );
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "model_output_invalid");
  assert.equal(result.diagnostic.stage, "worker_response_extraction");
  assert.deepEqual(result.diagnostic.resultKeys, ["response"]);
  assert.equal(Object.hasOwn(result.diagnostic, "raw"), false);
  assert.equal(Object.hasOwn(result.diagnostic, "prompt"), false);
});


test("patch generation verifies the immutable base using concurrent independent GitHub refs", async () => {
  let calls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    reserveBudget: async () => ({ allowed: true }),
    fetchImpl: async url => {
      calls++;
      if (String(url).includes("/commits/main")) return new Response("temporary upstream failure", { status: 502 });
      if (String(url).includes("/git/ref/heads/main")) return Response.json({ object: { sha: currentSha } });
      return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${currentSha}</id></entry></feed>`,
        { status: 200 }
      );
    }
  });
  assert.equal(calls, 3);
  assert.deepEqual(result, { ok: false, code: "stale_base_sha" });
});

test("patch generation bounds repeated failures across all independent GitHub refs", async () => {
  let calls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    reserveBudget: async () => ({ allowed: true }),
    fetchImpl: async () => {
      calls++;
      return new Response("temporary upstream failure", { status: 502 });
    }
  });
  assert.equal(calls, 6);
  assert.deepEqual(result, { ok: false, code: "main_commit_lookup_failed" });
});

test("patch generation retries independent ref lookups after network failures and fails closed", async () => {
  let calls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    reserveBudget: async () => ({ allowed: true }),
    fetchImpl: async () => {
      calls++;
      throw new Error("temporary network failure");
    }
  });
  assert.equal(calls, 6);
  assert.deepEqual(result, { ok: false, code: "main_commit_lookup_failed" });
});

test("patch generation accepts the independent Atom ref when REST endpoints fail", async () => {
  let calls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    reserveBudget: async () => ({ allowed: true }),
    fetchImpl: async url => {
      calls++;
      if (String(url).includes("api.github.com")) {
        return new Response("temporary upstream failure", { status: 502 });
      }
      return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${currentSha}</id></entry></feed>`,
        { status: 200 }
      );
    }
  });
  assert.equal(calls, 3);
  assert.deepEqual(result, { ok: false, code: "stale_base_sha" });
});

test("patch generation fails closed when independent GitHub refs disagree", async () => {
  let calls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    reserveBudget: async () => ({ allowed: true }),
    fetchImpl: async url => {
      calls++;
      if (String(url).includes("/commits/main")) return Response.json({ sha: currentSha });
      if (String(url).includes("/git/ref/heads/main")) return Response.json({ object: { sha: "c".repeat(40) } });
      return new Response("<feed></feed>", { status: 200 });
    }
  });
  assert.equal(calls, 6);
  assert.deepEqual(result, { ok: false, code: "main_commit_lookup_failed" });
});


test("patch prompt binds a selected app source path to one bounded unified diff hunk", () => {
  const source = "const first = 1;\nconst second = 2;\n";
  const prompt = buildPatchGenerationPrompt({
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    source,
    targetPath: "src/app.js"
  });
  assert.equal(prompt.ok, true);
  const budget = planIntelligenceAIBudget({ operation: "patch_proposal", messages: [
    { role: "system", content: prompt.system }, { role: "user", content: prompt.user }
  ] });
  assert.equal(budget.inferenceAllowed, true);
  assert.equal(budget.complexityReason, "evidence_backed_bounded_code_repair");
  assert.match(prompt.user, /Target path: src\/app\.js/);
  assert.match(prompt.user, /Repair classification: evidence-backed bounded code repair/);
  assert.match(prompt.system, /exactly one bounded @@ hunk/);
  assert.match(prompt.system, /bounded @@ hunk/);
  assert.match(prompt.system, /exact unchanged context lines/);
  assert.doesNotMatch(prompt.system, /at most two context lines/);
  assert.equal(PATCH_GENERATION_POLICY.appendOnly, false);
  assert.equal(PATCH_GENERATION_POLICY.boundedHunks, true);
  assert.match(prompt.system, /may add, delete, or replace existing lines/);
  assert.match(prompt.system, /every context and deleted line must match the immutable source/);
  assert.match(prompt.system, /original file line numbers from the supplied excerpts/);
  assert.match(prompt.system, /fully contained within one supplied original line range/);
  assert.match(prompt.system, /160 changed lines/);
});

test("generated test contract rejects a non-callable named assert import", () => {
  const result = validateGeneratedTestContent({
    content: 'import { test } from "node:test";\nimport { assert } from "node:assert/strict";\nimport { add } from "./example.mjs";\n',
    source: "export function add(a, b) { return a + b; }",
    sourcePath: "scripts/example.mjs",
    targetPath: "scripts/example.test.mjs"
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "generated_test_contract_invalid");
  assert.equal(result.diagnostic.reason, "callable_assert_default_import_required");
});

test("generated test contract rejects repository-prefixed source imports", () => {
  const result = validateGeneratedTestContent({
    content: 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "scripts/example.mjs";\n',
    source: "export function add(a, b) { return a + b; }",
    sourcePath: "scripts/example.mjs",
    targetPath: "scripts/example.test.mjs"
  });
  assert.equal(result.ok, false);
  assert.equal(result.diagnostic.reason, "exact_relative_source_import_required");
});

test("main SHA verification authenticates GitHub REST reads with the existing runner token", async () => {
  const token = "ghp_" + "x".repeat(36);
  const targetPath = "scripts/test_example.py";
  const sourcePath = "scripts/example.py";
  const source = "def main():\n    return 0\n";
  const diff = [
    "--- a/" + targetPath,
    "+++ b/" + targetPath,
    "@@ -0,0 +1,6 @@",
    "+import pathlib",
    "+import unittest",
    "+class TestExample(unittest.TestCase):",
    "+    def test_source_has_main(self):",
    '+        source_text = pathlib.Path(__file__).with_name("example.py").read_text(encoding="utf-8")',
    '+        self.assertIn("def main", source_text)',
    ""
  ].join("\n");
  const requests = [];
  const result = await generatePatchArtifact({
    env: { ...env, MEHRAN_RUNNER_GITHUB_TOKEN: token },
    baseSha,
    targetPath,
    objective: "Add a focused static unittest for the Python source contract.",
    allowTestAuthoring: true,
    allowAiFallback: true,
    runAI: async () => ({
      ok: true,
      text: JSON.stringify({ summary: "Add static Python source test", diff }),
      model: "test-model",
      provider: "test"
    }),
    fetchImpl: async (url, options = {}) => {
      const value = String(url);
      const headers = options.headers || {};
      requests.push({ url: value, authorization: headers.Authorization || headers.authorization || "" });
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.endsWith("/" + sourcePath)) return new Response(source, { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true, result.code);
  const apiReads = requests.filter(item => item.url.includes("api.github.com/repos/"));
  const atomReads = requests.filter(item => item.url.includes("commits/main.atom"));
  assert.equal(apiReads.length, 4);
  assert.ok(apiReads.every(item => item.authorization === "Bearer " + token));
  assert.equal(atomReads.length, 2);
  assert.ok(atomReads.every(item => item.authorization === ""));
});

test("generated Python tests are validated against the unittest and static-source contract", () => {
  const content = [
    "import pathlib",
    "import unittest",
    "",
    "class TestQualityCheck(unittest.TestCase):",
    "    def test_source_contains_main(self):",
    `        source_text = pathlib.Path(__file__).with_name("quality-check.py").read_text(encoding='utf-8')`,
    '        self.assertIn("def main", source_text)'
  ].join("\n");
  const result = validateGeneratedTestContent({
    content,
    source: "def main():\n    return 0\n",
    sourcePath: "scripts/quality-check.py",
    targetPath: "scripts/test_quality_check.py"
  });
  assert.equal(result.ok, true);
  assert.equal(result.sourceAccessMode, "static_source_read");
  assert.equal(result.testFramework, "python_unittest");
});

test("generated Python tests accept double-quoted UTF-8 source reads", () => {
  const readLine = "        source_text = pathlib.Path(__file__).with_name(" + JSON.stringify("quality-check.py") + ").read_text(encoding=" + JSON.stringify("utf-8") + ")";
  const content = [
    "import pathlib",
    "import unittest",
    "class TestQualityCheck(unittest.TestCase):",
    "    def test_source(self):",
    readLine,
    "        self.assertIn(\"def main\", source_text)"
  ].join("\n");
  const result = validateGeneratedTestContent({
    content,
    source: "def main():\n    return 0\n",
    sourcePath: "scripts/quality-check.py",
    targetPath: "scripts/test_quality_check.py"
  });
  assert.equal(result.ok, true);
  assert.equal(result.testFramework, "python_unittest");
});
test("Python test authoring retries one invalid contract and accepts a corrected source-grounded unittest", async () => {
  const targetPath = "scripts/test_import_recorded_instruments.py";
  const sourcePath = "scripts/import-recorded-instruments.py";
  const source = [
    "def midi(note):",
    "    if not note:",
    "        raise ValueError(\\"Unrecognized pitch: \\" + note)",
    "    return (int(note) + 1) * 12"
  ].join("\\n");
  const invalidDiff = [
    "--- a/" + targetPath,
    "+++ b/" + targetPath,
    "@@ -0,0 +1,4 @@",
    "+import unittest",
    "+class TestImportRecordedInstruments(unittest.TestCase):",
    "+    def test_placeholder(self):",
    "+        self.assertTrue(True)",
    ""
  ].join("\\n");
  const validDiff = [
    "--- a/" + targetPath,
    "+++ b/" + targetPath,
    "@@ -0,0 +1,8 @@",
    "+import pathlib",
    "+import unittest",
    "+",
    "+class TestImportRecordedInstruments(unittest.TestCase):",
    "+    def test_midi_source_contract(self):",
    "+        source_text = pathlib.Path(__file__).with_name(\\"import-recorded-instruments.py\\").read_text(encoding='utf-8')",
    "+        self.assertIn('raise ValueError(\\"Unrecognized pitch: \\" + note)', source_text)",
    "+        self.assertIn(\\"return (int(note) + 1) * 12\\", source_text)",
    ""
  ].join("\\n");
  let aiCalls = 0;
  const result = await generatePatchArtifact({
    env: null,
    baseSha,
    targetPath,
    objective: "Add source-grounded offline regression tests for recorded instrument pitch parsing",
    allowTestAuthoring: true,
    allowAiFallback: true,
    runAI: async () => ({
      ok: true,
      text: JSON.stringify({
        summary: "Add recorded instrument importer tests",
        diff: ++aiCalls === 1 ? invalidDiff : validDiff
      }),
      model: "test-model",
      provider: "test"
    }),
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.endsWith("/" + sourcePath)) return new Response(source, { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(aiCalls, 2);
  assert.equal(result.validation.testContentContract.correctiveRetryAttempted, true);
  assert.match(result.validation.content, /read_text\\(encoding='utf-8'\\)/);
  assert.equal(result.artifact.targetPaths[0], targetPath);
});

test("Python test authoring rejects invalid model output instead of publishing declaration-only tests", async () => {
  const targetPath = "scripts/test_example.py";
  const sourcePath = "scripts/example.py";
  const source = "def main():\n    return 0\n\nclass Runner:\n    pass\n";
  const invalidDiff = [
    "--- a/" + targetPath,
    "+++ b/" + targetPath,
    "@@ -0,0 +1,4 @@",
    "+import unittest",
    "+class TestExample(unittest.TestCase):",
    "+    def test_source(self):",
    "+        self.assertTrue(True)",
    ""
  ].join("\n");
  let aiCalls = 0;
  const result = await generatePatchArtifact({
    env: null,
    baseSha,
    targetPath,
    objective: "Add focused behavioral regression tests for the Python implementation",
    allowTestAuthoring: true,
    allowAiFallback: true,
    runAI: async () => {
      aiCalls++;
      return {
        ok: true,
        text: JSON.stringify({ summary: "Add Python tests", diff: invalidDiff }),
        model: "test-model",
        provider: "test"
      };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.endsWith("/" + sourcePath)) return new Response(source, { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "generated_test_contract_invalid");
  assert.equal(result.diagnostic.reason, "python_behavioral_test_required");
  assert.equal(result.diagnostic.modelContractFailureReason, "python_static_source_read_contract_required");
  assert.equal(aiCalls, 1);
  assert.equal(result.artifact, undefined);
});

test("generated Python tests reject missing unittest, source imports, and unsafe runtimes", () => {
  const base = [
    "import pathlib",
    "import unittest",
    "class TestQualityCheck(unittest.TestCase):",
    "    def test_source(self):",
    `        source_text = pathlib.Path(__file__).with_name("quality-check.py").read_text(encoding='utf-8')`,
    '        self.assertIn("def main", source_text)'
  ];
  const check = content => validateGeneratedTestContent({
    content,
    source: "def main():\n    return 0\n",
    sourcePath: "scripts/quality-check.py",
    targetPath: "scripts/test_quality_check.py"
  });
  assert.equal(check(base.filter(line => line !== "import unittest").join("\n")).diagnostic.reason,
    "python_unittest_import_missing_or_invalid");
  assert.equal(check([...base, "import quality_check"].join("\n")).diagnostic.reason,
    "python_test_uses_forbidden_runtime_or_source_import");
  assert.equal(check(base.filter(line => !line.includes("pathlib.Path")).join("\n")).diagnostic.reason,
    "python_static_source_read_contract_required");
});

test("generated test contract accepts exact relative imports and static-only source reads", () => {
  const imported = validateGeneratedTestContent({
    content: 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "./example.mjs";\n',
    source: "export function add(a, b) { return a + b; }",
    sourcePath: "scripts/example.mjs",
    targetPath: "scripts/example.test.mjs"
  });
  assert.equal(imported.ok, true);
  assert.equal(imported.importSpecifier, "./example.mjs");
  const staticRead = validateGeneratedTestContent({
    content: 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { readFileSync } from "node:fs";\nconst source = readFileSync(new URL("./example.mjs", import.meta.url), "utf8");\n',
    source: "const secret = process.env.SECRET;",
    sourcePath: "scripts/example.mjs",
    targetPath: "scripts/example.test.mjs"
  });
  assert.equal(staticRead.ok, true);
  assert.equal(staticRead.sourceAccessMode, "static_source_read");
});

test("non-export source call detection ignores function-like text in strings and comments", () => {
  const result = validateGeneratedTestContent({
    content: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { readFileSync } from "node:fs";',
      'const sourceText = readFileSync(new URL("./agent.mjs", import.meta.url), "utf8");',
      'test("documents private helper syntax", () => {',
      '  assert.match(sourceText, /safeRegularFile\\(/);',
      '  assert.equal("safeRegularFile(root, path)", "safeRegularFile(root, path)");',
      '  // safeRegularFile(root, path) is intentionally only documentation.',
      '});'
    ].join("\n"),
    source: "function safeRegularFile(root, path) { return path; }",
    sourcePath: "scripts/agent.mjs",
    targetPath: "scripts/agent.test.mjs"
  });
  assert.equal(result.ok, true);
  assert.equal(result.sourceAccessMode, "static_source_read");
});

test("non-export source call detection still rejects executable private calls", () => {
  const result = validateGeneratedTestContent({
    content: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { readFileSync } from "node:fs";',
      'const sourceText = readFileSync(new URL("./agent.mjs", import.meta.url), "utf8");',
      'test("does not execute private helpers", () => safeRegularFile(sourceText, "agent.mjs"));'
    ].join("\n"),
    source: "function safeRegularFile(root, path) { return path; }",
    sourcePath: "scripts/agent.mjs",
    targetPath: "scripts/agent.test.mjs"
  });
  assert.equal(result.ok, false);
  assert.equal(result.diagnostic.reason, "non_export_source_private_function_called");
  assert.deepEqual(result.diagnostic.symbols, ["safeRegularFile"]);
});

test("non-export source call detection inspects template interpolation code", () => {
  const result = validateGeneratedTestContent({
    content: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { readFileSync } from "node:fs";',
      'const sourceText = readFileSync(new URL("./agent.mjs", import.meta.url), "utf8");',
      'test("does not execute private helpers", () => assert.equal(`${safeRegularFile(sourceText, "agent.mjs")}`, "agent.mjs"));'
    ].join("\n"),
    source: "function safeRegularFile(root, path) { return path; }",
    sourcePath: "scripts/agent.mjs",
    targetPath: "scripts/agent.test.mjs"
  });
  assert.equal(result.ok, false);
  assert.equal(result.diagnostic.reason, "non_export_source_private_function_called");
});

test("rejects direct calls to private functions in non-exporting source tests", () => {
  const result = validateGeneratedTestContent({
    content: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { readFileSync } from "node:fs";',
      'const sourceText = readFileSync(new URL("./agent.mjs", import.meta.url), "utf8");',
      'test("checks request stage", () => assert.equal(requestFailureStage("/agent/v1/tasks/next"), "task_claim"));'
    ].join("\n"),
    source: [
      'function requestFailureStage(path) { return path === "/agent/v1/tasks/next" ? "task_claim" : "unknown"; }',
      'async function runQualityChecks() { return { status: "completed" }; }'
    ].join("\n"),
    sourcePath: "scripts/agent.mjs",
    targetPath: "scripts/agent.test.mjs"
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "generated_test_contract_invalid");
  assert.equal(result.diagnostic.reason, "non_export_source_private_function_called");
  assert.deepEqual(result.diagnostic.symbols, ["requestFailureStage"]);
});

test("test-authoring prompt requires source-proven assertions and deterministic time-dependent fixtures", () => {
  const prompt = buildPatchGenerationPrompt({
    baseSha,
    objective: "Add focused regression tests for the exported functions.",
    source: [
      "export function isOpen(attemptedAt, now = Date.now()) {",
      "  const retryAt = attemptedAt + 900000;",
      "  return now < retryAt;",
      "}",
      "export function normalize(value) { return value ?? 'fallback'; }"
    ].join("\n"),
    targetPath: "scripts/example.test.mjs",
    testAuthoring: true
  });
  assert.equal(prompt.ok, true);
  assert.match(prompt.system, /SOURCE-GROUNDED ASSERTION POLICY/);
  assert.match(prompt.system, /complete relevant function body and every helper\/constant/);
  assert.match(prompt.system, /never infer behavior from a function name/);
  assert.match(prompt.system, /Do not invent invalid-input behavior/);
  assert.match(prompt.system, /explicit deterministic inputs and injected clock\/now parameters/);
  assert.match(prompt.system, /cooldowns, reset windows, and state transitions/);
  assert.match(prompt.system, /line-by-line from supplied implementation evidence/);
});

test("test-authoring prompt requires explicit node:test imports and forbids implicit test globals", () => {
  const prompt = buildPatchGenerationPrompt({
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    source: "export function example(value) { return value; }\n",
    targetPath: "scripts/example.test.mjs",
    testAuthoring: true
  });
  assert.equal(prompt.ok, true);
  assert.match(prompt.system, /import test from "node:test"/);
  assert.ok(prompt.system.includes('import assert from "node:assert/strict"'));
  assert.match(prompt.system, /Never call global/);
});


test("test-authoring prompt enforces static-only reads when implementation source has no exports", () => {
  const prompt = buildPatchGenerationPrompt({
    baseSha,
    objective: "Add regression coverage for the internal source validation rules.",
    source: "function privateHelper(value) { return value; }\nconst ready = true;\n",
    targetPath: "scripts/example.test.mjs",
    testAuthoring: true
  });
  assert.equal(prompt.ok, true);
  assert.match(prompt.system, /STATIC-ONLY SOURCE ACCESS/);
  assert.match(prompt.system, /Never import, dynamically import, require, or execute/);
  assert.ok(prompt.system.includes('new URL("./example.mjs", import.meta.url)'));
  assert.match(prompt.system, /Do not call ANY function, method, helper, or symbol declared in the implementation source/);
  const exportedPrompt = buildPatchGenerationPrompt({ baseSha, objective: "Add tests for the exported helper contract.", source: "export function publicHelper(value) { return value; }", targetPath: "scripts/example.test.mjs", testAuthoring: true });
  assert.equal(exportedPrompt.ok, true);
  assert.doesNotMatch(exportedPrompt.system, /STATIC-ONLY SOURCE ACCESS/);
});

test("adds a deterministic static source-read anchor without importing the source module", () => {
  const content = [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'test("static source contract", () => { assert.ok(true); });'
  ].join("\n");
  const diff = [
    "--- a/scripts/example.test.mjs",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,3 @@",
    '+import test from "node:test";',
    '+import assert from "node:assert/strict";',
    '+test("static source contract", () => { assert.ok(true); });',
    ""
  ].join("\n");
  const result = ensureStaticSourceReadContract({
    content, diff, sourcePath: "scripts/example.mjs", targetPath: "scripts/example.test.mjs"
  });
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.match(result.diff, /^\+import \{ readFileSync \} from "node:fs";$/m);
  assert.match(result.diff, /^\+void readFileSync\(new URL\("\.\/example\.mjs", import\.meta\.url\), "utf8"\);$/m);
});

test("static source contract recognizes multiline default-plus-named node:fs imports", () => {
  const content = [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import fs, {',
    '  readFileSync,',
    '  statSync',
    '} from "node:fs";',
    'const sourceText = readFileSync(new URL("./example.mjs", import.meta.url), "utf8");'
  ].join("\n");
  const diff = [
    "--- a/scripts/example.test.mjs",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,7 @@",
    '+import test from "node:test";',
    '+import assert from "node:assert/strict";',
    '+import fs, {',
    '+  readFileSync,',
    '+  statSync',
    '+} from "node:fs";',
    '+const sourceText = readFileSync(new URL("./example.mjs", import.meta.url), "utf8");',
    ""
  ].join("\n");
  const result = ensureStaticSourceReadContract({
    content, diff, sourcePath: "scripts/example.mjs", targetPath: "scripts/example.test.mjs"
  });
  assert.equal(result.ok, true);
  assert.equal(result.changed, false);
  assert.equal((result.diff.match(/readFileSync/g) || []).length, 2);
});

test("static source contract recognizes multiline readFileSync imports without adding a duplicate binding", () => {
  const content = [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import {',
    '  readFileSync,',
    '  statSync',
    '} from "node:fs";',
    'const sourceText = readFileSync(new URL("./example.mjs", import.meta.url), "utf8");'
  ].join("\n");
  const diff = [
    "--- a/scripts/example.test.mjs",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,7 @@",
    '+import test from "node:test";',
    '+import assert from "node:assert/strict";',
    '+import {',
    '+  readFileSync,',
    '+  statSync',
    '+} from "node:fs";',
    '+const sourceText = readFileSync(new URL("./example.mjs", import.meta.url), "utf8");',
    ""
  ].join("\n");
  const result = ensureStaticSourceReadContract({
    content, diff, sourcePath: "scripts/example.mjs", targetPath: "scripts/example.test.mjs"
  });
  assert.equal(result.ok, true);
  assert.equal(result.changed, false);
  assert.equal((result.diff.match(/readFileSync/g) || []).length, 2);
});

test("rejects non-export source imports instead of adding a static read beside them", () => {
  const content = [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import source from "./example.mjs";',
    'test("static source contract", () => { assert.ok(source); });'
  ].join("\n");
  const diff = [
    "--- a/scripts/example.test.mjs",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,4 @@",
    '+import test from "node:test";',
    '+import assert from "node:assert/strict";',
    '+import source from "./example.mjs";',
    '+test("static source contract", () => { assert.ok(source); });',
    ""
  ].join("\n");
  const result = ensureStaticSourceReadContract({
    content, diff, sourcePath: "scripts/example.mjs", targetPath: "scripts/example.test.mjs"
  });
  assert.equal(result.ok, false);
  assert.equal(result.diagnostic.reason, "non_export_source_must_not_be_imported");
});

test("non-exporting test-authoring prompt gives the exact static source-read contract", () => {
  const prompt = buildNewTestFilePrompt({
    baseSha,
    objective: "Add static source-contract tests for a CLI module",
    source: "const cliMode = true;\n",
    sourcePath: "scripts/example.mjs",
    targetPath: "scripts/example.test.mjs"
  });
  assert.equal(prompt.ok, true);
  assert.ok(prompt.system.includes('import { readFileSync } from "node:fs";'));
  assert.ok(prompt.system.includes('readFileSync(new URL("./example.mjs", import.meta.url), "utf8")'));
  assert.match(prompt.system, /Do NOT import or execute it/);
  assert.match(prompt.system, /Never emit any hunk payload line whose first character is -/);
  assert.match(prompt.system, /encode it as an addition beginning with \+\-/);
});

test("patch prompt rejects oversized single-line source when no safe bounded excerpt can be built", () => {
  const prompt = buildPatchGenerationPrompt({
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    source: "x".repeat(24000),
    targetPath: "src/app.js"
  });
  assert.equal(prompt.ok, false);
  assert.equal(prompt.code, "source_context_unavailable");
  assert.equal(prompt.diagnostic.stage, "patch_generation_context");
  assert.equal(prompt.diagnostic.code, "source_context_unavailable");
});

test("large source files use objective-matched excerpts with original line numbers within the AI input budget", () => {
  const lines = Array.from({ length: 700 }, (_, index) =>
    index === 300
      ? "function renderDashboard(value) { return escapeHtml(value); }"
      : "function unrelatedModule" + index + "() { return " + index + "; }"
  );
  const source = lines.join("\n") + "\n";
  assert.ok(source.length > 24000);
  const prompt = buildPatchGenerationPrompt({
    baseSha,
    objective: "Fix renderDashboard to escape untrusted HTML output",
    source,
    targetPath: "src/app.js"
  });
  assert.equal(prompt.ok, true);
  assert.equal(prompt.sourceContextTruncated, true);
  assert.match(prompt.user, /original lines 296-306/);
  assert.match(prompt.user, /renderDashboard/);
  assert.ok(prompt.system.length + prompt.user.length <= MAX_PATCH_GENERATION_INPUT_CHARS);
  assert.ok(prompt.user.length < source.length);
});

test("multi-file patch generation fails closed when oversized files have no safe excerpt boundaries", async () => {
  let aiCalls = 0;
  const targetPaths = ["src/app.js", "scripts/example.test.mjs"];
  const sources = new Map([
    [targetPaths[0], "a".repeat(12500)],
    [targetPaths[1], "b".repeat(12500)]
  ]);
  const result = await generatePatchArtifact({
    env,
    baseSha,
    targetPaths,
    objective: "Update two coordinated application modules and keep their behavior consistent",
    allowAiFallback: true,
    runAI: async () => { aiCalls++; throw new Error("AI must not run for oversized input"); },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${baseSha}</id></entry></feed>`,
        { status: 200 }
      );
      for (const [filePath, source] of sources) {
        if (value.endsWith("/" + filePath)) return new Response(source, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "source_context_unavailable");
  assert.equal(result.diagnostic.stage, "patch_generation_context");
  assert.equal(aiCalls, 0);
});

test("generated patch normalization converts CRLF and adds the required final newline", () => {
  assert.equal(normalizeGeneratedDiff("--- a/file\r\n+++ b/file\r\n@@ -1,0 +2,1 @@\r\n+test"), "--- a/file\n+++ b/file\n@@ -1,0 +2,1 @@\n+test\n");
  assert.equal(normalizeGeneratedDiff("--- a/file\n+++ b/file\n"), "--- a/file\n+++ b/file\n");
});

test("generated patch normalization converts bare carriage returns to LF", () => {
  assert.equal(normalizeGeneratedDiff("--- a/file\r+++ b/file"), "--- a/file\n+++ b/file\n");
});

test("hunk canonicalizer preserves malformed model coordinates instead of relocating edits", () => {
  const input = [
    "--- a/scripts/intelligence-capabilities.test.mjs",
    "+++ b/scripts/intelligence-capabilities.test.mjs",
    "@@ malformed header",
    "+test(\"safe append-only case\", () => {});",
    "+test(\"second safe case\", () => {});",
    ""
  ].join("\n");
  const output = canonicalizeAppendOnlyHunkHeader(input, 42);
  assert.equal(output, input);
  assert.equal(output.split("\n").slice(3).join("\n"), input.split("\n").slice(3).join("\n"));
});

test("refuses to relocate context-bearing additions and rejects deletions or a different path", () => {
  const context = "--- a/scripts/intelligence-capabilities.test.mjs\n+++ b/scripts/intelligence-capabilities.test.mjs\n@@ broken\n context\n+addition\n";
  const deletion = "--- a/scripts/intelligence-capabilities.test.mjs\n+++ b/scripts/intelligence-capabilities.test.mjs\n@@ broken\n-deletion\n+addition\n";
  const wrongPath = "--- a/other.js\n+++ b/other.js\n@@ broken\n+addition\n";
  assert.equal(canonicalizeAppendOnlyHunkHeader(context, 42), context);
  assert.equal(canonicalizeAppendOnlyHunkHeader(deletion, 42), deletion);
  assert.equal(canonicalizeAppendOnlyHunkHeader(wrongPath, 42), wrongPath);
  const contextWithBlankSeparators = [
    "--- a/scripts/intelligence-capabilities.test.mjs",
    "+++ b/scripts/intelligence-capabilities.test.mjs",
    "@@ malformed",
    " unchanged context",
    "",
    "+addition",
    "",
    " more context"
  ].join("\n");
  assert.equal(canonicalizeAppendOnlyHunkHeader(contextWithBlankSeparators, 42), contextWithBlankSeparators);
  const contextOnly = [
    "--- a/scripts/intelligence-capabilities.test.mjs",
    "+++ b/scripts/intelligence-capabilities.test.mjs",
    "@@ broken",
    " unchanged context",
    ""
  ].join("\n");
  assert.equal(canonicalizeAppendOnlyHunkHeader(contextOnly, 42), contextOnly);
  const noOpShape = inspectGeneratedDiffShape(contextOnly);
  assert.equal(noOpShape.reason, "contains_non_addition");
  assert.equal(noOpShape.additions, 0);
  assert.equal(noOpShape.contexts, 1);
});
test("single-file generation ignores extra model metadata while strictly validating required patch fields", async () => {
  let aiCalls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    targetPath: "src/app.js",
    objective: "Add one safe regression note to the app module",
    allowAiFallback: true,
    runAI: async () => {
      aiCalls++;
      return {
        ok: true,
        model: "test-model",
        provider: "test",
        text: JSON.stringify({
          summary: "Add one safe regression note to the app module",
          diff: "--- a/src/app.js\n+++ b/src/app.js\n@@ -1,0 +2,1 @@\n+// safe regression note\n",
          rationale: "Additional descriptive metadata is intentionally ignored"
        })
      };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.endsWith("/src/app.js")) return new Response("const existing = true;\n", { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(aiCalls, 1);
  assert.equal(result.ok, true);
  assert.equal(result.validation?.ok, true);
  assert.equal(result.artifact.diff, "--- a/src/app.js\n+++ b/src/app.js\n@@ -1,0 +2,1 @@\n+// safe regression note\n");
});

test("single-file generation accepts a bounded context-bearing hunk when it matches immutable source", async () => {
  let aiCalls = 0;
  const result = await generatePatchArtifact({
    env, baseSha, targetPath: "src/app.js",
    objective: "Add one safe regression note to the app module",
    allowAiFallback: true,
    runAI: async () => {
      aiCalls++;
      const diff = [
        "--- a/src/app.js", "+++ b/src/app.js", "@@ -1,2 +1,3 @@",
        " const existing = true;", "+// safe regression note", " const following = true;", ""
      ].join("\n");
      return { ok: true, model: "test-model", provider: "test",
        text: JSON.stringify({ summary: "Add one safe regression note to the app module", diff }) };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${baseSha}</id></entry></feed>`, { status: 200 });
      if (value.endsWith("/src/app.js")) return new Response("const existing = true;\nconst following = true;\n", { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(aiCalls, 1);
  assert.equal(result.ok, true);
  assert.equal(result.validation.additions, 1);
  assert.equal(result.validation.deletions, 0);
  assert.equal(result.artifact.diff, "--- a/src/app.js\n+++ b/src/app.js\n@@ -1,2 +1,3 @@\n const existing = true;\n+// safe regression note\n const following = true;\n");
});

test("diff diagnostics expose only structural metadata and identify unsafe payload shapes", () => {
  const malformed = [
    "--- a/scripts/intelligence-capabilities.test.mjs",
    "+++ b/scripts/intelligence-capabilities.test.mjs",
    "@@ malformed",
    "+one",
    " context",
    "+two",
    ""
  ].join("\n");
  const diagnostic = inspectGeneratedDiffShape(malformed);
  assert.equal(diagnostic.reason, "contains_non_addition");
  assert.equal(diagnostic.exactPath, true);
  assert.equal(diagnostic.additions, 2);
  assert.equal(diagnostic.contexts, 1);
  assert.equal(diagnostic.deletions, 0);
  assert.equal(Object.hasOwn(diagnostic, "raw"), false);
  assert.equal(Object.hasOwn(diagnostic, "diff"), false);
});


test("single-file generation retries one malformed JSON response with a bounded format correction", async () => {
  let aiCalls = 0;
  let retrySystem = "";
  const result = await generatePatchArtifact({
    env,
    baseSha,
    targetPath: "src/app.js",
    objective: "Add a focused regression assertion for the app readiness flag",
    allowAiFallback: true,
    runAI: async ({ messages }) => {
      aiCalls++;
      if (aiCalls === 2) retrySystem = messages[0].content;
      return {
        ok: true,
        model: "test-model",
        provider: "test",
        text: aiCalls === 1
          ? "Here is the requested patch: summary and diff follow."
          : JSON.stringify({
              summary: "Add a focused readiness assertion",
              diff: "--- a/src/app.js\n+++ b/src/app.js\n@@ -1,0 +2,1 @@\n+// readiness regression assertion\n"
            })
      };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.endsWith("/src/app.js")) return new Response("const ready = true;\n", { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(aiCalls, 2);
  assert.match(retrySystem, /previous response was not valid JSON/);
  assert.match(result.artifact.diff, /\+\/\/ readiness regression assertion/);
});

test("single-file generation fails closed after one malformed JSON corrective retry", async () => {
  let aiCalls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    targetPath: "src/app.js",
    objective: "Add a focused regression assertion for the app readiness flag",
    allowAiFallback: true,
    runAI: async () => {
      aiCalls++;
      return { ok: true, text: "not valid JSON" };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.endsWith("/src/app.js")) return new Response("const ready = true;\n", { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "model_output_not_json");
  assert.equal(result.diagnostic.stage, "model_response_format_retry");
  assert.equal(result.diagnostic.correctiveRetryAttempted, true);
  assert.equal(aiCalls, 2);
});

test("single-file generation retries one context-only response with bounded corrective instructions", async () => {
  let aiCalls = 0;
  let retrySystem = "";
  const result = await generatePatchArtifact({
    env,
    baseSha,
    targetPath: "src/app.js",
    objective: "Add a focused regression assertion for the app readiness flag",
    allowAiFallback: true,
    runAI: async ({ messages, maxTokens }) => {
      aiCalls++;
      assert.equal(maxTokens, 2200);
      if (aiCalls === 2) retrySystem = messages[0].content;
      return {
        ok: true,
        model: "test-model",
        provider: "test",
        text: JSON.stringify({
          summary: "Add a focused readiness assertion",
          diff: aiCalls === 1
            ? "--- a/src/app.js\n+++ b/src/app.js\n@@ -1 +1 @@\n const ready = true;\n"
            : "--- a/src/app.js\n+++ b/src/app.js\n@@ -1,0 +2,1 @@\n+// readiness regression assertion\n"
        })
      };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.endsWith("/src/app.js")) return new Response("const ready = true;\n", { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(aiCalls, 2);
  assert.match(retrySystem, /exact immutable-source validation/);
  assert.match(retrySystem, /one valid hunk/);
  assert.match(retrySystem, /contains_non_addition/);
  assert.match(retrySystem, /\"contexts\":1/);
  assert.match(result.artifact.diff, /\+\/\/ readiness regression assertion/);
});

test("deterministic repair creates a proposal without AI or budget reservation", async () => {
  let aiCalls = 0;
  let budgetCalls = 0;
  const result = await generatePatchArtifact({
    env: null,
    baseSha,
    targetPath: "src/app.js",
    deterministicRuleId: "remove-standalone-debugger-v1",
    objective: "Remove the confirmed standalone debugger statement",
    allowAiFallback: true,
    runAI: async () => { aiCalls++; throw new Error("AI must not run"); },
    reserveBudget: async () => { budgetCalls++; throw new Error("budget must not be reserved"); },
    now: () => "2026-12-03T12:00:00.000Z",
    proposalId: () => "123e4567-e89b-42d3-a456-426614174000",
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${baseSha}</id></entry></feed>`,
        { status: 200 }
      );
      if (value.includes("/src/app.js")) return new Response("function run() {\n  debugger;\n  return true;\n}\n", { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "deterministic_no_ai");
  assert.equal(result.provider, "none");
  assert.equal(aiCalls, 0);
  assert.equal(budgetCalls, 0);
  assert.match(result.artifact.diff, /-  debugger;/);
});

test("single-file generation automatically routes a unique safe deterministic repair without AI or quota", async () => {
  let aiCalls = 0;
  let budgetCalls = 0;
  const result = await generatePatchArtifact({
    env: null,
    baseSha,
    targetPath: "src/app.js",
    objective: "Remove the confirmed standalone debugger statement",
    allowAiFallback: true,
    runAI: async () => { aiCalls++; throw new Error("AI must not run"); },
    reserveBudget: async () => { budgetCalls++; throw new Error("budget must not be reserved"); },
    now: () => "2026-12-06T10:00:00.000Z",
    proposalId: () => "123e4567-e89b-42d3-a456-426614174099",
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${baseSha}</id></entry></feed>`,
        { status: 200 }
      );
      if (value.includes("/src/app.js")) return new Response("function run() {\n  debugger;\n  return true;\n}\n", { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "deterministic_no_ai");
  assert.equal(result.provider, "none");
  assert.equal(result.validation?.ok, true);
  assert.equal(aiCalls, 0);
  assert.equal(budgetCalls, 0);
  assert.match(result.artifact.diff, /-  debugger;/);
});

test("deterministic repair service rejects a direct rule request that contradicts its objective", async () => {
  let aiCalls = 0;
  let budgetCalls = 0;
  const result = await generatePatchArtifact({
    env: null,
    baseSha,
    targetPath: "src/app.js",
    deterministicRuleId: "remove-standalone-debugger-v1",
    objective: "Don't remove the debugger statement",
    allowAiFallback: true,
    runAI: async () => { aiCalls++; throw new Error("AI must not run"); },
    reserveBudget: async () => { budgetCalls++; throw new Error("budget must not be reserved"); },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${baseSha}</id></entry></feed>`,
        { status: 200 }
      );
      if (value.includes("/src/app.js")) return new Response("function run() {\n  debugger;\n  return true;\n}\n", { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.deepEqual(result, { ok: false, code: "deterministic_objective_mismatch" });
  assert.equal(aiCalls, 0);
  assert.equal(budgetCalls, 0);
});

test("deterministic repair rejects unknown rules without invoking AI or budget", async () => {
  let aiCalls = 0;
  let budgetCalls = 0;
  const result = await generatePatchArtifact({
    env: null,
    baseSha,
    targetPath: "src/app.js",
    deterministicRuleId: "unknown-rule",
    allowAiFallback: true,
    runAI: async () => { aiCalls++; },
    reserveBudget: async () => { budgetCalls++; },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${baseSha}</id></entry></feed>`,
        { status: 200 }
      );
      if (value.includes("/src/app.js")) return new Response("debugger;\n", { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.deepEqual(result, { ok: false, code: "unknown_deterministic_rule" });
  assert.equal(aiCalls, 0);
  assert.equal(budgetCalls, 0);
});


test("all added deterministic rules create review-only artifacts without AI or budget use", async () => {
  const cases = [
    {
      ruleId: "trim-single-line-trailing-whitespace-v1",
      objective: "فاصله‌های اضافی انتهای خط را حذف کن",
      source: "const ready = true;   \nreturn ready;\n",
      expected: /-const ready = true;   \n\+const ready = true;/
    },
    {
      ruleId: "remove-standalone-console-debug-v1",
      objective: "Remove the standalone console.debug statement",
      source: 'console.debug("temporary trace");\n',
      expected: /-console\.debug/
    },
    {
      ruleId: "remove-standalone-console-log-v1",
      objective: "Remove the standalone console.log statement",
      source: 'console.log("temporary trace");\n',
      expected: /-console\.log/
    }
  ];
  let aiCalls = 0;
  let budgetCalls = 0;
  for (const [index, item] of cases.entries()) {
    const result = await generatePatchArtifact({
      env: null,
      baseSha,
      targetPath: "src/app.js",
      deterministicRuleId: item.ruleId,
      objective: item.objective,
      allowAiFallback: true,
    runAI: async () => { aiCalls++; throw new Error("AI must not run"); },
      reserveBudget: async () => { budgetCalls++; throw new Error("budget must not be reserved"); },
      now: () => "2026-12-03T12:00:00.000Z",
      proposalId: () => "123e4567-e89b-42d3-a456-42661417400" + index,
      fetchImpl: async url => {
        const value = String(url);
        if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
        if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
        if (value.includes("commits/main.atom")) return new Response(
          "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
          { status: 200 }
        );
        if (value.includes("/src/app.js")) return new Response(item.source, { status: 200 });
        return new Response("not found", { status: 404 });
      }
    });
    assert.equal(result.ok, true, item.ruleId);
    assert.equal(result.mode, "deterministic_no_ai", item.ruleId);
    assert.equal(result.provider, "none", item.ruleId);
    assert.equal(result.validation?.ok, true, item.ruleId);
    assert.match(result.artifact.diff, item.expected, item.ruleId);
  }
  assert.equal(aiCalls, 0);
  assert.equal(budgetCalls, 0);
});

test("multi-file generation binds every requested source and returns a verified version-two artifact", async () => {
  const targetPaths = ["src/app.js", "scripts/example.test.mjs"];
  const sources = new Map([
    ["src/app.js", "const before = 1;\n"],
    ["scripts/example.test.mjs", "const before = 2;\n"]
  ]);
  let promptText = "";
  let initialSystemPrompt = "";
  const result = await generatePatchArtifact({
    env,
    baseSha,
    targetPaths,
    objective: "Update two coordinated application modules and keep their behavior consistent",
    now: () => "2026-12-04T02:00:00.000Z",
    proposalId: () => "123e4567-e89b-42d3-a456-426614174000",
    allowAiFallback: true,
    runAI: async ({ messages, maxTokens }) => {
      promptText = messages[1].content;
      assert.equal(maxTokens, 4500);
      return {
        ok: true,
        model: "test-model",
        provider: "test",
        text: JSON.stringify({
          summary: "Update two coordinated modules with matching values",
          files: [
            { targetPath: targetPaths[0], diff: "--- a/src/app.js\n+++ b/src/app.js\n@@ -1,0 +2,1 @@\n+const after = 1;\n" },
            { targetPath: targetPaths[1], diff: "--- a/scripts/example.test.mjs\n+++ b/scripts/example.test.mjs\n@@ -1,0 +2,1 @@\n+const after = 2;\n" }
          ]
        })
      };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${baseSha}</id></entry></feed>`,
        { status: 200 }
      );
      for (const [filePath, source] of sources) {
        if (value.endsWith("/" + filePath)) return new Response(source, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "multi_file_generate_validate_only");
  assert.equal(result.artifact.schemaVersion, 2);
  assert.deepEqual(result.artifact.targetPaths, targetPaths);
  assert.equal(result.artifact.files.length, 2);
  assert.match(promptText, /Repair classification: evidence-backed bounded code repair/);
  assert.match(promptText, /Immutable base commit:/);
  assert.match(promptText, /Target path: src\/app\.js, scripts\/example\.test\.mjs/);
  assert.match(promptText, /Existing source context/);
  const budget = planIntelligenceAIBudget({ operation: "patch_proposal", messages: [{ role: "user", content: promptText }] });
  assert.equal(budget.inferenceAllowed, true);
  assert.equal(budget.complexityReason, "evidence_backed_bounded_code_repair");
});

test("multi-file generation rejects duplicate or unsafe target paths before inference", async () => {
  let aiCalls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    targetPaths: ["src/app.js", "src/app.js"],
    objective: "Update coordinated modules safely",
    allowAiFallback: true,
    runAI: async () => { aiCalls++; throw new Error("must not run"); },
    fetchImpl: async url => {
      if (String(url).includes("/commits/main")) return Response.json({ sha: baseSha });
      if (String(url).includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${baseSha}</id></entry></feed>`,
        { status: 200 }
      );
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "path_not_allowed");
  assert.equal(aiCalls, 0);
});


test("transient source network failures are classified separately from permanent source failures", async () => {
  const common = {
    env,
    baseSha,
    objective: "Add a focused regression test for a verified edge case",
    reserveBudget: async () => ({ allowed: true }),
    allowAiFallback: true,
    runAI: async () => { throw new Error("AI must not run when source retrieval fails"); }
  };
  const lookup = async url => {
    const value = String(url);
    if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
    if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
    if (value.includes("commits/main.atom")) return new Response(
      `<feed><entry><id>tag:github.com,2008:Grit::Commit/${baseSha}</id></entry></feed>`,
      { status: 200 }
    );
    throw new Error("temporary network failure");
  };
  const networkFailure = await generatePatchArtifact({ ...common, fetchImpl: lookup });
  assert.equal(networkFailure.code, "source_fetch_network_failed");

  const upstreamFailure = await generatePatchArtifact({
    ...common,
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${baseSha}</id></entry></feed>`,
        { status: 200 }
      );
      return new Response("temporary upstream failure", { status: 503 });
    }
  });
  assert.equal(upstreamFailure.code, "source_fetch_upstream_failed");

  const permanentFailure = await generatePatchArtifact({
    ...common,
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        `<feed><entry><id>tag:github.com,2008:Grit::Commit/${baseSha}</id></entry></feed>`,
        { status: 200 }
      );
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(permanentFailure.code, "source_fetch_failed");
});

test("unsupported source encoding is rejected before AI patch inference", async () => {
  let aiCalls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    targetPath: "src/app.js",
    objective: "Refactor the app readiness controller to handle multiple asynchronous states",
    allowAiFallback: true,
    runAI: async () => { aiCalls++; throw new Error("AI must not run for a rejected repair route"); },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.endsWith("/src/app.js")) return new Response("export const ready = true;\r\n", { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "repair_route_rejected");
  assert.equal(aiCalls, 0);
});

test("non-deterministic single-file patch generation never spends AI quota by default", async () => {
  let aiCalls = 0;
  let budgetCalls = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    targetPath: "src/app.js",
    objective: "Refactor the app readiness controller to handle multiple asynchronous states",
    runAI: async () => { aiCalls++; throw new Error("AI must remain disabled"); },
    reserveBudget: async () => { budgetCalls++; return { allowed: true }; },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.endsWith("/src/app.js")) return new Response("export const ready = false;\n", { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.deepEqual(result, { ok: false, code: "ai_patch_generation_disabled_by_owner_policy" });
  assert.equal(aiCalls, 0);
  assert.equal(budgetCalls, 0);
});

test("multi-file patch generation is blocked before source fetch or AI quota use by default", async () => {
  let aiCalls = 0;
  let budgetCalls = 0;
  let sourceFetches = 0;
  const result = await generatePatchArtifact({
    env,
    baseSha,
    targetPaths: ["src/app.js", "src/state.js"],
    objective: "Coordinate the app and state modules to support a consistent asynchronous lifecycle",
    runAI: async () => { aiCalls++; throw new Error("AI must remain disabled"); },
    reserveBudget: async () => { budgetCalls++; return { allowed: true }; },
    fetchImpl: async url => {
      sourceFetches++;
      if (String(url).includes("/commits/main")) return Response.json({ sha: baseSha });
      if (String(url).includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      return new Response("export const value = true;\n", { status: 200 });
    }
  });
  assert.deepEqual(result, { ok: false, code: "ai_patch_generation_disabled_by_owner_policy" });
  assert.equal(aiCalls, 0);
  assert.equal(budgetCalls, 0);
  assert.equal(sourceFetches, 0);
});



test("test-authoring prompt is explicitly limited to deterministic regression tests", () => {
  const input = {
    baseSha,
    objective: "Add regression coverage for the validated boundary condition.",
    targetPath: "scripts/example.test.mjs",
    source: 'import test from "node:test";\n'
  };
  const testPrompt = buildPatchGenerationPrompt({ ...input, testAuthoring: true });
  const repairPrompt = buildPatchGenerationPrompt(input);
  assert.equal(testPrompt.ok, true);
  assert.match(testPrompt.system, /TEST-AUTHORING ONLY/);
  assert.match(testPrompt.system, /must not call live services or require credentials/);
  assert.doesNotMatch(repairPrompt.system, /TEST-AUTHORING ONLY/);
});


test("test-authoring creates a new test file using its implementation source without fetching the absent target", async () => {
  const targetPath = "scripts/example.test.mjs";
  const sourcePath = "scripts/example.mjs";
  const source = "export function add(left, right) { return left + right; }\n";
  const diff = [
    "--- a/scripts/example.test.mjs",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,4 @@",
    "+import test from \"node:test\";",
    "+import assert from \"node:assert/strict\";",
    "+import { add } from \"./example.mjs\";",
    "+test(\"add sums two values\", () => assert.equal(add(2, 3), 5));",
    ""
  ].join("\n");
  const fetched = [];
  let promptText = "";
  let initialSystemPrompt = "";
  let observedMaxTokens = 0;
  let aiCalls = 0;
  const result = await generatePatchArtifact({
    env: null,
    baseSha,
    targetPath,
    objective: "Add focused regression tests for the exported add function and its numeric behavior.",
    allowTestAuthoring: true,
    allowAiFallback: true,
    runAI: async ({ messages, maxTokens }) => {
      aiCalls++;
      promptText = messages[1].content;
      if (aiCalls === 1) initialSystemPrompt = messages[0].content;
      observedMaxTokens = maxTokens;
      if (aiCalls === 1) {
        const truncated = diff.split("\n").slice(0, 3).join("\n") + "\n";
        return { ok: true, text: JSON.stringify({ summary: "Add deterministic tests for add", diff: truncated }), model: "test-model", provider: "test" };
      }
      assert.match(messages[0].content, /NEW-FILE HUNK CORRECTION/);
      assert.match(messages[1].content, /Recount the complete/);
      const malformedHeader = diff.replace("@@ -0,0 +1,4 @@", "@@ malformed new-file header @@");
      return { ok: true, text: JSON.stringify({ summary: "Add deterministic tests for add", diff: malformedHeader }), model: "test-model", provider: "test" };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>", { status: 200 }
      );
      fetched.push(value);
      if (value.endsWith("/" + sourcePath)) return new Response(source, { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true, result.code);
  assert.equal(result.artifact.targetPath, targetPath);
  assert.equal(result.validation.mode, "new_test_file_validate_only");
  assert.match(result.artifact.diff, /@@ -0,0 \+1,4 @@/);
  assert.equal(observedMaxTokens, 3600);
  assert.equal(aiCalls, 2);
  assert.deepEqual(fetched.map(value => value.split("/").slice(-2).join("/")), [sourcePath]);
  assert.ok(promptText.includes("Implementation source path in repository: scripts/example.mjs"));
  assert.ok(promptText.includes("Required relative source specifier from the new test file: ./example.mjs"));
  assert.ok(promptText.includes("Source access mode: import_explicit_exports_only"));
  assert.ok(initialSystemPrompt.includes("Required imports are exactly: import test from 'node:test';"));
  assert.ok(initialSystemPrompt.includes("Never call describe(), it(), test()"));
  assert.ok(initialSystemPrompt.includes("import assert from 'node:assert/strict';"));
  assert.match(initialSystemPrompt, /Never use a named import such as \{ assert \}/);
  assert.match(promptText, /new test file from line 1/);
});


test("test-authoring does not execute source modules that have no exports", async () => {
  const targetPath = "scripts/example.test.mjs";
  const sourcePath = "scripts/example.mjs";
  const source = `const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!accountId) throw new Error("missing account");
`;
  const diff = [
    "--- a/scripts/example.test.mjs",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,5 @@",
    "+import test from 'node:test';",
    "+import assert from 'node:assert/strict';",
    "+import { readFileSync } from 'node:fs';",
    "+const source = readFileSync(new URL('./example.mjs', import.meta.url), 'utf8');",
    "+test('source declares its required environment variable', () => assert.match(source, /CLOUDFLARE_ACCOUNT_ID/));",
    ""
  ].join("\n");
  let systemPrompt = "";
  const result = await generatePatchArtifact({
    env: null, baseSha, targetPath,
    objective: "Add safe static regression coverage for the module source.",
    allowTestAuthoring: true, allowAiFallback: true,
    runAI: async ({ messages }) => {
      systemPrompt = messages[0].content;
      return { ok: true, text: JSON.stringify({ summary: "Add static source contract test", diff }), model: "test-model", provider: "test" };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response("<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>", { status: 200 });
      if (value.endsWith("/" + sourcePath)) return new Response(source, { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true, result.code);
  assert.match(systemPrompt, /no export declarations/);
  assert.match(systemPrompt, /Do NOT import or execute it/);
  assert.match(systemPrompt, /readFileSync/);
  assert.match(systemPrompt, /D1/);
  assert.doesNotMatch(systemPrompt, /Import only the implementation module/);
});


test("test-authoring canonicalizes standard /dev/null headers and unprefixed blank additions", async () => {
  const targetPath = "scripts/example.test.mjs";
  const sourcePath = "scripts/example.mjs";
  const source = "export function add(left, right) { return left + right; }\n";
  const diff = [
    "--- /dev/null",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,4 @@",
    "+import test from \"node:test\";",
    "",
    "import assert from \"node:assert/strict\";",
    "+import { add } from \"./example.mjs\";",
    "+test(\"add sums two values\", () => assert.equal(add(2, 3), 5));",
    ""
  ].join("\n");
  const result = await generatePatchArtifact({
    env: null, baseSha, targetPath,
    objective: "Add focused regression tests for the exported add function.",
    allowTestAuthoring: true, allowAiFallback: true,
    runAI: async () => ({
      ok: true,
      text: JSON.stringify({ summary: "Add deterministic tests for add", diff }),
      model: "test-model", provider: "test"
    }),
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>", { status: 200 }
      );
      if (value.endsWith("/" + sourcePath)) return new Response(source, { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true, result.code);
  assert.equal(result.validation.mode, "new_test_file_validate_only");
  assert.match(result.artifact.diff, /^--- a\/scripts\/example\.test\.mjs\n\+\+\+ b\/scripts\/example\.test\.mjs\n@@ -0,0 \+1,5 @@/);
  assert.match(result.artifact.diff, /\n\+\n\+import assert/);
  assert.equal(result.validation.additions, 5);
});


test("test-authoring normalizes exact-path Git new-file metadata", async () => {
  const targetPath = "scripts/example.test.mjs";
  const sourcePath = "scripts/example.mjs";
  const source = "export function add(left, right) { return left + right; }\n";
  const diff = [
    "diff --git a/scripts/example.test.mjs b/scripts/example.test.mjs",
    "new file mode 100644",
    "index 0000000..abcdef1234567890",
    "--- /dev/null",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,4 @@",
    "+import { test } from \"node:test\";",
    "+import assert from \"node:assert/strict\";",
    "+import { add } from \"./example.mjs\";",
    "+test(\"add sums values\", () => assert.equal(add(2, 3), 5));",
    ""
  ].join("\n");
  const result = await generatePatchArtifact({
    env: null, baseSha, targetPath,
    objective: "Add focused tests for the exported add function.",
    allowTestAuthoring: true, allowAiFallback: true,
    runAI: async () => ({
      ok: true,
      text: JSON.stringify({ summary: "Add deterministic tests for add", diff }),
      model: "test-model", provider: "test"
    }),
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>", { status: 200 }
      );
      if (value.endsWith("/" + sourcePath)) return new Response(source, { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true, result.code);
  assert.equal(result.validation.mode, "new_test_file_validate_only");
  assert.match(result.artifact.diff, /^--- a\/scripts\/example\.test\.mjs\n\+\+\+ b\/scripts\/example\.test\.mjs\n@@ -0,0 \+1,4 @@/);
  assert.equal(result.validation.additions, 4);
});


test("test-authoring retries once more when the corrective new-file diff still contains a deletion", async () => {
  const targetPath = "scripts/example.test.mjs";
  const sourcePath = "scripts/example.mjs";
  const source = "export function add(left, right) { return left + right; }\n";
  const invalidDiff = [
    "--- a/scripts/example.test.mjs",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,5 @@",
    '+import test from "node:test";',
    '-const stale = true;',
    '+import assert from "node:assert/strict";',
    '+import { add } from "./example.mjs";',
    '+test("add sums values", () => assert.equal(add(2, 3), 5));',
    ""
  ].join("\n");
  const validDiff = [
    "--- a/scripts/example.test.mjs",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,4 @@",
    '+import test from "node:test";',
    '+import assert from "node:assert/strict";',
    '+import { add } from "./example.mjs";',
    '+test("add sums values", () => assert.equal(add(2, 3), 5));',
    ""
  ].join("\n");
  let calls = 0;
  let finalSystem = "";
  const result = await generatePatchArtifact({
    env: null, baseSha, targetPath,
    objective: "Add focused tests for the exported add function.",
    allowTestAuthoring: true, allowAiFallback: true,
    runAI: async ({ messages }) => {
      calls++;
      if (calls === 1) return {
        ok: true, text: JSON.stringify({ summary: "Add tests for add", diff: invalidDiff }),
        model: "test-model", provider: "test"
      };
      if (calls === 2) {
        assert.match(messages[0].content, /NEW-FILE HUNK CORRECTION/);
        return {
          ok: true, text: JSON.stringify({ summary: "Add tests for add", diff: invalidDiff }),
          model: "test-model", provider: "test"
        };
      }
      finalSystem = messages[0].content;
      assert.match(finalSystem, /FINAL ADDITIVE-ONLY CORRECTION/);
      assert.match(finalSystem, /ZERO payload lines beginning with '-'/);
      assert.match(messages[1].content, /Rebuild the entire new test file from scratch/);
      return {
        ok: true, text: JSON.stringify({ summary: "Add tests for add", diff: validDiff }),
        model: "test-model", provider: "test"
      };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>", { status: 200 }
      );
      if (value.endsWith("/" + sourcePath)) return new Response(source, { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true, result.code);
  assert.equal(result.validation.mode, "new_test_file_validate_only");
  assert.equal(result.validation.additions, 4);
  assert.equal(calls, 3);
});

test("test-authoring still rejects unified-diff context and deletion lines", async () => {
  const targetPath = "scripts/example.test.mjs";
  const sourcePath = "scripts/example.mjs";
  const source = "export function add(left, right) { return left + right; }\n";
  const diff = [
    "--- a/scripts/example.test.mjs",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,4 @@",
    "+import test from \"node:test\";",
    " const unchanged = true;",
    "-const removed = true;",
    "+test(\"add sums values\", () => {});",
    ""
  ].join("\n");
  let calls = 0;
  const result = await generatePatchArtifact({
    env: null, baseSha, targetPath,
    objective: "Add focused tests for the exported add function.",
    allowTestAuthoring: true, allowAiFallback: true,
    runAI: async () => {
      calls++;
      return { ok: true, text: JSON.stringify({ summary: "Add deterministic tests for add", diff }), model: "test-model", provider: "test" };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>", { status: 200 }
      );
      if (value.endsWith("/" + sourcePath)) return new Response(source, { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "new_test_file_must_be_additive_from_line_one");
  assert.equal(result.diagnostic.shape.deletions, 1);
  assert.equal(result.diagnostic.shape.contexts, 1);
  assert.equal(calls, 2, "one bounded corrective attempt is allowed");
});


test("create-file generation accepts only the exact indexed inline HTML CSS import", async () => {
  const targetPath = "pages/theme.css";
  const ownerPath = "pages/home.html";
  const ownerSource = '<style>.first { color: black; }</style>\n<style>@import "./theme.css";</style>\n';
  const ownerSha256 = createHash("sha256").update(ownerSource, "utf8").digest("hex");
  let aiCalls = 0;
  const result = await generateCreateFileArtifact({
    env: { MEHRAN_GITHUB_NATIVE_AI_REPAIR_ENABLED: "true" },
    baseSha, targetPath,
    objective: "Create the exact missing stylesheet imported by the second inline style block.",
    createFileEvidence: {
      ownerPath, ownerSha256, referenceSource: "./theme.css",
      referenceTag: "css", referenceAttribute: "import", referenceKind: "import",
      referenceIndex: 1, inlineStyleIndex: 2
    },
    runAI: async () => {
      aiCalls++;
      return {
        ok: true, text: JSON.stringify({
          summary: "Create the missing inline stylesheet",
          content: ".theme { color: blue; }"
        }), model: "test-model", provider: "test"
      };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.includes("pages/home.html")) return new Response(ownerSource, { status: 200 });
      if (value.includes("pages/theme.css")) return new Response("", { status: 404 });
      throw new Error("Unexpected URL " + value);
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.artifact.createFile.ownerPath, ownerPath);
  assert.equal(result.artifact.createFile.inlineStyleIndex, 2);
  assert.equal(aiCalls, 1);
});

test("create-file generation requires the exact parsed script src occurrence", async () => {
  const targetPath = "assets/js/missing-entry.js";
  const ownerPath = "index.html";
  const ownerSource = '<!doctype html>\n<script src="./assets/js/missing-entry.js"></script>\n';
  const ownerSha256 = createHash("sha256").update(ownerSource, "utf8").digest("hex");
  let aiCalls = 0;
  const result = await generateCreateFileArtifact({
    env: { MEHRAN_GITHUB_NATIVE_AI_REPAIR_ENABLED: "true" },
    baseSha,
    targetPath,
    objective: "Restore the exact missing JavaScript entry referenced by the page.",
    createFileEvidence: {
      ownerPath, ownerSha256, referenceSource: "./assets/js/missing-entry.js",
      referenceTag: "script", referenceAttribute: "src", referenceIndex: 1
    },
    runAI: async () => {
      aiCalls++;
      return {
        ok: true,
        text: JSON.stringify({
          summary: "Restore the missing JavaScript entry module",
          content: "export const boot = true;\n"
        }),
        model: "test-model", provider: "test"
      };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.endsWith("/" + ownerPath)) return new Response(ownerSource, { status: 200 });
      if (value.endsWith("/" + targetPath)) return new Response("not found", { status: 404 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true, result.code);
  assert.equal(result.artifact.operation, "create_file");
  assert.equal(result.artifact.createFile.referenceIndex, 1);
  assert.equal(aiCalls, 1);

  let rejectedAiCalls = 0;
  const commentedOwner = '<!-- <script src="./assets/js/missing-entry.js"></script> -->';
  const rejected = await generateCreateFileArtifact({
    env: { MEHRAN_GITHUB_NATIVE_AI_REPAIR_ENABLED: "true" },
    baseSha, targetPath,
    objective: "Restore the exact missing JavaScript entry referenced by the page.",
    createFileEvidence: {
      ownerPath,
      ownerSha256: createHash("sha256").update(commentedOwner, "utf8").digest("hex"),
      referenceSource: "./assets/js/missing-entry.js",
      referenceTag: "script", referenceAttribute: "src", referenceIndex: 1
    },
    runAI: async () => {
      rejectedAiCalls++;
      return { ok: true, text: "{}" };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.endsWith("/" + ownerPath)) return new Response(commentedOwner, { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, "create_file_reference_evidence_mismatch");
  assert.equal(rejectedAiCalls, 0);
});


test("test-authoring uses deterministic static assertions when the corrective response still calls a private source function", async () => {
  const targetPath = "scripts/example.test.mjs";
  const sourcePath = "scripts/example.mjs";
  const source = "function privateHelper(value) { return value + 1; }\nfunction secondHelper(value) { return value * 2; }\n";
  const makeDiff = expression => [
    "--- a/scripts/example.test.mjs",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,5 @@",
    '+import test from "node:test";',
    '+import assert from "node:assert/strict";',
    '+import { readFileSync } from "node:fs";',
    '+const sourceText = readFileSync(new URL("./example.mjs", import.meta.url), "utf8");',
    '+test("private helper behavior", () => assert.equal(' + expression + ', 2));',
    ""
  ].join("\n");
  let aiCalls = 0;
  let correctionSystem = "";
  const result = await generatePatchArtifact({
    env: null, baseSha, targetPath,
    objective: "Add safe static source coverage for private helper declarations.",
    allowTestAuthoring: true, allowAiFallback: true,
    runAI: async ({ messages }) => {
      aiCalls++;
      if (aiCalls === 1) return {
        ok: true, text: JSON.stringify({ summary: "Add static source test", diff: makeDiff("privateHelper(1)") }),
        model: "test-model", provider: "test"
      };
      correctionSystem = messages[0].content;
      assert.match(correctionSystem, /CRITICAL PRIVATE-CALL CORRECTION/);
      assert.match(correctionSystem, /privateHelper/);
      assert.match(messages[1].content, /Replace those behavioral calls with static assertions/);
      return {
        ok: true, text: JSON.stringify({ summary: "Add corrected static source test", diff: makeDiff("secondHelper(1)") }),
        model: "test-model", provider: "test"
      };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.endsWith("/" + sourcePath)) return new Response(source, { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true, result.code);
  assert.equal(aiCalls, 2);
  assert.equal(result.validation.testContentContract.sourceAccessMode, "static_source_read");
  assert.equal(result.validation.testContentContract.deterministicStaticFallbackApplied, true);
  assert.match(result.artifact.diff, /source declares privateHelper/);
  assert.match(result.artifact.diff, /source declares secondHelper/);
  assert.ok(result.artifact.diff.includes(String.raw`function\s+privateHelper\s*\(/`));
  assert.ok(result.artifact.diff.includes(String.raw`function\s+secondHelper\s*\(/`));
  assert.doesNotMatch(result.artifact.diff, /privateHelper\(1\)|secondHelper\(1\)/);
});

test("test-authoring makes one explicit static-source correction when the model imports a non-exporting module", async () => {
  const targetPath = "scripts/example.test.mjs";
  const sourcePath = "scripts/example.mjs";
  const source = 'const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;\nif (!accountId) throw new Error("missing account");\n';
  const invalidDiff = [
    "--- a/scripts/example.test.mjs",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,4 @@",
    '+import test from "node:test";',
    '+import assert from "node:assert/strict";',
    '+import source from "./example.mjs";',
    '+test("source has account guard", () => assert.ok(source));',
    ""
  ].join("\n");
  const correctedDiff = [
    "--- a/scripts/example.test.mjs",
    "+++ b/scripts/example.test.mjs",
    "@@ -0,0 +1,5 @@",
    '+import test from "node:test";',
    '+import assert from "node:assert/strict";',
    '+import { readFileSync } from "node:fs";',
    '+const source = readFileSync(new URL("./example.mjs", import.meta.url), "utf8");',
    '+test("source has account guard", () => assert.match(source, /CLOUDFLARE_ACCOUNT_ID/));',
    ""
  ].join("\n");
  let aiCalls = 0;
  let correctionSystem = "";
  const result = await generatePatchArtifact({
    env: null, baseSha, targetPath,
    objective: "Add safe static regression coverage for the module source and its environment guard.",
    allowTestAuthoring: true, allowAiFallback: true,
    runAI: async ({ messages }) => {
      aiCalls++;
      if (aiCalls === 1) return {
        ok: true,
        text: JSON.stringify({ summary: "Add static source test", diff: invalidDiff }),
        model: "test-model", provider: "test"
      };
      correctionSystem = messages[0].content;
      return {
        ok: true,
        text: JSON.stringify({ summary: "Add static source test", diff: correctedDiff }),
        model: "test-model", provider: "test"
      };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("commits/main.atom")) return new Response(
        "<feed><entry><id>tag:github.com,2008:Grit::Commit/" + baseSha + "</id></entry></feed>",
        { status: 200 }
      );
      if (value.endsWith("/" + sourcePath)) return new Response(source, { status: 200 });
      return new Response("not found", { status: 404 });
    }
  });
  assert.equal(result.ok, true, result.code);
  assert.equal(aiCalls, 2);
  assert.match(correctionSystem, /CRITICAL STATIC-SOURCE CONTRACT CORRECTION/);
  assert.match(correctionSystem, /Do not use any static import, dynamic import, or require/);
  assert.match(result.artifact.diff, /readFileSync\(new URL\("\.\/example\.mjs", import\.meta\.url\), "utf8"\)/);
  assert.doesNotMatch(result.artifact.diff, /from ["']\.\/example\.mjs["']/);
});


test("extracts a unified diff whose malformed JSON envelope uses escaped line separators", async () => {
  const raw = "{\"summary\":\"Generated test\",\"diff\":\"--- a/scripts/example.test.mjs\n+++ b/scripts/example.test.mjs\n@@ -0,0 +1,2 @@\n+import test from \\\"node:test\\\";\n+test(\\\"escaped diff\\\", () => {});\n\",}";
  const parsed = (await import("./intelligence-patch-generation-service.mjs")).parseSingleFileModelOutput(raw);
  assert.equal(parsed.ok, true, parsed.code);
  assert.ok(parsed.generated.diff.startsWith("--- a/scripts/example.test.mjs\n+++ b/scripts/example.test.mjs\n"));
  assert.ok(parsed.generated.diff.includes('+test("escaped diff", () => {});'));
});


test("explicit control-plane recovery lane validates and persists one allowlisted protected source patch", async () => {
  const targetPath = "scripts/intelligence-github-native-queue.mjs";
  const source = 'export const recoveryMode = "off";\n';
  let aiCalls = 0;
  const result = await generatePatchArtifact({
    env: {},
    baseSha,
    objective: "Repair the verified recovery-lane classification gate without changing unrelated mission behavior.",
    targetPath,
    allowAiFallback: true,
    allowControlPlaneRecovery: true,
    runAI: async () => {
      aiCalls++;
      return {
        ok: true,
        provider: "test",
        model: "test-model",
        text: JSON.stringify({
          summary: "Enable the verified recovery classification path",
          diff: [
            "--- a/" + targetPath,
            "+++ b/" + targetPath,
            "@@ -1,1 +1,1 @@",
            '-export const recoveryMode = "off";',
            '+export const recoveryMode = "on";',
            ""
          ].join("\n")
        })
      };
    },
    fetchImpl: async url => {
      const value = String(url);
      if (value.includes("/commits/main")) return Response.json({ sha: baseSha });
      if (value.includes("/git/ref/heads/main")) return Response.json({ object: { sha: baseSha } });
      if (value.includes("raw.githubusercontent.com")) return new Response(source, { status: 200 });
      throw new Error("unexpected fetch " + value);
    }
  });
  assert.equal(result.ok, true, result.code);
  assert.equal(result.artifact.schemaVersion, 4);
  assert.equal(result.artifact.lane, "control_plane_recovery");
  assert.equal(result.artifact.targetPath, targetPath);
  assert.equal(result.validation.ok, true);
  assert.equal(aiCalls, 1);
});

test("control-plane recovery lane rejects non-allowlisted targets and ordinary lane remains closed", async () => {
  let aiCalls = 0;
  const rejected = await generatePatchArtifact({
    env: {}, baseSha,
    objective: "Repair a verified protected control-plane defect with a narrow patch.",
    targetPath: "scripts/intelligence-patch-policy.mjs",
    allowAiFallback: true,
    allowControlPlaneRecovery: true,
    runAI: async () => { aiCalls++; return { ok: true, text: "{}" }; }
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, "path_not_allowed");
  assert.equal(aiCalls, 0);
  const ordinary = await generatePatchArtifact({
    env: {}, baseSha,
    objective: "Repair a verified protected control-plane defect with a narrow patch.",
    targetPath: "scripts/intelligence-github-native-queue.mjs",
    allowAiFallback: true,
    runAI: async () => { aiCalls++; return { ok: true, text: "{}" }; }
  });
  assert.equal(ordinary.ok, false);
  assert.equal(ordinary.code, "path_not_allowed");
  assert.equal(aiCalls, 0);

  const multi = await generatePatchArtifact({
    env: {}, baseSha,
    objective: "Repair a verified control-plane issue with one exact protected target.",
    targetPath: "scripts/intelligence-github-native-queue.mjs",
    targetPaths: ["scripts/intelligence-github-native-queue.mjs", "scripts/intelligence-github-native-repair-runner.mjs"],
    allowAiFallback: true,
    allowControlPlaneRecovery: true,
    runAI: async () => { aiCalls++; return { ok: true, text: "{}" }; }
  });
  assert.equal(multi.ok, false);
  assert.equal(multi.code, "invalid_patch_lane");
  assert.equal(aiCalls, 0);
});

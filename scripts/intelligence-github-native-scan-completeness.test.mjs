import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  GITHUB_NATIVE_SOURCE_SCAN_LIMIT,
  isRepositorySyntaxSourceFileName,
  isRepositoryDockerfileName,
  isRepositoryUnsupportedComponentSourceFileName,
  buildRepositorySourceScanPlan,
  extractCssAssetReferences,
  extractExternalHtmlScripts,
  extractHtmlMediaReferences,
  extractInlineHtmlScripts,
  inspectRepositoryJsonFiles,
  inspectWorkflowYamlSyntax,
  inspectWorkflowRunScriptSyntax,
  inspectWorkflowActionReferences,
  inspectWorkflowSecurityExposure,
  checkRepositorySourceSyntax,
  checkTypeScriptSourceBatch,
  collectWorkflowFiles,
  inspectPythonRelativeImports,
  inspectJavaScriptRelativeImports,
  inspectPythonAbsoluteImports,
  inspectPythonDynamicImports,
  extractInlineHtmlStyles,
  inspectCssAssetTargets,
  isAllowedDiagnosticSourcePath,
  isImportDiagnosticSourcePath,
  findStandaloneDebuggerStatements,
  findSingleStandaloneConsoleStatements,
  findSingleTrailingWhitespaceLines,
  summarizeRepositoryScanCompleteness,
  inspectQueueIntegrity,
  inspectLegacyIndependenceConfiguration,
  inspectHtmlSemanticInventory,
  runGithubNativeIntelligenceTick,
  observeGithubNativeFindings
} from "./intelligence-github-native-tick.mjs";

test("CSS asset scanning ignores comments while preserving comment markers inside quoted URLs", () => {
  const css = [
    '/* url("/missing/comment.png") @import "/missing/comment.css" */',
    '.hero { background: url("/assets/hero.png"); }',
    '.literal { background: url("/assets/name/*literal*/.png"); }',
    '/* a multiline comment',
    '   url("/missing/multiline.png")',
    '*/'
  ].join("\n");
  const checks = extractCssAssetReferences(["styles/site.css"], () => css);
  assert.deepEqual(checks.map(item => item.source), [
    "/assets/hero.png",
    "/assets/name/*literal*/.png"
  ]);
});

test("CSS asset scanning ignores url and import-like text inside CSS strings", () => {
  const css = [
    `.label::before { content: "url('/missing/from-content.png')"; }`,
    `.label::after { content: '@import "/missing/from-content.css"'; }`,
    `.hero { background: url("/assets/real.png"); }`,
    `@import "/assets/real.css";`
  ].join("\n");
  const references = extractCssAssetReferences(["styles/site.css"], () => css);
  assert.deepEqual(references.map(item => item.source), [
    "/assets/real.png",
    "/assets/real.css"
  ]);
});

test("HTML diagnostics ignore tag-like text inside raw-text elements and comments", () => {
  const html = [
    '<style>.fake { content: \'<img src="/fake-style.png"><script src="/fake-style.js"></script>\'; style="color:red"; }</style>',
    '<script>const markup = \'<img src="/fake-script.png"><script src="/fake-nested.js">\';</script>',
    '<!-- <script src="/fake-comment.js"></script><img src="/fake-comment.png"> -->',
    '<textarea><img src="/fake-textarea.png"></textarea>',
    '<title><img src="/fake-title.png"></title>',
    '<script src="/assets/real.js"></script>',
    '<img src="/assets/real.png">',
    '<div style="background:url(/assets/inline.png)"></div>'
  ].join("\n");

  assert.deepEqual(
    extractExternalHtmlScripts(["index.html"], () => html).map(item => item.source),
    ["/assets/real.js"]
  );
  assert.deepEqual(
    extractHtmlMediaReferences(["index.html"], () => html).map(item => item.source),
    ["/assets/real.png"]
  );
  assert.equal(extractInlineHtmlScripts(["index.html"], () => html).length, 1);
  const styles = extractInlineHtmlStyles(["index.html"], () => html);
  assert.equal(styles.length, 2);
  assert.ok(styles.some(item => item.path.endsWith("#inline-style-attribute-2") && item.source.includes("/assets/inline.png")));
});

test("records unreadable stylesheet and HTML inputs instead of silently skipping them", () => {
  const errors = [];
  const failRead = path => { throw new Error("EACCES: " + path); };

  assert.deepEqual(extractCssAssetReferences(["site.css"], failRead, item => errors.push(item)), []);
  assert.deepEqual(extractExternalHtmlScripts(["index.html"], failRead, item => errors.push(item)), []);
  assert.deepEqual(extractHtmlMediaReferences(["index.html"], failRead, item => errors.push(item)), []);
  assert.deepEqual(extractInlineHtmlScripts(["index.html"], failRead, item => errors.push(item)), []);

  assert.equal(errors.length, 4);
  assert.deepEqual(errors.map(item => item.operation), [
    "read_stylesheet",
    "read_html_external_scripts",
    "read_html_media",
    "read_inline_html_scripts"
  ]);
  assert.ok(errors.every(item => item.error.includes("EACCES")));
});

test("scan completeness fails closed on read errors and truncation", () => {
  assert.deepEqual(summarizeRepositoryScanCompleteness(), {
    complete: true,
    readErrors: 0,
    readErrorsTruncated: 0,
    unsupportedSourceFiles: 0,
    unsupportedSourceFileSamples: [],
    errors: []
  });
  assert.equal(summarizeRepositoryScanCompleteness([{ path: "locked.js" }]).complete, false);
  assert.equal(summarizeRepositoryScanCompleteness([], true).complete, false);
});

test("scan completeness bounds retained error details without hiding the total", () => {
  const errors = Array.from({ length: 25 }, (_, index) => ({ path: "file-" + index }));
  const result = summarizeRepositoryScanCompleteness(errors);
  assert.equal(result.complete, false);
  assert.equal(result.readErrors, 25);
  assert.equal(result.errors.length, 20);
  assert.equal(result.readErrorsTruncated, 5);
});


test("validates every discovered workflow and preserves parse failures as findings data", () => {
  const files = [
    { path: ".github/workflows/good.yml", source: "name: good" },
    { path: ".github/workflows/bad.yml", source: "name: [broken" }
  ];
  const checks = inspectWorkflowYamlSyntax(files, (source, path) => {
    if (path.endsWith("bad.yml")) throw new Error("syntax error");
    assert.equal(source, "name: good");
  });
  assert.deepEqual(checks.map(item => item.passed), [true, false]);
  assert.match(checks[1].detail, /syntax error/);
});


test("Ruby YAML parser accepts valid workflow syntax and rejects malformed syntax", () => {
  const checks = inspectWorkflowYamlSyntax([
    { path: "valid.yml", source: `name: example
on:
  push:
    branches: [main]
` },
    { path: "invalid.yml", source: "name: [unterminated\n" }
  ]);
  assert.deepEqual(checks.map(item => item.passed), [true, false]);
});

test("diagnostic repair candidates exclude test fixtures and test-prefixed scripts", () => {
  const files = [
    "scripts/app.mjs",
    "scripts/example.test.mjs",
    "scripts/example.spec.js",
    "scripts/test-production-rollout.mjs",
    "scripts/tests/fixture.js"
  ];
  const sources = new Map(files.map(path => [path, "debugger;\nconsole.log(\"trace\");\nconst value = 1;  \n"]));
  const read = path => sources.get(path);
  assert.deepEqual(findStandaloneDebuggerStatements(files, read), [{ targetPath: "scripts/app.mjs" }]);
  assert.deepEqual(findSingleStandaloneConsoleStatements(files, read).map(item => item.targetPath), ["scripts/app.mjs"]);
  assert.deepEqual(findSingleTrailingWhitespaceLines(files, read), [{ targetPath: "scripts/app.mjs" }]);
});

test("detects local require.resolve targets while ignoring comments and string literals", () => {
  const checks = inspectJavaScriptRelativeImports("scripts/worker.js", [
    "const resolved = require.resolve(\"./missing-module\");",
    "// require.resolve(\"./commented-out\")",
    "const example = 'require.resolve(\\\"./string-only\\\")';"
  ].join("\n"), path => path === "scripts/existing.js");
  assert.deepEqual(checks.map(item => [item.target, item.present]), [
    ["./missing-module", false]
  ]);
});

test("Python relative import diagnostics resolve package and parent-package targets without execution", () => {
  const present = new Set([
    "ai-singer/pkg/utils.py",
    "ai-singer/shared/__init__.py",
    "ai-singer/pkg/__init__.py",
    "ai-singer/pkg/constants.py"
  ]);
  const checks = inspectPythonRelativeImports(
    "ai-singer/pkg/worker.py",
    "from .utils import parse\nfrom ..shared import thing\nfrom . import constants\n",
    path => present.has(path)
  );
  assert.deepEqual(checks.map(item => item.present), [true, true, true]);
  const symbolModule = inspectPythonRelativeImports(
    "ai-singer/pkg/worker.py",
    "from . import constants\n",
    path => path === "ai-singer/pkg/constants.py"
  );
  assert.equal(symbolModule[0].present, true);
  const ambiguousPackageAttribute = inspectPythonRelativeImports(
    "ai-singer/pkg/worker.py",
    "from . import exported_attribute\n",
    path => path === "ai-singer/pkg/__init__.py"
  );
  assert.deepEqual(ambiguousPackageAttribute, []);
  const missingNamespaceSibling = inspectPythonRelativeImports(
    "ai-singer/pkg/worker.py",
    "from . import missing_constants\n",
    path => path === "ai-singer/pkg"
  );
  assert.equal(missingNamespaceSibling[0].present, false);
  const multilineSymbols = inspectPythonRelativeImports(
    "ai-singer/pkg/worker.py",
    "from . import (\n    constants as config,\n    helpers,\n)\n",
    path => path === "ai-singer/pkg/constants.py" || path === "ai-singer/pkg/helpers/__init__.py"
  );
  assert.deepEqual(multilineSymbols.map(item => item.present), [true, true]);
  const commentedMultiline = inspectPythonRelativeImports(
    "ai-singer/pkg/worker.py",
    "from . import (\n    # a close parenthesis ) in a comment must be ignored\n    constants,\n)\n",
    path => path === "ai-singer/pkg/constants.py"
  );
  assert.deepEqual(commentedMultiline.map(item => item.present), [true]);
  const continuedImport = inspectPythonRelativeImports(
    "ai-singer/pkg/worker.py",
    "from . import \\\n    constants\n",
    path => path === "ai-singer/pkg/constants.py"
  );
  assert.deepEqual(continuedImport.map(item => item.present), [true]);
  const incompleteImport = inspectPythonRelativeImports(
    "ai-singer/pkg/worker.py",
    "from . import (\n    constants,\n",
    path => path === "ai-singer/pkg/constants.py"
  );
  assert.deepEqual(incompleteImport, []);
  const missingSymbol = inspectPythonRelativeImports(
    "ai-singer/pkg/worker.py",
    "from . import missing_constants\n",
    () => false
  );
  assert.equal(missingSymbol[0].present, false);
  const missing = inspectPythonRelativeImports(
    "ai-singer/pkg/worker.py",
    "from .missing_module import value\n",
    () => false
  );
  assert.equal(missing.length, 1);
  assert.equal(missing[0].present, false);
  assert.equal(missing[0].target, ".missing_module");
  const beyondRoot = inspectPythonRelativeImports(
    "ai-singer/pkg/worker.py",
    "from ... import outside_package\n",
    () => true
  );
  assert.deepEqual(beyondRoot.map(item => item.present), [false]);
  const rootLevelRelative = inspectPythonRelativeImports(
    "worker.py",
    "from . import sibling\n",
    () => true
  );
  assert.deepEqual(rootLevelRelative.map(item => item.present), [false]);
});

test("diagnostic source scope excludes protected and test files while covering expanded application roots", () => {
  assert.equal(isAllowedDiagnosticSourcePath("scripts/app.mjs"), true);
  assert.equal(isAllowedDiagnosticSourcePath("src/app.js"), true);
  assert.equal(isAllowedDiagnosticSourcePath("src/App.tsx"), true);
  assert.equal(isAllowedDiagnosticSourcePath("src/component.jsx"), true);
  assert.equal(isAllowedDiagnosticSourcePath("src/model.ts"), true);
  assert.equal(isAllowedDiagnosticSourcePath("src/module.mts"), false);
  assert.equal(isAllowedDiagnosticSourcePath("worker.js"), false);
  assert.equal(isAllowedDiagnosticSourcePath("scripts/intelligence-github-native-tick.mjs"), true);
  assert.equal(isAllowedDiagnosticSourcePath("scripts/app.test.mjs"), false);
  assert.equal(isAllowedDiagnosticSourcePath("scripts/test-fixture.js"), false);
  assert.equal(isAllowedDiagnosticSourcePath("ai-singer/pkg/worker.py"), true);
  assert.equal(isAllowedDiagnosticSourcePath("docs/readme.md"), false);
});


test("import diagnostics cover all non-test JavaScript, TypeScript, and Python sources independently of repair scope", () => {
  for (const path of [
    "worker.js",
    "instrument-sampler.js",
    "scripts/intelligence-github-native-tick.mjs",
    "engine/runtime.cjs",
    "ai-singer/pkg/worker.py",
    "src/App.tsx",
    "src/model.ts",
    "src/component.jsx",
    "src/module.mts",
    "src/module.cts"
  ]) assert.equal(isImportDiagnosticSourcePath(path), true, path);
  for (const path of [
    "scripts/example.test.mjs",
    "scripts/test-fixture.js",
    "scripts/tests/fixture.py",
    "docs/readme.md"
  ]) assert.equal(isImportDiagnosticSourcePath(path), false, path);
  assert.equal(isAllowedDiagnosticSourcePath("worker.js"), false);
  assert.equal(isAllowedDiagnosticSourcePath("scripts/intelligence-github-native-tick.mjs"), true);
  assert.equal(isImportDiagnosticSourcePath("src/module.test.mts"), false);
  assert.equal(isImportDiagnosticSourcePath("src/module.spec.cts"), false);
});



test("controlled fault injection detects missing imports in expanded application sources with explicit repair eligibility", () => {
  const jsPath = "worker.js";
  const jsChecks = inspectJavaScriptRelativeImports(jsPath,
    'import missingRuntime from "./fault-injected-missing-module.js";',
    () => false
  );
  assert.equal(isImportDiagnosticSourcePath(jsPath), true);
  assert.equal(isAllowedDiagnosticSourcePath(jsPath), false);
  assert.deepEqual(jsChecks.map(item => ({ target: item.target, present: item.present })), [
    { target: "./fault-injected-missing-module.js", present: false }
  ]);

  const pyPath = "ai-singer/pkg/worker.py";
  const pyChecks = inspectPythonAbsoluteImports(pyPath,
    "from injected_missing_package import runtime\n",
    () => false,
    new Set()
  );
  assert.equal(isImportDiagnosticSourcePath(pyPath), true);
  assert.equal(isAllowedDiagnosticSourcePath(pyPath), true);
  assert.deepEqual(pyChecks.map(item => ({ target: item.target, present: item.present })), [
    { target: "injected_missing_package", present: false }
  ]);
});

test("TypeScript relative import resolution recognizes TS declaration and index targets", () => {
  const checks = inspectJavaScriptRelativeImports(
    "src/App.tsx",
    'import type { Runtime } from "./runtime"; import { Card } from "./components"; import type { Theme } from "./types";',
    path => new Set(["src/runtime.d.ts", "src/components/index.tsx", "src/types/index.d.ts"]).has(path)
  );
  assert.deepEqual(checks.map(item => [item.target, item.present]), [
    ["./runtime", true], ["./components", true], ["./types", true]
  ]);
});

test("repository source syntax is parsed in bounded JavaScript, Python, and TypeScript batches", () => {
  const sources = new Map([
    ["src/valid.mjs", "export const ready = true;"],
    ["src/broken.mjs", "export const = ;"],
    ["src/common.cjs", "module.exports = 1;"],
    ["src/worker.js", "import { value } from \"./value.mjs\"; export const ready = value;"],
    ["src/valid.tsx", "type Props = { label: string }; const App = (props: Props) => <div>{props.label}</div>;"],
    ["src/broken.jsx", "const App = () => <div>;"],
    ["pkg/valid.py", "VALUE = 1\n"],
    ["pkg/broken.py", "def broken(:\n  pass\n"]
  ]);
  const readErrors = [];
  const checks = checkRepositorySourceSyntax([...sources.keys(), "locked.js"],
    path => {
      if (!sources.has(path)) throw new Error("EACCES");
      return sources.get(path);
    }, item => readErrors.push(item), {
      typeScriptSourceBatch: items => items.map(item => ({
        path: item.path, language: item.path.endsWith(".tsx") ? "tsx" : "jsx",
        passed: item.path.endsWith("valid.tsx"),
        ...(item.path.endsWith("valid.tsx") ? {} : { detail: "fixture_parse_error" })
      }))
    });
  assert.deepEqual(checks.map(item => [item.path, item.language, item.passed]), [
    ["src/valid.mjs", "javascript_module", true],
    ["src/broken.mjs", "javascript_module", false],
    ["src/common.cjs", "javascript", true],
    ["src/worker.js", "javascript_module", true],
    ["src/valid.tsx", "tsx", true],
    ["src/broken.jsx", "jsx", false],
    ["pkg/valid.py", "python", true],
    ["pkg/broken.py", "python", false],
    ["locked.js", "javascript", false]
  ]);
  assert.ok(checks.find(item => item.path === "src/broken.mjs").detail);
  assert.match(checks.find(item => item.path === "pkg/broken.py").detail, /invalid syntax/);
  assert.equal(readErrors.length, 1);
  assert.equal(readErrors[0].operation, "read_source_syntax");
});

test("TypeScript syntax fails closed when the isolated parser image is unavailable", () => {
  const checks = checkTypeScriptSourceBatch([{ path: "missing.ts", source: "const x: number = 1;" }], { image: "" });
  assert.equal(checks.length, 1);
  assert.equal(checks[0].passed, false);
  assert.equal(checks[0].detail, "typescript_syntax_validator_image_missing");
});

test("TypeScript and JSX syntax is parsed in the isolated repair image when available", () => {
  const sources = new Map([
    ["fixture-valid.ts", "export const answer: number = 42;"],
    ["fixture-valid.tsx", "const App = () => <div />;"],
    ["fixture-valid.jsx", "const App = () => <div />;"],
    ["fixture-invalid.tsx", "const Broken: = ;"]
  ]);
  const checks = checkRepositorySourceSyntax([...sources.keys()], path => sources.get(path));
  if (!process.env.MEHRAN_REPAIR_DOCKER_IMAGE) {
    assert.equal(checks.length, 4);
    assert.ok(checks.every(item =>
      item.passed === false && item.detail === "typescript_syntax_validator_image_missing"
    ), JSON.stringify(checks));
    return;
  }
  assert.deepEqual(checks.map(item => [item.language, item.passed]), [
    ["typescript", true], ["tsx", true], ["jsx", true], ["tsx", false]
  ], JSON.stringify(checks));
  assert.match(checks[3].detail, /:/);
});

test("source scan has no fixed file cap and includes every physical and embedded source", () => {
  assert.equal(GITHUB_NATIVE_SOURCE_SCAN_LIMIT, Number.POSITIVE_INFINITY);
  const physical = Array.from({ length: 650 }, (_, index) => "src/module-" + index + ".mjs");
  const embedded = Array.from({ length: 35 }, (_, index) => ({ path: "page-" + index + ".html#inline-" + index, source: "export {};" }));
  const plan = buildRepositorySourceScanPlan(physical, embedded);
  assert.equal(plan.filesDiscovered, 685);
  assert.equal(plan.syntaxTargets.length, 650);
  assert.equal(plan.embeddedScriptTargets.length, 35);
  assert.equal(plan.truncated, false);
});


test("JSON integrity scan distinguishes valid, malformed, and unreadable files", () => {
  const readErrors = [];
  const sources = new Map([
    ["valid.json", '{"ok":true}'],
    ["broken.json", '{"ok":']
  ]);
  const checks = inspectRepositoryJsonFiles(
    ["valid.json", "broken.json", "locked.json"],
    path => {
      if (!sources.has(path)) throw new Error("EACCES");
      return sources.get(path);
    },
    item => readErrors.push(item)
  );
  assert.deepEqual(checks.map(item => item.passed), [true, false, false]);
  assert.equal(checks[1].reason, "invalid_json");
  assert.equal(checks[2].reason, "unreadable");
  assert.equal(readErrors.length, 1);
  assert.equal(readErrors[0].path, "locked.json");
});


test("queue diagnostics inspect awaiting-merge missions and report bounded truncation", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "mehran-queue-diagnostics-"));
  try {
    for (const status of ["queue", "awaiting_merge", "completed", "failed"]) {
      mkdirSync(join(root, status), { recursive: true });
    }
    writeFileSync(join(root, "awaiting_merge", "mission.json"),
      JSON.stringify({ id: "pending-pr", status: "awaiting_merge" }));
    writeFileSync(join(root, "failed", "broken.json"), "{");
    for (let index = 0; index < 3; index += 1) {
      writeFileSync(join(root, "queue", "mission-" + index + ".json"),
        JSON.stringify({ id: "queued-" + index, status: "queued" }));
    }
    const findings = [];
    const result = inspectQueueIntegrity(findings, root, 2);
    assert.equal(result.awaiting_merge, 1);
    assert.equal(result.queued, 3);
    assert.equal(result.failed, 1);
    assert.deepEqual(result.truncated, [{ status: "queue", discovered: 3, checked: 2 }]);
    assert.ok(findings.some(item => item.code === "queue_scan_limit_exceeded"));
    assert.ok(findings.some(item => item.code === "queue_json_corrupt"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("queue diagnostics distinguish unreadable mission files from corrupt JSON", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "mehran-queue-read-errors-"));
  try {
    mkdirSync(join(root, "queue"), { recursive: true });
    writeFileSync(join(root, "queue", "valid.json"), JSON.stringify({ id: "ok", status: "queued" }));
    writeFileSync(join(root, "queue", "corrupt.json"), "{");
    writeFileSync(join(root, "queue", "unreadable.json"), JSON.stringify({ id: "hidden", status: "queued" }));
    const readErrors = [];
    const findings = [];
    const result = inspectQueueIntegrity(
      findings, root, 100, item => readErrors.push(item),
      path => {
        if (path.endsWith("unreadable.json")) throw new Error("EACCES");
        return readFileSync(path, "utf8");
      }
    );
    assert.deepEqual(result.malformed, ["queue/corrupt.json"]);
    assert.deepEqual(result.unreadable, ["queue/unreadable.json"]);
    assert.equal(readErrors.length, 1);
    assert.equal(readErrors[0].operation, "read_queue_mission");
    assert.ok(findings.some(item => item.code === "queue_mission_unreadable"));
    assert.ok(findings.some(item => item.code === "queue_json_corrupt"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("workflow inventory keeps readable files and records each unreadable workflow", async () => {
  const { mkdtempSync, writeFileSync, rmSync, readdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "mehran-workflow-inventory-"));
  try {
    writeFileSync(join(root, "a.yml"), "name: readable");
    writeFileSync(join(root, "b.yaml"), "name: unreadable");
    writeFileSync(join(root, "notes.txt"), "not a workflow");
    const errors = [];
    const files = collectWorkflowFiles(
      item => errors.push(item),
      root,
      path => readdirSync(path),
      path => {
        if (path.endsWith("b.yaml")) throw new Error("EACCES");
        return "name: readable";
      }
    );
    assert.deepEqual(files.map(file => file.path), [join(root, "a.yml")]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].path, join(root, "b.yaml"));
    assert.equal(errors[0].operation, "read_workflow_source");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("detects literal Python dynamic imports while ignoring comments, strings, and computed arguments", () => {
  const exists = new Set(["pkg/local_mod.py", "pkg/inside", "pkg/inside/__init__.py"]);
  const checks = inspectPythonDynamicImports("pkg/worker.py", [
    "__import__('local_mod')",
    "importlib.import_module(\"inside\")",
    "importlib.util.find_spec('missing_mod')",
    "importlib.import_module('inside.missing')",
    "__import__(module_name)",
    "importlib.import_module(f\"{prefix}.dynamic\")",
    "# __import__('commented_out')",
    "message = \"importlib.import_module('string_only')\"",
    "importlib.import_module('json')"
  ].join("\n"), path => exists.has(path), new Set(["json"]));
  assert.deepEqual(checks.map(item => [item.target, item.present]), [
    ["local_mod", true],
    ["inside", true],
    ["missing_mod", false],
    ["inside.missing", false]
  ]);
});

test("detects importlib utility-module aliases and unaliased imported functions", () => {
  const checks = inspectPythonDynamicImports("pkg/worker.py", [
    "import importlib.util as iu\niu.find_spec('utility_alias_missing')",
    "from importlib import import_module\nimport_module('plain_function_missing')",
    "from importlib.util import find_spec\nfind_spec('plain_spec_missing')"
  ].join("\n"), () => false, new Set());
  assert.deepEqual(checks.map(item => item.target), [
    "utility_alias_missing", "plain_function_missing", "plain_spec_missing"
  ]);
});

test("detects missing children imported from namespace packages but preserves regular package attributes", () => {
  const present = new Set([
    "pkg/namespace",
    "pkg/namespace/existing.py",
    "pkg/regular",
    "pkg/regular/__init__.py"
  ]);
  const checks = inspectPythonAbsoluteImports("pkg/worker.py", [
    "from namespace import missing_child",
    "from namespace import existing",
    "from regular import exported_attribute"
  ].join("\n"), path => present.has(path), new Set());
  assert.deepEqual(checks.filter(item => !item.present).map(item => item.target),
    ["namespace.missing_child"]);
});

test("detects missing namespace-package children in multiline parenthesized imports", () => {
  const present = new Set(["pkg/ns", "pkg/ns/existing.py"]);
  const checks = inspectPythonAbsoluteImports("pkg/worker.py", [
    "from ns import (",
    "  missing_one,",
    "  existing,",
    "  missing_two as alias,",
    ")"
  ].join("\n"), path => present.has(path), new Set());
  assert.deepEqual(checks.filter(item => !item.present).map(item => item.target), [
    "ns.missing_one", "ns.missing_two"
  ]);
});

test("extracts CSS references from inline style blocks and attributes", () => {
  const html = [
    '<style>.hero{background:url("../img/hero.svg")} @import "/css/theme.css";</style>',
    '<div style="mask:url(\'/icons/mask.svg\')"></div>',
    '<div style=background:url(/icons/unquoted.svg)></div>',
    '<div data-style=background:url(/icons/false-positive.svg)></div>',
    '<script>const fake = \'<style>.x{background:url(\\"/fake.png\\")}</style>\';</script>',
    '<!-- <style>.old{background:url("/removed.png")}</style> -->'
  ].join("");
  const styles = extractInlineHtmlStyles(["pages/home.html"], () => html);
  assert.equal(styles.length, 3);
  const sources = new Map(styles.map(item => [item.path, item.source]));
  const refs = inspectCssAssetTargets(styles.map(item => item.path),
    path => sources.get(path), path => new Set([
      "img/hero.svg", "css/theme.css", "icons/mask.svg", "icons/unquoted.svg"
    ]).has(path));
  assert.deepEqual(refs.map(item => [item.targetPath, item.present]), [
    ["img/hero.svg", true],
    ["css/theme.css", true],
    ["icons/mask.svg", true],
    ["icons/unquoted.svg", true]
  ]);
});


test("HTML media diagnostics require exact attribute names, not data-* lookalikes", () => {
  const html = [
    '<img data-src="/missing/lazy.png" data-srcset="/missing/lazy-2.png 2x">',
    '<link data-rel="stylesheet" data-href="/missing/fake.css">',
    '<img src="/assets/real.png" srcset="/assets/one.png 1x, /assets/two.png 2x">',
    '<link rel="stylesheet" href="/assets/site.css">'
  ].join("\n");
  const references = extractHtmlMediaReferences(["index.html"], () => html);
  assert.deepEqual(references.map(item => item.source), [
    "/assets/real.png",
    "/assets/one.png",
    "/assets/two.png",
    "/assets/site.css"
  ]);
});


test("diagnostics-only pipeline aggregates simultaneous injected findings into deterministic cause groups", () => {
  const injected = [
    { severity: "high", code: "missing_import_target", targetPath: "src/a.mjs", detail: "fixture A" },
    { severity: "medium", code: "missing_import_target", targetPath: "src/b.mjs", detail: "fixture B" },
    { severity: "high", code: "critical_source_syntax_invalid", targetPath: "src/c.mjs", detail: "fixture C" },
    { severity: "low", code: "css_asset_missing", targetPath: "styles/site.css", detail: "fixture D" }
  ];
  const result = runGithubNativeIntelligenceTick({
    baseSha: "c".repeat(40),
    diagnosticsOnly: true,
    observeFindings: () => ({
      findings: structuredClone(injected),
      operationalRisks: [],
      independence: { d1RequiredForThisTick: false, aiRequiredForThisTick: false }
    })
  });
  assert.equal(result.success, true);
  assert.equal(result.healthy, false);
  assert.equal(result.findings.length, 4);
  assert.deepEqual(result.findingGroups.map(group => group.rootCauseKey), [
    "module_resolution", "source_syntax", "asset_references"
  ]);
  const imports = result.findingGroups.find(group => group.rootCauseKey === "module_resolution");
  assert.equal(imports.count, 2);
  assert.equal(imports.maxSeverity, "high");
  assert.deepEqual(imports.affectedTargets, ["src/a.mjs", "src/b.mjs"]);
  assert.equal(result.selfRepair.skipped, true);
  assert.equal(result.execution, null);
  assert.equal(result.queue, null);
});


test("real repository scanner reports simultaneous missing JS and Python imports in diagnostics groups", () => {
  const previousCwd = process.cwd();
  const fixtureRoot = mkdtempSync(join(tmpdir(), "mehran-native-scan-e2e-"));
  try {
    mkdirSync(join(fixtureRoot, "src"), { recursive: true });
    mkdirSync(join(fixtureRoot, "pkg"), { recursive: true });
    writeFileSync(join(fixtureRoot, "src", "entry.mjs"),
      'import "./missing-module.mjs";\nexport const ready = true;\n');
    writeFileSync(join(fixtureRoot, "pkg", "worker.py"),
      "import definitely_missing_fixture_package_84721\nVALUE = 1\n");
    process.chdir(fixtureRoot);
    const result = runGithubNativeIntelligenceTick({
      baseSha: "d".repeat(40),
      diagnosticsOnly: true,
      observeFindings: () => observeGithubNativeFindings()
    });
    assert.equal(result.success, true);
    assert.equal(result.selfRepair.skipped, true);
    assert.equal(result.execution, null);
    assert.equal(result.queue, null);
    assert.ok(result.diagnostics.importChecks.some(item =>
      item.source === join("src", "entry.mjs") && item.present === false
    ), "real scanner must inspect the missing JavaScript import");
    assert.ok(result.diagnostics.importChecks.some(item =>
      item.source === join("pkg", "worker.py") &&
      item.target === "definitely_missing_fixture_package_84721" && item.present === false
    ), "real scanner must inspect the missing Python import");
    assert.ok(result.findings.some(item =>
      /^(?:protected_)?python_absolute_import_target_missing$/.test(item.code) &&
      item.missingSpecifier === "definitely_missing_fixture_package_84721"
    ), "real scanner must report the missing Python import");
    assert.ok(result.findings.some(item => /relative_import_target_missing/.test(item.code)));
    assert.ok(result.findings.some(item => /python_absolute_import_target_missing/.test(item.code)));
    assert.ok(result.findingGroups.some(group => group.rootCauseKey === "module_resolution" && group.count >= 2));
    assert.equal(result.diagnostics.sourceScan.truncated, false);
  } finally {
    process.chdir(previousCwd);
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});


test("guarded scheduler and configured D1 binding are not blocking operational risks", () => {
  const risks = inspectLegacyIndependenceConfiguration({
    vars: { MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: "true" },
    d1_databases: [{ binding: "DB", database_name: "legacy" }]
  }, {
    referencesD1: true,
    schedulingDisabled: true
  });
  assert.deepEqual(risks.map(item => item.code), [
    "legacy_worker_automatic_ai_enabled_in_config"
  ]);
  assert.equal(risks.every(item => item.confirmedD1Use === false), true);

  const unguardedScheduler = inspectLegacyIndependenceConfiguration({}, {
    referencesD1: true,
    schedulingDisabled: false
  });
  assert.deepEqual(unguardedScheduler.map(item => item.code), [
    "legacy_worker_scheduled_handler_d1_dependency"
  ]);
  assert.equal(unguardedScheduler[0].schedulingDisabled, false);
});

test("legacy independence inventory stays clear when old AI and D1 settings are absent", () => {
  assert.deepEqual(inspectLegacyIndependenceConfiguration({
    vars: { MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: "false" },
    d1_databases: []
  }, {
    referencesD1: false,
    schedulingDisabled: true
  }), []);
});



test("HTML semantic inventory excludes controls hidden by ancestors, aria-hidden, and inline display rules", () => {
  const html = [
    '<section hidden><input id="a"><div><select id="b"></select></div></section>',
    '<div aria-hidden="true"><textarea id="c"></textarea></div>',
    '<div style="display: none"><input id="d"></div>',
    '<div style="visibility:hidden"><input id="e"></div>',
    '<div><input id="visible"></div>'
  ].join("\\n");
  const inventory = inspectHtmlSemanticInventory(["forms/ancestor-hidden.html"], () => html);
  assert.equal(inventory.controls, 1);
  assert.equal(inventory.controlsWithoutAccessibleName, 1);
  assert.equal(inventory.hiddenControlsExcluded, 5);
  assert.deepEqual(inventory.pagesWithUnnamedControls.map(({ pagePath, count }) => ({ pagePath, count })), [
    { pagePath: "forms/ancestor-hidden.html", count: 1 }
  ]);
});

test("HTML semantic inventory reports pages with controls missing accessible names", () => {
  const pages = new Map([
    ["forms/mixed.html", [
      '<label for="email">Email</label><input id="email" type="email">',
      '<input type="text"><select><option>One</option></select>',
      '<textarea aria-label="Notes"></textarea>'
    ].join("\\n")],
    ["forms/accessible.html", '<input aria-label="Search"><textarea title="Details"></textarea>'],
    ["forms/hidden.html", [
      '<input hidden id="collapsedInput">',
      '<select hidden id="collapsedSelect"></select>',
      '<textarea hidden id="collapsedNotes"></textarea>',
      '<input type="hidden" name="csrf">',
      '<input id="visibleUnlabelled">'
    ].join("\\n")]
  ]);
  const inventory = inspectHtmlSemanticInventory([...pages.keys()], path => pages.get(path));
  assert.equal(inventory.controls, 7);
  assert.equal(inventory.controlsWithAccessibleName, 4);
  assert.equal(inventory.controlsWithoutAccessibleName, 3);
  assert.equal(inventory.hiddenControlsExcluded, 4);
  assert.deepEqual(inventory.pagesWithUnnamedControls.map(({ pagePath, count }) => ({ pagePath, count })), [
    { pagePath: "forms/mixed.html", count: 2 },
    { pagePath: "forms/hidden.html", count: 1 }
  ]);
});


test("HTML semantic inventory rejects label-for references to non-labelable elements", () => {
  const html = [
    '<label for="not-control">Not a control</label><div id="not-control">Content</div>',
    '<label for="real-control">Real control</label><input id="real-control">'
  ].join("\\n");
  const inventory = inspectHtmlSemanticInventory(["forms/invalid-label-target.html"], () => html);
  assert.equal(inventory.controls, 1);
  assert.equal(inventory.controlsWithAccessibleName, 1);
  assert.equal(inventory.controlsWithoutAccessibleName, 0);
  assert.equal(inventory.labelsWithoutTarget, 1);
});

test("HTML semantic inventory validates aria-labelledby ID references", () => {
  const html = [
    '<input aria-labelledby="search-label">',
    '<span id="search-label">Search</span>',
    '<textarea aria-labelledby="missing-label"></textarea>'
  ].join("\\n");
  const inventory = inspectHtmlSemanticInventory(["forms/aria-labelledby.html"], () => html);
  assert.equal(inventory.controls, 2);
  assert.equal(inventory.controlsWithAccessibleName, 1);
  assert.equal(inventory.controlsWithoutAccessibleName, 1);
  assert.deepEqual(inventory.pagesWithUnnamedControls.map(({ pagePath, count }) => ({ pagePath, count })), [
    { pagePath: "forms/aria-labelledby.html", count: 1 }
  ]);
});


test("source discovery recognizes case-insensitive JavaScript and Python extensions", () => {
  for (const name of ["app.js", "APP.JS", "module.MJS", "worker.CJS", "task.PY", "component.JSX", "page.TSX", "model.TS", "module.MTS", "module.CTS"]) {
    assert.equal(isRepositorySyntaxSourceFileName(name), true, name);
  }
  for (const name of ["component.vue", "widget.svelte", "page.astro", "README.md", "Dockerfile"]) {
    assert.equal(isRepositorySyntaxSourceFileName(name), false, name);
  }
});

test("framework component files remain explicitly outside current syntax coverage", () => {
  for (const name of ["page.vue", "widget.SVELTE", "screen.astro"]) {
    assert.equal(isRepositoryUnsupportedComponentSourceFileName(name), true, name);
  }
  for (const name of ["component.tsx", "component.jsx", "model.ts", "module.mts", "module.cts", "app.js"]) {
    assert.equal(isRepositoryUnsupportedComponentSourceFileName(name), false, name);
  }
});

test("Dockerfile discovery includes conventional variant names and custom suffixes", () => {
  for (const name of [
    "Dockerfile", "dockerfile", "Dockerfile.dev", "Dockerfile.production",
    "dockerfile.test", "repair-runner.Dockerfile", "CUSTOM.DOCKERFILE"
  ]) assert.equal(isRepositoryDockerfileName(name), true, name);
  for (const name of ["Dockerfile.", "Dockerfile.dev.backup", "docker-compose.yml", "mydockerfile"]) {
    assert.equal(isRepositoryDockerfileName(name), false, name);
  }
});


test("PR CI and bounded repair validate every discovered Dockerfile with BuildKit", () => {
  const workflow = readFileSync(".github/workflows/intelligence-github-native-bounded-repair.yml", "utf8");
  const quality = readFileSync(".github/workflows/quality-checks.yml", "utf8");
  const validator = "scripts/intelligence-dockerfile-buildkit-validation.mjs";
  const validation = workflow.indexOf("Validate discovered Dockerfiles with BuildKit without running build steps");
  const repair = workflow.indexOf("Drain all eligible repair missions and open verified PRs");
  assert.ok(validation >= 0, "bounded repair Dockerfile validation step must exist");
  assert.ok(repair > validation, "Dockerfile validation must run before repair execution");
  assert.ok(workflow.includes(validator), "bounded repair must invoke the shared validator");
  assert.ok(quality.includes(validator), "pull-request quality CI must execute the shared validator");
  const source = readFileSync(validator, "utf8");
  assert.match(source, /buildx", "build", "--check"/);
  assert.match(source, /collectRepositoryDockerfiles\(\)/);
});


test("workflow run scripts receive syntax-only Bash and sh validation", () => {
  const files = [{ path: ".github/workflows/example.yml", source: "workflow-fixture" }];
  const checks = inspectWorkflowRunScriptSyntax(files, {
    extractScripts: () => ({
      available: true,
      scripts: [
        { job: "build", step: "valid bash", shell: "bash", script: "set -euo pipefail\necho ok\n" },
        { job: "test", step: "valid sh", shell: "sh", script: "set -eu\nprintf '%s\\n' ok\n" },
        { job: "broken", step: "invalid bash", shell: "bash", script: "if then\n" },
        { job: "windows", step: "powershell", shell: "pwsh", script: "Write-Output ok" }
      ]
    }),
    validateScript: (script, shell) => {
      if (script.includes("if then")) return { passed: false, detail: "syntax error near then" };
      return { passed: true, shell };
    }
  });
  assert.deepEqual(checks.map(item => [item.job, item.shell, item.passed, item.unavailable === true]), [
    ["build", "bash", true, false],
    ["test", "sh", true, false],
    ["broken", "bash", false, false],
    ["windows", "pwsh", false, true]
  ]);
  assert.match(checks[2].detail, /syntax error/);
  assert.match(checks[3].detail, /unsupported_workflow_shell/);
});

test("workflow run script extraction failures are visible as manual-review findings", () => {
  const checks = inspectWorkflowRunScriptSyntax(
    [{ path: ".github/workflows/unreadable.yml", source: "fixture" }],
    { extractScripts: () => ({ available: false, detail: "yaml_runtime_unavailable" }) }
  );
  assert.equal(checks.length, 1);
  assert.equal(checks[0].passed, false);
  assert.equal(checks[0].unavailable, true);
  assert.equal(checks[0].detail, "yaml_runtime_unavailable");
});


test("workflow action references distinguish full SHA pins from mutable refs", () => {
  const checks = inspectWorkflowActionReferences(
    [{ path: ".github/workflows/actions.yml", source: "fixture" }],
    {
      extractReferences: () => ({
        available: true,
        scripts: [],
        actions: [
          { job: "build", step: "pinned", uses: "actions/checkout@0123456789abcdef0123456789abcdef01234567" },
          { job: "build", step: "tag", uses: "actions/checkout@v4" },
          { job: "build", step: "branch", uses: "owner/action@main" },
          { job: "build", step: "local", uses: "./.github/actions/local" },
          { job: "build", step: "docker", uses: "docker://alpine:3.20" },
          { job: "release", step: "<job>", uses: "owner/repo/.github/workflows/release.yml@v2" }
        ]
      })
    }
  );
  assert.deepEqual(checks.map(item => [item.uses, item.detail]), [
    ["actions/checkout@v4", "external_action_reference_not_full_commit_sha"],
    ["owner/action@main", "external_action_reference_not_full_commit_sha"],
    ["owner/repo/.github/workflows/release.yml@v2", "external_action_reference_not_full_commit_sha"]
  ]);
});

test("workflow action reference extraction failure is explicit", () => {
  const checks = inspectWorkflowActionReferences(
    [{ path: ".github/workflows/unreadable.yml", source: "fixture" }],
    { extractReferences: () => ({ available: false, detail: "yaml_parser_missing" }) }
  );
  assert.equal(checks.length, 1);
  assert.equal(checks[0].unavailable, true);
  assert.equal(checks[0].detail, "yaml_parser_missing");
});

test("workflow security exposure flags trusted PR and privileged workflow_run boundaries", () => {
  const files = [
    { path: ".github/workflows/target.yml", source: "target" },
    { path: ".github/workflows/target-write.yml", source: "target-write" },
    { path: ".github/workflows/run.yml", source: "run" },
    { path: ".github/workflows/normal.yml", source: "normal" },
    { path: ".github/workflows/write-all.yml", source: "write-all" }
  ];
  const postures = {
    target: { events: ["pull_request_target"], workflow_permissions: { contents: "read" }, job_permissions: [] },
    "target-write": { events: ["pull_request_target"], workflow_permissions: { contents: "read" }, job_permissions: [["build", { contents: "write" }]] },
    run: { events: ["workflow_run"], workflow_permissions: { contents: "write" }, job_permissions: [] },
    normal: { events: ["pull_request"], workflow_permissions: { contents: "read" }, job_permissions: [] },
    "write-all": { events: ["push"], workflow_permissions: "write-all", job_permissions: [] }
  };
  const findings = inspectWorkflowSecurityExposure(files, {
    extractPosture: source => ({ available: true, security: postures[source] })
  });
  assert.deepEqual(findings.map(item => [item.path, item.code]), [
    [".github/workflows/target.yml", "workflow_pull_request_target_requires_review"],
    [".github/workflows/target-write.yml", "workflow_pull_request_target_write_permissions_requires_review"],
    [".github/workflows/run.yml", "workflow_run_write_permissions_requires_review"],
    [".github/workflows/write-all.yml", "workflow_write_all_permissions"]
  ]);
  assert.equal(findings.every(item => item.manualReviewRequired === true), true);
});

test("write-capable workflow_run jobs require exact trusted upstream identity and source gates", () => {
  const unsafeSource = [
    "name: privileged-workflow-run",
    "on:",
    "  workflow_run:",
    "    workflows: [\"MEHRAN INTELLIGENCE private work-package runner\"]",
    "    types: [completed]",
    "jobs:",
    "  publish:",
    "    if: github.event.workflow_run.conclusion == 'success'",
    "    permissions:",
    "      contents: write",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: echo publish"
  ].join("\n");
  const unsafeFindings = inspectWorkflowSecurityExposure([
    { path: ".github/workflows/unsafe-run.yml", source: unsafeSource }
  ]);
  assert.equal(unsafeFindings.some(item =>
    item.code === "workflow_run_write_permissions_missing_trusted_source_gate" &&
    item.job === "publish" && item.manualReviewRequired === true
  ), true);

  const trustedSource = [
    "name: trusted-workflow-run",
    "on:",
    "  workflow_run:",
    "    workflows: [\"MEHRAN INTELLIGENCE private work-package runner\"]",
    "    types: [completed]",
    "jobs:",
    "  publish:",
    "    if: >-",
    "      github.event.workflow_run.workflow_id == 426834000 &&",
    "      github.event.workflow_run.head_branch == 'main' &&",
    "      github.event.workflow_run.head_repository.full_name == github.repository &&",
    "      github.event.workflow_run.conclusion == 'success'",
    "    permissions:",
    "      contents: write",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: echo publish"
  ].join("\n");
  const trustedFindings = inspectWorkflowSecurityExposure([
    { path: ".github/workflows/trusted-run.yml", source: trustedSource }
  ]);
  assert.equal(trustedFindings.some(item =>
    item.code === "workflow_run_write_permissions_missing_trusted_source_gate"
  ), false);
});

test("repository workflow audit distinguishes unguarded and source-gated privileged workflow_run jobs", () => {
  const unguardedPath = ".github/workflows/intelligence-proposal-pr-runner.yml";
  const guardedPath = ".github/workflows/intelligence-recovery-supervisor.yml";
  const manualOnlyPath = ".github/workflows/intelligence-test-authoring-queue-bridge.yml";
  const unguarded = readFileSync(new URL("../" + unguardedPath, import.meta.url), "utf8");
  const guarded = readFileSync(new URL("../" + guardedPath, import.meta.url), "utf8");
  const manualOnly = readFileSync(new URL("../" + manualOnlyPath, import.meta.url), "utf8");
  const findings = inspectWorkflowSecurityExposure([
    { path: unguardedPath, source: unguarded },
    { path: guardedPath, source: guarded },
    { path: manualOnlyPath, source: manualOnly }
  ]);
  assert.equal(findings.some(item =>
    item.path === unguardedPath &&
    item.code === "workflow_run_write_permissions_missing_trusted_source_gate" &&
    item.job === "create-verified-draft-prs"
  ), true);
  assert.equal(findings.some(item =>
    item.path === guardedPath &&
    item.code === "workflow_run_write_permissions_missing_trusted_source_gate"
  ), false);
  assert.equal(findings.some(item =>
    item.path === manualOnlyPath &&
    item.code === "workflow_run_write_permissions_missing_trusted_source_gate"
  ), false);
});

test("workflow security exposure flags untrusted event expressions interpolated into shell run blocks", () => {
  const source = [
    "name: untrusted-input",
    "on:",
    "  pull_request:",
    "jobs:",
    "  inspect:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - name: unsafe title interpolation",
    "        run: echo \"\u0024{{ github.event.pull_request.title }}\""
  ].join("\n");
  const findings = inspectWorkflowSecurityExposure([
    { path: ".github/workflows/untrusted.yml", source }
  ]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, "workflow_untrusted_event_expression_in_run");
  assert.equal(findings[0].job, "inspect");
  assert.equal(findings[0].step, "unsafe title interpolation");
  assert.equal(findings[0].manualReviewRequired, true);
});

test("workflow security exposure does not flag event data passed through an environment variable", () => {
  const source = [
    "name: quoted-input",
    "on:",
    "  pull_request:",
    "jobs:",
    "  inspect:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - name: safe variable",
    "        env:",
    "          PR_TITLE: ${{ github.event.pull_request.title }}",
    "        run: printf '%s\\n' \"$PR_TITLE\""
  ].join("\n");
  const findings = inspectWorkflowSecurityExposure([
    { path: ".github/workflows/quoted.yml", source }
  ]);
  assert.deepEqual(findings, []);
});

test("workflow security exposure flags job-scoped write-all token permissions", () => {
  const files = [
    { path: ".github/workflows/job-write-all.yml", source: "job-write-all" }
  ];
  const findings = inspectWorkflowSecurityExposure(files, {
    extractPosture: () => ({
      available: true,
      security: {
        events: ["push"],
        workflow_permissions: { contents: "read" },
        job_permissions: [["publish", "write-all"]]
      }
    })
  });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, "workflow_job_write_all_permissions");
  assert.equal(findings[0].job, "publish");
  assert.equal(findings[0].manualReviewRequired, true);
});

test("workflow security exposure reports parser unavailability instead of treating it as clean", () => {
  const findings = inspectWorkflowSecurityExposure(
    [{ path: ".github/workflows/unreadable.yml", source: "fixture" }],
    { extractPosture: () => ({ available: false, detail: "yaml_parser_missing" }) }
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0].unavailable, true);
  assert.equal(findings[0].detail, "yaml_parser_missing");
});

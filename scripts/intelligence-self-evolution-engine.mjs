/**
 * Read-only capability inventory and self-evolution backlog planner.
 * This module never edits source files, reads secrets, or calls external services.
 * It turns repository evidence into deterministic, testable improvement candidates.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, extname, basename, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { planNextSelfEvolutionMission } from "./intelligence-self-evolution-mission-planner.mjs";

const SOURCE_ROOTS = Object.freeze([
  "scripts", "src", "components", "modules", "pages", "social",
  "nexus", "ai", "ai-singer", "engine", "music-studio", "studio", "assets/js", "public/js"
]);
const ENTRY_FILES = Object.freeze([
  "index.html", "music-studio.html", "worker.js", "instrument-sampler.js"
]);
const SOURCE_EXTENSIONS = new Set([".mjs", ".js", ".cjs", ".py"]);
const TEST_SUFFIX = /(?:\.test|\.spec|[-_]test)$/i;
const EXCLUDED_DIRS = new Set(["node_modules", "vendor", "dist", "build", "coverage", ".git", ".next", ".cache"]);
const MAX_SOURCE_FILES = 3000;
const MAX_TEST_FILES = 5000;
const MAX_DEPTH = 8;

const CORE_REQUIREMENTS = Object.freeze([
  { id: "diagnosis", path: "scripts/intelligence-github-native-tick.mjs", capability: "diagnostics" },
  { id: "mission_queue", path: "scripts/intelligence-github-native-queue.mjs", capability: "orchestration" },
  { id: "repair_executor", path: "scripts/intelligence-github-native-repair-runner.mjs", capability: "repair" },
  { id: "independent_verifier", path: ".github/workflows/intelligence-github-native-pr-verifier.yml", capability: "verification" },
  { id: "scheduled_repair", path: ".github/workflows/intelligence-github-native-bounded-repair.yml", capability: "autonomy" },
  { id: "scheduled_diagnosis", path: ".github/workflows/intelligence-github-native.yml", capability: "autonomy" }
]);

function classifyCapability(path) {
  const value = path.toLowerCase();
  if (/diagnos|diagnostic|health|scan/.test(value)) return "diagnostics";
  if (/repair|patch|remediat/.test(value)) return "repair";
  if (/queue|mission|orchestrat|runner|agent/.test(value)) return "orchestration";
  if (/security|policy|auth|permission|verifier/.test(value)) return "security_and_verification";
  if (/budget|quota|billing|cost/.test(value)) return "quota_management";
  if (/deploy|release|workflow|worker/.test(value)) return "deployment";
  if (/music|audio|instrument|studio/.test(value)) return "music_and_studio";
  if (/social|nexus|community/.test(value)) return "social_and_community";
  if (/index\.html|pages|components|assets\/js/.test(value)) return "application_experience";
  return "general";
}

function isTestFile(path) {
  const name = basename(path);
  const stem = name.replace(/\.[^.]+$/, "");
  return /^test[-_]/i.test(stem) || TEST_SUFFIX.test(stem);
}

export function testTargetPathForSource(path) {
  if (typeof path !== "string" || !/^(?:scripts|ai-singer|engine)\//.test(path)) return null;
  const extension = extname(path).toLowerCase();
  if (extension === ".py") {
    const filename = basename(path);
    return join(dirname(path), "test_" + filename.replace(/-/g, "_"));
  }
  if (![".mjs", ".js", ".cjs"].includes(extension)) return null;
  return path.slice(0, -extension.length) + ".test" + extension;
}

function hasSubstantiveTestEvidence(root, testPath) {
  let source;
  try { source = readFileSync(join(root, testPath), "utf8"); }
  catch { return false; }
  if (!source.trim()) return false;
  if (testPath.toLowerCase().endsWith(".py")) {
    return /^\s*(?:async\s+)?def\s+test_[A-Za-z0-9_]+\s*\(/m.test(source);
  }
  return /\b(?:test|it)\s*(?:\.\s*[A-Za-z_$][A-Za-z0-9_$]*)?\s*\(/.test(source);
}

function pairedTestCandidates(path) {
  const extension = extname(path);
  const stem = path.slice(0, -extension.length);
  const candidates = [
    stem + ".test.mjs", stem + ".test.js", stem + ".spec.mjs",
    stem + ".spec.js", stem + ".test.cjs", stem + ".test.py"
  ];
  if (extension.toLowerCase() === ".py" && /^(?:scripts|ai-singer|engine)\//.test(path)) {
    candidates.push(join(dirname(path), "test_" + basename(path).replace(/-/g, "_")));
  }
  return candidates;
}

function walkSources(root, rootPath, files, depth = 0) {
  if (depth > MAX_DEPTH || files.length >= MAX_SOURCE_FILES || !existsSync(root)) return;
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); }
  catch { return; }
  for (const entry of entries) {
    if (files.length >= MAX_SOURCE_FILES) return;
    if (entry.name.startsWith(".") || EXCLUDED_DIRS.has(entry.name)) continue;
    const absolute = join(root, entry.name);
    if (entry.isDirectory()) walkSources(absolute, rootPath, files, depth + 1);
    else if (entry.isFile()) {
      const path = relative(rootPath, absolute).split("\\").join("/");
      if (SOURCE_EXTENSIONS.has(extname(path).toLowerCase()) && !isTestFile(path)) files.push(path);
    }
  }
}

function walkTestFiles(root, rootPath, files, depth = 0) {
  if (depth > MAX_DEPTH || files.length >= MAX_TEST_FILES || !existsSync(root)) return;
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); }
  catch { return; }
  for (const entry of entries) {
    if (files.length >= MAX_TEST_FILES) return;
    if (entry.name.startsWith(".") || EXCLUDED_DIRS.has(entry.name)) continue;
    const absolute = join(root, entry.name);
    if (entry.isDirectory()) walkTestFiles(absolute, rootPath, files, depth + 1);
    else if (entry.isFile()) {
      const path = relative(rootPath, absolute).split("\\").join("/");
      if (SOURCE_EXTENSIONS.has(extname(path).toLowerCase()) && isTestFile(path)) files.push(path);
    }
  }
}

function collectAggregateTestCoverage(root, testFiles, sourceSet) {
  const covered = new Set();
  const importPattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s*)["']([^"']+)["']/g;
  const extensions = [".mjs", ".js", ".cjs", ".py"];
  for (const testPath of testFiles) {
    if (!hasSubstantiveTestEvidence(root, testPath)) continue;
    let source;
    try { source = readFileSync(join(root, testPath), "utf8"); }
    catch { continue; }
    importPattern.lastIndex = 0;
    for (const match of source.matchAll(importPattern)) {
      const specifier = match[1];
      if (!specifier.startsWith(".")) continue;
      const absolute = resolve(root, dirname(testPath), specifier);
      const candidates = [absolute, ...extensions.map(extension => absolute + extension),
        ...extensions.map(extension => join(absolute, "index" + extension))];
      for (const candidate of candidates) {
        const relativePath = relative(root, candidate).split("\\").join("/");
        if (sourceSet.has(relativePath)) covered.add(relativePath);
      }
    }
  }
  return covered;
}

function workflowSignals(path) {
  if (!existsSync(path)) return { exists: false, scheduled: false, cron: [] };
  const source = readFileSync(path, "utf8");
  const cron = [...source.matchAll(/cron:\s*["']([^"']+)["']/g)].map(match => match[1]);
  return { exists: true, scheduled: /\bschedule\s*:/.test(source), cron, intentionallyPaused: /^\s*#\s*INTELLIGENCE_AUTONOMY_PAUSED\b/m.test(source) };
}

export function buildIntelligenceSelfEvolutionAssessment({ root = process.cwd() } = {}) {
  const files = [];
  for (const directory of SOURCE_ROOTS) walkSources(join(root, directory), root, files);
  for (const path of ENTRY_FILES) {
    if (existsSync(join(root, path)) && !files.includes(path)) files.push(path);
  }
  files.sort();

  const sourceSet = new Set(files);
  const testFiles = [];
  for (const directory of SOURCE_ROOTS) walkTestFiles(join(root, directory), root, testFiles);
  const aggregateTestCoverage = collectAggregateTestCoverage(root, testFiles, sourceSet);
  const capabilities = new Map();
  const uncovered = [];
  for (const path of files) {
    const capability = classifyCapability(path);
    capabilities.set(capability, (capabilities.get(capability) || 0) + 1);
    const hasTest = pairedTestCandidates(path).some(candidate =>
      existsSync(join(root, candidate)) && hasSubstantiveTestEvidence(root, candidate)) ||
      aggregateTestCoverage.has(path);
    if (!hasTest && /^(?:scripts|ai-singer|engine)\//.test(path)) {
      let sourceHasExports = false;
      let deterministicPythonStaticContract = false;
      let deterministicStaticSourceContract = false;
      try {
        const source = readFileSync(join(root, path), "utf8");
        sourceHasExports = /^[\t ]*export(?:\s|\{|\*)/m.test(source);
        deterministicStaticSourceContract = path.endsWith(".mjs") && !sourceHasExports;
        if (path.endsWith(".py") && Buffer.byteLength(source, "utf8") <= 512 * 1024) {
          const declarations = [...source.matchAll(/^(?:async\s+def|def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/gm)]
            .map(match => match[1]).filter(name => !name.startsWith("_"));
          deterministicPythonStaticContract = declarations.length >= 1 && declarations.length <= 24 &&
            new Set(declarations).size === declarations.length;
        }
      } catch {}
      uncovered.push({
        path, capability, sourceHasExports, deterministicPythonStaticContract, deterministicStaticSourceContract,
        priority: /intelligence-(?:github-native|self-improvement|repair|mission)/i.test(path) ? "high" : "medium"
      });
    }
  }

  const missingCore = CORE_REQUIREMENTS.filter(item => !existsSync(join(root, item.path)));
  const diagnosisWorkflow = workflowSignals(join(root, ".github/workflows/intelligence-github-native.yml"));
  const repairWorkflow = workflowSignals(join(root, ".github/workflows/intelligence-github-native-bounded-repair.yml"));
  const scheduleGaps = [];
  if ((!diagnosisWorkflow.scheduled && !diagnosisWorkflow.intentionallyPaused) ||\n      (diagnosisWorkflow.scheduled && !diagnosisWorkflow.cron.includes("20 * * * *"))) {
    scheduleGaps.push({ id: "hourly_diagnosis_schedule", priority: "high", reason: "Expected hourly GitHub-native diagnosis schedule is missing or changed." });
  }
  if ((!repairWorkflow.scheduled && !repairWorkflow.intentionallyPaused) ||\n      (repairWorkflow.scheduled && !repairWorkflow.cron.includes("47 * * * *"))) {
    scheduleGaps.push({ id: "hourly_repair_schedule", priority: "high", reason: "Expected hourly bounded repair schedule is missing or changed." });
  }

  const backlog = [
    ...missingCore.map(item => ({
      id: "restore_" + item.id, capability: item.capability, priority: "critical",
      evidence: "Required autonomy component is absent: " + item.path,
      objective: "Restore the missing component with focused regression tests."
    })),
    ...scheduleGaps.map(item => ({
      id: item.id, capability: "autonomy", priority: item.priority,
      evidence: item.reason,
      objective: "Restore the expected scheduled GitHub-native lifecycle and verify it with workflow policy tests."
    })),
    ...uncovered.sort((a, b) => (a.priority === "high" ? -1 : 1) - (b.priority === "high" ? -1 : 1) || a.path.localeCompare(b.path))
      .map(item => {
        const targetPath = testTargetPathForSource(item.path);
        return {
          id: "test_coverage_" + createHash("sha256").update(item.path).digest("hex").slice(0, 12),
          capability: item.capability, priority: item.priority,
          ...(targetPath ? { targetPath } : {}),
          sourcePath: item.path,
          sourceHasExports: item.sourceHasExports === true,
          ...(item.deterministicPythonStaticContract === true ? { deterministicPythonStaticContract: true } : {}),
          ...(item.deterministicStaticSourceContract === true ? { deterministicStaticSourceContract: true } : {}),
          evidence: "No conventionally paired test file was found for " + item.path,
          objective: "Add focused tests for the observed public contracts of " + item.path + "."
        };
      })
  ];

  const summary = {
    sourceFiles: files.length,
    scanComplete: files.length < MAX_SOURCE_FILES,
    capabilityCount: capabilities.size,
    missingCoreComponents: missingCore.length,
    uncoveredScriptModules: uncovered.length,
    uncoveredTestableModules: uncovered.length,
    scheduledDiagnosis: diagnosisWorkflow,
    scheduledRepair: repairWorkflow,
    backlogItems: backlog.length
  };
  const digest = createHash("sha256").update(JSON.stringify({ files, summary, backlog })).digest("hex");
  return {
    schemaVersion: 1,
    mode: "read_only_self_evolution_assessment",
    generatedAt: new Date().toISOString(),
    digest,
    summary,
    capabilities: Object.fromEntries([...capabilities.entries()].sort(([a], [b]) => a.localeCompare(b))),
    coreRequirements: CORE_REQUIREMENTS.map(item => ({ ...item, present: sourceSet.has(item.path) || existsSync(join(root, item.path)) })),
    // Keep every discovered candidate visible to the durable planner. Truncating
    // this list before exclusion caused permanent starvation: once the first
    // 40 items were completed, candidates after the cutoff were never reachable.
    backlog,
    missionPlan: planNextSelfEvolutionMission(backlog, { assessmentDigest: digest }),
    guardrails: {
      sourceMutation: false,
      networkAccess: false,
      secretAccess: false,
      automaticCoreControlPlaneEdits: false,
      evidenceRequired: true,
      eachImprovementRequiresTests: true
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = buildIntelligenceSelfEvolutionAssessment();
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}

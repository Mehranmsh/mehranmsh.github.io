/**
 * Read-only capability inventory and self-evolution backlog planner.
 * This module never edits source files, reads secrets, or calls external services.
 * It turns repository evidence into deterministic, testable improvement candidates.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, extname, basename, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { planNextSelfEvolutionMission } from "./intelligence-self-evolution-mission-planner.mjs";
import { isAllowedInspectionPath, isTestSourcePath } from "./intelligence-patch-policy.mjs";

// Inventory the repository rather than a hand-maintained directory shortlist.
// Hidden/control-plane and generated directories remain excluded by the walker.
const SOURCE_ROOTS = Object.freeze(["."]);
const ENTRY_FILES = Object.freeze([
  "index.html", "music-studio.html", "worker.js", "instrument-sampler.js"
]);
const SOURCE_EXTENSIONS = new Set([".mjs", ".js", ".cjs", ".py"]);
const TEST_SUFFIX = /(?:\.test|\.spec|[-_]test)$/i;
const EXCLUDED_DIRS = new Set(["node_modules", "vendor", "dist", "build", "coverage", ".git", ".next", ".cache"]);
// Inventory all eligible repository source and test files. The walker is
// iterative (not recursive) so repository depth and file count do not silently
// truncate the assessment. Generated/dependency directories remain excluded.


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


export function testTargetPathForSource(path) {
  if (typeof path !== "string" || !path || path.startsWith("/") ||
      path.split("/").some(part => !part || part === "." || part === "..")) return null;
  const extension = extname(path).toLowerCase();
  // The current isolated executor runs Node's test runner. Python targets remain
  // manual-review until a Python-specific isolated test lane exists.
  if (![".mjs", ".js", ".cjs"].includes(extension)) return null;
  return path.slice(0, -extension.length) + ".test" + extension;
}

function pairedTestCandidates(path) {
  const extension = extname(path);
  const stem = path.slice(0, -extension.length);
  return [
    stem + ".test.mjs", stem + ".test.js", stem + ".test.cjs", stem + ".test.py",
    stem + ".spec.mjs", stem + ".spec.js", stem + ".spec.cjs", stem + ".spec.py"
  ];
}

function recordScanError(scan, rootPath, absolute, error, operation = "readdir") {
  scan.readErrors.push({
    path: relative(rootPath, absolute).split("\\").join("/") || ".",
    operation,
    error: String(error?.code || error?.message || "read_failed").slice(0, 100)
  });
}

function walkMatchingFiles(root, rootPath, files, scan, predicate) {
  const pending = [root];
  while (pending.length) {
    const directory = pending.pop();
    if (!existsSync(directory)) continue;
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true })
        .sort((a, b) => b.name.localeCompare(a.name));
    } catch (error) {
      recordScanError(scan, rootPath, directory, error);
      continue;
    }
    for (const entry of entries) {
      if (entry.name === ".git" || EXCLUDED_DIRS.has(entry.name)) continue;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) {
        pending.push(absolute);
      } else if (entry.isFile()) {
        const path = relative(rootPath, absolute).split("\\").join("/");
        if (predicate(path)) files.push(path);
      }
      // Symlinks and special files are intentionally not followed.
    }
  }
}

function walkSources(root, rootPath, files, scan) {
  walkMatchingFiles(root, rootPath, files, scan,
    path => SOURCE_EXTENSIONS.has(extname(path).toLowerCase()) && isAllowedInspectionPath(path) && !isTestSourcePath(path));
}

function walkTestFiles(root, rootPath, files, scan) {
  walkMatchingFiles(root, rootPath, files, scan,
    path => SOURCE_EXTENSIONS.has(extname(path).toLowerCase()) && isAllowedInspectionPath(path) && isTestSourcePath(path));
}

function isRegularInspectionFile(root, candidate, testScan) {
  if (!isAllowedInspectionPath(candidate)) return false;
  try {
    const stat = lstatSync(join(root, candidate));
    return stat.isFile() && !stat.isSymbolicLink();
  } catch (error) {
    if (error?.code !== "ENOENT") {
      recordScanError(testScan, root, join(root, candidate), error, "lstat");
    }
    return false;
  }
}

function collectAggregateTestCoverage(root, testFiles, sourceSet, testScan) {
  const covered = new Set();
  const importPattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s*)["']([^"']+)["']/g;
  const extensions = [".mjs", ".js", ".cjs", ".py"];
  for (const testPath of testFiles) {
    let source;
    try { source = readFileSync(join(root, testPath), "utf8"); }
    catch (error) {
      recordScanError(testScan, root, join(root, testPath), error, "readFile");
      continue;
    }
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

function workflowSignals(path, root, scan) {
  if (!existsSync(path)) return { exists: false, scheduled: false, cron: [] };
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      recordScanError(scan, root, path, new Error("workflow_not_regular_file"), "lstat");
      return { exists: true, scheduled: false, cron: [] };
    }
    const source = readFileSync(path, "utf8");
    const cron = [...source.matchAll(/cron:\s*["']([^"']+)["']/g)].map(match => match[1]);
    return { exists: true, scheduled: /\bschedule\s*:/.test(source), cron };
  } catch (error) {
    recordScanError(scan, root, path, error, "readFile");
    return { exists: true, scheduled: false, cron: [] };
  }
}

export function buildIntelligenceSelfEvolutionAssessment({ root = process.cwd() } = {}) {
  const files = [];
  const sourceScan = { readErrors: [], truncated: false };
  for (const directory of SOURCE_ROOTS) walkSources(join(root, directory), root, files, sourceScan);
  for (const path of ENTRY_FILES) {
    if (isRegularInspectionFile(root, path, sourceScan) && !files.includes(path)) files.push(path);
  }
  files.sort();

  const sourceSet = new Set(files);
  const testFiles = [];
  const testScan = { readErrors: [], truncated: false };
  for (const directory of SOURCE_ROOTS) walkTestFiles(join(root, directory), root, testFiles, testScan);
  const aggregateTestCoverage = collectAggregateTestCoverage(root, testFiles, sourceSet, testScan);
  const capabilities = new Map();
  const uncovered = [];
  for (const path of files) {
    const capability = classifyCapability(path);
    capabilities.set(capability, (capabilities.get(capability) || 0) + 1);
    const hasTest = pairedTestCandidates(path).some(candidate => isRegularInspectionFile(root, candidate, testScan)) ||
      aggregateTestCoverage.has(path);
    if (!hasTest) {
      let sourceHasExports = false;
      let sourceSha256 = "";
      try {
        const source = readFileSync(join(root, path));
        sourceSha256 = createHash("sha256").update(source).digest("hex");
        sourceHasExports = /^[\t ]*export(?:\s|\{|\*)/m.test(source.toString("utf8"));
      } catch (error) {
        recordScanError(sourceScan, root, join(root, path), error, "readFile");
      }
      uncovered.push({
        id: "test_coverage_" + createHash("sha256").update(path + "\\0" + sourceSha256).digest("hex").slice(0, 12),
        path, capability, sourceHasExports, sourceSha256,
        priority: /intelligence-(?:github-native|self-improvement|repair|mission)/i.test(path) ? "high" : "medium"
      });
    }
  }

  const missingCore = CORE_REQUIREMENTS.filter(item => !existsSync(join(root, item.path)));
  const diagnosisWorkflow = workflowSignals(join(root, ".github/workflows/intelligence-github-native.yml"), root, sourceScan);
  const repairWorkflow = workflowSignals(join(root, ".github/workflows/intelligence-github-native-bounded-repair.yml"), root, sourceScan);
  const scheduleGaps = [];
  if (!diagnosisWorkflow.scheduled || !diagnosisWorkflow.cron.includes("20 * * * *")) {
    scheduleGaps.push({ id: "hourly_diagnosis_schedule", priority: "high", reason: "Expected hourly GitHub-native diagnosis schedule is missing or changed." });
  }
  if (!repairWorkflow.scheduled || !repairWorkflow.cron.includes("40 * * * *")) {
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
          id: item.id,
          capability: item.capability, priority: item.priority,
          ...(targetPath ? { targetPath } : {}),
          sourcePath: item.path,
          sourceHasExports: item.sourceHasExports === true,
          sourceSha256: item.sourceSha256,
          evidence: "No conventionally paired test file was found for " + item.path,
          objective: "Add focused tests for the observed public contracts of " + item.path + "."
        };
      })
  ];

  const summary = {
    sourceFiles: files.length,
    scanComplete: !sourceScan.truncated && !testScan.truncated &&
      sourceScan.readErrors.length === 0 && testScan.readErrors.length === 0,
    sourceScanTruncated: sourceScan.truncated,
    testScanTruncated: testScan.truncated,
    sourceScanReadErrors: sourceScan.readErrors.length,
    testScanReadErrors: testScan.readErrors.length,
    capabilityCount: capabilities.size,
    missingCoreComponents: missingCore.length,
    uncoveredScriptModules: uncovered.length,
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

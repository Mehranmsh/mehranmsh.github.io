const MAX_CRITERIA = 8;
const MAX_EVIDENCE_PER_CRITERION = 5;
const PATH_PATTERN = /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*){0,5}$/;
const OPERATORS = new Set(["exists", "equals", "not_equals", "gte", "lte", "includes", "min_items"]);

// Evidence paths are contracts owned by the executor, not free-form model output.
// Unknown paths are rejected during planning so a package cannot finish all tasks
// and then become permanently attention_required because its evidence is uncheckable.
const EVIDENCE_PATHS_BY_ACTION = Object.freeze({
  service_health_report: new Set(["type", "generatedAt", "worker", "database", "scheduler", "scope"]),
  repository_quality_check: new Set(["type", "generatedAt", "repository", "defaultBranch", "openIssues", "lastPushedAt", "latestCommit", "latestCommitAt", "scope"]),
  source_security_audit: new Set(["type", "generatedAt", "summary", "summary.checks", "summary.passed", "summary.failed", "summary.status", "checks", "limitations"]),
  inspect_repository: new Set(["type", "generatedAt", "summary", "summary.filesInspected", "summary.totalBytes", "files", "analysis", "analysis.summary", "analysis.findings", "analysis.limitations", "limitations"]),
  run_repository_tests: new Set(["type", "generatedAt", "baseSha", "tests", "tests.total", "tests.passed", "tests.failed", "passed", "summary"]),
  propose_code_patch: new Set(["type", "generatedAt", "requestId", "requestHash", "proposalId", "path", "artifactSha256", "diffSha256", "status", "baseSha", "targetPath", "validationMode", "summary"])
});
const isAllowedEvidencePath = (actionType, path) =>
  EVIDENCE_PATHS_BY_ACTION[actionType]?.has(path) === true;

export function getIntelligenceAcceptanceEvidenceContract() {
  return Object.fromEntries(Object.entries(EVIDENCE_PATHS_BY_ACTION).map(([actionType, paths]) => [actionType, [...paths]]));
}
const own = (value, key) => value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, key);

// Classifies persisted report shape without treating missing fields as proof of failure.
// This is diagnostic only: it never creates criteria or changes package state.
export function classifyIntelligenceObjectiveReportShape(reportJson) {
  if (reportJson == null || (typeof reportJson === "string" && !reportJson.trim())) {
    return "report_missing";
  }
  let report;
  try {
    report = typeof reportJson === "string" ? JSON.parse(reportJson) : reportJson;
  } catch {
    return "invalid_report_json";
  }
  if (!report || typeof report !== "object" || Array.isArray(report)) return "invalid_report_json";
  if (!own(report, "objectiveVerification")) return "objective_verification_missing";
  const verification = report.objectiveVerification;
  if (!verification || typeof verification !== "object" || Array.isArray(verification)) {
    return "objective_verification_invalid";
  }
  if (!own(verification, "reason")) return "reason_missing";
  if (verification.reason === "not_recorded") return "reason_explicit_not_recorded";
  if (typeof verification.reason !== "string" || !verification.reason.trim()) return "reason_invalid";
  return "reason_present";
}


function readPath(value, path) {
  let current = value;
  for (const part of path.split(".")) {
    if (!own(current, part)) return { found: false, value: undefined };
    current = current[part];
  }
  return { found: true, value: current };
}

function compare(actual, operator, expected) {
  if (operator === "exists") return actual !== undefined && actual !== null;
  if (operator === "equals") return actual === expected;
  if (operator === "not_equals") return actual !== expected;
  if (operator === "gte") return typeof actual === "number" && typeof expected === "number" && actual >= expected;
  if (operator === "lte") return typeof actual === "number" && typeof expected === "number" && actual <= expected;
  if (operator === "includes") return typeof actual === "string" && typeof expected === "string" ? actual.includes(expected) : Array.isArray(actual) && actual.includes(expected);
  if (operator === "min_items") return Array.isArray(actual) && Number.isInteger(expected) && expected >= 0 && actual.length >= expected;
  return false;
}

export function normalizeIntelligenceAcceptanceCriteria(criteria, tasks) {
  if (!Array.isArray(criteria) || criteria.length < 1 || criteria.length > MAX_CRITERIA || !Array.isArray(tasks)) {
    return { valid: false, reason: "acceptance_criteria_required" };
  }
  const sourceTaskId = task => {
    if (typeof task?.taskId === "string" && task.taskId) return task.taskId;
    try {
      const payload = typeof task?.action_payload === "string" ? JSON.parse(task.action_payload) : task?.action_payload;
      if (typeof payload?.sourceTaskId === "string" && payload.sourceTaskId) return payload.sourceTaskId;
    } catch {}
    return String(task?.id || "");
  };
  const taskIds = new Set(tasks.map(sourceTaskId).filter(Boolean));
  const taskActionTypes = new Map(tasks.map(task => {
    let actionType = typeof task?.actionType === "string" ? task.actionType :
      typeof task?.action_type === "string" ? task.action_type : "";
    if (!actionType) {
      try {
        const payload = typeof task?.action_payload === "string" ? JSON.parse(task.action_payload) : task?.action_payload;
        actionType = typeof payload?.actionType === "string" ? payload.actionType : "";
      } catch {}
    }
    return [sourceTaskId(task), actionType];
  }).filter(([id]) => id));
  const ids = new Set();
  const normalized = [];
  for (const item of criteria) {
    const id = typeof item?.id === "string" ? item.id.trim() : "";
    const description = typeof item?.description === "string" ? item.description.trim() : "";
    if (!/^[a-zA-Z0-9._:-]{1,60}$/.test(id) || ids.has(id) || !description || description.length > 300 ||
        !Array.isArray(item.evidence) || item.evidence.length < 1 || item.evidence.length > MAX_EVIDENCE_PER_CRITERION) {
      return { valid: false, reason: "acceptance_criterion_shape_invalid" };
    }
    ids.add(id);
    const evidence = [];
    for (const entry of item.evidence) {
      const taskId = typeof entry?.taskId === "string" ? entry.taskId : "";
      const path = typeof entry?.path === "string" ? entry.path : "";
      const operator = typeof entry?.operator === "string" ? entry.operator : "";
      const hasExpected = Object.hasOwn(entry || {}, "expected");
      const expected = entry?.expected;
      if (!taskIds.has(taskId) || !PATH_PATTERN.test(path) || !isAllowedEvidencePath(taskActionTypes.get(taskId), path) || !OPERATORS.has(operator) ||
          (operator !== "exists" && (!hasExpected || !["string", "number", "boolean"].includes(typeof expected))) ||
          (["gte", "lte", "min_items"].includes(operator) && typeof expected !== "number") ||
          (operator === "min_items" && (!Number.isInteger(expected) || expected < 0))) {
        return { valid: false, reason: "acceptance_evidence_invalid" };
      }
      evidence.push({ taskId, path, operator, ...(operator === "exists" ? {} : { expected }) });
    }
    normalized.push({ id, description, evidence });
  }
  return { valid: true, criteria: normalized };
}


const DETERMINISTIC_ACCEPTANCE_EVIDENCE = Object.freeze({
  service_health_report: [
    { path: "worker", operator: "equals", expected: "online" },
    { path: "database", operator: "equals", expected: true }
  ],
  repository_quality_check: [
    { path: "repository", operator: "equals", expected: "Mehranmsh/mehranmsh.github.io" },
    { path: "latestCommit", operator: "exists" }
  ],
  source_security_audit: [
    { path: "summary.status", operator: "equals", expected: "passed" },
    { path: "summary.failed", operator: "equals", expected: 0 }
  ],
  inspect_repository: [
    { path: "summary.filesInspected", operator: "gte", expected: 1 }
  ],
  run_repository_tests: [
    { path: "tests.failed", operator: "equals", expected: 0 },
    { path: "passed", operator: "equals", expected: true }
  ]
});

// Acceptance evidence is derived from executor-owned report contracts, never
// generated by the model. Optional patch proposals do not gate mission completion.
export function buildIntelligenceAcceptanceCriteria(tasks) {
  if (!Array.isArray(tasks) || tasks.length < 1) {
    return { valid: false, reason: "acceptance_tasks_required" };
  }
  const criteria = [];
  for (let index = 0; index < tasks.length; index++) {
    const task = tasks[index];
    const actionType = typeof task?.actionType === "string" ? task.actionType : "";
    if (actionType === "propose_code_patch") continue;
    const evidence = DETERMINISTIC_ACCEPTANCE_EVIDENCE[actionType];
    if (!evidence) return { valid: false, reason: "acceptance_action_unsupported" };
    const taskId = typeof task?.taskId === "string" ? task.taskId : "";
    criteria.push({
      id: "task-" + (index + 1),
      description: "Verify the completed " + actionType.replace(/_/g, " ") + " task using its executor report",
      evidence: evidence.map(item => ({ taskId, ...item }))
    });
  }
  if (!criteria.length) return { valid: false, reason: "acceptance_required_task_missing" };
  return normalizeIntelligenceAcceptanceCriteria(criteria, tasks);
}

// Read-only candidate assessment for legacy packages whose original scope omitted
// acceptance criteria. A candidate is safe only when criteria can be derived from
// the executor-owned action contracts and every criterion already passes against
// persisted completed-task reports. This function never mutates package data.
export function assessLegacyObjectiveBackfillCandidate(tasks) {
  if (!Array.isArray(tasks) || tasks.length < 1) {
    return { eligible: false, reason: "acceptance_tasks_required", passed: 0, total: 0 };
  }
  const normalizedTasks = tasks.map(task => {
    let payload = task?.action_payload;
    if (typeof payload === "string") {
      try { payload = JSON.parse(payload); } catch { payload = null; }
    }
    return {
      ...task,
      taskId: typeof task?.taskId === "string" && task.taskId ? task.taskId
        : typeof payload?.sourceTaskId === "string" && payload.sourceTaskId ? payload.sourceTaskId
        : String(task?.id || ""),
      actionType: typeof task?.actionType === "string" ? task.actionType
        : typeof task?.action_type === "string" ? task.action_type : ""
    };
  });
  const built = buildIntelligenceAcceptanceCriteria(normalizedTasks);
  if (!built.valid) {
    return { eligible: false, reason: built.reason, passed: 0, total: 0 };
  }
  const verification = verifyIntelligenceObjective(built.criteria, normalizedTasks);
  return {
    eligible: verification.verified,
    reason: verification.reason,
    passed: verification.passed,
    total: verification.total,
    ...(verification.verified ? { criteria: built.criteria } : {})
  };
}

export function verifyIntelligenceObjective(criteria, tasks) {
  const normalized = normalizeIntelligenceAcceptanceCriteria(criteria, tasks);
  if (!normalized.valid) {
    return { verified: false, status: "attention_required", criteria: [], passed: 0, total: 0, reason: normalized.reason };
  }
  const taskById = new Map(tasks.map(task => {
    let sourceId = typeof task?.taskId === "string" ? task.taskId : "";
    if (!sourceId) {
      try {
        const payload = typeof task?.action_payload === "string" ? JSON.parse(task.action_payload) : task?.action_payload;
        sourceId = typeof payload?.sourceTaskId === "string" ? payload.sourceTaskId : "";
      } catch {}
    }
    return [sourceId || String(task?.id || ""), task];
  }));
  let passed = 0;
  const results = normalized.criteria.map(criterion => {
    const evidence = criterion.evidence.map(item => {
      const task = taskById.get(item.taskId);
      if (!task || task.status !== "completed") {
        return { taskId: item.taskId, path: item.path, passed: false, reason: "verification_task_not_completed" };
      }
      let report;
      try { report = JSON.parse(String(task.result_text || task.result || "")); }
      catch { return { taskId: item.taskId, path: item.path, passed: false, reason: "verification_report_invalid" }; }
      const found = readPath(report, item.path);
      const ok = found.found && compare(found.value, item.operator, item.expected);
      return { taskId: item.taskId, path: item.path, passed: ok, reason: ok ? "evidence_verified" : "evidence_mismatch" };
    });
    const verified = evidence.every(item => item.passed);
    if (verified) passed++;
    return { id: criterion.id, description: criterion.description, verified, evidence };
  });
  const verified = passed === normalized.criteria.length;
  return {
    verified,
    status: verified ? "completed" : "attention_required",
    criteria: results,
    passed,
    total: results.length,
    reason: verified ? "all_acceptance_criteria_verified" : "acceptance_criteria_unproven"
  };
}

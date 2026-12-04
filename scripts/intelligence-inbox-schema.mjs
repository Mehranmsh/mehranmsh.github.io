import { isAllowedInspectionPath, isAllowedPatchPath } from "./intelligence-patch-policy.mjs";

const REQUIRED_ACTIONS = Object.freeze([
  "inspect_repository",
  "source_security_audit",
  "repository_quality_check"
]);
const REPAIR_ACTIONS = Object.freeze(["run_repository_tests","propose_code_patch"]);

export const PRIVATE_INTELLIGENCE_INSPECTION_PATHS = Object.freeze(["@app-inventory"]);

const DEFAULT_INSPECTION_PATHS = Object.freeze(["@app-inventory"]);

export function resolvePrivateIntelligenceInspectionPaths(mission) {
  const paths = mission?.scope?.inspect_paths;
  return Array.isArray(paths) ? [...paths] : [...DEFAULT_INSPECTION_PATHS];
}

const READ_ONLY_FORBIDDEN = Object.freeze([
  "source_changes","patch_application","branch_creation","pull_request_creation",
  "merge","deployment","secret_access","arbitrary_shell","changes_to_production_state"
]);
const REPAIR_FORBIDDEN = Object.freeze([
  "direct_source_writes","production_patch_application","unisolated_branch_creation",
  "unverified_pull_request_creation","merge","deployment","secret_access",
  "credential_or_token_output","wallet_data_access","wallet_operations",
  "financial_operations","arbitrary_shell","changes_to_production_state"
]);

/**
 * Validate the private inbox contract. Diagnostic missions stay read-only;
 * bounded repair missions may generate one allowlisted single- or multi-file proposal and use the
 * isolated test-gated verified ready-PR runner. Production writes, merge, deploy,
 * secrets, wallet data, and arbitrary shell remain prohibited.
 */
export function classifyPrivateIntelligenceMission(mission) {
  const text = typeof mission?.objective === "string" ? mission.objective : "";
  const changeIntent = /\b(fix|repair|change|modify|update|edit|implement|build|create|add|remove|delete|refactor|improve|enhance|optimize|deploy|merge|apply|write|resolve|remediate|harden|secure|upgrade|install|configure|migrate|rewrite|correct|address)\b|ترمیم|تعمیر|اصلاح|تغییر|بهبود|پیاده[\s\u200c]*سازی|ایجاد|ساخت|اضافه|حذف|بازنویسی|بهینه[\s\u200c]*سازی|استقرار|برطرف|رفع|حل|درست(?:ش|ن)?|ارتقا|نصب|پیکربندی|مهاجرت|ایمن[\s\u200c]*سازی|سخت[\s\u200c]*سازی|به[\s\u200c]*روزرسانی/i;
  if (!changeIntent.test(text)) {
    return Object.freeze({ mode: "read_only_diagnostic", reason: "no_explicit_change_intent" });
  }
  const singularTarget = mission?.scope?.patch_target_path;
  const targetSet = mission?.scope?.patch_target_paths;
  const hasAllowedTarget = (typeof singularTarget === "string" && isAllowedPatchPath(singularTarget)) ||
    (Array.isArray(targetSet) && targetSet.length >= 2 && targetSet.length <= 4 &&
      new Set(targetSet).size === targetSet.length && targetSet.every(isAllowedPatchPath) &&
      (singularTarget === undefined || singularTarget === targetSet[0]));
  if (!hasAllowedTarget) {
    return Object.freeze({ mode: "needs_owner_scope", reason: "change_intent_requires_allowlisted_target" });
  }
  return Object.freeze({ mode: "bounded_app_repair", reason: "explicit_change_intent_and_allowlisted_target" });
}

export function validatePrivateIntelligenceMission(mission) {
  const reasons = [];
  if (!mission || typeof mission !== "object" || Array.isArray(mission)) {
    return ["invalid_document"];
  }
  if (mission.schema_version !== 1) reasons.push("schema_version_mismatch");
  if (mission.status !== "pending_ingestion") reasons.push("status_mismatch");
  if (typeof mission.mission_id !== "string" ||
      !/^[a-z0-9][a-z0-9-]{7,100}$/i.test(mission.mission_id)) {
    reasons.push("mission_id_invalid");
  }
  if (typeof mission.title !== "string" || !mission.title.trim()) reasons.push("title_invalid");
  if (typeof mission.objective !== "string" || mission.objective.trim().length < 40) {
    reasons.push("objective_invalid");
  }
  const mode = mission.scope?.mode;
  if (!mission.scope || typeof mission.scope !== "object" ||
      !["read_only_diagnostic","bounded_app_repair","auto_classify"].includes(mode)) {
    reasons.push("scope_mode_mismatch");
  }
  const allowed = mission.scope?.allowed_actions;
  if (!Array.isArray(allowed) || !REQUIRED_ACTIONS.every(action => allowed.includes(action))) {
    reasons.push("allowed_actions_incomplete");
  }
  if (["bounded_app_repair","auto_classify"].includes(mode) &&
      (!REPAIR_ACTIONS.every(action => Array.isArray(allowed) && allowed.includes(action)))) {
    reasons.push("repair_actions_incomplete");
  }
  if (mode === "read_only_diagnostic" && Array.isArray(allowed) && allowed.includes("propose_code_patch")) {
    reasons.push("repair_action_in_read_only_scope");
  }
  if (mode === "bounded_app_repair" || mode === "auto_classify") {
    if (typeof mission.objective === "string" && mission.objective.trim().length > 800) {
      reasons.push("repair_objective_too_long");
    }
    const singularTarget = mission.scope.patch_target_path;
    const targetSet = mission.scope.patch_target_paths;
    const validTargetSet = Array.isArray(targetSet) && targetSet.length >= 2 && targetSet.length <= 4 &&
      new Set(targetSet).size === targetSet.length && targetSet.every(isAllowedPatchPath) &&
      (singularTarget === undefined || singularTarget === targetSet[0]);
    const validSingularTarget = typeof singularTarget === "string" && isAllowedPatchPath(singularTarget);
    if (mode === "bounded_app_repair" && !validSingularTarget && !validTargetSet) {
      reasons.push("repair_target_path_invalid");
    }
    if (mode === "auto_classify" &&
        ((singularTarget !== undefined && !validSingularTarget) ||
         (targetSet !== undefined && !validTargetSet))) {
      reasons.push("repair_target_path_invalid");
    }
  } else if (mode === "read_only_diagnostic" &&
      (mission.scope?.patch_target_path !== undefined || mission.scope?.patch_target_paths !== undefined)) {
    reasons.push("repair_target_path_in_read_only_scope");
  }
  if (mission.scope?.inspect_paths !== undefined) {
    const paths = mission.scope.inspect_paths;
    if (!Array.isArray(paths) || paths.length < 1 || paths.length > 6 ||
        new Set(paths).size !== paths.length ||
        paths.some(path => !isAllowedInspectionPath(path))) {
      reasons.push("inspection_paths_invalid");
    }
  }
  const requiredForbidden = ["bounded_app_repair","auto_classify"].includes(mode) ? REPAIR_FORBIDDEN : READ_ONLY_FORBIDDEN;
  if (!Array.isArray(mission.scope?.forbidden) ||
      !requiredForbidden.every(action => mission.scope.forbidden.includes(action))) {
    reasons.push("forbidden_actions_incomplete");
  }
  return reasons;
}

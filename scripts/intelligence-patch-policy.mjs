const MAX_PATCH_BYTES = 16384;
const MAX_CHANGED_LINES = 160;
const MAX_HUNKS = 8;
// Patch proposals may update application code and the Worker implementation. Credential,
// deployment, workflow, security-policy, and protected executor paths remain excluded.
const ALLOWED_ROOT_FILES = new Set(["index.html","social.html","nexus.html","ai.html","services.html","music-studio.html","privacy.html","terms.html","instrument-sampler.js","worker.js"]);
const ALLOWED_PREFIXES = Object.freeze(["scripts/","src/","api/","lib/","server/","services/","functions/","routes/","utils/","hooks/","store/","state/","config/","styles/","themes/","data/","locales/","i18n/","workers/","pages/","components/","modules/","social/","nexus/","ai/","music-studio/","studio/","assets/","public/","ai-singer/","engine/","intelligence/"]);
const FORBIDDEN_PATH = /(?:^|\/)(?:\.env[^/]*|[^/]*(?:secret|credential|wallet|private[-_]?key|private[-_]?data|private|user[-_]?data|account[-_]?data)[^/]*|private(?:\.|\/$|$)|node_modules|\.github(?:\/|$)|vendor|dist|build|coverage|\.git|\.next|\.cache|migrations?|[^/]*(?:deploy|release|publish)[^/]*)\/?/i;
const FORBIDDEN_PATCH_PATH = /(?:^|\/)(?:wrangler[^/]*|(?:auth|security|identity|wallet|payments?|transactions?|credentials?)(?:[-_.][^/]*)?)\/?/i;
const PROTECTED_CONTROL_PLANE = /^scripts\/intelligence-(?:agent|capabilities|patch-policy|patch-apply|patch-artifact|patch-generation(?:-service)?|github-native-queue|github-native-repair-runner|github-native-ai-transport|github-native-patch-generation|private-patch-store|proposal-pr-runner|proposal-pr-integrity|ai-policy|ai-budget-policy|checkpoint|mission-generator-policy|self-improvement|html-inline-script-validator)\.mjs$/i;
const PROTECTED_RECOVERY_SUPERVISOR = /^scripts\/intelligence-recovery-supervisor(?:\.test)?\.cjs$/i;
const PROTECTED_QUALITY_GATE = /^scripts\/quality-check\.py$/i;
const PROTECTED_DURABLE_STATE = /^intelligence\/github-native(?:\/|$)/i;
const CONTROL_PLANE_RECOVERY_TARGETS = new Set([
  "scripts/intelligence-github-native-queue.mjs",
  "scripts/intelligence-github-native-repair-runner.mjs",
  "scripts/intelligence-github-native-ai-transport.mjs",
  "scripts/intelligence-github-native-patch-generation.mjs",
  "scripts/intelligence-patch-generation-service.mjs",
  "scripts/intelligence-patch-artifact.mjs",
  "scripts/intelligence-patch-apply.mjs"
]);
const AUTONOMY_DIAGNOSTIC_REPAIR_TARGETS = new Set([
  "scripts/intelligence-diagnostic-clustering.mjs",
  "scripts/intelligence-executor-diagnostics.mjs",
  "scripts/intelligence-failure-stage.mjs",
  "scripts/intelligence-github-native-failure-diagnostics.mjs",
  "scripts/intelligence-github-native-tick.mjs",
  "scripts/intelligence-repair-routing.mjs",
  "scripts/intelligence-scheduler-diagnostics.mjs"
]);
export function isTestSourcePath(path) {
  if (typeof path !== "string") return false;
  const segments = path.split("/");
  const filename = segments.at(-1) || "";
  const extension = [".mjs", ".cjs", ".js", ".jsx", ".ts", ".tsx", ".mts", ".cts", ".py", ".json", ".html", ".css"].some(ext => filename.toLowerCase().endsWith(ext));
  const stem = extension ? filename.slice(0, filename.lastIndexOf(".")) : "";
  return segments.some(segment => /^(?:__tests__|tests?|test[-_].*)$/i.test(segment)) ||
    /^test[-_]/i.test(stem) ||
    stem.toLowerCase().endsWith(".test") ||
    stem.toLowerCase().endsWith(".spec") ||
    stem.toLowerCase().endsWith("-test") ||
    stem.toLowerCase().endsWith("_test");
}

function fail(code) { return { ok: false, code }; }
/**
 * Exact, one-file recovery allowlist for the repair control plane.
 * Auth, credentials, policy, verifier, workflow, durable-state, and deployment
 * code are intentionally not eligible for this lane.
 */
export function isAllowedControlPlaneRecoveryTarget(path) {
  return typeof path === "string" &&
    (CONTROL_PLANE_RECOVERY_TARGETS.has(path) || isAllowedAutonomyDiagnosticRepairTarget(path)) &&
    /^scripts\/intelligence-[a-z0-9-]+\.mjs$/i.test(path) &&
    !isTestSourcePath(path);
}
export function isAllowedPatchPath(path) {
  if (typeof path !== "string" || !path || path.length > 240 || path.startsWith("/") || !/^[A-Za-z0-9_./-]+$/.test(path) ||
      path.includes("\\") || path.split("/").some(part => !part || part === "." || part === "..") ||
      FORBIDDEN_PATH.test(path) || FORBIDDEN_PATCH_PATH.test(path) || PROTECTED_CONTROL_PLANE.test(path) || PROTECTED_RECOVERY_SUPERVISOR.test(path) || PROTECTED_QUALITY_GATE.test(path) || PROTECTED_DURABLE_STATE.test(path) ||
      !/\.(?:mjs|js|cjs|jsx|ts|tsx|mts|cts|html|css|jsonc?|py)$/i.test(path)) return false;
  return ALLOWED_ROOT_FILES.has(path) || ALLOWED_PREFIXES.some(prefix => path.startsWith(prefix));
}
function count(value) {
  if (value === undefined) return 1;
  const n=Number(value); return Number.isSafeInteger(n)&&n>=0&&n<=MAX_CHANGED_LINES? n:null;
}
export function validatePatchProposal(input, options = {}) {
  const lane = options?.lane ?? "repair";
  if (!["repair", "control_plane_recovery"].includes(lane)) return fail("invalid_patch_lane");
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("invalid_input");
  const {baseSha,targetPaths,diff,summary}=input;
  if (typeof baseSha!=="string" || !/^[a-f0-9]{40}$/.test(baseSha)) return fail("invalid_base_sha");
  if (typeof summary!=="string" || summary.trim().length<12 || summary.length>500) return fail("invalid_summary");
  if (!Array.isArray(targetPaths)||targetPaths.length!==1) return fail("invalid_target_count");
  const targetPath=targetPaths[0];
  const targetAllowed = lane === "control_plane_recovery"
    ? isAllowedControlPlaneRecoveryTarget(targetPath)
    : isAllowedPatchPath(targetPath);
  if(!targetAllowed) return fail("path_not_allowed");
  if(typeof diff!=="string"||diff.length<20||new TextEncoder().encode(diff).byteLength>MAX_PATCH_BYTES) return fail("patch_size_invalid");
  if(diff.includes("\u0000")||diff.includes("\r")||!diff.endsWith("\n")) return fail("patch_encoding_invalid");
  const lines=diff.slice(0,-1).split("\n");
  if(lines.length<4||lines[0]!=="--- a/"+targetPath||lines[1]!=="+++ b/"+targetPath) return fail("patch_path_mismatch");
  if(lines.some(line=>/^(?:diff --git |index |GIT binary patch|Binary files |rename |copy |(?:old|new) mode |deleted file mode |new file mode |similarity index )/.test(line))) return fail("unsupported_patch_feature");
  let i=2,hunks=0,adds=0,dels=0,delta=0,previousOldEnd=0,previousOldStart=-1,previousWasInsertion=false;
  while(i<lines.length){
    const m=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(lines[i++]);
    if(!m)return fail("invalid_hunk_header");
    hunks++;
    if(hunks>MAX_HUNKS)return fail("hunk_limit_exceeded");
    const oldStart=Number(m[1]),newStart=Number(m[3]);
    let old=count(m[2]),neu=count(m[4]); if(old===null||neu===null||(old===0&&neu===0))return fail("invalid_hunk_counts");
    if(!Number.isSafeInteger(oldStart)||!Number.isSafeInteger(newStart)||oldStart>1000000||newStart>1000000)return fail("invalid_hunk_position");
    const oldIndex=old===0?oldStart:oldStart-1;
    const expectedNewStart=oldStart+delta+(old===0?1:0);
    if((old>0&&oldStart<1)||newStart!==expectedNewStart||oldIndex<previousOldEnd||
       (previousWasInsertion&&oldIndex===previousOldStart))return fail("hunk_position_mismatch");
    let hunkAdds=0,hunkDels=0;
    while(old>0||neu>0){
      if(i>=lines.length)return fail("truncated_hunk");
      const line=lines[i++];
      if(line.startsWith(" ")){old--;neu--;}
      else if(line.startsWith("-")){old--;dels++;hunkDels++;}
      else if(line.startsWith("+")){neu--;adds++;hunkAdds++;}
      else return fail("invalid_hunk_line");
      if(old<0||neu<0)return fail("hunk_count_mismatch");
    }
    previousOldStart=oldIndex;
    previousOldEnd=oldIndex+Number(m[2]??1);
    previousWasInsertion=Number(m[2]??1)===0;
    delta+=hunkAdds-hunkDels;
  }
  if(hunks<1||adds+dels===0||adds+dels>MAX_CHANGED_LINES)return fail("change_limit_exceeded");
  return {ok:true,baseSha,targetPath,bytes:new TextEncoder().encode(diff).byteLength,additions:adds,deletions:dels,hunkCount:hunks,maxHunks:MAX_HUNKS,mode:"validate_only"};
}

export function isAllowedAIPatchTarget(path) {
  if (typeof path !== "string" ||
      !/\.(?:mjs|js|cjs|jsx|ts|tsx|py|jsonc?)$/i.test(path) ||
      !isAllowedPatchPath(path) || isTestSourcePath(path) ||
      path.split("/").some(part => !part || part === "." || part === "..")) return false;
  // All ordinary Intelligence/application modules under supported source roots
  // are eligible; explicitly protected control-plane and trust-boundary modules
  // are denied by isAllowedPatchPath above.
  const scriptTarget = /^scripts\/[A-Za-z0-9_./-]+\.(?:mjs|js|cjs|jsx|ts|tsx|py|jsonc?)$/i.test(path);
  const applicationTarget = /^(?:src|api|lib|server|services|functions|routes|utils|hooks|store|state|config|styles|themes|data|locales|i18n|workers|pages|components|modules|social|nexus|ai|music-studio|studio|ai-singer|engine|intelligence|assets\/(?:js|css)|public\/(?:js|css))\/[A-Za-z0-9_./-]+\.(?:mjs|js|cjs|jsx|ts|tsx|py|jsonc?)$/i.test(path);
  return scriptTarget || applicationTarget;
}

export function validateControlPlaneRecoveryPatchProposal(input) {
  return validatePatchProposal(input, { lane: "control_plane_recovery" });
}

export function isSafeRelativeImportSpecifier(value) {
  return typeof value === "string" && value.length > 2 && value.length <= 180 &&
    /^(?:\.\.\/|\.\/)/.test(value) &&
    /^[^\u0000-\u001f\u007f]+$/u.test(value) && !value.includes("\\") &&
    !value.includes("\"") && !value.includes("'") &&
    !value.split("/").some((part, index) => !part || (part === "." && index !== 0));
}

export function isSafePythonImportSpecifier(value, relativeImport = false) {
  if (typeof value !== "string" || value.length < (relativeImport ? 2 : 1) || value.length > 180) return false;
  return relativeImport
    ? /^\.+[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(value)
    : /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(value);
}

export function isAllowedUIAIPatchTarget(path) {
  if (typeof path !== "string" || !/\.(?:html|css)$/i.test(path) ||
      !isAllowedPatchPath(path) || isTestSourcePath(path)) return false;
  const allowedUiPath = /^(?:pages|components|modules|social|nexus|ai|music-studio|studio|assets\/(?:js|css)|public\/(?:js|css))\/[A-Za-z0-9_./-]+\.(?:html|css)$/i.test(path);
  const allowedRootPage = new Set(["index.html","social.html","nexus.html","ai.html","services.html","music-studio.html"]).has(path);
  return (allowedUiPath || allowedRootPage) &&
    !path.split("/").some(part => !part || part === "." || part === "..");
}

export function isAllowedAutonomyDiagnosticRepairTarget(path) {
  return typeof path === "string" && AUTONOMY_DIAGNOSTIC_REPAIR_TARGETS.has(path) &&
    isAllowedAIPatchTarget(path);
}
// A separate, narrowly scoped lane for authoring regression tests.
// This does not widen the ordinary AI repair target policy.
export function isAllowedTestAuthoringTarget(path) {
  if (typeof path !== "string" || !/^(?:scripts|ai-singer|engine)\//.test(path) || !isTestSourcePath(path)) return false;
  if (/^scripts\/intelligence-recovery-supervisor(?:\.test)?\.cjs$/i.test(path) ||
      /^scripts\/quality-check(?:\.test)?\.py$/i.test(path)) return false;
  return isAllowedPatchPath(path);
}

export function isAllowedTestAuthoringSource(path) {
  return typeof path === "string" && /^(?:scripts|ai-singer|engine)\//.test(path) &&
    isAllowedInspectionPath(path) && !isTestSourcePath(path);
}

export function isAllowedInspectionPath(path) {
  if (path === "@app-inventory") return true;
  if (typeof path !== "string" || !path || path.length > 240 || path.startsWith("/") ||
      !/^[A-Za-z0-9_./-]+$/.test(path) || path.includes("\\") ||
      path.split("/").some(part => !part || part === "." || part === "..") ||
      FORBIDDEN_PATH.test(path) ||
      (/\.(?:mjs|js|cjs|jsx|ts|tsx|mts|cts|html|css|jsonc?|py)$/i.test(path) === false &&
       !(path.startsWith("docs/") && /\.(?:md|txt)$/i.test(path)))) return false;
  return true;
}

export function normalizeInspectionPaths(paths) {
  const candidates = Array.isArray(paths) ? paths : [];
  const normalized = [];
  for (const path of candidates) {
    if (isAllowedInspectionPath(path) && !normalized.includes(path)) {
      normalized.push(path);
      if (normalized.length === 6) break;
    }
  }
  return normalized.length ? normalized : ["@app-inventory"];
}

export const PATCH_PROPOSAL_POLICY=Object.freeze({maxPatchBytes:MAX_PATCH_BYTES,maxChangedLines:MAX_CHANGED_LINES,maxHunks:MAX_HUNKS,allowedPaths:Object.freeze([...ALLOWED_ROOT_FILES,...ALLOWED_PREFIXES]),allowedRootFiles:Object.freeze([...ALLOWED_ROOT_FILES]),allowedPrefixes:ALLOWED_PREFIXES,forbiddenPathPattern:FORBIDDEN_PATH.source,appliesChanges:false,createsBranches:false,createsPullRequests:false});

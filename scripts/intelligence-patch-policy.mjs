const MAX_PATCH_BYTES = 16384;
const MAX_CHANGED_LINES = 160;
// Repair may cover source and configuration files anywhere in the repository.
// Generated output, dependencies, secrets, deployment state, and protected control-plane
// files remain excluded by explicit safety checks below.
const FORBIDDEN_INSPECTION_PATH = /(?:^|\/)(?:\.env[^/]*|[^/]*(?:secret|credential|wallet|private[-_]?key|private[-_]?data|user[-_]?data|account[-_]?data)[^/]*|private(?:\.|\/$|$)|node_modules|vendor|dist|build|coverage|\.git|\.next|\.cache)\/?/i;
const FORBIDDEN_PATCH_PATH = /(?:^|\/)(?:\.github(?:\/|$)|migrations?|[^/]*(?:deploy|release|publish)[^/]*|wrangler[^/]*|(?:credentials?|private[-_]?keys?|secrets?)(?:[-_.][^/]*)?)\/?/i;
const PROTECTED_CONTROL_PLANE = /^scripts\/intelligence-(?:agent|capabilities|patch-policy|patch-apply|patch-artifact|patch-generation(?:-service)?|private-patch-store|proposal-pr-runner|proposal-pr-integrity|ai-policy|ai-budget-policy|checkpoint|mission-generator-policy|self-improvement)\.mjs$/i;
const PROTECTED_RECOVERY_SUPERVISOR = /^scripts\/intelligence-recovery-supervisor(?:\.test)?\.cjs$/i;
const PROTECTED_QUALITY_GATE = /^scripts\/quality-check\.py$/i;

export function isTestSourcePath(path) {
  if (typeof path !== "string") return false;
  const segments = path.split("/");
  const filename = segments.at(-1) || "";
  const extension = [".mjs", ".cjs", ".js", ".py", ".json"].some(ext => filename.toLowerCase().endsWith(ext));
  const stem = extension ? filename.slice(0, filename.lastIndexOf(".")) : "";
  return segments.some(segment => /^(?:__tests__|tests?|test[-_].*)$/i.test(segment)) ||
    /^test[-_]/i.test(stem) ||
    stem.toLowerCase().endsWith(".test") ||
    stem.toLowerCase().endsWith(".spec") ||
    stem.toLowerCase().endsWith("-test") ||
    stem.toLowerCase().endsWith("_test");
}

export function isSafeRepositoryRelativePath(path) {
  return typeof path === "string" && path.length > 0 && path.length <= 4096 &&
    !path.startsWith("/") && !/^[A-Za-z]:/.test(path) &&
    /^[^\u0000-\u001f\u007f]+$/u.test(path) && !path.includes("\\") &&
    !path.split("/").some(part => !part || part === "." || part === "..");
}

function fail(code) { return { ok: false, code }; }
export function isAllowedPatchPath(path) {
  if (!isSafeRepositoryRelativePath(path) ||
      FORBIDDEN_INSPECTION_PATH.test(path) || FORBIDDEN_PATCH_PATH.test(path) || PROTECTED_CONTROL_PLANE.test(path) || PROTECTED_RECOVERY_SUPERVISOR.test(path) || PROTECTED_QUALITY_GATE.test(path) ||
      !/\.(?:mjs|js|cjs|json|py|html|css)$/i.test(path)) return false;
  return true;
}
function count(value) {
  if (value === undefined) return 1;
  const n=Number(value); return Number.isSafeInteger(n)&&n>=0&&n<=MAX_CHANGED_LINES? n:null;
}
export function validatePatchProposal(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("invalid_input");
  const {baseSha,targetPaths,diff,summary}=input;
  if (typeof baseSha!=="string" || !/^[a-f0-9]{40}$/.test(baseSha)) return fail("invalid_base_sha");
  if (typeof summary!=="string" || summary.trim().length<12 || summary.length>500) return fail("invalid_summary");
  if (!Array.isArray(targetPaths)||targetPaths.length!==1) return fail("invalid_target_count");
  const targetPath=targetPaths[0]; if(!isAllowedPatchPath(targetPath)) return fail("path_not_allowed");
  if(typeof diff!=="string"||diff.length<20||new TextEncoder().encode(diff).byteLength>MAX_PATCH_BYTES) return fail("patch_size_invalid");
  if(diff.includes("\u0000")||diff.includes("\r")||!diff.endsWith("\n")) return fail("patch_encoding_invalid");
  const lines=diff.slice(0,-1).split("\n");
  if(lines.length<4||lines[0]!=="--- a/"+targetPath||lines[1]!=="+++ b/"+targetPath) return fail("patch_path_mismatch");
  if(lines.some(line=>/^(?:diff --git |index |GIT binary patch|Binary files |rename |copy |(?:old|new) mode |deleted file mode |new file mode |similarity index )/.test(line))) return fail("unsupported_patch_feature");
  let i=2,hunks=0,adds=0,dels=0;
  while(i<lines.length){
    const m=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(lines[i++]);
    if(!m)return fail("invalid_hunk_header"); hunks++;
    const oldStart=Number(m[1]),newStart=Number(m[3]);
    let old=count(m[2]),neu=count(m[4]); if(old===null||neu===null||(old===0&&neu===0))return fail("invalid_hunk_counts");
    if(!Number.isSafeInteger(oldStart)||!Number.isSafeInteger(newStart)||oldStart>1000000||newStart>1000000)return fail("invalid_hunk_position");
    if((old>0&&oldStart<1)||newStart!==(old===0?oldStart+1:oldStart))return fail("hunk_position_mismatch");
    while(old>0||neu>0){
      if(i>=lines.length)return fail("truncated_hunk");
      const line=lines[i++];
      if(line.startsWith(" ")){old--;neu--;}
      else if(line.startsWith("-")){old--;dels++;}
      else if(line.startsWith("+")){neu--;adds++;}
      else return fail("invalid_hunk_line");
      if(old<0||neu<0)return fail("hunk_count_mismatch");
    }
  }
  if(hunks!==1||adds+dels===0||adds+dels>MAX_CHANGED_LINES)return fail("change_limit_exceeded");
  return {ok:true,baseSha,targetPath,bytes:new TextEncoder().encode(diff).byteLength,additions:adds,deletions:dels,hunkCount:hunks,mode:"validate_only"};
}

export function isAllowedAIPatchTarget(path) {
  return typeof path === "string" &&
    /\.(?:mjs|js|cjs|json|py)$/i.test(path) &&
    isAllowedPatchPath(path) &&
    !isTestSourcePath(path);
}

export function isAllowedAutonomyDiagnosticRepairTarget(path) {
  return isAllowedAIPatchTarget(path);
}
// A separate, narrowly scoped lane for authoring regression tests.
// This does not widen the ordinary AI repair target policy.
export function isAllowedTestAuthoringTarget(path) {
  if (typeof path !== "string" || !isTestSourcePath(path)) return false;
  if (/^scripts\/intelligence-recovery-supervisor(?:\.test)?\.cjs$/i.test(path) ||
      /^scripts\/quality-check(?:\.test)?\.py$/i.test(path)) return false;
  return isAllowedPatchPath(path);
}

export function isSafeRelativeImportSpecifier(value) {
  return typeof value === "string" && value.length > 2 && value.length <= 180 &&
    /^(?:\.\.\/|\.\/)/.test(value) &&
    /^[^\u0000-\u001f\u007f]+$/u.test(value) && !value.includes("\\") &&
    !value.includes("\"") && !value.includes("'") &&
    !value.split("/").some((part, index) => !part || (part === "." && index !== 0));
}

export function isSafePythonImportSpecifier(value, relativeImport = false) {
  if (typeof value !== "string" || value.length < 2 || value.length > 180) return false;
  return relativeImport
    ? /^\.+[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(value)
    : /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(value);
}

export function isAllowedInspectionPath(path) {
  if (path === "@app-inventory") return true;
  if (typeof path !== "string" || !path || path.length > 4096 || path.startsWith("/") || /^[A-Za-z]:/.test(path) ||
      !/^[^\u0000-\u001f\u007f]+$/u.test(path) || path.includes("\\") ||
      path.split("/").some(part => !part || part === "." || part === "..") ||
      FORBIDDEN_INSPECTION_PATH.test(path) ||
      (/\.(?:mjs|js|cjs|jsx|ts|tsx|html|css|json|jsonc|py|yml|yaml|toml|sh|md|txt|xml|svg)$/i.test(path) === false)) return false;
       !(path.startsWith("docs/") && /\.(?:md|txt)$/i.test(path)))) return false;
  return true;
}

export function normalizeInspectionPaths(paths) {
  const candidates = Array.isArray(paths) ? paths : [];
  const normalized = [];
  for (const path of candidates) {
    if (isAllowedInspectionPath(path) && !normalized.includes(path)) {
      normalized.push(path);
      if (normalized.length === 24) break;
    }
  }
  return normalized.length ? normalized : ["@app-inventory"];
}

export const PATCH_PROPOSAL_POLICY=Object.freeze({maxPatchBytes:MAX_PATCH_BYTES,maxChangedLines:MAX_CHANGED_LINES,repositoryWidePaths:true,allowedPaths:Object.freeze(["repository-root-and-non-protected-directories"]),allowedRootFiles:Object.freeze([]),allowedPrefixes:Object.freeze([]),forbiddenPathPattern:FORBIDDEN_INSPECTION_PATH.source + FORBIDDEN_PATCH_PATH.source,appliesChanges:false,createsBranches:false,createsPullRequests:false});

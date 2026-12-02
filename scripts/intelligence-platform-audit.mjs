const MAX_FILES = 5000;
function normalizeInventory(files) {
  if (!Array.isArray(files) || files.length > MAX_FILES) return null;
  const map = new Map();
  for (const item of files) {
    if (!item || typeof item.path !== "string" || typeof item.source !== "string" ||
        item.path.startsWith("/") || item.path.split("/").includes("..") || map.has(item.path)) return null;
    map.set(item.path, item.source);
  }
  return map;
}
function finding(code, path, detail, severity = "medium") {
  return { code, path, detail, severity };
}

/** Bounded, read-only inventory of application and Worker HTTP route declarations. */
export function auditHttpRouteSurface(files) {
  const sources = normalizeInventory(files);
  if (!sources) return { status: "blocked", routes: [], routeCount: 0, findings: [] };
  const routes = [];
  const pattern = /(?:path\s*===?\s*|pathname\s*===?\s*|route\s*:\s*)["'`]([^"'`]{1,180})["'`]/g;
  for (const [path, source] of sources) {
    for (const match of source.matchAll(pattern)) {
      if (match[1].startsWith("/")) routes.push({ source: path, route: match[1] });
      if (routes.length >= 1000) break;
    }
  }
  const unique = [...new Map(routes.map(item => [item.source + "|" + item.route, item])).values()];
  return { status: "completed", routeCount: unique.length, routes: unique.slice(0, 250), truncated: unique.length > 250, findings: [] };
}

/** Checks migration naming/order only; it never reads database contents or executes SQL. */
export function auditMigrationInventory(files, pathOnly = []) {
  const sources = normalizeInventory(files);
  const migrationPathPattern = /(?:^|\/)(?:migrations?|schema)\/.*\.(?:sql|js|mjs)$/i;
  if (!sources || !Array.isArray(pathOnly) || pathOnly.length > MAX_FILES ||
      pathOnly.some(path => typeof path !== "string" || path.startsWith("/") ||
        path.split("/").includes("..") || !migrationPathPattern.test(path))) {
    return { status: "blocked", migrations: [], findings: [] };
  }
  const migrations = [...new Set([
    ...[...sources.keys()].filter(path => migrationPathPattern.test(path)),
    ...pathOnly
  ])].sort();
  const findings = [];
  const versions = new Map();
  for (const path of migrations) {
    const name = path.split("/").pop();
    const version = name.match(/^(\d{3,})[_-]/)?.[1];
    if (version) {
      if (versions.has(version)) findings.push(finding("duplicate_migration_version", path, "Migration version is also used by " + versions.get(version), "high"));
      else versions.set(version, path);
    }
  }
  return { status: "completed", migrationCount: migrations.length, migrations: migrations.slice(0, 200), findings };
}

/** Flags risky workflow wiring and missing least-privilege declarations without reading secrets. */
export function auditWorkflowSafety(files) {
  const sources = normalizeInventory(files);
  if (!sources) return { status: "blocked", workflowCount: 0, findings: [] };
  const workflows = [...sources].filter(([path]) => path.startsWith(".github/workflows/") && /\.ya?ml$/i.test(path));
  const findings = [];
  for (const [path, source] of workflows) {
    if (!/^permissions\s*:/m.test(source)) findings.push(finding("workflow_permissions_unspecified", path, "Workflow has no top-level permissions declaration."));
    if (/pull_request_target\s*:/m.test(source)) findings.push(finding("privileged_pull_request_trigger", path, "Review privileged pull_request_target execution and checkout boundaries.", "high"));
    if (/\b(?:wrangler\s+deploy|npm\s+publish|docker\s+push)\b/i.test(source)) findings.push(finding("deployment_or_publish_command", path, "Workflow contains a deployment or publish command and requires explicit owner review.", "high"));
    if (/\$\{\{\s*github\.event\.[^}]+\}\}/.test(source) && /run\s*:/m.test(source)) findings.push(finding("event_data_in_shell_context", path, "Review whether untrusted event fields reach shell commands.", "high"));
  }
  return { status: "completed", workflowCount: workflows.length, findings };
}

/** Identifies app entry points and script references to expose incomplete module inventories. */
export function auditFrontendModuleSurface(files) {
  const sources = normalizeInventory(files);
  if (!sources) return { status: "blocked", modules: [], findings: [] };
  const html = [...sources.keys()].filter(path => /(?:^|\/)[^/]+\.html$/i.test(path));
  const modules = html.map(path => {
    const source = sources.get(path);
    const scripts = [...source.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map(match => match[1]).slice(0, 100);
    const inlineScriptCount = (source.match(/<script\b(?![^>]*\bsrc\s*=)/gi) || []).length;
    return { path, scriptReferenceCount: scripts.length, scripts, inlineScriptCount };
  });
  return { status: "completed", htmlEntryCount: html.length, modules: modules.slice(0, 150), findings: [] };
}

/** Verifies visible isolation controls in CI sources; absence is a review signal, not proof of unsafe execution. */
export function auditCiIsolation(files) {
  const sources = normalizeInventory(files);
  if (!sources) return { status: "blocked", checkedWorkflows: 0, findings: [] };
  const candidates = [...sources].filter(([path]) => path.startsWith(".github/workflows/") && /(?:test|validat|quality|runner)/i.test(path));
  const findings = [];
  for (const [path, source] of candidates) {
    if (/docker\s+run[\s\S]{0,1800}/i.test(source) && !/--network\s+none/.test(source)) findings.push(finding("container_network_not_disabled", path, "A Docker test invocation was found without an explicit --network none marker.", "high"));
    if (/docker\s+run[\s\S]{0,1800}/i.test(source) && !/--read-only/.test(source)) findings.push(finding("container_filesystem_not_readonly", path, "A Docker test invocation was found without an explicit --read-only marker.", "high"));
    if (/uses:\s*[^\s#]+@(v\d+|main|master)\s*(?:#.*)?$/m.test(source)) findings.push(finding("mutable_action_reference", path, "At least one GitHub Action appears to use a mutable tag or branch instead of a commit SHA.", "medium"));
  }
  return { status: "completed", checkedWorkflows: candidates.length, findings };
}

/** Counts outbound request call sites as a review index; it does not execute or contact them. */
export function auditOutboundCallSurface(files) {
  const sources = normalizeInventory(files);
  if (!sources) return { status: "blocked", callSites: [], callSiteCount: 0 };
  const callSites = [];
  const pattern = /\b(fetch|axios\.(?:get|post|put|delete|request)|https?\.request)\s*\(/g;
  for (const [path, source] of sources) {
    for (const match of source.matchAll(pattern)) {
      callSites.push({ path, api: match[1], line: source.slice(0, match.index).split("\n").length });
      if (callSites.length >= 1000) break;
    }
  }
  return { status: "completed", callSiteCount: callSites.length, callSites: callSites.slice(0, 250), truncated: callSites.length > 250 };
}

export function auditPlatformSurface(files, migrationPaths = []) {
  const sources = normalizeInventory(files);
  if (!sources) return { status: "blocked", reason: "invalid_source_inventory" };
  const inventory = [...sources].map(([path, source]) => ({ path, source }));
  const routeSurface = auditHttpRouteSurface(inventory);
  const migrationInventory = auditMigrationInventory(inventory, migrationPaths);
  const workflowSafety = auditWorkflowSafety(inventory);
  const frontendSurface = auditFrontendModuleSurface(inventory);
  const ciIsolation = auditCiIsolation(inventory);
  const outboundCalls = auditOutboundCallSurface(inventory);
  const subAudits = {
    routeSurface, migrationInventory, workflowSafety,
    frontendSurface, ciIsolation, outboundCalls
  };
  const incompleteAudits = Object.entries(subAudits)
    .filter(([, audit]) => audit?.status !== "completed")
    .map(([name]) => name);
  if (incompleteAudits.length) {
    return {
      status: "blocked",
      reason: "sub_audit_incomplete",
      incompleteAudits,
      subAuditStatuses: Object.fromEntries(
        Object.entries(subAudits).map(([name, audit]) => [name, audit?.status || "missing"])
      )
    };
  }
  const findings = [
    ...migrationInventory.findings,
    ...workflowSafety.findings,
    ...ciIsolation.findings
  ];
  return {
    status: "completed",
    evidenceMode: "bounded_static_inventory",
    routeSurface,
    migrationInventory,
    workflowSafety,
    frontendSurface,
    ciIsolation,
    outboundCalls,
    findingCount: findings.length,
    findings,
    limitations: [
      "Route and outbound-call extraction is heuristic and may miss dynamically constructed paths.",
      "Migration checks inspect filenames only; no database connection or SQL execution occurs.",
      "Workflow markers are static review signals, not proof of effective GitHub permissions or runtime isolation."
    ]
  };
}

import test from "node:test";
import assert from "node:assert/strict";
import {
  auditHttpRouteSurface, auditMigrationInventory, auditWorkflowSafety,
  auditFrontendModuleSurface, auditCiIsolation, auditOutboundCallSurface,
  auditPlatformSurface
} from "./intelligence-platform-audit.mjs";

const fixture = [
  { path: "worker.js", source: 'if (path === "/health") {} if (path === "/agent/v1/tasks/next") {} fetch("https://example.invalid")' },
  { path: "index.html", source: '<script src="/app.js"></script><script>boot()</script>' },
  { path: "db/migrations/001_init.sql", source: "CREATE TABLE x(id INTEGER);" },
  { path: "db/migrations/001_again.sql", source: "SELECT 1;" },
  { path: ".github/workflows/check.yml", source: "on: pull_request\npermissions:\n  contents: read\njobs:\n  test:\n    steps:\n      - run: docker run --read-only node:22" }
];

test("platform audit inventories routes, migrations, frontend, CI and outbound calls", () => {
  const result = auditPlatformSurface(fixture);
  assert.equal(result.status, "completed");
  assert.ok(result.routeSurface.routeCount >= 2);
  assert.equal(result.migrationInventory.migrationCount, 2);
  assert.ok(result.migrationInventory.findings.some(item => item.code === "duplicate_migration_version"));
  assert.equal(result.frontendSurface.htmlEntryCount, 1);
  assert.equal(result.frontendSurface.modules[0].scriptReferenceCount, 1);
  assert.equal(result.outboundCalls.callSiteCount, 1);
});

test("workflow audit reports missing permissions and privileged triggers", () => {
  const result = auditWorkflowSafety([{ path: ".github/workflows/risky.yml", source: "on:\n  pull_request_target:\n    types: [opened]\njobs:\n  x:\n    steps:\n      - run: echo ok" }]);
  assert.ok(result.findings.some(item => item.code === "workflow_permissions_unspecified"));
  assert.ok(result.findings.some(item => item.code === "privileged_pull_request_trigger"));
});

test("CI isolation audit reports missing network isolation and mutable action refs", () => {
  const result = auditCiIsolation([{ path: ".github/workflows/test.yml", source: "uses: actions/checkout@v4\nrun: docker run node:22" }]);
  assert.ok(result.findings.some(item => item.code === "mutable_action_reference"));
  assert.ok(result.findings.some(item => item.code === "container_network_not_disabled"));
  assert.ok(result.findings.some(item => item.code === "container_filesystem_not_readonly"));
});

test("all platform audits reject unsafe inventories", () => {
  assert.equal(auditHttpRouteSurface([{ path: "../secret", source: "x" }]).status, "blocked");
  assert.equal(auditMigrationInventory(null).status, "blocked");
  assert.equal(auditFrontendModuleSurface(null).status, "blocked");
  assert.equal(auditOutboundCallSurface(null).status, "blocked");
});

test("migration audit includes path-only tracked migrations without reading their contents", () => {
  const result = auditPlatformSurface(
    [{ path: "worker.js", source: "" }],
    ["db/migrations/001_init.sql", "db/migrations/001_duplicate.sql", "schema/002_views.mjs"]
  );
  assert.equal(result.status, "completed");
  assert.equal(result.migrationInventory.migrationCount, 3);
  assert.ok(result.migrationInventory.findings.some(item => item.code === "duplicate_migration_version"));
});

test("migration path-only input rejects unsafe paths", () => {
  const result = auditMigrationInventory([{ path: "worker.js", source: "" }], ["../secrets/001_dump.sql"]);
  assert.equal(result.status, "blocked");
});

test("platform audit fails closed when path-only migration inventory exceeds its bound", () => {
  const paths = Array.from({ length: 5001 }, (_, index) => `db/migrations/${String(index + 1).padStart(4, "0")}_change.sql`);
  const result = auditPlatformSurface([{ path: "worker.js", source: "" }], paths);
  assert.equal(result.status, "blocked");
  assert.deepEqual(result.incompleteAudits, ["migrationInventory"]);
});

test("platform audit fails closed when a required sub-audit is blocked", () => {
  const result = auditPlatformSurface([{ path: "../unsafe.js", source: "" }]);
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "invalid_source_inventory");
});

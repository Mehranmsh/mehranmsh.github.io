import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workerSource = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const deployWorkflow = readFileSync(new URL("../.github/workflows/deploy-worker.yml", import.meta.url), "utf8");

test("Cloudflare deployment watches every Worker intelligence runtime module", () => {
  const runtimeImports = [...workerSource.matchAll(
    /(?:from\s*|import\s*\()\s*["']\.\/(scripts\/intelligence-[^"']+\.mjs)["']/g
  )].map(match => match[1]);

  assert.ok(runtimeImports.length > 0, "worker.js must expose its local intelligence module imports");
  assert.match(deployWorkflow, /^\s*- "scripts\/intelligence-\*\.mjs"$/m);
  assert.match(deployWorkflow, /^\s*- "!scripts\/intelligence-\*\.test\.mjs"$/m);
  assert.match(deployWorkflow, /^\s*- "!scripts\/intelligence-\*\.spec\.mjs"$/m);

  for (const path of runtimeImports) {
    assert.match(path, /^scripts\/intelligence-[^/]+\.mjs$/);
  }
});

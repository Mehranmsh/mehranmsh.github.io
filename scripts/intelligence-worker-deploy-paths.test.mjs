import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workerSource = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const deployWorkflow = readFileSync(new URL("../.github/workflows/deploy-worker.yml", import.meta.url), "utf8");

test("Cloudflare production deployment remains manual while diagnosis and repair are under development", () => {
  assert.match(deployWorkflow, /^\s*workflow_dispatch:\s*$/m);
  assert.doesNotMatch(deployWorkflow, /^\s*push:\s*$/m);
  assert.doesNotMatch(deployWorkflow, /^\s*schedule:\s*$/m);
});

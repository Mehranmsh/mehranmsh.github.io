import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const checker = join(root, "scripts/intelligence-production-d1-check.mjs");

function runWithoutOneCredential(missing) {
  const env = { ...process.env };
  delete env.CLOUDFLARE_D1_DATABASE_ID;
  if (missing === "CLOUDFLARE_ACCOUNT_ID") {
    delete env.CLOUDFLARE_ACCOUNT_ID;
    env.CLOUDFLARE_API_TOKEN = "test-only-placeholder";
  } else {
    env.CLOUDFLARE_ACCOUNT_ID = "test-only-account";
    delete env.CLOUDFLARE_API_TOKEN;
  }
  return spawnSync(process.execPath, [checker, "preflight-0001"], {
    cwd: root,
    encoding: "utf8",
    env,
    timeout: 5000,
  });
}

test("fails before any D1 request when the account ID is missing", () => {
  const result = runWithoutOneCredential("CLOUDFLARE_ACCOUNT_ID");
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN/);
});

test("fails before any D1 request when the API token is missing", () => {
  const result = runWithoutOneCredential("CLOUDFLARE_API_TOKEN");
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN/);
});

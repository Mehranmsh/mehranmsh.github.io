import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { generateGithubNativePatchProposal } from "./intelligence-github-native-patch-generation.mjs";

const TOKEN = "r".repeat(48);
const BASE_SHA = "b".repeat(40);
const REQUEST_ID = "a".repeat(64);
const TARGET = "scripts/example.mjs";
const PROPOSAL_ID = "123e4567-e89b-42d3-a456-426614174000";

function makeGitHub(fetchSource) {
  const files = new Map();
  let writes = 0;
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    if (parsed.hostname === "api.github.com" &&
        parsed.pathname === "/repos/Mehranmsh/mehranmsh.github.io/commits/main") {
      return new Response(JSON.stringify({ sha: BASE_SHA }), { status: 200 });
    }
    if (parsed.hostname === "raw.githubusercontent.com") {
      if (typeof fetchSource === "function") {
        const response = await fetchSource(parsed.pathname);
        return response instanceof Response ? response : new Response(response.body || "", { status: response.status || 200 });
      }
      return new Response(fetchSource, { status: 200 });
    }
    if (parsed.hostname === "api.github.com" && parsed.pathname.includes("/contents/")) {
      const path = decodeURIComponent(parsed.pathname.split("/contents/")[1]);
      if (options.method === "GET") {
        const current = files.get(path);
        if (!current) return new Response("{}", { status: 404 });
        const serialized = JSON.stringify(current.record, null, 2) + "\n";
        return new Response(JSON.stringify({
          path, sha: current.sha, encoding: "base64",
          content: Buffer.from(serialized, "utf8").toString("base64")
        }), { status: 200 });
      }
      if (options.method === "PUT") {
        const body = JSON.parse(options.body);
        const current = files.get(path);
        if (current && body.sha !== current.sha) return new Response("{}", { status: 409 });
        if (!current && body.sha) return new Response("{}", { status: 409 });
        if (current && !body.sha) return new Response("{}", { status: 422 });
        const record = JSON.parse(Buffer.from(body.content, "base64").toString("utf8"));
        const sha = "blob-" + String(++writes);
        files.set(path, { sha, record });
        return new Response(JSON.stringify({ content: { path, sha } }), { status: current ? 200 : 201 });
      }
    }
    throw new Error("Unexpected test fetch: " + options.method + " " + url);
  };
  return { fetchImpl, files, get writes() { return writes; } };
}

function request(overrides = {}) {
  return {
    env: {
      MEHRAN_REPORTS_GITHUB_TOKEN: TOKEN,
      MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: "true"
    },
    body: {
      baseSha: BASE_SHA,
      objective: "Repair the evidence-backed regression in the example module while preserving its public behavior.",
      requestId: REQUEST_ID,
      targetPath: TARGET
    },
    ...overrides
  };
}

test("complex patch generation uses private GitHub storage and replays without another AI call", async () => {
  const memory = makeGitHub("export const value = 1;\n");
  let aiCalls = 0;
  const runAI = async () => {
    aiCalls++;
    return {
      ok: true, provider: "cloudflare", model: "test-model",
      text: JSON.stringify({
        summary: "Correct the confirmed example regression",
        diff: [
          "--- a/scripts/example.mjs",
          "+++ b/scripts/example.mjs",
          "@@ -1,1 +1,1 @@",
          "-export const value = 1;",
          "+export const value = 2;",
          ""
        ].join("\n")
      })
    };
  };
  const first = await generateGithubNativePatchProposal({
    ...request(), runAI, fetchImpl: memory.fetchImpl
  });
  const replay = await generateGithubNativePatchProposal({
    ...request(), runAI, fetchImpl: memory.fetchImpl
  });
  assert.equal(first.ok, true);
  assert.equal(first.mode, "generate_validate_only");
  assert.equal(first.artifact.baseSha, BASE_SHA);
  assert.equal(replay.ok, true);
  assert.equal(replay.replayed, true);
  assert.equal(replay.artifactSha256, first.artifactSha256);
  assert.equal(aiCalls, 1);
  assert.equal(memory.files.size, 2);
});

test("deterministic repairs bypass AI inference even when the D1-free route is used", async () => {
  const memory = makeGitHub("debugger;\n");
  let aiCalls = 0;
  const result = await generateGithubNativePatchProposal({
    ...request({
      body: {
        baseSha: BASE_SHA,
        objective: "Remove the single confirmed standalone debugger statement.",
        requestId: "c".repeat(64),
        targetPath: TARGET
      }
    }),
    runAI: async () => { aiCalls++; throw new Error("AI must not run"); },
    fetchImpl: memory.fetchImpl
  });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "deterministic_no_ai");
  assert.equal(aiCalls, 0);
});

test("complex repairs fail closed when owner automatic AI policy is disabled", async () => {
  const memory = makeGitHub("export const value = 1;\n");
  let aiCalls = 0;
  const result = await generateGithubNativePatchProposal({
    ...request({
      env: { MEHRAN_REPORTS_GITHUB_TOKEN: TOKEN, MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: "false" }
    }),
    runAI: async () => { aiCalls++; return { ok: true, text: "{}" }; },
    fetchImpl: memory.fetchImpl
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "ai_patch_generation_disabled_by_owner_policy");
  assert.equal(aiCalls, 0);
});


test("dedicated GitHub-native repair flag enables only this patch route without enabling global automatic AI", async () => {
  const memory = makeGitHub("export const value = 1;\n");
  let aiCalls = 0;
  const result = await generateGithubNativePatchProposal({
    ...request({
      env: {
        MEHRAN_REPORTS_GITHUB_TOKEN: TOKEN,
        MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: "false",
        MEHRAN_GITHUB_NATIVE_AI_REPAIR_ENABLED: "true"
      }
    }),
    runAI: async () => {
      aiCalls++;
      return {
        ok: true, provider: "cloudflare", model: "test-model",
        text: JSON.stringify({
          summary: "Correct the confirmed example regression",
          diff: [
            "--- a/scripts/example.mjs",
            "+++ b/scripts/example.mjs",
            "@@ -1,1 +1,1 @@",
            "-export const value = 1;",
            "+export const value = 2;",
            ""
          ].join("\n")
        })
      };
    },
    fetchImpl: memory.fetchImpl
  });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "generate_validate_only");
  assert.equal(aiCalls, 1);
});

test("native patch request validation accepts only indexed HTML CSS create evidence", async () => {
  const baseBody = {
    baseSha: BASE_SHA,
    objective: "Create the exact missing CSS stylesheet referenced from inline HTML.",
    requestId: "d".repeat(64),
    targetPath: "pages/theme.css",
    createFileEvidence: {
      ownerPath: "pages/home.html", ownerSha256: "e".repeat(64),
      referenceSource: "./theme.css", referenceTag: "css",
      referenceAttribute: "import", referenceKind: "import",
      referenceIndex: 1, inlineStyleIndex: 2
    }
  };
  const acceptedShape = await generateGithubNativePatchProposal({
    env: {}, body: baseBody, runAI: async () => { throw new Error("must not run"); }
  });
  assert.equal(acceptedShape.code, "private_reports_store_unavailable");
  const invalidShape = await generateGithubNativePatchProposal({
    env: {}, body: {
      ...baseBody,
      createFileEvidence: { ...baseBody.createFileEvidence, inlineStyleIndex: 0 }
    },
    runAI: async () => { throw new Error("must not run"); }
  });
  assert.equal(invalidShape.code, "invalid_patch_request");
});

test("Worker patch-generation endpoint bypasses all D1 initialization", () => {
  const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  const routeIndex = worker.indexOf("if (githubNativePatchGenerationRoute)");
  const d1Initialization = worker.indexOf('await runIntelligenceD1OperationWithRetry(() => ensureIntelligenceTaskTable(env));', routeIndex);
  assert.ok(routeIndex >= 0);
  assert.ok(d1Initialization > routeIndex);
  assert.match(worker, /path\.startsWith\("\/agent\/v1\/"\) && !githubNativePatchGenerationRoute/);
  assert.match(worker, /path === "\/agent\/v1\/github-native\/patch-proposals\/generate" && method === "POST"/);
  assert.equal(worker.slice(routeIndex, d1Initialization).includes("env.DB"), false);
  assert.match(worker, /MEHRAN_GITHUB_NATIVE_AI_REPAIR_ENABLED/);
  assert.match(worker, /controlPlaneRecoveryRequest/);
  assert.match(worker, /isAllowedControlPlaneRecoveryTarget/);
  assert.match(worker, /generateGithubNativePatchProposal/);
});


test("AI patch generation rejects test and Intelligence control-plane targets before inference", async () => {
  for (const targetPath of ["scripts/example.test.mjs", "scripts/example.spec.js", "scripts/intelligence-github-native-queue.mjs"]) {
    const memory = makeGitHub("export const value = 1;\n");
    let aiCalls = 0;
    const result = await generateGithubNativePatchProposal({
      ...request({
        body: {
          baseSha: BASE_SHA,
          objective: "Repair a confirmed complex regression in the selected script.",
          requestId: (targetPath.includes("test") ? "d" : targetPath.includes("spec") ? "e" : "f").repeat(64),
          targetPath
        }
      }),
      runAI: async () => { aiCalls++; return { ok: true, text: "{}" }; },
      fetchImpl: memory.fetchImpl
    });
    assert.equal(result.ok, false, targetPath);
    assert.equal(result.code, "ai_patch_target_not_allowed", targetPath);
    assert.equal(aiCalls, 0, targetPath);
    assert.equal(memory.files.size, 0, "rejected target must not create a processing ledger record");
  }
});


test("explicit test-authoring lane can propose only allowlisted test files", async () => {
  const memory = makeGitHub("export const existing = true;\n");
  let aiCalls = 0;
  const result = await generateGithubNativePatchProposal({
    ...request({
      body: {
        baseSha: BASE_SHA,
        lane: "test_authoring",
        objective: "Add a focused regression test for the verified edge case in this module.",
        requestId: "d".repeat(64),
        targetPath: "scripts/example.test.mjs"
      }
    }),
    runAI: async () => {
      aiCalls++;
      return {
        ok: true, provider: "cloudflare", model: "test-model",
        text: JSON.stringify({
          summary: "Add focused regression coverage",
          diff: [
            "--- a/scripts/example.test.mjs",
            "+++ b/scripts/example.test.mjs",
            "@@ -0,0 +1,4 @@",
            "+import test from \"node:test\";",
            "+import assert from \"node:assert/strict\";",
            "+import { existing } from \"./example.mjs\";",
            "+test(\"existing export is true\", () => assert.equal(existing, true));",
            ""
          ].join("\n")
        })
      };
    },
    fetchImpl: memory.fetchImpl
  });
  assert.equal(result.ok, true);
  assert.equal(result.artifact.targetPath, "scripts/example.test.mjs");
  assert.equal(aiCalls, 1);
});

test("test-authoring prompt uses a file-relative implementation import", async () => {
  const memory = makeGitHub("export const existing = true;\n");
  let systemPrompt = "";
  const result = await generateGithubNativePatchProposal({
    ...request({
      body: {
        baseSha: BASE_SHA,
        lane: "test_authoring",
        objective: "Add a focused regression test for the verified edge case in this module.",
        requestId: "9".repeat(64),
        targetPath: "scripts/example.test.mjs"
      }
    }),
    runAI: async ({ messages }) => {
      systemPrompt = messages[0].content;
      return {
        ok: true, provider: "cloudflare", model: "test-model",
        text: JSON.stringify({
          summary: "Add a focused regression test",
          diff: [
            "--- a/scripts/example.test.mjs",
            "+++ b/scripts/example.test.mjs",
            "@@ -0,0 +1,5 @@",
            "+import test from \"node:test\";",
            "+import assert from \"node:assert/strict\";",
            "+import { existing } from \"./example.mjs\";",
            "+test(\"existing export is true\", () => { if (!existing) throw new Error(\"unexpected value\"); });",
            "+",
            ""
          ].join("\n")
        })
      };
    },
    fetchImpl: memory.fetchImpl
  });
  assert.equal(result.ok, true);
  assert.match(systemPrompt, /Import only the implementation module \.\/example\.mjs relative to the new test file/);
  assert.doesNotMatch(systemPrompt, /Import only the implementation module scripts\/example\.mjs/);
});

test("test-authoring lane rejects production files and ordinary lane rejects test files", async () => {
  const memory = makeGitHub("export const existing = true;\n");
  let aiCalls = 0;
  const runAI = async () => { aiCalls++; return { ok: true, text: "{}" }; };
  const rejectedTestLane = await generateGithubNativePatchProposal({
    ...request({
      body: {
        baseSha: BASE_SHA, lane: "test_authoring",
        objective: "Modify a production module through the test-authoring lane.",
        requestId: "e".repeat(64), targetPath: "scripts/example.mjs"
      }
    }),
    runAI, fetchImpl: memory.fetchImpl
  });
  const rejectedOrdinaryLane = await generateGithubNativePatchProposal({
    ...request({
      body: {
        baseSha: BASE_SHA,
        objective: "Add a regression test using the ordinary repair lane.",
        requestId: "f".repeat(64), targetPath: "scripts/example.test.mjs"
      }
    }),
    runAI, fetchImpl: memory.fetchImpl
  });
  assert.equal(rejectedTestLane.ok, false);
  assert.equal(rejectedTestLane.code, "test_authoring_target_not_allowed");
  assert.equal(rejectedOrdinaryLane.ok, false);
  assert.equal(rejectedOrdinaryLane.code, "ai_patch_target_not_allowed");
  assert.equal(aiCalls, 0);
  assert.equal(memory.files.size, 0, "rejected lanes must not leave orphaned processing records");
});


test("confirmed missing-script create-file proposals use exact owner evidence and replay without duplicate inference", async () => {
  const ownerPath = "index.html";
  const targetPath = "assets/js/missing-entry.js";
  const ownerSource = '<!doctype html>\n<script src="./assets/js/missing-entry.js"></script>\n';
  const ownerSha256 = createHash("sha256").update(ownerSource, "utf8").digest("hex");
  const memory = makeGitHub(pathname => {
    if (pathname.endsWith("/" + ownerPath)) return new Response(ownerSource, { status: 200 });
    if (pathname.endsWith("/" + targetPath)) return new Response("not found", { status: 404 });
    return new Response("not found", { status: 404 });
  });
  const createRequest = request({
    body: {
      baseSha: BASE_SHA,
      objective: "Restore the missing local JavaScript entry point referenced by the confirmed HTML script tag.",
      requestId: "9".repeat(64),
      targetPath,
      createFileEvidence: {
        ownerPath, ownerSha256, referenceSource: "./assets/js/missing-entry.js",
        referenceTag: "script", referenceAttribute: "src", referenceIndex: 1
      }
    }
  });
  let aiCalls = 0;
  const runAI = async ({ responseSchema }) => {
    aiCalls++;
    assert.deepEqual(responseSchema.required, ["summary", "content"]);
    return {
      ok: true, provider: "cloudflare", model: "test-model",
      text: JSON.stringify({
        summary: "Restore the referenced JavaScript entry module",
        content: "export function initializePage() { return true; }\n"
      })
    };
  };
  const first = await generateGithubNativePatchProposal({
    ...createRequest, runAI, fetchImpl: memory.fetchImpl
  });
  const replay = await generateGithubNativePatchProposal({
    ...createRequest, runAI, fetchImpl: memory.fetchImpl
  });
  assert.equal(first.ok, true, first.code);
  assert.equal(first.artifact.operation, "create_file");
  assert.equal(first.artifact.createFile.ownerSha256, ownerSha256);
  assert.equal(first.artifact.createFile.content, "export function initializePage() { return true; }\n");
  assert.equal(replay.ok, true);
  assert.equal(replay.replayed, true);
  assert.equal(replay.artifactSha256, first.artifactSha256);
  assert.equal(aiCalls, 1);
});

test("create-file generation rejects mismatched HTML evidence before inference or storage", async () => {
  const ownerPath = "index.html";
  const targetPath = "assets/js/missing-entry.js";
  const ownerSource = '<script src="./assets/js/real-entry.js"></script>';
  const ownerSha256 = createHash("sha256").update(ownerSource, "utf8").digest("hex");
  const memory = makeGitHub(pathname => pathname.endsWith("/" + ownerPath)
    ? new Response(ownerSource, { status: 200 })
    : new Response("not found", { status: 404 }));
  let aiCalls = 0;
  const result = await generateGithubNativePatchProposal({
    ...request({
      body: {
        baseSha: BASE_SHA,
        objective: "Restore the missing local JavaScript entry point referenced by the confirmed HTML script tag.",
        requestId: "8".repeat(64),
        targetPath,
        createFileEvidence: {
          ownerPath, ownerSha256, referenceSource: "./assets/js/missing-entry.js",
          referenceTag: "script", referenceAttribute: "src", referenceIndex: 1
        }
      }
    }),
    runAI: async () => { aiCalls++; return { ok: true, text: "{}" }; },
    fetchImpl: memory.fetchImpl
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "create_file_reference_evidence_mismatch");
  assert.equal(aiCalls, 0);
  assert.equal(memory.files.size, 1); // only the failed request ledger is retained
});


test("authenticated Worker generation path accepts only the explicit one-file control-plane recovery lane", async () => {
  const targetPath = "scripts/intelligence-github-native-queue.mjs";
  const memory = makeGitHub('export const recoveryFlag = false;\n');
  let aiCalls = 0;
  const result = await generateGithubNativePatchProposal({
    ...request({
      body: {
        baseSha: BASE_SHA,
        lane: "control_plane_recovery",
        objective: "Repair the independently verified control-plane recovery gate in the queue module.",
        requestId: "7".repeat(64),
        targetPath
      }
    }),
    runAI: async () => {
      aiCalls++;
      return {
        ok: true, provider: "cloudflare", model: "test-model",
        text: JSON.stringify({
          summary: "Repair the verified recovery gate",
          diff: [
            "--- a/" + targetPath,
            "+++ b/" + targetPath,
            "@@ -1,1 +1,1 @@",
            "-export const recoveryFlag = false;",
            "+export const recoveryFlag = true;",
            ""
          ].join("\n")
        })
      };
    },
    fetchImpl: memory.fetchImpl
  });
  assert.equal(result.ok, true, result.code);
  assert.equal(result.artifact.schemaVersion, 4);
  assert.equal(result.artifact.lane, "control_plane_recovery");
  assert.equal(result.artifact.targetPath, targetPath);
  assert.equal(aiCalls, 1);

  let rejectedCalls = 0;
  const rejected = await generateGithubNativePatchProposal({
    ...request({
      body: {
        baseSha: BASE_SHA,
        lane: "control_plane_recovery",
        objective: "Repair a protected file outside the explicit recovery target list.",
        requestId: "8".repeat(64),
        targetPath: "scripts/intelligence-patch-policy.mjs"
      }
    }),
    runAI: async () => { rejectedCalls++; return { ok: true, text: "{}" }; },
    fetchImpl: memory.fetchImpl
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, "ai_patch_target_not_allowed");
  assert.equal(rejectedCalls, 0);
});


test("Worker generation accepts only evidence-scoped HTML and CSS repair findings", async () => {
  const cases = [
    {
      targetPath: "pages/home.html",
      findingCode: "html_control_accessible_name_missing",
      source: '<button id="save">Save</button>\n',
      diff: [
        "--- a/pages/home.html", "+++ b/pages/home.html", "@@ -1,1 +1,1 @@",
        '-<button id="save">Save</button>',
        '+<button id="save" aria-label="Save">Save</button>', ""
      ].join("\n")
    },
    {
      targetPath: "pages/home.html",
      findingCode: "embedded_html_script_syntax_invalid",
      source: '<script>const value = ;</script>\n',
      diff: [
        "--- a/pages/home.html", "+++ b/pages/home.html", "@@ -1,1 +1,1 @@",
        "-<script>const value = ;</script>",
        "+<script>const value = 1;</script>", ""
      ].join("\n")
    },
    {
      targetPath: "assets/css/theme.css",
      findingCode: "css_structure_invalid",
      source: "a { color red; }\n",
      diff: [
        "--- a/assets/css/theme.css", "+++ b/assets/css/theme.css", "@@ -1,1 +1,1 @@",
        "-a { color red; }",
        "+a { color: red; }", ""
      ].join("\n")
    }
  ];
  for (const [index, item] of cases.entries()) {
    const memory = makeGitHub(item.source);
    let aiCalls = 0;
    const result = await generateGithubNativePatchProposal({
      env: { MEHRAN_REPORTS_GITHUB_TOKEN: TOKEN, MEHRAN_GITHUB_NATIVE_AI_REPAIR_ENABLED: "true" },
      body: {
        baseSha: BASE_SHA, findingCode: item.findingCode,
        objective: "Repair the verified " + item.findingCode + " finding in the selected source.",
        requestId: String(index + 1).repeat(64), targetPath: item.targetPath
      },
      runAI: async () => {
        aiCalls++;
        return { ok: true, provider: "cloudflare", model: "test-model",
          text: JSON.stringify({ summary: "Repair the exact verified source finding", diff: item.diff }) };
      },
      fetchImpl: memory.fetchImpl
    });
    assert.equal(result.ok, true, item.findingCode + ": " + result.code);
    assert.equal(result.mode, "generate_validate_only", item.findingCode);
    assert.equal(aiCalls, 1, item.findingCode);
  }
});

test("Worker HTML and CSS AI repair requests reject unrelated finding codes and unsafe roots", async () => {
  const cases = [
    { targetPath: "pages/home.html", findingCode: "unknown_html_finding" },
    { targetPath: "pages/theme.css", findingCode: "css_structure_invalid" },
    { targetPath: "assets/css/theme.css", findingCode: "html_control_accessible_name_missing" }
  ];
  for (const item of cases) {
    const memory = makeGitHub("const value = 1;\n");
    let aiCalls = 0;
    const result = await generateGithubNativePatchProposal({
      env: { MEHRAN_REPORTS_GITHUB_TOKEN: TOKEN, MEHRAN_GITHUB_NATIVE_AI_REPAIR_ENABLED: "true" },
      body: {
        baseSha: BASE_SHA, findingCode: item.findingCode,
        objective: "Repair the verified finding in the selected source file.",
        requestId: "f".repeat(64), targetPath: item.targetPath
      },
      runAI: async () => { aiCalls++; throw new Error("must not run"); },
      fetchImpl: memory.fetchImpl
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, item.findingCode === "unknown_html_finding"
      ? "invalid_patch_request" : "ai_patch_target_not_allowed");
    assert.equal(aiCalls, 0);
    assert.equal(memory.files.size, 0);
  }
});


test("Worker accepts authenticated, syntactically valid generic findings only on ordinary AI source paths", async () => {
  const targetPath = "scripts/runtime-module.mjs";
  const findingCode = "runtime_reference_error";
  const source = "export const value = undefinedValue;\\n";
  const diff = [
    "--- a/scripts/runtime-module.mjs", "+++ b/scripts/runtime-module.mjs", "@@ -1,1 +1,1 @@",
    "-export const value = undefinedValue;",
    "+export const value = 1;", ""
  ].join("\\n");
  const memory = makeGitHub(source);
  let aiCalls = 0;
  const accepted = await generateGithubNativePatchProposal({
    env: { MEHRAN_REPORTS_GITHUB_TOKEN: TOKEN, MEHRAN_GITHUB_NATIVE_AI_REPAIR_ENABLED: "true" },
    body: {
      baseSha: BASE_SHA, findingCode,
      objective: "Repair the verified runtime reference error in the selected source.",
      requestId: "a".repeat(64), targetPath
    },
    runAI: async () => {
      aiCalls++;
      return {
        ok: true, provider: "cloudflare", model: "test-model",
        text: JSON.stringify({ summary: "Repair the verified runtime reference error", diff })
      };
    },
    fetchImpl: memory.fetchImpl
  });
  assert.equal(accepted.ok, true, accepted.code);
  assert.equal(aiCalls, 1);

  const unsafe = await generateGithubNativePatchProposal({
    env: { MEHRAN_REPORTS_GITHUB_TOKEN: TOKEN, MEHRAN_GITHUB_NATIVE_AI_REPAIR_ENABLED: "true" },
    body: {
      baseSha: BASE_SHA, findingCode,
      objective: "Repair a generic finding in an HTML page, which is not an ordinary AI target.",
      requestId: "b".repeat(64), targetPath: "pages/home.html"
    },
    runAI: async () => { throw new Error("must not run"); },
    fetchImpl: makeGitHub(source).fetchImpl
  });
  assert.equal(unsafe.ok, false);
  assert.equal(unsafe.code, "ai_patch_target_not_allowed");
});

test("Worker rejects malformed or unknown generic finding identities before inference", async () => {
  for (const findingCode of ["Unknown!", "unknown", "bad code", "x".repeat(101)]) {
    let aiCalls = 0;
    const result = await generateGithubNativePatchProposal({
      env: { MEHRAN_REPORTS_GITHUB_TOKEN: TOKEN, MEHRAN_GITHUB_NATIVE_AI_REPAIR_ENABLED: "true" },
      body: {
        baseSha: BASE_SHA, findingCode,
        objective: "Repair the verified source finding in the selected file.",
        requestId: "c".repeat(64), targetPath: "scripts/runtime-module.mjs"
      },
      runAI: async () => { aiCalls++; throw new Error("must not run"); },
      fetchImpl: makeGitHub("export const value = 1;\\n").fetchImpl
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "invalid_patch_request");
    assert.equal(aiCalls, 0);
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(".");
const workflow = readFileSync(join(root, ".github/workflows/mehran-intelligence-runner.yml"), "utf8");
const command = "          node --input-type=module <<'NODE' | tee \"$RUNNER_TEMP/intelligence-runner.log\"";
const commandStart = workflow.indexOf(command);
assert.notEqual(commandStart, -1, "production execute_runner heredoc must exist");
const scriptStart = workflow.indexOf("\n", commandStart) + 1;
const scriptEnd = workflow.indexOf("\n          NODE", scriptStart);
assert.ok(scriptEnd > scriptStart, "production execute_runner heredoc must close");
const runnerModuleUrl = relativePath =>
  new URL("./" + relativePath.replace(/^\.\/scripts\//, ""), import.meta.url).href;
const runnerScript = workflow.slice(scriptStart, scriptEnd)
  .split("\n")
  .map(line => line.startsWith("          ") ? line.slice(10) : line)
  .join("\n")
  .replace(/from (["'])\.\/scripts\/([^"']+)\1/g,
    (_, quote, path) => "from " + quote + runnerModuleUrl("./scripts/" + path) + quote)
  .replace(/import\((["'])\.\/scripts\/([^"']+)\1\)/g,
    (_, quote, path) => "import(" + quote + runnerModuleUrl("./scripts/" + path) + quote + ")");

function installMockWorker() {
  const statePath = process.env.MOCK_STATE_PATH;
  const phase = process.env.MOCK_PHASE;
  const readState = () => JSON.parse(readFileSync(statePath, "utf8"));
  const saveState = value => writeFileSync(statePath, JSON.stringify(value));
  let claimsThisProcess = 0;
  const json = (value, status = 200) => new Response(JSON.stringify(value), {
    status, headers: { "content-type": "application/json" }
  });
  globalThis.fetch = async (input, options = {}) => {
    const parsed = new URL(String(input));
    const route = parsed.pathname + parsed.search;
    const method = String(options.method || "GET").toUpperCase();
    if (parsed.hostname !== "mock.worker.invalid") throw new Error("E2E guard blocked unexpected network access: " + parsed.hostname);
    if (route === "/agent/v1/runner/heartbeat") return json({ ok: true });
    if (route === "/health") {
      const state = readState();
      state.healthCalls++;
      saveState(state);
      return json({ status: "online", database: true, scheduler: "test" });
    }
    if (route.startsWith("/agent/v1/tasks/next?")) {
      claimsThisProcess++;
      if (claimsThisProcess > 1) return json({ task: null });
      const state = readState();
      return json({ task: {
        id: "task-process-restart-e2e", status: "in_progress",
        requiresApproval: false, assignedTo: "mehran_intelligence",
        actionType: "service_health_report", actionPayload: {},
        checkpoint: state.checkpoint || {}, claimToken: "isolated-claim-" + phase,
        workPackageId: "pkg-process-restart-e2e", dependencies: []
      } });
    }
    if (route === "/agent/v1/tasks/task-process-restart-e2e/checkpoint" && method === "POST") {
      const state = readState();
      const body = JSON.parse(options.body || "{}");
      state.checkpoint = body.checkpoint;
      state.checkpointWrites++;
      saveState(state);
      if (phase === "crash-after-checkpoint") process.exit(77);
      return json({ checkpointSaved: true });
    }
    if (route === "/agent/v1/tasks/task-process-restart-e2e/result" && method === "POST") {
      const state = readState();
      const body = JSON.parse(options.body || "{}");
      state.resultWrites++;
      state.finalStatus = body.status;
      state.finalResult = body.result;
      saveState(state);
      return json({ saved: true });
    }
    if (route === "/agent/v1/work-packages/pending-finalization") return json({ workPackageIds: ["pkg-process-restart-e2e"] });
    if (route === "/agent/v1/work-packages/pkg-process-restart-e2e") {
      return json({ workPackage: { id: "pkg-process-restart-e2e", status: "completed" }, reportStorage: { stored: true, path: "private/e2e-report.json" } });
    }
    if (route === "/agent/v1/notifications/next") return json({ notification: null });
    if (route === "/agent/v1/ai-diagnostics/archive" && method === "POST") return json({ stored: false, reason: "isolated_test" });
    throw new Error("E2E mock has no route for " + method + " " + route);
  };
}

test("the production runner process restarts after a durable checkpoint and completes without repeating the action", () => {
  const temp = mkdtempSync(join(tmpdir(), "mehran-runner-process-e2e-"));
  const runnerPath = join(temp, ".intelligence-runner-e2e-" + process.pid + ".mjs");
  const preloadPath = join(temp, "mock-worker.mjs");
  const statePath = join(temp, "durable-worker-state.json");
  const outputPath = join(temp, "github-output.txt");
  const runnerTemp = join(temp, "runner-temp");
  mkdirSync(runnerTemp);
  const gitInit = spawnSync("git", ["init", "--quiet", temp], { encoding: "utf8" });
  assert.equal(gitInit.status, 0, "temporary E2E Git repository must initialize; stderr: " + gitInit.stderr);
  const gitCommit = spawnSync("git", ["-C", temp, "-c", "user.name=Mehran E2E", "-c", "user.email=mehran-e2e@example.invalid", "commit", "--allow-empty", "-m", "initialize isolated runner E2E repository"], { encoding: "utf8" });
  assert.equal(gitCommit.status, 0, "temporary E2E Git repository must have a HEAD; stderr: " + gitCommit.stderr);
  writeFileSync(statePath, JSON.stringify({
    checkpoint: null, checkpointWrites: 0, healthCalls: 0,
    resultWrites: 0, finalStatus: null, finalResult: null
  }));
  writeFileSync(runnerPath, runnerScript);
  writeFileSync(outputPath, "");
  writeFileSync(preloadPath,
    'import { readFileSync, writeFileSync } from "node:fs";\n(' +
    installMockWorker.toString() + ')();\n'
  );
  // Run the extracted production runner inside the temporary Git worktree.
  // The runner's imports are absolute URLs, so cwd can safely be the isolated repo;
  // this avoids relying on ambient GIT_DIR/GIT_WORK_TREE overrides in the test container.
  const commonEnv = {
    ...process.env,
    // GitHub Actions / Docker may inject repository overrides that point at
    // the outer checkout. The child must resolve Git from its isolated E2E cwd.
    GIT_DIR: join(temp, "inherited-invalid-git-dir"),
    GIT_WORK_TREE: join(temp, "inherited-invalid-work-tree"),
    MEHRAN_AGENT_URL: "https://mock.worker.invalid",
    MEHRAN_AGENT_TOKEN: "a".repeat(48),
    MEHRAN_ORCHESTRATOR_TOKEN: "b".repeat(48),
    MEHRAN_INTELLIGENCE_AI_TASKS_ENABLED: "false",
    MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED: "false",
    GITHUB_TOKEN: "c".repeat(32),
    GITHUB_SHA: "a".repeat(40),
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_RUN_ID: "isolated-e2e-run",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_OUTPUT: outputPath,
    RUNNER_TEMP: runnerTemp,
    MOCK_STATE_PATH: statePath
  };
  // Strip every inherited Git repository/index override so Git commands in
  // the restarted child resolve the temporary repository from cwd.
  for (const key of [
    "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CEILING_DIRECTORIES", "GIT_PREFIX"
  ]) delete commonEnv[key];
  try {
    const first = spawnSync(process.execPath, ["--import", preloadPath, runnerPath], {
      cwd: temp, env: { ...commonEnv, MOCK_PHASE: "crash-after-checkpoint" },
      encoding: "utf8", timeout: 30000, maxBuffer: 2 * 1024 * 1024
    });
    assert.equal(first.status, 77, "first runner process must stop immediately after durable checkpoint persistence; stderr: " + first.stderr + "; stdout: " + first.stdout);
    let persisted = JSON.parse(readFileSync(statePath, "utf8"));
    assert.equal(persisted.checkpointWrites, 1);
    assert.equal(persisted.healthCalls, 1, "action executes once before the crash");
    assert.equal(persisted.resultWrites, 0, "crash must happen before result commit");

    const second = spawnSync(process.execPath, ["--import", preloadPath, runnerPath], {
      cwd: temp, env: { ...commonEnv, MOCK_PHASE: "restart-from-checkpoint" },
      encoding: "utf8", timeout: 30000, maxBuffer: 2 * 1024 * 1024
    });
    assert.equal(second.status, 0, "restarted production runner must finish; stderr: " + second.stderr);
    persisted = JSON.parse(readFileSync(statePath, "utf8"));
    assert.equal(persisted.healthCalls, 1, "restart must reuse the checkpoint instead of repeating the action");
    assert.equal(persisted.checkpointWrites, 1, "restart must not rewrite the durable checkpoint");
    assert.equal(persisted.resultWrites, 1, "restarted runner commits the task result exactly once");
    assert.equal(persisted.finalStatus, "completed");
    assert.equal(JSON.parse(persisted.finalResult).type, "service_health_report");
    assert.match(second.stdout, /Resuming task task-process-restart-e2e from its durable result checkpoint/);
    assert.match(second.stdout, /resumedFromCheckpoint=true/);
    assert.match(second.stdout, /Work package pkg-process-restart-e2e final status: completed/);
  } finally {
    rmSync(runnerPath, { force: true });
    rmSync(temp, { recursive: true, force: true });
  }
});

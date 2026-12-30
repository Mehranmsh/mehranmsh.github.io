import { spawnSync } from "node:child_process";
import { collectRepositoryDockerfiles } from "./intelligence-github-native-tick.mjs";

const files = collectRepositoryDockerfiles();
if (!files.length) throw new Error("dockerfile_discovery_empty: expected at least one Dockerfile to validate");
const version = spawnSync("docker", ["buildx", "version"], { encoding: "utf8", timeout: 15000 });
if (version.error || version.status !== 0) {
  throw new Error("docker_buildx_unavailable: " + String(version.error?.message || version.stderr || version.status).slice(0, 240));
}
console.log("Buildx " + String(version.stdout || "").trim());
const failures = [];
for (const path of files) {
  const separator = path.lastIndexOf("/");
  const context = separator < 0 ? "." : path.slice(0, separator);
  const result = spawnSync("docker", ["buildx", "build", "--check", "--progress=plain", "--file", path, context], {
    encoding: "utf8", timeout: 180000, maxBuffer: 4 * 1024 * 1024
  });
  const detail = [result.stdout, result.stderr, result.error?.message].filter(Boolean).join("\\n").slice(-2400);
  const item = { path, context, passed: !result.error && result.status === 0, exitCode: result.status, detail };
  console.log(JSON.stringify(item));
  if (!item.passed) failures.push(item);
}
console.log(JSON.stringify({ filesDiscovered: files.length, filesChecked: files.length, failed: failures.length, failures }, null, 2));
if (failures.length) throw new Error("dockerfile_buildkit_validation_failed");

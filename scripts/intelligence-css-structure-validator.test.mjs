import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const validator = resolve(dirname(fileURLToPath(import.meta.url)), "intelligence-css-structure-validator.mjs");

function runValidator(source, targetPath = "assets/css/theme.css") {
  const root = mkdtempSync(join(tmpdir(), "css-structure-validator-"));
  try {
    const target = join(root, targetPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, source);
    return spawnSync(process.execPath, [validator, targetPath], { cwd: root, encoding: "utf8" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("accepts balanced CSS blocks, strings, comments, and nested functions", () => {
  const result = runValidator('/* theme */ .card { color: red; background: url("a(b).png"); }\n@media (min-width: 40rem) { .card { display: grid; } }\n');
  assert.equal(result.status, 0, result.stderr);
});

test("rejects unclosed CSS blocks after a proposed repair", () => {
  const result = runValidator(".card { color: red;\n");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unclosed_block/);
});

test("rejects mismatched CSS delimiters", () => {
  const result = runValidator(".card { color: red; ] }\n");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unmatched_closing_bracket/);
});

test("rejects unterminated CSS comments and strings", () => {
  const comment = runValidator(".card { color: red; /* missing close\n");
  const string = runValidator('.card { content: "missing close; }\n');
  assert.equal(comment.status, 1);
  assert.match(comment.stderr, /unterminated_comment/);
  assert.equal(string.status, 1);
  assert.match(string.stderr, /unterminated_string/);
});

test("rejects paths outside the explicitly supported CSS roots", () => {
  const result = runValidator(".card { color: red; }\n", "styles/theme.css");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /css_structure_target_invalid/);
});

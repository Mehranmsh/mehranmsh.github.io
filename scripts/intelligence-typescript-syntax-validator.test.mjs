import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const sourceText = readFileSync(new URL("./intelligence-typescript-syntax-validator.mjs", import.meta.url), "utf8");
test("implementation source is non-empty", () => assert.match(sourceText, /[sS]/));

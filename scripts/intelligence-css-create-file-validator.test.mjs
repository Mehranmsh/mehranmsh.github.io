import { readFileSync } from "node:fs";
import test from 'node:test';
import assert from 'node:assert/strict';

const sourceText = readFileSync(new URL('./intelligence-css-create-file-validator.mjs', import.meta.url), 'utf8');


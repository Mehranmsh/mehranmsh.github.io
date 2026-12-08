import test from "node:test";
import assert from "node:assert/strict";
import { selectPrivateInboxCandidates } from "./intelligence-github-native-inbox-bridge.mjs";

test("inbox scan window includes newer missions beyond the old maxItems*3 prefix", () => {
  const entries = Array.from({ length: 18 }, (_, index) => ({
    type: "file",
    name: `00-${String(index).padStart(2, "0")}-already-ingested.json`
  }));
  entries.push({ type: "file", name: "zz-new-repair-mission.json" });
  const selected = selectPrivateInboxCandidates(entries, { maxScanItems: 100 });
  assert.equal(selected.length, 19);
  assert.equal(selected.at(-1).name, "zz-new-repair-mission.json");
});

test("inbox scan window is bounded and ignores non-JSON or non-file entries", () => {
  const entries = [
    { type: "dir", name: "folder" },
    { type: "file", name: "readme.md" },
    ...Array.from({ length: 30 }, (_, index) => ({
      type: "file", name: `mission-${String(index).padStart(2, "0")}.json`
    }))
  ];
  const selected = selectPrivateInboxCandidates(entries, { maxScanItems: 7 });
  assert.equal(selected.length, 7);
});

import { isAllowedPatchPath, validatePatchProposal } from "./intelligence-patch-policy.mjs";

const RULES = Object.freeze({
  "remove-standalone-debugger-v1": Object.freeze({
    summary: "Remove a confirmed standalone debugger statement",
    match: line => /^[\t ]*debugger;?[\t ]*$/.test(line),
    replacement: ""
  }),
  "trim-single-line-trailing-whitespace-v1": Object.freeze({
    summary: "Remove trailing whitespace from one confirmed source line",
    match: line => /[^\t ][\t ]+$/.test(line),
    replacement: line => line.replace(/[\t ]+$/, "")
  }),
  "remove-standalone-console-debug-v1": Object.freeze({
    summary: "Remove one explicit standalone console.debug statement",
    match: line => /^[\t ]*console\.debug\([^()\r\n]*\);?[\t ]*$/.test(line),
    replacement: ""
  }),
  "remove-standalone-console-log-v1": Object.freeze({
    summary: "Remove one explicit standalone console.log statement",
    match: line => /^[\t ]*console\.log\([^()\r\n]*\);?[\t ]*$/.test(line),
    replacement: ""
  }),
  "remove-standalone-console-info-v1": Object.freeze({
    summary: "Remove one explicit standalone console.info statement",
    match: line => /^[\t ]*console\.info\([^()\r\n]*\);?[\t ]*$/.test(line),
    replacement: ""
  }),
  "remove-standalone-console-warn-v1": Object.freeze({
    summary: "Remove one explicit standalone console.warn statement",
    match: line => /^[\t ]*console\.warn\([^()\r\n]*\);?[\t ]*$/.test(line),
    replacement: ""
  }),
  "remove-standalone-console-error-v1": Object.freeze({
    summary: "Remove one explicit standalone console.error statement",
    match: line => /^[\t ]*console\.error\([^()\r\n]*\);?[\t ]*$/.test(line),
    replacement: ""
  })
});

function fail(code) { return { ok: false, code }; }

export function listDeterministicRepairRules() {
  return Object.keys(RULES);
}

export function buildDeterministicRepairPatch({ ruleId, baseSha, targetPath, source } = {}) {
  if (typeof ruleId !== "string" || !Object.hasOwn(RULES, ruleId)) return fail("unknown_deterministic_rule");
  if (typeof baseSha !== "string" || !/^[a-f0-9]{40}$/.test(baseSha)) return fail("invalid_base_sha");
  if (!isAllowedPatchPath(targetPath)) return fail("path_not_allowed");
  if (typeof source !== "string" || !source.length || new TextEncoder().encode(source).byteLength > 128 * 1024) return fail("invalid_source");
  if (source.includes("\r")) return fail("unsupported_source_encoding");

  const lines = source.endsWith("\n") ? source.slice(0, -1).split("\n") : source.split("\n");
  const rule = RULES[ruleId];
  const matches = [];
  for (let index = 0; index < lines.length; index++) if (rule.match(lines[index])) matches.push(index);
  if (matches.length === 0) return fail("deterministic_pattern_not_found");
  if (matches.length !== 1) return fail("deterministic_pattern_ambiguous");

  const index = matches[0];
  const lineNumber = index + 1;
  const replacement = typeof rule.replacement === "function" ? rule.replacement(lines[index]) : rule.replacement;
  const diffLines = [
    "--- a/" + targetPath,
    "+++ b/" + targetPath,
    "@@ -" + lineNumber + ",1 +" + lineNumber + "," + (replacement ? "1" : "0") + " @@",
    "-" + lines[index]
  ];
  if (replacement) diffLines.push("+" + replacement);
  diffLines.push("");
  const diff = diffLines.join("\n");
  const validated = validatePatchProposal({
    baseSha,
    targetPaths: [targetPath],
    summary: rule.summary,
    diff
  });
  if (!validated.ok) return validated;
  return {
    ok: true,
    ruleId,
    baseSha,
    targetPath,
    summary: rule.summary,
    diff,
    validation: validated,
    mode: "deterministic_no_ai"
  };
}

export function selectDeterministicRepairRule({ baseSha, targetPath, source } = {}) {
  const matches = [];
  for (const ruleId of listDeterministicRepairRules()) {
    const candidate = buildDeterministicRepairPatch({ ruleId, baseSha, targetPath, source });
    if (candidate.ok) matches.push(candidate.ruleId);
    if (matches.length > 1) return null;
  }
  return matches.length === 1 ? matches[0] : null;
}

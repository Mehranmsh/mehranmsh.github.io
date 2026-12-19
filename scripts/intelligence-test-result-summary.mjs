const MAX_FAILURES = 8;
const MAX_NAME_LENGTH = 180;

function boundedText(value, max) {
  return String(value || "").replace(/[\\u0000-\\u001f\\u007f]/g, " ").replace(/\\s+/g, " ").trim().slice(0, max);
}
function parseTapSummary(output) {
  const text = String(output || "").replace(/\\r\\n/g, "\\n").trimEnd();
  const markerCount = (text.match(/(?:^|\\n)# tests [0-9]+\\n/g) || []).length;
  if (markerCount !== 1) return { summary:null, invalidReason:"footer_marker_count", markerCount };
  const matches = [...text.matchAll(/(?:^|\\n)# tests ([0-9]+)\\n(?:# suites ([0-9]+)\\n)?# pass ([0-9]+)\\n# fail ([0-9]+)\\n# cancelled ([0-9]+)\\n(?:# skipped ([0-9]+)\\n)?(?:# todo ([0-9]+)\\n)?(?:# duration_ms ([0-9]+(?:\\.[0-9]+)?)\\n?)?$/g)];
  if (matches.length !== 1) return { summary:null, invalidReason:"footer_shape", footerMatches:matches.length };
  const m = matches[0];
  const summary = { total:Number(m[1]), suites:Number(m[2]||0), passed:Number(m[3]), failed:Number(m[4]), cancelled:Number(m[5]), skipped:Number(m[6]||0), todo:Number(m[7]||0) };
  if (Object.values(summary).some(value => !Number.isSafeInteger(value) || value < 0)) {
    return { summary:null, invalidReason:"footer_number_invalid" };
  }
  if (summary.total !== summary.passed + summary.failed + summary.cancelled + summary.skipped + summary.todo) {
    return { summary:null, invalidReason:"footer_count_inconsistent" };
  }
  // Horizontal whitespace only: \\s also consumes newlines and can make a
  // multiline TAP stream appear to contain a different assertion record set.
  const assertions = [...text.matchAll(/^[ \\t]*(ok|not ok) ([0-9]+)(?: - ([^\\n]*))?[ \\t]*$/gm)];
  if (assertions.length !== summary.total) {
    return { summary:null, invalidReason:"assertion_record_count_mismatch", assertionCount:assertions.length, expectedCount:summary.total };
  }
  const observed = { passed:0, failed:0, skipped:0, todo:0 };
  for (const assertion of assertions) {
    const label = String(assertion[3] || "");
    if (/\\bTODO\\b/i.test(label)) observed.todo++;
    else if (/\\bSKIP\\b/i.test(label)) observed.skipped++;
    else if (assertion[1] === "not ok") observed.failed++;
    else observed.passed++;
  }
  if (observed.passed !== summary.passed || observed.failed !== summary.failed ||
      observed.skipped !== summary.skipped || observed.todo !== summary.todo ||
      summary.cancelled !== 0) {
    return { summary:null, invalidReason:"assertion_footer_count_mismatch", observed, summary };
  }
  return { summary, invalidReason:null, assertionCount:assertions.length };
}
function classifyFailure(output) {
  const text = String(output || "").slice(-24000);
  if (/ERR_MODULE_NOT_FOUND|Cannot find module/i.test(text)) return "module_resolution";
  if (/SyntaxError|ERR_PARSE/i.test(text)) return "syntax";
  if (/AssertionError|assertion/i.test(text)) return "assertion";
  if (/TypeError/i.test(text)) return "type_error";
  if (/TimeoutError|timed? out/i.test(text)) return "timeout";
  return "test_failure_unclassified";
}
/** Return bounded, non-source-bearing test evidence suitable for owner task reports. */
export function summarizeIntelligenceTestOutput({ stdout = "", stderr = "", exitCode } = {}) {
  if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255) return { valid:false, code:"invalid_exit_code" };
  const combined = (String(stdout||"").slice(-24000) + "\\n" + String(stderr||"").slice(-12000)).slice(-36000);
  const parsed = parseTapSummary(stdout);
  const summary = parsed.summary;
  if (!summary) return {
    valid:false, code:"tap_summary_missing_or_invalid", exitCode,
    parseDiagnostic: { reason:parsed.invalidReason, ...(Number.isInteger(parsed.markerCount)?{markerCount:parsed.markerCount}:{}),
      ...(Number.isInteger(parsed.footerMatches)?{footerMatches:parsed.footerMatches}:{}),
      ...(Number.isInteger(parsed.assertionCount)?{assertionCount:parsed.assertionCount}:{}),
      ...(Number.isInteger(parsed.expectedCount)?{expectedCount:parsed.expectedCount}:{}),
      ...(parsed.observed?{observed:parsed.observed}:{}), ...(parsed.summary?{footerSummary:parsed.summary}:{}) },
    failureClass:exitCode===0?"test_output_unverified":classifyFailure(combined), failedTests:[]
  };
  const failedTests = [...String(stdout||"").matchAll(/^[ \\t]*not ok [0-9]+ - ([^\\n]{1,500})[ \\t]*$/gm)]
    .slice(0,MAX_FAILURES).map(match=>boundedText(match[1],MAX_NAME_LENGTH))
    .filter(name=>name&&!/(?:secret|token|credential|wallet|authorization|bearer)/i.test(name));
  return {
    valid:true, exitCode,
    passed:exitCode===0&&summary.total>0&&summary.passed>0&&summary.failed===0&&summary.cancelled===0&&summary.skipped===0&&summary.todo===0,
    summary,
    failureClass:summary.failed>0?classifyFailure(combined):exitCode===0?"none":"runner_exit_nonzero",
    failedTests, failedTestsTruncated:Math.max(0,summary.failed-failedTests.length)
  };
}

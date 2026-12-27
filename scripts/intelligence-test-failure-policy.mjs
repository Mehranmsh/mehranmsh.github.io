export const EXACT_TEST_FAILURE_CODES = Object.freeze([
  "isolated_repair_tests_failed",
  "repository_tests_failed",
  "unclassified_test_failure"
]);
export const TEST_AUTHORING_FAILURE_CODE = "isolated_test_authoring_failed";

export function isExactTestFailureCode(code) {
  return EXACT_TEST_FAILURE_CODES.includes(code);
}
export function isTestAuthoringFailureCode(code) {
  return code === TEST_AUTHORING_FAILURE_CODE;
}
export function isTestTargetFailureCode(code) {
  return isExactTestFailureCode(code) || isTestAuthoringFailureCode(code);
}

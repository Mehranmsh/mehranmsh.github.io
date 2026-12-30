import test from 'node:test';
import assert from 'node:assert/strict';
import { isExactTestFailureCode, isTestAuthoringFailureCode, isTestTargetFailureCode } from './intelligence-test-failure-policy.mjs';

test('isExactTestFailureCode returns true for exact test failure codes', () => {
  assert.ok(isExactTestFailureCode('isolated_repair_tests_failed'));
  assert.ok(isExactTestFailureCode('repository_tests_failed'));
  assert.ok(isExactTestFailureCode('unclassified_test_failure'));
  assert.equal(isExactTestFailureCode('unknown_failure'), false);
});

test('isExactTestFailureCode returns false for non-exact test failure codes', () => {
  assert.equal(isExactTestFailureCode('isolated_test_authoring_failed'), false);
});

test('isTestAuthoringFailureCode returns true for test authoring failure code', () => {
  assert.ok(isTestAuthoringFailureCode('isolated_test_authoring_failed'));
  assert.equal(isTestAuthoringFailureCode('unknown_failure'), false);
});

test('isTestTargetFailureCode returns true for test target failure codes', () => {
  assert.ok(isTestTargetFailureCode('isolated_repair_tests_failed'));
  assert.ok(isTestTargetFailureCode('isolated_test_authoring_failed'));
  assert.equal(isTestTargetFailureCode('unknown_failure'), false);
});

test('isTestTargetFailureCode returns false for non-test target failure codes', () => {
  assert.equal(isTestTargetFailureCode('repository_tests_passed'), false);
});

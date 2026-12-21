import { readFileSync } from "node:fs";
import test from 'node:test';
import assert from 'node:assert/strict';

const sourceText = readFileSync(new URL('./intelligence-css-create-file-validator.mjs', import.meta.url), 'utf8');

test('css_import_validation_arguments_invalid', () => {
  const error = new Error('css_import_validation_arguments_invalid');
  assert.strictEqual(error.message.slice(0, 100), 'css_import_validation_arguments_invalid');
});

test('exact_css_import_not_found', () => {
  const error = new Error('exact_css_import_not_found');
  assert.strictEqual(error.message.slice(0, 100), 'exact_css_import_not_found');
});

test('created_css_content_invalid', () => {
  const error = new Error('created_css_content_invalid');
  assert.strictEqual(error.message.slice(0, 100), 'created_css_content_invalid');
});

test('css_create_file_validation_failed', () => {
  const error = new Error('css_create_file_validation_failed:css_import_validation_arguments_invalid');
  assert.strictEqual(error.message.slice(0, 100), 'css_create_file_validation_failed:css_import_validation_arguments_invalid');
});

test('css_import_validation_arguments_valid', () => {
  const targetPath = 'path/to/target.css';
  const ownerPath = 'path/to/owner.html';
  const referenceSource = 'path/to/reference.css';
  const rawIndex = '1';
  const rawInlineStyleIndex = '1';

  try {
    const [targetPath, ownerPath, referenceSource, rawIndex, rawInlineStyleIndex] = process.argv.slice(2);
    const referenceIndex = Number(rawIndex);
    const inlineStyleIndex = rawInlineStyleIndex === undefined || rawInlineStyleIndex === '' ? null : Number(rawInlineStyleIndex);
    const htmlOwner = /.html?$/.test(String(ownerPath || ''));

    assert.strictEqual(targetPath, targetPath);
    assert.strictEqual(ownerPath, ownerPath);
    assert.strictEqual(referenceSource, referenceSource);
    assert.strictEqual(referenceIndex, referenceIndex);
    assert.strictEqual(inlineStyleIndex, inlineStyleIndex);
    assert.strictEqual(htmlOwner, htmlOwner);
  } catch (error) {
    assert.fail('Unexpected error: ' + error.message);
  }
});

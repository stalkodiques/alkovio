import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig } from '../lib/config.mjs';

const base = { accessToken: 'fixture-multiple-index-token-123456789', allDebridApiKey: 'fixture-only-key', pastes: ['direct-paste'] };

test('index lists normalize Paste URLs, deduplicate codes and retain their original order', () => {
  const config = validateConfig({ ...base, indexPastes: [
    ' index-first ', 'https://paste.lesalkodiques.com/index-second/',
    'https://paste.lesalkodiques.com/index-first', 'index-second', 'Index-Third',
  ] });
  assert.deepEqual(config.indexPastes, ['index-first', 'index-second', 'Index-Third']);
  assert.equal(config.indexPaste, 'index-first');
});

test('absent or undefined canonical lists migrate the legacy index and provide the compatibility alias', () => {
  for (const extra of [{}, { indexPastes: undefined }]) {
    const config = validateConfig({ ...base, ...extra, indexPaste: 'https://paste.lesalkodiques.com/legacy-index' });
    assert.deepEqual(config.indexPastes, ['legacy-index']);
    assert.equal(config.indexPaste, 'legacy-index');
  }
  assert.deepEqual(validateConfig(base).indexPastes, []);
  assert.deepEqual(validateConfig({ ...base, indexPaste: '' }).indexPastes, []);
});

test('explicit canonical lists take precedence over a stale or malformed legacy index', () => {
  for (const indexPastes of [[], ['canonical-index']]) {
    const config = validateConfig({ ...base, indexPastes, indexPaste: 'https://evil.invalid/legacy-index' });
    assert.deepEqual(config.indexPastes, indexPastes);
    assert.equal(config.indexPaste, indexPastes[0] ?? '');
    assert.deepEqual(validateConfig(config).indexPastes, indexPastes);
  }
});

test('index lists allow up to 32 unique codes and 128 total entries', () => {
  const indices = Array.from({ length: 32 }, (_, index) => `index-${index}`);
  assert.deepEqual(validateConfig({ ...base, indexPastes: indices }).indexPastes, indices);
  assert.deepEqual(validateConfig({ ...base, indexPastes: Array(128).fill('index-first') }).indexPastes, ['index-first']);
  assert.throws(() => validateConfig({ ...base, indexPastes: [...indices, 'index-extra'] }), /32/);
  assert.throws(() => validateConfig({ ...base, indexPastes: Array(129).fill('index-first') }), /128/);
});

test('malformed index lists, entries and unsafe URLs are rejected without coercion', () => {
  for (const indexPastes of [
    null, {}, 'index-first', 42,
    [null], [42], [{}], [''], ['abc'], ['a'.repeat(101)], ['index-first\n'],
    ['http://paste.lesalkodiques.com/index-first'], ['https://evil.invalid/index-first'],
    ['https://user:secret@paste.lesalkodiques.com/index-first'],
    ['https://paste.lesalkodiques.com:8443/index-first'],
    ['https://paste.lesalkodiques.com/index-first?key=fixture'],
    ['https://paste.lesalkodiques.com/index-first#fixture'],
    ['https://paste.lesalkodiques.com/raw/index-first'],
  ]) assert.throws(() => validateConfig({ ...base, indexPastes }));
});

test('complete configuration requires a canonical index or another source; clearing indexes cannot revive the alias', () => {
  assert.doesNotThrow(() => validateConfig({ ...base, pastes: [], indexPastes: ['index-first', 'index-second'] }));
  assert.throws(() => validateConfig({ ...base, pastes: [], indexPastes: [], indexPaste: 'legacy-index' }), /Ajoutez/);
  const draft = validateConfig({ ...base, pastes: [], indexPastes: [], indexPaste: 'legacy-index' }, undefined, { allowIncomplete: true });
  assert.deepEqual(draft.indexPastes, []);
  assert.equal(draft.indexPaste, '');
});

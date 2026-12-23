import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createConfigStore } from '../lib/config-store.mjs';
import { validateConfig } from '../lib/config.mjs';

const FIXTURE_KEYS = {
  allDebridApiKey: 'fixture-only-alldebrid-key',
  pasteApiKey: 'fixture-only-paste-key',
  tmdbApiKey: 'fixture-only-tmdb-key',
};

async function fixture(t, initial) {
  const temporaryRoot = resolve(tmpdir());
  const directory = await mkdtemp(join(temporaryRoot, 'alkoscan-config-store-test-'));
  t.after(async () => {
    // This directory was created above; never recursively remove any other path.
    assert.equal(dirname(directory), temporaryRoot);
    assert.ok(basename(directory).startsWith('alkoscan-config-store-test-'));
    await rm(directory, { recursive: true, force: true });
  });
  const path = join(directory, 'fixture.config.json');
  if (initial !== undefined) await writeFile(path, typeof initial === 'string' ? initial : JSON.stringify(initial), 'utf8');
  const store = await createConfigStore(path);
  return { directory, path, store };
}

function assertPrivateValuesAbsent(publicConfig, secrets) {
  const json = JSON.stringify(publicConfig);
  for (const field of ['accessToken', 'allDebridApiKey', 'pasteApiKey', 'tmdbApiKey']) assert.equal(Object.hasOwn(publicConfig, field), false);
  for (const value of secrets) assert.equal(json.includes(value), false);
}

test('a fresh draft has no required account or source, generates an independent stable token, and exposes no secret', async t => {
  const { store, path } = await fixture(t);
  const other = await fixture(t);
  const config = store.config();
  assert.match(config.accessToken, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(config.accessToken, other.store.config().accessToken);
  assert.equal(store.config().accessToken, config.accessToken);
  assert.equal(config.allDebridApiKey, '');
  assert.equal(config.refreshSeconds, 43200);
  assert.equal(config.indexPaste, '');
  assert.deepEqual(config.indexPastes, []);
  assert.deepEqual(config.pastes, []);
  assert.deepEqual(config.files, []);
  assert.deepEqual(store.credentials(), { allDebrid: false, paste: false, tmdb: false });
  assertPrivateValuesAbsent(store.publicConfig(), [config.accessToken]);
  const accepted = validateConfig({ accessToken: config.accessToken }, dirname(path), { allowIncomplete: true });
  assert.equal(accepted.allDebridApiKey, '');
  assert.deepEqual(accepted.pastes, []);
  assert.throws(() => validateConfig({ accessToken: config.accessToken }, dirname(path)), /AllDebrid/);
  await assert.rejects(readFile(path), { code: 'ENOENT' });
});

test('the previous five-minute default migrates to twelve hours while preserving credentials and custom intervals', async t => {
  const initial = { accessToken: 'fixture-cache-migration-token-123456789', refreshSeconds: 300, indexPaste: 'fixture-index', ...FIXTURE_KEYS };
  const legacy = await fixture(t, initial);
  assert.equal(legacy.store.config().refreshSeconds, 43200);
  for (const [field, value] of Object.entries(FIXTURE_KEYS)) assert.equal(legacy.store.config()[field], value);
  assert.equal(legacy.store.config().accessToken, initial.accessToken);
  await legacy.store.update({ pageSize: 50 });
  assert.equal(JSON.parse(await readFile(legacy.path, 'utf8')).refreshSeconds, 43200);
  const custom = await fixture(t, { ...initial, refreshSeconds: 7200 });
  assert.equal(custom.store.config().refreshSeconds, 7200);
});

test('source and preference updates persist only to their fixture file, keeping the generated token stable across reopen', async t => {
  const { store, path } = await fixture(t);
  const token = store.config().accessToken;
  assert.equal(await store.update({
    indexPaste: 'https://paste.lesalkodiques.com/fixture-index',
    pastes: [{ id: 'fixture-movies', name: 'Films de test' }],
    files: [{ path: './fixture-export.txt', name: 'Export fictif' }],
    preferences: { displayMode: 'resolution', languages: ['ja', 'fr'], minSizeGiB: 1.5, maxSizeGiB: 20 },
    ...FIXTURE_KEYS,
  }), true);
  const saved = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(saved.accessToken, token);
  for (const [field, value] of Object.entries(FIXTURE_KEYS)) assert.equal(saved[field], value);
  assert.equal(saved.indexPaste, 'fixture-index');
  assert.deepEqual(saved.indexPastes, ['fixture-index']);
  assert.deepEqual(saved.pastes, [{ id: 'fixture-movies', name: 'Films de test' }]);
  assert.equal(saved.files[0].path, resolve(dirname(path), 'fixture-export.txt'));
  assert.equal(saved.preferences.displayMode, 'resolution');
  assert.deepEqual(saved.preferences.languages, ['ja', 'fr']);
  assert.equal(saved.preferences.minSizeGiB, 1.5);
  assert.equal(saved.preferences.maxSizeGiB, 20);
  assert.deepEqual(store.credentials(), { allDebrid: true, paste: true, tmdb: true });
  assertPrivateValuesAbsent(store.publicConfig(), [token, ...Object.values(FIXTURE_KEYS)]);
  assert.doesNotThrow(() => validateConfig(saved, dirname(path)));
  const reopened = await createConfigStore(path);
  assert.deepEqual(reopened.config(), store.config());
  assert.equal(reopened.config().accessToken, token);
});

test('config, public config and credential snapshots cannot mutate the live configuration', async t => {
  const { store } = await fixture(t);
  await store.update({ ...FIXTURE_KEYS, pastes: ['fixture-paste'], preferences: { languages: ['fr'], bannedWords: ['démo'] } });
  const internal = store.config();
  internal.accessToken = 'changed';
  internal.pastes[0].name = 'Changed';
  internal.preferences.languages.push('ja');
  const publicConfig = store.publicConfig();
  publicConfig.pastes.length = 0;
  publicConfig.preferences.bannedWords.push('another');
  const credentials = store.credentials();
  credentials.allDebrid = false;
  assert.notEqual(store.config().accessToken, 'changed');
  assert.equal(store.config().pastes[0].name, 'fixture-paste');
  assert.deepEqual(store.config().preferences.languages, ['fr']);
  assert.deepEqual(store.config().preferences.bannedWords, ['démo']);
  assert.equal(store.credentials().allDebrid, true);
});

test('empty secret fields preserve saved credentials, while explicit clear flags remove them', async t => {
  const { store, path } = await fixture(t);
  await store.update(FIXTURE_KEYS);
  const token = store.config().accessToken;
  assert.equal(await store.update({ allDebridApiKey: '', pasteApiKey: '', tmdbApiKey: '', pageSize: 50 }), true);
  for (const [field, value] of Object.entries(FIXTURE_KEYS)) assert.equal(store.config()[field], value);
  assert.equal(await store.update({ allDebridApiKey: '   ', pasteApiKey: ' ', tmdbApiKey: '  ' }), true);
  for (const [field, value] of Object.entries(FIXTURE_KEYS)) assert.equal(store.config()[field], value);
  assert.equal(await store.update({ clearPasteApiKey: true }), true);
  assert.deepEqual(store.credentials(), { allDebrid: true, paste: false, tmdb: true });
  assert.equal(store.config().pasteApiKey, '');
  assert.equal(await store.update({ clearAllDebridApiKey: true, clearTmdbApiKey: true, tmdbApiKey: 'fixture-new-key-ignored-when-clearing' }), true);
  assert.deepEqual(store.credentials(), { allDebrid: false, paste: false, tmdb: false });
  assert.equal(store.config().tmdbApiKey, '');
  assert.equal(store.config().accessToken, token);
  const saved = await readFile(path, 'utf8');
  for (const value of [...Object.values(FIXTURE_KEYS), 'fixture-new-key-ignored-when-clearing']) assert.equal(saved.includes(value), false);
});

test('validation failure leaves both the previous file and in-memory state unchanged and permits retry', async t => {
  const { store, path, directory } = await fixture(t);
  await store.update({ port: 8901, ...FIXTURE_KEYS });
  const before = await readFile(path, 'utf8');
  const config = store.config();
  await assert.rejects(store.update({ port: 0, allDebridApiKey: 'fixture-invalid-replacement' }), /port/);
  assert.equal(await readFile(path, 'utf8'), before);
  assert.deepEqual(store.config(), config);
  assert.deepEqual(await readdir(directory), ['fixture.config.json']);
  assert.equal(await store.update({ port: 8902 }), true);
  assert.equal(store.config().port, 8902);
  assert.equal(store.config().allDebridApiKey, FIXTURE_KEYS.allDebridApiKey);
});

test('a stale guard before processing does not create a file or change the current draft', async t => {
  const { store, path, directory } = await fixture(t);
  const before = store.config();
  let checks = 0;
  assert.equal(await store.update({ port: 8903 }, { isCurrent: () => { checks++; return false; } }), false);
  assert.equal(checks, 1);
  assert.deepEqual(store.config(), before);
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  assert.deepEqual(await readdir(directory), []);
  assert.equal(await store.update({ port: 8904 }), true);
  assert.equal(store.config().port, 8904);
});

test('a guard becoming stale after the temporary write keeps the old file and cleans up before retry', async t => {
  const { store, path, directory } = await fixture(t);
  await store.update({ port: 8905 });
  const before = await readFile(path, 'utf8');
  const config = store.config();
  let checks = 0;
  assert.equal(await store.update({ port: 8906 }, { isCurrent: () => ++checks === 1 }), false);
  assert.equal(checks, 2);
  assert.equal(await readFile(path, 'utf8'), before);
  assert.deepEqual(store.config(), config);
  assert.deepEqual(await readdir(directory), ['fixture.config.json']);
  assert.equal(await store.update({ port: 8907 }), true);
  assert.equal(JSON.parse(await readFile(path, 'utf8')).port, 8907);
});

test('concurrent updates serialize against the latest committed state without losing distinct fields', async t => {
  const { store, path, directory } = await fixture(t);
  const token = store.config().accessToken;
  const updates = [
    store.update({ port: 8908 }),
    store.update({ allDebridApiKey: FIXTURE_KEYS.allDebridApiKey }),
    store.update({ indexPaste: 'fixture-index' }),
    store.update({ preferences: { displayMode: 'detailed', hdr: 'prefer' } }),
    store.update({ pageSize: 60, refreshSeconds: 120 }),
  ];
  assert.deepEqual(await Promise.all(updates), [true, true, true, true, true]);
  const saved = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(saved.port, 8908);
  assert.equal(saved.allDebridApiKey, FIXTURE_KEYS.allDebridApiKey);
  assert.equal(saved.indexPaste, 'fixture-index');
  assert.equal(saved.preferences.displayMode, 'detailed');
  assert.equal(saved.preferences.hdr, 'prefer');
  assert.equal(saved.pageSize, 60);
  assert.equal(saved.refreshSeconds, 120);
  assert.equal(saved.accessToken, token);
  assert.deepEqual(store.config(), saved);
  assert.deepEqual(await readdir(directory), ['fixture.config.json']);
});

test('a rejected queued update does not cancel later valid updates', async t => {
  const { store, path } = await fixture(t);
  const results = await Promise.allSettled([
    store.update({ port: 8909 }),
    store.update({ port: -1 }),
    store.update({ indexPaste: 'fixture-index' }),
    store.update({ pageSize: 70 }),
  ]);
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
  const saved = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(saved.port, 8909);
  assert.equal(saved.indexPaste, 'fixture-index');
  assert.equal(saved.pageSize, 70);
});

test('partial preference patches preserve other choices and concurrent preference edits merge without lost fields', async t => {
  const { store, path } = await fixture(t);
  await store.update({ preferences: { displayMode: 'resolution', languages: ['ja', 'fr'], minSizeGiB: 1.5 } });
  assert.equal(await store.update({ preferences: { hdr: 'prefer' } }), true);
  assert.equal(store.config().preferences.displayMode, 'resolution');
  assert.deepEqual(store.config().preferences.languages, ['ja', 'fr']);
  assert.equal(store.config().preferences.minSizeGiB, 1.5);
  assert.equal(store.config().preferences.hdr, 'prefer');
  assert.deepEqual(await Promise.all([
    store.update({ preferences: { displayMode: 'detailed' } }),
    store.update({ preferences: { surround: 'only' } }),
    store.update({ preferences: { bannedWords: ['démo'] } }),
  ]), [true, true, true]);
  const saved = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(saved.preferences.displayMode, 'detailed');
  assert.equal(saved.preferences.surround, 'only');
  assert.deepEqual(saved.preferences.bannedWords, ['démo']);
  assert.equal(saved.preferences.hdr, 'prefer');
  assert.equal(saved.preferences.minSizeGiB, 1.5);
  assert.deepEqual(saved.preferences.languages, ['ja', 'fr']);
});

test('unknown patch fields, prototype injection and malformed preferences never alter saved settings', async t => {
  const { store, path, directory } = await fixture(t);
  await store.update({ port: 8910 });
  const before = await readFile(path, 'utf8');
  const patches = [
    null, [], 'invalid', { accessToken: 'fixture-cannot-replace-token' }, { unknown: true },
    JSON.parse('{"__proto__":{"polluted":true}}'), { constructor: { prototype: { polluted: true } } },
    { preferences: { bitrate: 3000 } }, { preferences: { displayMode: 'grid' } },
    { preferences: { languages: ['not-a-language'] } }, { preferences: { hdr: true } },
    { preferences: { bannedWords: [42] } }, { preferences: { minSizeGiB: 20, maxSizeGiB: 1 } },
  ];
  for (const patch of patches) {
    await assert.rejects(store.update(patch));
    assert.equal(await readFile(path, 'utf8'), before);
    assert.equal(store.config().port, 8910);
  }
  assert.equal({}.polluted, undefined);
  assert.deepEqual(await readdir(directory), ['fixture.config.json']);
});

test('an existing token is retained without rewriting the file, and invalid local JSON is not overwritten', async t => {
  const token = 'fixture-existing-access-token-123456';
  const existingText = JSON.stringify({ accessToken: token, ...FIXTURE_KEYS, indexPaste: 'fixture-index' });
  const { store, path } = await fixture(t, existingText);
  assert.equal(store.config().accessToken, token);
  assert.deepEqual(store.config().indexPastes, ['fixture-index']);
  assert.equal(await readFile(path, 'utf8'), existingText);
  assertPrivateValuesAbsent(store.publicConfig(), [token, ...Object.values(FIXTURE_KEYS)]);
  const brokenPath = join(dirname(path), 'fixture.invalid.json');
  const broken = '{"fixture":"unfinished"';
  await writeFile(brokenPath, broken, 'utf8');
  await assert.rejects(createConfigStore(brokenPath), /Configuration locale illisible/);
  assert.equal(await readFile(brokenPath, 'utf8'), broken);
});

test('legacy index configurations migrate on the next save without changing credentials, token or preferences', async t => {
  const token = 'fixture-legacy-index-access-token-123456';
  const initial = { accessToken: token, ...FIXTURE_KEYS, indexPaste: 'https://paste.lesalkodiques.com/legacy-index', preferences: { languages: ['ja', 'fr'], hdr: 'prefer' } };
  const { store, path } = await fixture(t, initial);
  const preferences = store.config().preferences;
  assert.deepEqual(store.config().indexPastes, ['legacy-index']);
  assert.equal(store.config().indexPaste, 'legacy-index');
  assert.equal(await store.update({ pageSize: 55 }), true);
  const saved = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(saved.indexPastes, ['legacy-index']);
  assert.equal(saved.indexPaste, 'legacy-index');
  assert.equal(saved.accessToken, token);
  assert.deepEqual(saved.preferences, preferences);
  for (const [field, value] of Object.entries(FIXTURE_KEYS)) assert.equal(saved[field], value);
  assert.deepEqual((await createConfigStore(path)).config(), store.config());
});

test('multiple index updates normalize and deduplicate in order while preserving other settings', async t => {
  const { store, path } = await fixture(t);
  await store.update({ ...FIXTURE_KEYS, preferences: { displayMode: 'resolution', languages: ['fr', 'ja'] } });
  const before = store.config();
  await store.update({ indexPastes: ['index-first', 'https://paste.lesalkodiques.com/index-second/', ' index-first ', 'index-third'] });
  const expected = ['index-first', 'index-second', 'index-third'];
  assert.deepEqual(store.config().indexPastes, expected);
  assert.equal(store.config().indexPaste, 'index-first');
  assert.equal(store.config().accessToken, before.accessToken);
  assert.deepEqual(store.config().preferences, before.preferences);
  for (const [field, value] of Object.entries(FIXTURE_KEYS)) assert.equal(store.config()[field], value);
  const saved = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(saved.indexPastes, expected);
  assert.deepEqual(store.publicConfig().indexPastes, expected);
  const publicConfig = store.publicConfig();
  publicConfig.indexPastes.push('mutated-index');
  assert.deepEqual(store.config().indexPastes, expected);
});

test('an explicit empty index list overrides and clears the legacy alias permanently', async t => {
  const { store, path } = await fixture(t, { accessToken: 'fixture-empty-index-access-token-123456', ...FIXTURE_KEYS, indexPaste: 'legacy-index' });
  await store.update({ indexPastes: [], indexPaste: 'stale-legacy-index' });
  assert.deepEqual(store.config().indexPastes, []);
  assert.equal(store.config().indexPaste, '');
  await store.update({ pageSize: 75 });
  const reopened = await createConfigStore(path);
  assert.deepEqual(reopened.config().indexPastes, []);
  assert.equal(reopened.config().indexPaste, '');
  const saved = await readFile(path, 'utf8');
  assert.equal(saved.includes('legacy-index'), false);
});

test('legacy single-index API patches still replace or clear the selection; new lists take precedence', async t => {
  const { store, path } = await fixture(t);
  await store.update({ indexPastes: ['index-first', 'index-second'] });
  await store.update({ indexPaste: 'https://paste.lesalkodiques.com/legacy-replacement' });
  assert.deepEqual(store.config().indexPastes, ['legacy-replacement']);
  assert.equal(store.config().indexPaste, 'legacy-replacement');
  await store.update({ indexPaste: '' });
  assert.deepEqual(store.config().indexPastes, []);
  assert.equal(store.config().indexPaste, '');
  await store.update({ indexPaste: 'legacy-ignored', indexPastes: ['canonical-index'] });
  assert.deepEqual(store.config().indexPastes, ['canonical-index']);
  assert.equal(store.config().indexPaste, 'canonical-index');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).indexPastes, ['canonical-index']);
});

test('invalid multiple-index patches are atomic and leave no temporary files', async t => {
  const { store, path, directory } = await fixture(t);
  await store.update({ ...FIXTURE_KEYS, indexPastes: ['index-first', 'index-second'] });
  const before = store.config();
  const saved = await readFile(path, 'utf8');
  for (const indexPastes of [
    'index-first', null, {}, [42], [''], ['https://evil.invalid/index-first'],
    Array.from({ length: 33 }, (_, index) => `index-${index}`),
    Array(129).fill('index-first'),
  ]) {
    await assert.rejects(store.update({ indexPastes, indexPaste: 'legacy-does-not-rescue', allDebridApiKey: 'fixture-key-must-not-be-saved' }));
    assert.deepEqual(store.config(), before);
    assert.equal(await readFile(path, 'utf8'), saved);
    assert.deepEqual(await readdir(directory), ['fixture.config.json']);
  }
  await store.update({ indexPastes: ['replacement-index'] });
  assert.deepEqual(store.config().indexPastes, ['replacement-index']);
});

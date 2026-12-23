import test from 'node:test';
import assert from 'node:assert/strict';
import { createPluginProfileUrl, parsePluginProfileUrl, profileFromConfig, pluginRepositoryBase } from '../lib/plugin-profile.mjs';

const base = 'https://owner.example.invalid/alkoscan/manifest.json';
const config = { indexPastes: ['fixture-index'], pastes: [{ id: 'fixture-movies', name: 'Cinéma français' }],
  allDebridApiKey: 'fixture-personal-debrid-key', pasteApiKey: 'fixture-personal-paste-key',
  accessToken: 'fixture-server-token-not-exported', tmdbApiKey: 'fixture-tmdb-not-exported', maxStreams: 50,
};

test('private configuration is placed only in a fragment, never in the HTTP request target', () => {
  const address = createPluginProfileUrl(base, config);
  const url = new URL(address);
  assert.equal(url.origin + url.pathname + url.search, base);
  assert.equal(url.search, '');
  assert.match(url.hash, /^#alkoscan=[a-f0-9]+$/);
  assert.equal(address.includes(config.allDebridApiKey), false);
  const parsed = parsePluginProfileUrl(address);
  assert.equal(parsed.profile.allDebridApiKey, config.allDebridApiKey);
  assert.equal(parsed.profile.pasteApiKey, config.pasteApiKey);
  assert.equal(parsed.profile.pastes[0].name, 'Cinéma français');
  assert.equal(parsed.base, base);
  assert.equal(parsed.profile.maxStreams, 5);
  assert.equal(JSON.stringify(parsed).includes(config.accessToken), false);
  assert.equal(JSON.stringify(parsed).includes(config.tmdbApiKey), false);
});

test('a configured URL is stable across independent devices and settings updates replace only its fragment', () => {
  const first = createPluginProfileUrl(base, config);
  assert.equal(createPluginProfileUrl(base, structuredClone(config)), first);
  const second = createPluginProfileUrl(base, { ...config, preferences: { displayMode: 'direct' } });
  assert.notEqual(first, second);
  assert.equal(parsePluginProfileUrl(first).base, parsePluginProfileUrl(second).base);
  assert.equal(parsePluginProfileUrl(second).profile.preferences.displayMode, 'direct');
});

test('profile generation rejects missing access, local exports and oversized personal configuration safely', () => {
  for (const candidate of [{ ...config, allDebridApiKey: '' }, { ...config, files: [{ path: 'fixture.txt' }] },
    { ...config, indexPastes: [] , pastes: [] }, { ...config, allDebridApiKey: 'x'.repeat(16384) }]) {
    assert.throws(() => profileFromConfig(candidate), error => {
      assert.equal(error.message.includes(config.allDebridApiKey), false);
      return true;
    });
  }
});

test('repository targets cannot inject credentials, query secrets, alternate protocols or fragments', () => {
  for (const value of ['http://example.invalid/manifest.json', 'https://u:p@example.invalid/manifest.json',
    `${base}?token=fixture`, `${base}#private`, 'https://example.invalid/other.json']) assert.throws(() => pluginRepositoryBase(value));
});

test('profile reader refuses malformed encodings, unknown fields and incomplete profiles', () => {
  const valid = parsePluginProfileUrl(createPluginProfileUrl(base, config)).profile;
  const encode = value => `${base}#alkoscan=${Buffer.from(JSON.stringify(value)).toString('hex')}`;
  for (const value of [`${base}#alkoscan=a`, `${base}#alkoscan=zz`, `${base}#alkoscan=ff`,
    encode({ ...valid, version: 2 }), encode({ ...valid, arbitrary: true }), encode({ ...valid, maxStreams: '5' })]) assert.throws(() => parsePluginProfileUrl(value));
});

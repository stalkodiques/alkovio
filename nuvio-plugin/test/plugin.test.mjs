import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { webcrypto, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { build } from '../scripts/build.mjs';

const { bundle } = await build();
const HEADER = 'CAT;TMDB;TITLE;SAISON;GROUPES;CAST;DIRECTOR;NETWORK;YEAR;GENRES;RES;SIZE;URLS=https://alldebrid.com/f/';
const AD_KEY = 'fixture-private-alldebrid-api-key';
const PASTE_KEY = 'fixture-private-paste-api-key';
const PROFILE = { version: 1, indexPastes: ['index-fixture'], pastes: [], preferences: {}, allDebridApiKey: AD_KEY, pasteApiKey: '', maxStreams: 5 };
const movie = `${HEADER}\nfilm;42;Film de démonstration;;[];[];[];[];2026;[28];['MULTI 2160p BluRay REMUX HDR10','VFF 1080p WEB-DL','VFF 720p WEB-DL'];['54.20','8.10','2.50'];['fixture4k','fixture1080','fixture720']`;
const series = `${HEADER}\nserie;84;Série de démonstration;0;[];[];[];[];2026;[18];VFF 1080p;['0.50','0.75'];{1:'fixture-special1',2:'fixture-special2'}\nserie;84;Série de démonstration;1;[];[];[];[];2026;[18];VFF 1080p;['0.50','0.75'];{1:'fixture-episode1',2:'fixture-episode2'}`;

function fixture(options = {}) {
  let time = Date.UTC(2026, 11, 23, 12);
  let cacheValue = options.rawCache ?? null;
  const h = { calls: [], writes: [], sources: new Map([
    ['index-fixture', '# Films\nFilms - films-fixture\nSéries - series-fixture'],
    ['films-fixture', movie], ['series-fixture', series],
  ]), now: () => time, advance: amount => { time += amount; }, pasteOffline: false };
  h.bridge = {
    read: () => cacheValue,
    write: value => { h.writes.push(value); cacheValue = value; return true; },
  };
  h.cache = () => cacheValue;
  h.fetchImpl = async (target, init) => {
    const request = { target, init };
    h.calls.push(request);
    assert.equal(init.redirect, 'manual');
    if (h.handler) { const result = await h.handler(request); if (result !== undefined) return result; }
    const url = new URL(target);
    if (url.origin === 'https://v3-cinemeta.strem.io') {
      assert.deepEqual(JSON.parse(JSON.stringify(init.headers)), { Accept: 'application/json' });
      assert.equal(init.body, undefined);
      const match = /^\/meta\/(movie|series)\/(tt\d{7,10})\.json$/.exec(url.pathname);
      assert.ok(match, 'Only strict public IMDb metadata requests are allowed');
      return Response.json({ meta: { id: match[2], type: match[1], imdb_id: match[2], moviedb_id: match[1] === 'movie' ? 42 : 84 } });
    }
    if (url.origin === 'https://paste.lesalkodiques.com') {
      if (h.pasteOffline) throw new Error(`Sensitive network failure ${PASTE_KEY}`);
      const id = url.pathname.startsWith('/raw/') ? url.pathname.slice(5) : url.searchParams.get('id');
      assert.ok(h.sources.has(id), 'Only explicit fixture sources may be read');
      assert.equal(init.headers.Authorization, undefined);
      if (url.pathname === '/api.php') {
        assert.equal(url.searchParams.get('action'), 'get');
        assert.equal(init.headers['X-API-Key'], PASTE_KEY);
        return Response.json({ success: true, paste: { slug: id, title: 'Source fictive', content: h.sources.get(id) } });
      }
      assert.equal(init.headers['X-API-Key'], undefined);
      return new Response(h.sources.get(id));
    }
    assert.equal(target, 'https://api.alldebrid.com/v4/link/unlock');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, `Bearer ${AD_KEY}`);
    assert.equal(init.headers['Content-Type'], 'application/x-www-form-urlencoded');
    const form = new URLSearchParams(init.body);
    const link = form.get('link');
    assert.match(link, /^https:\/\/alldebrid\.com\/f\/[A-Za-z0-9_-]+$/);
    assert.equal(form.get('agent'), 'AlkoscanNuvioLocal');
    return Response.json({ status: 'success', data: { link: `https://cdn.example.invalid/${link.split('/').at(-1)}.mkv` } });
  };
  h.context = (profile, runtime = {}) => {
    const MockDate = class extends Date { static now() { return time; } };
    const context = vm.createContext({ URL, URLSearchParams, TextEncoder, crypto: webcrypto, Date: MockDate, ...runtime,
      fetch: (...args) => h.fetchImpl(...args), ALKOSCAN_CACHE: h.bridge, PROFILE_JSON: JSON.stringify(profile ?? PROFILE), module: { exports: {} } });
    vm.runInContext('globalThis.ALKOSCAN_PROFILE = JSON.parse(PROFILE_JSON);', context);
    vm.runInContext(bundle, context, { timeout: 1000 });
    return { context, getStreams: (...args) => context.module.exports.getStreams(...args) };
  };
  h.unlocked = () => h.calls.filter(call => new URL(call.target).origin === 'https://api.alldebrid.com').map(call => new URLSearchParams(call.init.body).get('link').split('/').at(-1));
  h.pasteCalls = () => h.calls.filter(call => new URL(call.target).origin === 'https://paste.lesalkodiques.com');
  h.cinemetaCalls = () => h.calls.filter(call => new URL(call.target).origin === 'https://v3-cinemeta.strem.io');
  return h;
}

function noSecrets(value) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of [AD_KEY, PASTE_KEY]) assert.equal(raw.includes(secret), false);
}

// Reproduce the upstream URL object's exposed fields (no username/password),
// backed here by Node only to simulate the native Java/Ktor URL parser.
function nativeUrlShim(retainDefaultPort = false) {
  return class NuvioUrl {
    constructor(value) {
      const parsed = new URL(value);
      this.href = value;
      for (const field of ['protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash', 'origin']) this[field] = parsed[field];
      this.searchParams = new URLSearchParams(parsed.search);
      const explicit = /^https?:\/\/[^/?#]*:(\d+)(?:[/?#]|$)/i.exec(value);
      if (retainDefaultPort && explicit) this.port = String(Number(explicit[1]));
    }
  };
}

function nativeRuntime(retainDefaultPort) {
  return { URL: nativeUrlShim(retainDefaultPort), TextEncoder: undefined, Uint8Array: undefined,
    crypto: undefined, CryptoJS: { SHA256: text => createHash('sha256').update(text).digest('hex') } };
}

test('bundle is a standalone CommonJS provider with no profile, secret, ESM or Node dependencies', async () => {
  noSecrets(bundle);
  assert.equal(/^\s*(?:import|export)\s/m.test(bundle), false);
  assert.equal(/\bnode:|\brequire\(/.test(bundle), false);
  const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.scrapers[0].id, 'alkoscan');
  assert.equal(manifest.scrapers[0].filename, 'providers/alkoscan.js');
  assert.equal(manifest.version, '0.1.1');
  assert.equal(manifest.scrapers[0].version, '0.1.1');
});

test('missing native profile/cache fails closed without network or an AllDebrid folder as stream', async () => {
  const h = fixture();
  const run = h.context();
  delete run.context.ALKOSCAN_CACHE;
  await assert.rejects(run.getStreams('42', 'movie'), /Full adaptée/);
  assert.equal(h.calls.length, 0);
  assert.equal(h.writes.length, 0);
});

test('a native CryptoJS SHA-256 bridge is supported and a missing digest bridge fails before network', async () => {
  const h = fixture();
  const run = h.context();
  run.context.crypto = { subtle: { digest: async () => { throw new Error('Unsupported native digest'); } } };
  run.context.CryptoJS = { SHA256: text => createHash('sha256').update(text).digest('hex') };
  assert.equal((await run.getStreams('42', 'movie')).length, 3);
  noSecrets(h.cache());
  const unavailable = fixture();
  const other = unavailable.context();
  other.context.crypto = undefined;
  await assert.rejects(other.getStreams('42', 'movie'), /SHA-256/);
  assert.equal(unavailable.calls.length, 0);
});

test('minimal Nuvio URL shims and CryptoJS work without TextEncoder, typed arrays or browser-only globals', async () => {
  for (const retainDefaultPort of [false, true]) {
    const h = fixture();
    h.sources.set('index-fixture', '# Films\nFilms - https://paste.lesalkodiques.com/films-fixture\nSéries - series-fixture');
    const transport = h.fetchImpl;
    // Native fetch exposes status/url/text, but no redirected flag.
    h.fetchImpl = async (...args) => {
      const response = await transport(...args);
      return { status: response.status, url: args[0], headers: response.headers, text: () => response.text() };
    };
    const runtime = nativeRuntime(retainDefaultPort);
    assert.equal('username' in new runtime.URL('https://user:password@cdn.example.invalid/'), false);
    assert.equal('password' in new runtime.URL('https://user:password@cdn.example.invalid/'), false);
    const run = h.context(PROFILE, runtime);
    vm.runInContext('if (typeof Buffer !== "undefined" || typeof process !== "undefined" || typeof TextEncoder !== "undefined" || typeof Uint8Array !== "undefined" || typeof fetch !== "function") throw new Error("Runtime fixture incompatible");', run.context);
    assert.equal((await run.getStreams('42', 'movie')).length, 3);
    h.pasteOffline = true;
    assert.equal((await h.context(PROFILE, runtime).getStreams('84', 'tv', 0, 1)).length, 1);
    assert.equal(h.pasteCalls().length, 3);
    noSecrets(h.cache());
    const privatePaste = fixture();
    assert.equal((await privatePaste.context({ ...PROFILE, pasteApiKey: PASTE_KEY }, runtime).getStreams('42', 'movie')).length, 3);
  }
});

test('native URL shims reject media credentials, ambiguous authorities, invalid ports and AllDebrid folders', async () => {
  for (const retainDefaultPort of [false, true]) {
    for (const link of [
      'https://user:password@cdn.example.invalid/video.mkv', 'https://user@cdn.example.invalid/video.mkv',
      'https://cdn.example.invalid\\@evil.example.invalid/video.mkv', 'https://cdn.example.invalid%40evil.example.invalid/video.mkv',
      'https://cdn.example.invalid:65536/video.mkv', 'https://cdn.example.invalid:0/video.mkv',
      'https://alldebrid.com/f/fixture-folder', 'https://www.alldebrid.com./f/fixture-folder', 'file:///private/movie.mkv',
    ]) {
      const h = fixture();
      h.handler = ({ target }) => target.includes('alldebrid.com/v4') ? Response.json({ status: 'success', data: { link } }) : undefined;
      await assert.rejects(h.context(PROFILE, nativeRuntime(retainDefaultPort)).getStreams('42', 'movie'), error => {
        assert.match(error.message, /Aucun lien vidéo/);
        assert.equal(String(error).includes(link), false);
        return true;
      });
    }
  }
});

test('native URL shims accept media HTTPS default ports, explicit ports and bracketed IPv6', async () => {
  for (const retainDefaultPort of [false, true]) {
    for (const link of ['https://cdn.example.invalid:443/video.mkv?token=fixture#chapter', 'http://cdn.example.invalid:8080/video.mkv', 'https://[2001:db8::1]:8443/video.mkv']) {
      const h = fixture();
      h.handler = ({ target }) => target.includes('alldebrid.com/v4') ? Response.json({ status: 'success', data: { link } }) : undefined;
      const streams = await h.context(PROFILE, nativeRuntime(retainDefaultPort)).getStreams('42', 'movie');
      assert.equal(streams.length, 3);
      assert.equal(streams[0].url, link);
    }
  }
});

test('native parser metadata cannot change the media scheme, hostname or port', async () => {
  for (const altered of [{ protocol: 'ftp:' }, { hostname: 'other.example.invalid' }, { port: '1234' }]) {
    const h = fixture();
    const runtime = nativeRuntime(false), Base = runtime.URL;
    runtime.URL = class extends Base { constructor(value) { super(value); if (value.includes('cdn.example.invalid')) Object.assign(this, altered); } };
    await assert.rejects(h.context(PROFILE, runtime).getStreams('42', 'movie'), /Aucun lien vidéo/);
  }
});

test('native shims reject credentials, encoded authority and port in Paste index URLs before following them', async () => {
  for (const suffix of ['user:password@paste.lesalkodiques.com', 'paste.lesalkodiques.com:443', 'paste.lesalkodiques.com%40evil.example.invalid', 'paste.lesalkodiques.com\\@evil.example.invalid']) {
    const h = fixture();
    h.sources.set('index-fixture', `Films - https://${suffix}/films-fixture`);
    await assert.rejects(h.context(PROFILE, nativeRuntime(false)).getStreams('42', 'movie'), /index Alkoscan/);
    assert.equal(h.pasteCalls().length, 1);
    assert.equal(h.unlocked().length, 0);
    assert.equal(h.writes.length, 0);
  }
});

test('a native fetch URL mismatch is rejected even when the response has no redirected field', async () => {
  const h = fixture();
  h.handler = ({ target }) => ({ status: 200, url: target + '?unexpected=1', headers: { get: () => null }, text: async () => '# Films\nFilms - films-fixture' });
  await assert.rejects(h.context(PROFILE, nativeRuntime(false)).getStreams('42', 'movie'), /AlkoPaste/);
  assert.equal(h.calls.length, 1);
  assert.equal(h.writes.length, 0);
});

test('malformed profiles and preferences fail before fetching, with no supplied values in errors', async () => {
  for (const profile of [
    { ...PROFILE, version: 2 }, { ...PROFILE, allDebridApiKey: '' },
    { ...PROFILE, indexPastes: ['https://evil.example/secret'] },
    { ...PROFILE, maxStreams: 6 }, { ...PROFILE, preferences: { privateValue: AD_KEY } },
    { ...PROFILE, indexPastes: [], pastes: [] }, { ...PROFILE, extra: PASTE_KEY },
  ]) {
    const h = fixture();
    await assert.rejects(h.context(profile).getStreams('42', 'movie'), error => { noSecrets(String(error)); return true; });
    assert.equal(h.calls.length, 0);
  }
});

test('TMDb/type validation and episode requirements do not trigger downloads', async () => {
  const h = fixture();
  const run = h.context();
  for (const args of [['tt42', 'movie'], ['42', 'anime'], ['0', 'movie']]) await assert.rejects(run.getStreams(...args), /TMDb/);
  assert.deepEqual(Array.from(await run.getStreams('84', 'tv')), []);
  assert.equal(h.calls.length, 0);
});

test('public IMDb movie mapping uses only anonymous Cinemeta metadata before loading the TMDb catalogue', async () => {
  const h = fixture();
  const streams = await h.context({ ...PROFILE, pasteApiKey: PASTE_KEY }).getStreams('tt0000042', 'movie');
  assert.equal(streams.length, 3);
  assert.equal(streams[0].url, 'https://cdn.example.invalid/fixture4k.mkv');
  assert.equal(h.calls[0].target, 'https://v3-cinemeta.strem.io/meta/movie/tt0000042.json');
  assert.equal(h.cinemetaCalls().length, 1);
  const metadataCall = h.cinemetaCalls()[0];
  assert.deepEqual(JSON.parse(JSON.stringify(metadataCall.init.headers)), { Accept: 'application/json' });
  assert.equal(metadataCall.init.body, undefined);
  assert.equal(JSON.stringify(metadataCall).includes(AD_KEY), false);
  assert.equal(JSON.stringify(metadataCall).includes(PASTE_KEY), false);
  assert.equal(h.calls.some(call => call.target.includes('api.themoviedb.org') || call.target.includes('api_key=')), false);
  const cached = JSON.parse(h.cache());
  assert.equal(cached.records.some(record => record.tmdbId === '42'), true);
  assert.equal(h.cache().includes('tt0000042'), false);
  noSecrets(h.cache());
});

test('IMDb series and specials map to TMDb while the existing Paste cache is reused across contexts', async () => {
  const h = fixture();
  const initial = await h.context().getStreams('42', 'movie');
  const rawCache = h.cache();
  h.pasteOffline = true;
  const episode = await h.context(PROFILE, nativeRuntime(false)).getStreams('tt0000084', 'tv', 1, 2);
  assert.equal(episode.length, 1);
  assert.equal(episode[0].url, 'https://cdn.example.invalid/fixture-episode2.mkv');
  const special = await h.context().getStreams('tt0000084', 'series', 0, 1);
  assert.equal(special[0].url, 'https://cdn.example.invalid/fixture-special1.mkv');
  const mappedMovie = await h.context().getStreams('tt0000042', 'movie');
  assert.deepEqual(JSON.parse(JSON.stringify(mappedMovie)), JSON.parse(JSON.stringify(initial)));
  assert.equal(h.cinemetaCalls()[0].target, 'https://v3-cinemeta.strem.io/meta/series/tt0000084.json');
  assert.equal(h.pasteCalls().length, 3);
  assert.equal(h.writes.length, 1);
  assert.equal(h.cache(), rawCache);
});

test('IMDb metadata must match its exact identity and type and contain a positive integer TMDb ID', async () => {
  for (const meta of [
    { id: 'tt0000099', type: 'movie', moviedb_id: 42 },
    { id: 'tt0000042', type: 'series', moviedb_id: 42 },
    { id: 'tt0000042', type: 'movie', imdb_id: 'tt0000099', moviedb_id: 42 },
    { id: 'tt0000042', type: 'movie', imdb_id: null, moviedb_id: 42 },
    ...['42', 0, -42, 42.5, 10000000000, Number.MAX_SAFE_INTEGER, null].map(moviedb_id => ({ id: 'tt0000042', type: 'movie', moviedb_id })),
  ]) {
    const h = fixture();
    h.handler = ({ target }) => target.startsWith('https://v3-cinemeta.strem.io/') ? Response.json({ meta }) : undefined;
    assert.deepEqual(Array.from(await h.context().getStreams('tt0000042', 'movie')), []);
    assert.equal(h.calls.length, 1);
    assert.equal(h.pasteCalls().length, 0);
    assert.equal(h.unlocked().length, 0);
    assert.equal(h.writes.length, 0);
  }
  const optional = fixture();
  optional.handler = ({ target }) => target.startsWith('https://v3-cinemeta.strem.io/') ? Response.json({ meta: { id: 'tt0000042', type: 'movie', moviedb_id: 42 } }) : undefined;
  assert.equal((await optional.context().getStreams('tt0000042', 'movie')).length, 3);
});

test('malformed IMDb IDs, media types, missing episodes and invalid profiles cause no metadata request', async () => {
  const h = fixture();
  const run = h.context();
  for (const identity of ['tt42', 'tt123456', 'tt12345678901', 'TT1234567', 'tt1234567/extra', 'tt1234567?key=private', ' tt1234567', 'tt1234567:1:2', 42.5]) await assert.rejects(run.getStreams(identity, 'movie'), /TMDb\/IMDb/);
  await assert.rejects(run.getStreams('tt1234567', 'anime'), /type/);
  assert.deepEqual(Array.from(await run.getStreams('tt0000084', 'tv')), []);
  assert.deepEqual(Array.from(await run.getStreams('tt0000084', 'series', 1, 0)), []);
  assert.equal(h.calls.length, 0);
  const invalid = fixture();
  await assert.rejects(invalid.context({ ...PROFILE, extra: AD_KEY }).getStreams('tt0000042', 'movie'), /Profil/);
  assert.equal(invalid.calls.length, 0);
});

test('Cinemeta redirects, oversized responses and invalid JSON are refused without loading Pastes or leaking causes', async () => {
  for (const response of [new Response(null, { status: 302 }), new Response('{}', { headers: { 'content-length': '1000001' } }), new Response('{not json'), new Response(' '.repeat(1000001))]) {
    const h = fixture();
    h.handler = () => response;
    await assert.rejects(h.context().getStreams('tt0000042', 'movie'), error => { assert.match(error.message, /Cinemeta/); noSecrets(String(error)); return true; });
    assert.equal(h.calls.length, 1);
    assert.equal(h.pasteCalls().length, 0);
    assert.equal(h.unlocked().length, 0);
  }
  const failed = fixture();
  failed.handler = () => { throw new Error(AD_KEY + ' ' + PASTE_KEY); };
  await assert.rejects(failed.context().getStreams('tt0000042', 'movie'), error => { assert.match(error.message, /Cinemeta/); noSecrets(String(error)); assert.equal(error.cause, undefined); return true; });
});

test('public Paste index is downloaded once, direct links are unlocked locally with POST and secret bearer', async () => {
  const h = fixture();
  const streams = await h.context().getStreams('42', 'movie');
  assert.equal(streams.length, 3);
  assert.match(streams[0].name, /🟣 4K/u);
  assert.equal(streams[0].url, 'https://cdn.example.invalid/fixture4k.mkv');
  assert.equal(h.pasteCalls().length, 3);
  assert.deepEqual(h.unlocked(), ['fixture4k', 'fixture1080', 'fixture720']);
  assert.equal(h.writes.length, 1);
  noSecrets(streams);
  noSecrets(h.cache());
  assert.equal(h.cache().includes('https://cdn.example.invalid'), false);
});

test('a new VM invocation restores the native cache without downloading any Paste within twelve hours', async () => {
  const h = fixture();
  const first = await h.context().getStreams('42', 'movie');
  const downloaded = h.pasteCalls().length;
  h.pasteOffline = true;
  h.advance(11 * 3600000);
  const second = await h.context().getStreams('42', 'movie');
  assert.deepEqual(JSON.parse(JSON.stringify(second)), JSON.parse(JSON.stringify(first)));
  assert.equal(h.pasteCalls().length, downloaded);
  assert.equal(h.writes.length, 1);
});

test('the same synchronized profile works with three independent simulated native device caches', async () => {
  const names = [];
  for (const platform of ['tv-adapted', 'mobile-adapted', 'desktop-adapted']) {
    const h = fixture();
    const streams = await h.context(structuredClone(PROFILE)).getStreams('42', 'movie');
    names.push(streams[0].name);
    assert.equal(h.pasteCalls().length, 3, platform);
    noSecrets(h.cache());
    h.pasteOffline = true;
    assert.equal((await h.context().getStreams('84', 'tv', 1, 2))[0].url, 'https://cdn.example.invalid/fixture-episode2.mkv');
    assert.equal(h.pasteCalls().length, 3, platform);
  }
  assert.equal(new Set(names).size, 1);
});

test('private Paste API key stays in its own header and invalid identity never becomes usable cache', async () => {
  const h = fixture();
  const profile = { ...PROFILE, pasteApiKey: PASTE_KEY };
  assert.equal((await h.context(profile).getStreams('42', 'movie')).length, 3);
  assert.ok(h.pasteCalls().every(call => !call.target.includes(PASTE_KEY)));
  noSecrets(h.cache());
  const bad = fixture();
  bad.handler = ({ target }) => target.includes('api.php') ? Response.json({ success: true, paste: { slug: 'other-fixture', content: movie } }) : undefined;
  await assert.rejects(bad.context(profile).getStreams('42', 'movie'), /AlkoPaste/);
  assert.equal(bad.writes.length, 0);
  assert.equal(bad.unlocked().length, 0);
});

test('changed sources or Paste access invalidate cache but playback preferences reuse it', async () => {
  const h = fixture();
  await h.context().getStreams('42', 'movie');
  const initialReads = h.pasteCalls().length;
  await h.context({ ...PROFILE, preferences: { resolutions: ['1080'] } }).getStreams('42', 'movie');
  assert.equal(h.pasteCalls().length, initialReads);
  await h.context({ ...PROFILE, pasteApiKey: PASTE_KEY }).getStreams('42', 'movie');
  assert.equal(h.pasteCalls().length, initialReads * 2);
  h.sources.set('other-fixture', movie);
  await h.context({ ...PROFILE, indexPastes: [], pastes: [{ id: 'other-fixture', name: 'Autre source' }] }).getStreams('42', 'movie');
  assert.equal(h.pasteCalls().length, initialReads * 2 + 1);
});

test('an expired cache refreshes on next use and a failed replacement preserves the previous complete catalogue', async () => {
  const h = fixture();
  await h.context().getStreams('42', 'movie');
  const previous = h.cache();
  h.advance(12 * 3600000 + 1);
  h.sources.set('films-fixture', movie.replace('fixture4k', 'fixture-new4k'));
  h.sources.set('series-fixture', 'invalid incomplete paste');
  const streams = await h.context().getStreams('42', 'movie');
  assert.equal(streams[0].url, 'https://cdn.example.invalid/fixture4k.mkv');
  assert.equal(h.cache(), previous);
  assert.equal(h.writes.length, 1);
  h.sources.set('series-fixture', series);
  const refreshed = await h.context().getStreams('42', 'movie');
  assert.equal(refreshed[0].url, 'https://cdn.example.invalid/fixture-new4k.mkv');
  assert.equal(h.writes.length, 2);
});

test('corrupt cache is ignored and cannot inject a media URL or skip a source download', async () => {
  const h = fixture({ rawCache: '{not json' });
  assert.equal((await h.context().getStreams('42', 'movie')).length, 3);
  const compromised = JSON.parse(h.cache());
  compromised.records[0].links[0].url = 'https://evil.example/stream';
  const other = fixture({ rawCache: JSON.stringify(compromised) });
  assert.equal((await other.context().getStreams('42', 'movie')).length, 3);
  assert.equal(other.pasteCalls().length, 3);
});

test('cache write failure keeps playback available but never exposes the underlying storage failure', async () => {
  const h = fixture();
  h.bridge.write = () => { throw new Error(PASTE_KEY); };
  const run = h.context();
  assert.equal((await run.getStreams('42', 'movie')).length, 3);
  assert.equal((await run.getStreams('42', 'movie')).length, 3);
  assert.equal(h.pasteCalls().length, 3);
  assert.equal(h.cache(), null);
});

test('direct chooses the first filtered/sorted link exactly and never tries a fallback on unlock failure', async () => {
  const h = fixture();
  h.handler = ({ target }) => target.includes('alldebrid.com/v4') ? Response.json({ status: 'error', error: { message: AD_KEY } }) : undefined;
  const profile = { ...PROFILE, preferences: { displayMode: 'direct' } };
  await assert.rejects(h.context(profile).getStreams('42', 'movie'), error => { noSecrets(String(error)); return /premier lien/.test(error.message); });
  assert.deepEqual(h.unlocked(), ['fixture4k']);
});

test('source count, response size, redirects and native truncation fail before a partial cache or unlock', async () => {
  for (const response of [new Response('short', { headers: { 'content-length': '10000001' } }), new Response(movie, { status: 302 }), new Response(movie + '\n...[truncated]')]) {
    const h = fixture();
    h.handler = () => response;
    await assert.rejects(h.context().getStreams('42', 'movie'), /AlkoPaste/);
    assert.equal(h.writes.length, 0);
    assert.equal(h.unlocked().length, 0);
  }
  const h = fixture();
  h.sources.set('index-fixture', Array.from({ length: 129 }, (_, index) => `Source ${index} - source${String(index).padStart(3, '0')}`).join('\n'));
  await assert.rejects(h.context().getStreams('42', 'movie'), /128/);
  assert.equal(h.pasteCalls().length, 1);
  assert.equal(h.writes.length, 0);
});

test('AllDebrid folder, credentials in URL and non-HTTP destinations are never returned as video', async () => {
  for (const link of ['https://alldebrid.com/f/fixture-folder', 'https://user:password@cdn.example.invalid/video.mkv', 'file:///private/movie.mkv']) {
    const h = fixture();
    h.handler = ({ target }) => target.includes('alldebrid.com/v4') ? Response.json({ status: 'success', data: { link } }) : undefined;
    await assert.rejects(h.context().getStreams('42', 'movie'), /Aucun lien vidéo/);
  }
});

test('the maximum number of local unlocks is five and individual failures do not expose upstream messages', async () => {
  const h = fixture();
  const qualities = Array(8).fill('VFF 1080p WEB-DL');
  const keys = Array.from({ length: 8 }, (_, index) => `fixture-version${index}`);
  h.sources.set('films-fixture', `${HEADER}\nfilm;42;Démo;;[];[];[];[];2026;[28];${JSON.stringify(qualities)};[];${JSON.stringify(keys)}`);
  h.handler = ({ target, init }) => target.includes('alldebrid.com/v4') && init.body.includes('fixture-version0') ? new Response(AD_KEY, { status: 503 }) : undefined;
  const streams = await h.context().getStreams('42', 'movie');
  assert.equal(h.unlocked().length, 5);
  assert.equal(streams.length, 4);
  noSecrets(streams);
});

test('resolution grouping and detailed mode preserve the selected versions and explicit source labels', async () => {
  const h = fixture();
  const byResolution = await h.context({ ...PROFILE, preferences: { displayMode: 'resolution', colorResolutions: false } }).getStreams('42', 'movie');
  assert.equal(byResolution.length, 3);
  assert.equal(byResolution[0].name, 'Alkoscan · 4K');
  assert.equal(byResolution[0].quality, 2160);
  const detailed = await h.context({ ...PROFILE, preferences: { displayMode: 'detailed' } }).getStreams('42', 'movie');
  assert.match(detailed[0].title, /Film de démonstration\nMULTI 2160p BluRay REMUX HDR10\nFilms/u);
  assert.equal(h.pasteCalls().length, 3);
});

test('calls in one runtime serialize and share the first completed catalogue generation', async () => {
  const h = fixture();
  let entered;
  let release;
  const started = new Promise(resolve => { entered = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  h.handler = async ({ target }) => { if (target.endsWith('/raw/index-fixture')) { entered(); await waiting; } };
  const run = h.context();
  const first = run.getStreams('42', 'movie');
  const second = run.getStreams('84', 'tv', 0, 1);
  await started;
  assert.equal(h.calls.length, 1);
  release();
  const result = await Promise.all([first, second]);
  assert.equal(result[0].length, 3);
  assert.equal(result[1][0].url, 'https://cdn.example.invalid/fixture-special1.mkv');
  assert.equal(h.pasteCalls().length, 3);
});

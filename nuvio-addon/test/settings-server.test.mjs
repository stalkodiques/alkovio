import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createSettingsServer } from '../lib/settings-server.mjs';
import { parsePluginProfileUrl } from '../lib/plugin-profile.mjs';

const TOKEN = 'fixture-settings-nonce-0123456789';
const API_KEY = 'fixture-pin-private-api-key';
const CHECK = 'fixture-pin-private-check';
const PASTE_KEY = 'fixture-paste-private-api-key';
const TMDB_KEY = 'fixture-tmdb-private-api-key';
const NUVIO_PROFILE = 'fixture-private-selected-profile';
const NUVIO_PIN = 'fixture-private-profile-pin';
const NUVIO_SESSION = 'fixture-private-nuvio-session-token';
const MANIFEST_URL = 'http://127.0.0.1:7777/fixture-addon-access-token/manifest.json';
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const json = data => new Response(JSON.stringify({ status: 'success', data }));
const pinData = { pin: 'ABCD', check: CHECK, expires_in: 600, user_url: 'https://alldebrid.com/pin/?pin=ABCD' };

function fakeNuvioAuth(overrides = {}) {
  let state = { state: 'idle' };
  const calls = [];
  const model = {
    status: () => structuredClone(state),
    start: async () => { calls.push(['start']); state = { state: 'pending', userCode: 'TEST-CODE', verificationUrl: 'https://nuvio.tv/link' }; return structuredClone(state); },
    poll: async () => { calls.push(['poll']); state = { state: 'connected' }; return structuredClone(state); },
    cancel: async () => { calls.push(['cancel']); state = { state: 'idle' }; return structuredClone(state); },
    disconnect: async () => { calls.push(['disconnect']); state = { state: 'idle' }; return structuredClone(state); },
    install: async payload => { calls.push(['install', structuredClone(payload)]); state = { state: 'connected', installed: true }; return structuredClone(state); },
    installPlugin: async payload => { calls.push(['installPlugin', structuredClone(payload)]); state = { state: 'connected', pluginInstalled: true }; return structuredClone(state); },
    close: () => { calls.push(['close']); },
    ...overrides,
  };
  return { model, calls };
}

function assertNoSecrets(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of [API_KEY, CHECK, PASTE_KEY, TMDB_KEY, NUVIO_PROFILE, NUVIO_PIN, NUVIO_SESSION]) assert.equal(text.includes(secret), false);
  assert.equal(/"(?:apikey|apiKey|allDebridApiKey|pasteApiKey|tmdbApiKey|check)"\s*:/.test(text), false);
}

async function fixture(t, options = {}) {
  let time = 0;
  let applies = 0;
  const writes = [];
  const events = [];
  const current = {
    host: '127.0.0.1', port: 7777, indexPaste: '', pastes: [], files: [],
    refreshSeconds: 300, pageSize: 100, maxStreams: 50,
    allDebridApiKey: '', pasteApiKey: PASTE_KEY, tmdbApiKey: TMDB_KEY,
    accessToken: 'fixture-addon-access-token',
  };
  const store = {
    config: () => structuredClone(current),
    publicConfig: () => {
      const { accessToken, allDebridApiKey, pasteApiKey, tmdbApiKey, ...safe } = current;
      return structuredClone(safe);
    },
    credentials: () => ({ allDebrid: Boolean(current.allDebridApiKey), paste: Boolean(current.pasteApiKey), tmdb: Boolean(current.tmdbApiKey) }),
    update: async (patch, context = {}) => {
      const isCurrent = context.isCurrent ?? (() => true);
      if (!isCurrent()) return false;
      await options.beforeUpdate?.(patch, context);
      if (!isCurrent()) return false;
      if (patch.clearAllDebridApiKey) current.allDebridApiKey = '';
      for (const [field, value] of Object.entries(patch)) {
        if (field !== 'clearAllDebridApiKey') current[field] = structuredClone(value);
      }
      writes.push(structuredClone(patch));
      events.push('save');
      return true;
    },
  };
  const runtime = {
    status: () => ({ state: 'running', titleCount: 2 }),
    manifestUrls: () => [MANIFEST_URL],
    ...options.runtime,
  };
  const nuvio = fakeNuvioAuth();
  const server = createSettingsServer({
    store, runtime, token: TOKEN,
    nuvioAuth: options.nuvioAuth ?? nuvio.model,
    onApply: async () => { applies++; events.push('apply'); await options.onApply?.(store.config()); },
    authOptions: {
      now: () => time,
      requestTimeoutMs: 1000,
      fetchImpl: options.fetchImpl ?? (async () => { throw new Error('Unexpected mocked PIN request'); }),
    },
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  t.after(close);
  const port = server.address().port;

  function request(path, { method = 'GET', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path, method, headers, agent: false }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const result = { status: res.statusCode, headers: res.headers, text };
          if (res.headers['content-type']?.startsWith('application/json')) result.json = JSON.parse(text);
          resolve(result);
        });
      });
      req.setTimeout(3000, () => req.destroy(new Error('Local test request timed out')));
      req.on('error', reject);
      req.end(body);
    });
  }
  const api = (path, options) => request(`/${TOKEN}/api/${path}`, options);
  const post = (path, patch = {}, headers = {}) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(patch) });
  return { request, api, post, store, writes, events, port, runtime, nuvioCalls: nuvio.calls, close, time: value => { time = value; }, applies: () => applies };
}

test('Settings page, assets and API require the private path token', async t => {
  const app = await fixture(t);
  for (const path of ['/', '/index.html', '/settings.js', '/settings.css', '/resolution-style.mjs', '/api/state', '/wrong-token/api/state', `/${TOKEN}suffix/api/state`]) {
    const response = await app.request(path);
    assert.equal(response.status, 404);
    assertNoSecrets(response.text);
  }
  const response = await app.api('state');
  assert.equal(response.status, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  assert.equal(response.headers['x-frame-options'], 'DENY');
  assert.match(response.headers['content-security-policy'], /frame-ancestors 'none'/);
  assertNoSecrets(response.text);
  assert.deepEqual(response.json.credentials, { allDebrid: false, paste: true, tmdb: true });
  assert.deepEqual(response.json.auth, { state: 'idle' });
  assert.deepEqual(response.json.nuvio, { state: 'idle' });
});

test('Untrusted Host or Origin headers are rejected before page/API access or a mutation', async t => {
  const app = await fixture(t);
  for (const headers of [
    { Host: 'evil.invalid' },
    { Host: `127.0.0.1.evil.invalid:${app.port}` },
    { Origin: 'https://evil.invalid' },
    { Origin: `http://127.0.0.1:${app.port + 1}` },
    { Origin: 'null' },
  ]) {
    assert.equal((await app.api('state', { headers })).status, 403);
    assert.equal((await app.request(`/${TOKEN}/`, { headers })).status, 403);
    assert.equal((await app.post('settings', { indexPaste: 'fixture-code' }, headers)).status, 403);
  }
  assert.equal(app.writes.length, 0);
  assert.equal(app.applies(), 0);
  assert.equal((await app.api('state', { headers: { Origin: `http://127.0.0.1:${app.port}` } })).status, 200);
});

test('Every modifying API requires a JSON body and malformed JSON has no side effects', async t => {
  let externalRequests = 0;
  const app = await fixture(t, { fetchImpl: async () => { externalRequests++; return json(pinData); } });
  for (const path of ['settings', 'refresh', 'alldebrid/pin', 'alldebrid/cancel', 'nuvio/link', 'nuvio/cancel', 'nuvio/disconnect', 'nuvio/install', 'plugin/profile', 'nuvio/install-plugin']) {
    for (const headers of [{}, { 'Content-Type': 'text/plain' }, { 'Content-Type': 'application/x-www-form-urlencoded' }]) {
      const response = await app.api(path, { method: 'POST', headers, body: '{}' });
      assert.equal(response.status, 400);
      assert.match(response.json.error, /JSON/);
    }
    const malformed = await app.api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{invalid' });
    assert.equal(malformed.status, 400);
    assert.match(malformed.json.error, /JSON/);
  }
  assert.equal(externalRequests, 0);
  assert.equal(app.writes.length, 0);
  assert.equal(app.applies(), 0);
  assert.deepEqual(app.nuvioCalls, []);
});

test('Settings save finishes before applying the runtime and returns redacted refreshed state', async t => {
  const app = await fixture(t, { onApply: async config => { assert.equal(config.indexPaste, 'fixture-code'); } });
  const response = await app.post('settings', { indexPaste: 'fixture-code', refreshSeconds: 90 });
  assert.equal(response.status, 200);
  assert.deepEqual(app.writes, [{ indexPaste: 'fixture-code', refreshSeconds: 90 }]);
  assert.deepEqual(app.events, ['save', 'apply']);
  assert.equal(response.json.config.indexPaste, 'fixture-code');
  assert.equal(response.json.config.refreshSeconds, 90);
  assertNoSecrets(response.text);
  assert.equal((await app.post('refresh')).status, 200);
  assert.equal(app.applies(), 2);
  assert.equal(app.writes.length, 1);
});

test('Settings validation errors cannot echo arbitrary underlying data or secrets', async t => {
  const app = await fixture(t, { beforeUpdate: async () => { throw new Error(`Sensitive local failure ${API_KEY}`); } });
  const response = await app.post('settings', { indexPaste: 'fixture-code' });
  assert.equal(response.status, 400);
  assertNoSecrets(response.text);
  assert.equal(app.applies(), 0);
  assert.equal(app.writes.length, 0);
  assertNoSecrets((await app.api('state')).text);
});

test('Clearing AllDebrid credentials cancels an active PIN before any later poll', async t => {
  let externalRequests = 0;
  const app = await fixture(t, { fetchImpl: async () => { externalRequests++; return json(pinData); } });
  assert.equal((await app.post('alldebrid/pin')).json.auth.state, 'pending');
  const saved = await app.post('settings', { clearAllDebridApiKey: true });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.auth, { state: 'idle' });
  assert.equal(saved.json.credentials.allDebrid, false);
  app.time(5000);
  assert.deepEqual((await app.api('alldebrid/pin')).json.auth, { state: 'idle' });
  assert.equal(externalRequests, 1);
  assert.deepEqual(app.writes, [{ clearAllDebridApiKey: true }]);
});

test('PIN connection uses mocked endpoints, saves the acquired key and applies it without exposing secrets', async t => {
  let externalRequests = 0;
  const app = await fixture(t, { fetchImpl: async (target, options) => {
    externalRequests++;
    if (externalRequests === 1) {
      assert.equal(target, 'https://api.alldebrid.com/v4.1/pin/get');
      return json(pinData);
    }
    assert.equal(target, 'https://api.alldebrid.com/v4/pin/check');
    assert.equal(options.method, 'POST');
    assert.equal(options.body.get('pin'), 'ABCD');
    assert.equal(options.body.get('check'), CHECK);
    return json({ activated: true, expires_in: 590, apikey: API_KEY });
  }, onApply: async config => { assert.equal(config.allDebridApiKey, API_KEY); } });
  const started = await app.post('alldebrid/pin');
  assert.equal(started.status, 200);
  assert.equal(started.json.auth.state, 'pending');
  assert.equal(started.json.auth.pin, 'ABCD');
  assertNoSecrets(started.text);
  assertNoSecrets((await app.api('state')).text);
  assert.equal((await app.api('alldebrid/pin')).json.auth.state, 'pending');
  assert.equal(externalRequests, 1);
  app.time(5000);
  const connected = await app.api('alldebrid/pin');
  assert.equal(connected.status, 200);
  assert.deepEqual(connected.json.auth, { state: 'connected' });
  assertNoSecrets(connected.text);
  assert.deepEqual(app.writes, [{ allDebridApiKey: API_KEY }]);
  assert.deepEqual(app.events, ['save', 'apply']);
  assert.equal(externalRequests, 2);
  const state = await app.api('state');
  assert.equal(state.json.credentials.allDebrid, true);
  assertNoSecrets(state.text);
  await app.api('alldebrid/pin');
  assert.equal(externalRequests, 2);
  assert.equal(app.writes.length, 1);
});

test('Cancelling a PIN ignores its late activation response without saving credentials', async t => {
  const checking = deferred();
  const checkStarted = deferred();
  const app = await fixture(t, { fetchImpl: async target => {
    if (target.endsWith('/pin/get')) return json(pinData);
    checkStarted.resolve();
    return checking.promise;
  } });
  await app.post('alldebrid/pin');
  app.time(5000);
  const polling = app.api('alldebrid/pin');
  await checkStarted.promise;
  const cancelled = await app.post('alldebrid/cancel');
  assert.deepEqual(cancelled.json.auth, { state: 'idle' });
  assert.deepEqual((await polling).json.auth, { state: 'idle' });
  checking.resolve(json({ activated: true, expires_in: 590, apikey: API_KEY }));
  const state = await app.api('state');
  assert.deepEqual(state.json.auth, { state: 'idle' });
  assert.equal(state.json.credentials.allDebrid, false);
  assert.equal(app.writes.length, 0);
  assert.equal(app.applies(), 0);
  assertNoSecrets(state.text);
});

test('Cancelling during a deferred credential save invalidates the store commit guard', async t => {
  const saving = deferred();
  const saveStarted = deferred();
  let guard;
  const app = await fixture(t, {
    fetchImpl: async target => target.endsWith('/pin/get') ? json(pinData) : json({ activated: true, expires_in: 590, apikey: API_KEY }),
    beforeUpdate: async (patch, context) => {
      if (patch.allDebridApiKey) {
        guard = context.isCurrent;
        assert.equal(guard(), true);
        saveStarted.resolve();
        await saving.promise;
      }
    },
  });
  await app.post('alldebrid/pin'); app.time(5000);
  const polling = app.api('alldebrid/pin');
  await saveStarted.promise;
  assert.equal((await app.post('alldebrid/cancel')).status, 200);
  assert.equal(guard(), false);
  saving.resolve();
  assert.deepEqual((await polling).json.auth, { state: 'idle' });
  assert.equal(app.writes.length, 0);
  assert.equal(app.applies(), 0);
});

test('The settings page and its real assets are served with the expected MIME types', async t => {
  const assets = [
    ['', 'index.html', 'text/html'],
    ['index.html', 'index.html', 'text/html'],
    ['settings.js', 'settings.js', 'text/javascript'],
    ['settings.css', 'settings.css', 'text/css'],
    ['resolution-style.mjs', '../lib/resolution-style.mjs', 'text/javascript'],
  ];
  const app = await fixture(t);
  for (const [route, file, mime] of assets) {
    const response = await app.request(`/${TOKEN}/${route}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-type'].split(';')[0], mime);
    assert.equal(response.text, await readFile(new URL(`../public/${file}`, import.meta.url), 'utf8'));
    assert.ok(response.text.length > 0);
    assertNoSecrets(response.text);
  }
});

test('Nuvio link, poll, cancel and disconnect use only the injected model and preserve saved form inputs', async t => {
  const nuvio = fakeNuvioAuth();
  const app = await fixture(t, { nuvioAuth: nuvio.model });
  const before = app.store.config();
  const started = await app.post('nuvio/link');
  assert.equal(started.status, 200);
  assert.deepEqual(started.json, { nuvio: { state: 'pending', userCode: 'TEST-CODE', verificationUrl: 'https://nuvio.tv/link' } });
  assert.deepEqual((await app.api('state')).json.nuvio, started.json.nuvio);
  const polled = await app.api('nuvio/link');
  assert.equal(polled.status, 200);
  assert.deepEqual(polled.json, { nuvio: { state: 'connected' } });
  assert.deepEqual((await app.post('nuvio/cancel')).json, { nuvio: { state: 'idle' } });
  assert.deepEqual((await app.post('nuvio/disconnect')).json, { nuvio: { state: 'idle' } });
  assert.deepEqual(nuvio.calls, [['start'], ['poll'], ['cancel'], ['disconnect']]);
  assert.deepEqual(app.store.config(), before);
  assert.deepEqual(app.writes, []);
  assert.equal(app.applies(), 0);
  for (const response of [started, polled, await app.api('state')]) assertNoSecrets(response.text);
});

test('all Nuvio APIs reject the wrong path nonce and untrusted origins before invoking the model', async t => {
  const nuvio = fakeNuvioAuth();
  const app = await fixture(t, { nuvioAuth: nuvio.model });
  for (const route of ['nuvio/link', 'nuvio/cancel', 'nuvio/disconnect', 'nuvio/install']) {
    const body = JSON.stringify({ manifestUrl: MANIFEST_URL, profileId: NUVIO_PROFILE, pin: NUVIO_PIN });
    assert.equal((await app.request(`/wrong-${TOKEN}/api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).status, 404);
    for (const Origin of ['https://evil.invalid', `http://127.0.0.1:${app.port + 1}`, 'null']) {
      assert.equal((await app.post(route, { manifestUrl: MANIFEST_URL }, { Origin })).status, 403);
    }
  }
  assert.equal((await app.request(`/wrong-${TOKEN}/api/nuvio/link`)).status, 404);
  assert.equal((await app.api('nuvio/link', { headers: { Origin: 'https://evil.invalid' } })).status, 403);
  assert.deepEqual(nuvio.calls, []);
  assert.deepEqual(app.writes, []);
  assert.equal(app.applies(), 0);
  const valid = await app.post('nuvio/link', {}, { Origin: `http://127.0.0.1:${app.port}` });
  assert.equal(valid.status, 200);
  assert.deepEqual(nuvio.calls, [['start']]);
});

test('Nuvio install accepts only an exact currently advertised manifest URL before calling install', async t => {
  const nuvio = fakeNuvioAuth();
  const app = await fixture(t, { nuvioAuth: nuvio.model });
  const invalid = [
    {}, null, [], { manifestUrl: null }, { manifestUrl: 42 },
    { manifestUrl: '' }, { manifestUrl: MANIFEST_URL.replace(':7777/', ':7778/') },
    { manifestUrl: MANIFEST_URL.replace('127.0.0.1', 'localhost') },
    { manifestUrl: MANIFEST_URL.replace('http:', 'https:') },
    { manifestUrl: MANIFEST_URL.replace('127.0.0.1', 'evil.invalid') },
    { manifestUrl: MANIFEST_URL.replace('fixture-addon-access-token/', '') },
    { manifestUrl: MANIFEST_URL + '?configuration=changed' },
    { manifestUrl: MANIFEST_URL + '#fragment' }, { manifestUrl: ` ${MANIFEST_URL}` },
  ];
  for (const payload of invalid) {
    const response = await app.post('nuvio/install', payload);
    assert.equal(response.status, 400);
    assert.match(response.json.error, /Démarrez/);
    assertNoSecrets(response.text);
  }
  assert.deepEqual(nuvio.calls, []);
  app.runtime.manifestUrls = () => [];
  const stopped = await app.post('nuvio/install', { manifestUrl: MANIFEST_URL });
  assert.equal(stopped.status, 400);
  assert.match(stopped.json.error, /Démarrez/);
  assert.deepEqual(nuvio.calls, []);
  assert.deepEqual(app.writes, []);
  assert.equal(app.applies(), 0);
});

test('Nuvio profile and PIN are forwarded only to install, never to saved settings, state or another API', async t => {
  const nuvio = fakeNuvioAuth();
  const app = await fixture(t, { nuvioAuth: nuvio.model });
  const before = app.store.config();
  const installed = await app.post('nuvio/install', {
    manifestUrl: MANIFEST_URL, profileId: NUVIO_PROFILE, pin: NUVIO_PIN, ignoredSecret: NUVIO_SESSION,
  });
  assert.equal(installed.status, 200);
  assert.deepEqual(installed.json, { nuvio: { state: 'connected', installed: true } });
  assert.deepEqual(nuvio.calls, [['install', { manifestUrl: MANIFEST_URL, profileId: NUVIO_PROFILE, pin: NUVIO_PIN }]]);
  const state = await app.api('state');
  assert.deepEqual(state.json.nuvio, { state: 'connected', installed: true });
  assertNoSecrets(installed.text);
  assertNoSecrets(state.text);
  assert.equal(Object.hasOwn(state.json.config, 'profileId'), false);
  assert.equal(Object.hasOwn(state.json.config, 'pin'), false);
  assert.deepEqual(app.store.config(), before);
  assert.deepEqual(app.writes, []);
  assert.equal(app.applies(), 0);
});

test('Nuvio model failures never echo session tokens or submitted profile credentials', async t => {
  const nuvio = fakeNuvioAuth({ install: async () => { throw new Error(`${NUVIO_SESSION} ${NUVIO_PROFILE} ${NUVIO_PIN}`); } });
  const app = await fixture(t, { nuvioAuth: nuvio.model });
  const response = await app.post('nuvio/install', { manifestUrl: MANIFEST_URL, profileId: NUVIO_PROFILE, pin: NUVIO_PIN });
  assert.equal(response.status, 400);
  assertNoSecrets(response.text);
  assert.match(response.json.error, /Action impossible/);
  assertNoSecrets((await app.api('state')).text);
  assert.deepEqual(app.writes, []);
  assert.equal(app.applies(), 0);
});

test('closing the settings server closes its injected Nuvio auth model exactly once', async t => {
  const nuvio = fakeNuvioAuth();
  const app = await fixture(t, { nuvioAuth: nuvio.model });
  await app.close();
  await app.close();
  assert.deepEqual(nuvio.calls, [['close']]);
});

test('plugin export uses saved credentials in the private fragment and never changes the public state', async t => {
  const app = await fixture(t);
  await app.store.update({ allDebridApiKey: API_KEY, indexPaste: 'fixture-index' });
  const before = app.store.config();
  const generated = await app.post('plugin/profile', { repositoryUrl: 'https://owner.example.invalid/manifest.json', allDebridApiKey: 'ignored-client-key' });
  assert.equal(generated.status, 200);
  const parsed = parsePluginProfileUrl(generated.json.repositoryUrl);
  assert.equal(parsed.profile.allDebridApiKey, API_KEY);
  assert.equal(parsed.profile.pasteApiKey, PASTE_KEY);
  assert.equal(parsed.profile.maxStreams, 5);
  assert.equal(parsed.base, 'https://owner.example.invalid/manifest.json');
  assertNoSecrets(generated.text);
  const state = await app.api('state');
  assertNoSecrets(state.text);
  assert.equal(state.text.includes('alkoscan='), false);
  assert.deepEqual(app.store.config(), before);
  assert.deepEqual(app.nuvioCalls, []);
});

test('plugin send builds its fragment on the server, respects origin protection and leaves settings unchanged', async t => {
  const app = await fixture(t);
  await app.store.update({ allDebridApiKey: API_KEY, indexPaste: 'fixture-index' });
  const payload = { repositoryUrl: 'https://owner.example.invalid/manifest.json', profileId: 2, pin: '1234' };
  assert.equal((await app.post('nuvio/install-plugin', payload, { Origin: 'https://evil.invalid' })).status, 403);
  assert.deepEqual(app.nuvioCalls, []);
  const response = await app.post('nuvio/install-plugin', payload);
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.nuvio, { state: 'connected', pluginInstalled: true });
  const [action, sent] = app.nuvioCalls[0];
  assert.equal(action, 'installPlugin');
  assert.equal(sent.profileId, 2);
  assert.equal(sent.pin, '1234');
  assert.equal(parsePluginProfileUrl(sent.repositoryUrl).profile.allDebridApiKey, API_KEY);
  assertNoSecrets(response.text);
  assert.equal(response.text.includes('alkoscan='), false);
  assert.equal(app.applies(), 0);
});

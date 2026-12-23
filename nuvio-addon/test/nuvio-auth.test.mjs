import test from 'node:test';
import assert from 'node:assert/strict';
import { createNuvioAuth, NuvioAuthError } from '../lib/nuvio-auth.mjs';
import { createPluginProfileUrl } from '../lib/plugin-profile.mjs';

const ORIGIN = 'https://api.nuvio.tv';
const DOCS = 'https://nuvio.tv/docs/server-api';
const PUBLIC = 'sb_publishable_fixture_public_configuration_1234567890';
const USER = '11111111-2222-4333-8444-555555555555';
const ROW_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ACCESS = 'fixture.access.private_token';
const REFRESH = 'fixture-private-refresh-token';
const DEVICE = 'a'.repeat(32);
const MANIFEST = 'http://192.168.1.12:7835/fixture-private-addon-token/manifest.json';
const PLUGIN_BASE = 'https://plugins.example.invalid/alkoscan/manifest.json';
const PLUGIN_KEY = 'fixture-private-alldebrid-key';
const PASTE_KEY = 'fixture-private-paste-key';
const PLUGIN_URL = createPluginProfileUrl(PLUGIN_BASE, { indexPastes: ['IndexFake'], pastes: [], preferences: {}, allDebridApiKey: PLUGIN_KEY, pasteApiKey: PASTE_KEY, maxStreams: 5 });
const pluginRow = (url = PLUGIN_URL, overrides = {}) => ({ id: ROW_ID, url, sort_order: 2, enabled: true, updated_at: '2026-12-07T10:00:00.123456+00:00', ...overrides });
const json = (value, status = 200) => new Response(status === 204 ? null : JSON.stringify(value), { status });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

function fixture(options = {}) {
  let time = Date.UTC(2026, 11, 7, 12);
  const h = {
    calls: [], saves: [], clears: 0, loadValue: null, pollStatus: 'approved', addonRows: [], pluginRows: [],
    profiles: [{ user_id: USER, profile_index: 1, name: 'Principal', pin_enabled: false, uses_primary_addons: false }],
    session: { access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600, user: { id: USER } },
    advance: milliseconds => { time += milliseconds; }, now: () => time,
  };
  h.store = {
    persistent: true,
    async load() { return h.loadValue; },
    async save(value, context) { if (!context.isCurrent()) return false; h.saves.push(structuredClone(value)); return true; },
    async clear() { h.clears++; },
  };
  h.fetchImpl = async (target, init) => {
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    const request = { target, init, body: init.body ? JSON.parse(init.body) : undefined };
    h.calls.push(request);
    if (h.handler) { const result = await h.handler(request); if (result !== undefined) return result; }
    if (target === DOCS) {
      assert.equal(init.method, 'GET');
      assert.equal(init.headers.apikey, undefined);
      assert.equal(init.headers.Authorization, undefined);
      return new Response(`<article>Base URL ${ORIGIN} Publishable key ${PUBLIC}</article>`);
    }
    assert.equal(new URL(target).origin, ORIGIN, 'never fetch a LAN manifest or an unrelated server');
    assert.equal(init.headers.apikey, PUBLIC);
    const path = new URL(target).pathname;
    if (path === '/rest/v1/rpc/start_device_login_session') {
      assert.equal(init.headers.Authorization, undefined);
      assert.match(request.body.p_device_nonce, /^[a-f\d]{64}$/);
      assert.equal(request.body.p_redirect_base_url, 'https://nuvio.tv/link');
      assert.equal(request.body.p_device_name, 'Alkoscan');
      assert.equal(request.body.p_device_type, 'desktop');
      h.nonce = request.body.p_device_nonce;
      return json([{ device_code: DEVICE, user_code: 'ABC123', verification_uri: 'https://nuvio.tv/link', verification_uri_complete: 'https://nuvio.tv/link?code=ABC123', expires_at: new Date(time + 300_000).toISOString(), poll_interval_seconds: 3 }]);
    }
    if (path === '/rest/v1/rpc/poll_tv_login_session') {
      assert.equal(init.headers.Authorization, undefined);
      assert.deepEqual(request.body, { p_code: DEVICE, p_device_nonce: h.nonce });
      return json([{ status: h.pollStatus, expires_at: new Date(time + 300_000).toISOString(), poll_interval_seconds: 3 }]);
    }
    if (path === '/functions/v1/tv-logins-exchange') {
      assert.equal(init.headers.Authorization, undefined);
      assert.deepEqual(request.body, { code: DEVICE, device_nonce: h.nonce });
      return json(h.session);
    }
    if (path === '/auth/v1/token') {
      assert.equal(new URL(target).searchParams.get('grant_type'), 'refresh_token');
      assert.equal(init.headers.Authorization, undefined);
      assert.deepEqual(request.body, { refresh_token: REFRESH });
      return json(h.session);
    }
    assert.equal(init.headers.Authorization, `Bearer ${h.session.access_token}`);
    if (path === '/rest/v1/rpc/sync_pull_profiles') return json(h.profiles);
    if (path === '/rest/v1/rpc/sync_pull_profile_locks') return json(h.profiles.map(row => ({ profile_index: row.profile_index, pin_enabled: false })));
    if (path === '/rest/v1/rpc/verify_profile_pin') return json([{ unlocked: true, retry_after_seconds: 0 }]);
    if (path === '/rest/v1/addons' && init.method === 'GET') return json(h.addonRows);
    if (path === '/rest/v1/addons' && init.method === 'POST') return json(null, 204);
    if (path === '/rest/v1/addons' && init.method === 'PATCH') return json([{ ...h.addonRows.find(row => row.url === MANIFEST), enabled: true }]);
    if (path === '/rest/v1/plugins' && init.method === 'GET') return json(h.pluginRows);
    if (path === '/rest/v1/plugins' && init.method === 'POST') {
      h.pluginRows.push({ id: ROW_ID, ...request.body });
      return new Response(null, { status: 201 });
    }
    if (path === '/rest/v1/plugins' && init.method === 'PATCH') {
      const filters = new URL(target).searchParams;
      const row = h.pluginRows.find(value => filters.get('id') === `eq.${value.id}` && filters.get('updated_at') === `eq.${value.updated_at}`);
      if (!row) return json([]);
      Object.assign(row, request.body);
      return json([row]);
    }
    throw new Error('Unexpected mocked endpoint');
  };
  h.auth = createNuvioAuth({ fetchImpl: h.fetchImpl, now: h.now, sessionStore: h.store, ...options });
  h.connect = async () => { await h.auth.start(); return h.auth.poll(); };
  return h;
}

function publicOnly(value) {
  const source = JSON.stringify(value);
  for (const secret of [PUBLIC, ACCESS, REFRESH, DEVICE]) assert.equal(source.includes(secret), false);
  for (const field of ['apikey', 'accessToken', 'refreshToken', 'nonce', 'deviceCode', 'check']) assert.equal(source.includes(`"${field}"`), false);
}

function noPluginProfile(value) {
  const source = JSON.stringify(value);
  for (const secret of [PLUGIN_KEY, PASTE_KEY, PLUGIN_URL, Buffer.from(PLUGIN_KEY).toString('hex'), Buffer.from(PASTE_KEY).toString('hex')]) assert.equal(source.includes(secret), false);
  for (const field of ['repositoryUrl', 'preferences', 'allDebridApiKey', 'pasteApiKey', 'indexPastes']) assert.equal(source.includes(`"${field}"`), false);
}

test('construction and an empty restore do not contact any service', async () => {
  const h = fixture();
  assert.equal(h.auth.status().state, 'idle');
  await h.auth.restore();
  await h.auth.poll();
  assert.equal(h.calls.length, 0);
});

test('official device flow discovers configuration and keeps private credentials server-side', async () => {
  const h = fixture();
  const pending = await h.auth.start();
  assert.equal(pending.code, 'ABC123');
  assert.equal(pending.userUrl, 'https://nuvio.tv/link?code=ABC123');
  publicOnly(pending);
  const connected = await h.auth.poll();
  assert.equal(connected.state, 'connected');
  assert.equal(connected.sessionPersistent, true);
  assert.deepEqual(connected.profiles, [{ id: 1, name: 'Principal', requiresPin: false, usesPrimaryAddons: false }]);
  assert.equal(h.saves[0].accessToken, ACCESS);
  assert.equal(h.saves[0].refreshToken, REFRESH);
  assert.equal('key' in h.saves[0], false);
  assert.equal(JSON.stringify(h.saves).includes(PUBLIC), false);
  publicOnly(connected);
});

test('polling is throttled and concurrent requests share one exchange', async () => {
  const h = fixture();
  h.pollStatus = 'pending';
  await h.auth.start();
  await Promise.all([h.auth.poll(), h.auth.poll(), h.auth.poll()]);
  await h.auth.poll();
  assert.equal(h.calls.filter(call => call.target.endsWith('/poll_tv_login_session')).length, 1);
  h.advance(3000);
  h.pollStatus = 'approved';
  await Promise.all([h.auth.poll(), h.auth.poll()]);
  assert.equal(h.calls.filter(call => call.target.endsWith('/tv-logins-exchange')).length, 1);
  assert.equal(h.saves.length, 1);
});

test('pending session expires locally without another remote request', async () => {
  const h = fixture();
  await h.auth.start();
  const before = h.calls.length;
  h.advance(300_001);
  assert.equal((await h.auth.poll()).state, 'expired');
  assert.equal(h.calls.length, before);
  assert.equal(h.auth.status().code, '');
});

test('late approval after cancellation never exchanges or stores credentials', async () => {
  const h = fixture();
  await h.auth.start();
  const wait = deferred();
  h.handler = request => request.target.endsWith('/poll_tv_login_session') ? wait.promise : undefined;
  const pending = h.auth.poll();
  await Promise.resolve();
  h.auth.cancel();
  wait.resolve(json([{ status: 'approved' }]));
  assert.equal((await pending).state, 'idle');
  assert.equal(h.saves.length, 0);
  assert.equal(h.calls.some(call => call.target.endsWith('/tv-logins-exchange')), false);
});

test('late token response after cancellation never stores a session', async () => {
  const h = fixture();
  await h.auth.start();
  const wait = deferred();
  const entered = deferred();
  h.handler = request => { if (request.target.endsWith('/tv-logins-exchange')) { entered.resolve(); return wait.promise; } };
  const pending = h.auth.poll();
  await entered.promise;
  h.auth.cancel();
  wait.resolve(json(h.session));
  assert.equal((await pending).state, 'idle');
  assert.equal(h.saves.length, 0);
});

test('single-row install preserves existing addons and supports HTTP LAN manifests', async () => {
  const h = fixture();
  await h.connect();
  h.addonRows = [{ id: ROW_ID, url: 'https://other.example/manifest.json', enabled: false, sort_order: 7 }];
  const result = await h.auth.install({ manifestUrl: MANIFEST, profileId: 1 });
  const writes = h.calls.filter(call => ['POST', 'PATCH'].includes(call.init.method) && new URL(call.target).pathname === '/rest/v1/addons');
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].body, { user_id: USER, profile_id: 1, url: MANIFEST, name: 'Alkoscan', enabled: true, sort_order: 8 });
  assert.equal(writes[0].init.headers.Prefer, 'return=minimal');
  assert.equal(h.calls.some(call => call.target.includes('sync_push_addons')), false);
  assert.equal(result.lastInstalledAt, h.now());
  assert.equal(h.addonRows[0].enabled, false);
  publicOnly(result);
});

test('PostgREST minimal insert accepts HTTP 201 with an empty body', async () => {
  const h = fixture();
  await h.connect();
  h.handler = request => new URL(request.target).pathname === '/rest/v1/addons' && request.init.method === 'POST' ? new Response(null, { status: 201 }) : undefined;
  const state = await h.auth.install({ manifestUrl: MANIFEST, profileId: 1 });
  assert.equal(state.lastInstalledAt, h.now());
  assert.equal(state.state, 'connected');
});

test('minimal insert still rejects nonempty invalid JSON and other empty JSON responses', async () => {
  for (const [body, status] of [['invalid-json', 201], [null, 200]]) {
    const h = fixture();
    await h.connect();
    h.handler = request => new URL(request.target).pathname === '/rest/v1/addons' && request.init.method === 'POST' ? new Response(body, { status }) : undefined;
    await assert.rejects(h.auth.install({ manifestUrl: MANIFEST, profileId: 1 }), NuvioAuthError);
    assert.equal(h.auth.status().lastInstalledAt, null);
  }
});

test('reinstalling an enabled exact URL is idempotent', async () => {
  const h = fixture();
  await h.connect();
  h.addonRows = [{ id: ROW_ID, url: MANIFEST, enabled: true, sort_order: 1 }];
  await h.auth.install({ manifestUrl: MANIFEST, profileId: 1 });
  assert.equal(h.calls.some(call => new URL(call.target).pathname === '/rest/v1/addons' && call.init.method !== 'GET'), false);
});

test('a disabled exact addon is reactivated with a guarded single-row patch', async () => {
  const h = fixture();
  await h.connect();
  h.addonRows = [{ id: ROW_ID, url: MANIFEST, enabled: false, sort_order: 2 }];
  await h.auth.install({ manifestUrl: MANIFEST, profileId: 1 });
  const patch = h.calls.find(call => call.init.method === 'PATCH');
  const url = new URL(patch.target);
  assert.equal(url.searchParams.get('id'), `eq.${ROW_ID}`);
  assert.equal(url.searchParams.get('user_id'), `eq.${USER}`);
  assert.equal(url.searchParams.get('profile_id'), 'eq.1');
  assert.equal(url.searchParams.get('url'), `eq.${MANIFEST}`);
  assert.deepEqual(patch.body, { enabled: true });
});

test('concurrent insert conflict is accepted only after finding the same URL', async () => {
  const h = fixture();
  await h.connect();
  h.handler = request => {
    if (new URL(request.target).pathname === '/rest/v1/addons' && request.init.method === 'POST') {
      h.addonRows = [{ id: ROW_ID, url: MANIFEST, enabled: true, sort_order: 0 }];
      return json({ message: 'private server detail' }, 409);
    }
  };
  await h.auth.install({ manifestUrl: MANIFEST, profileId: 1 });
  assert.equal(h.calls.filter(call => new URL(call.target).pathname === '/rest/v1/addons' && call.init.method === 'GET').length, 2);
});

test('unrelated insert conflict reports a safe error', async () => {
  const h = fixture();
  await h.connect();
  h.handler = request => new URL(request.target).pathname === '/rest/v1/addons' && request.init.method === 'POST' ? json({ secret: REFRESH }, 409) : undefined;
  await assert.rejects(h.auth.install({ manifestUrl: MANIFEST, profileId: 1 }), error => error.status === 409 && !String(error).includes(REFRESH));
});

test('PIN protection is rechecked at install time and a missing PIN never writes', async () => {
  const h = fixture();
  await h.connect();
  h.profiles[0].pin_enabled = true;
  await assert.rejects(h.auth.install({ manifestUrl: MANIFEST, profileId: 1 }), /quatre chiffres/);
  assert.equal(h.calls.some(call => new URL(call.target).pathname === '/rest/v1/addons'), false);
  assert.equal(h.auth.status().profiles[0].requiresPin, true);
});

test('explicit connected polling refreshes the available profiles and their PIN state', async () => {
  const h = fixture();
  await h.connect();
  const before = h.calls.length;
  h.profiles[0].pin_enabled = true;
  h.profiles.push({ user_id: USER, profile_index: 3, name: 'Nouveau', pin_enabled: false, uses_primary_addons: false });
  const state = await h.auth.poll();
  assert.equal(state.profiles.length, 2);
  assert.equal(state.profiles[0].requiresPin, true);
  assert.equal(h.calls.length, before + 1);
});

test('a valid protected profile PIN is verified before any addon read or write', async () => {
  const h = fixture();
  h.profiles[0].pin_enabled = true;
  await h.connect();
  await h.auth.install({ manifestUrl: MANIFEST, profileId: 1, pin: '1234' });
  const pin = h.calls.findIndex(call => call.target.endsWith('/verify_profile_pin'));
  const write = h.calls.findIndex(call => new URL(call.target).pathname === '/rest/v1/addons');
  assert.ok(pin >= 0 && pin < write);
  assert.deepEqual(h.calls[pin].body, { p_profile_id: 1, p_pin: '1234' });
  assert.equal(JSON.stringify(h.auth.status()).includes('1234'), false);
  assert.equal(JSON.stringify(h.saves).includes('1234'), false);
});

test('incorrect and locked PIN responses never write and retain no PIN', async () => {
  for (const retry of [0, 300]) {
    const h = fixture();
    h.profiles[0].pin_enabled = true;
    await h.connect();
    h.handler = request => request.target.endsWith('/verify_profile_pin') ? json([{ unlocked: false, retry_after_seconds: retry }]) : undefined;
    await assert.rejects(h.auth.install({ manifestUrl: MANIFEST, profileId: 1, pin: '4321' }), error => error.status === (retry ? 423 : 403) && error.retryAfterSeconds === retry);
    assert.equal(h.calls.some(call => new URL(call.target).pathname === '/rest/v1/addons'), false);
  }
});

test('inherited addons are not silently changed or installed into an invisible list', async () => {
  const h = fixture();
  h.profiles.push({ user_id: USER, profile_index: 2, name: 'Enfants', pin_enabled: false, uses_primary_addons: true });
  await h.connect();
  await assert.rejects(h.auth.install({ manifestUrl: MANIFEST, profileId: 2 }), /profil principal/);
  assert.equal(h.calls.some(call => new URL(call.target).pathname === '/rest/v1/addons'), false);
});

test('missing PIN metadata requires a separate verified locks response', async () => {
  const h = fixture();
  delete h.profiles[0].pin_enabled;
  await h.connect();
  assert.equal(h.calls.some(call => call.target.endsWith('/sync_pull_profile_locks')), true);
  assert.equal(h.auth.status().profiles[0].requiresPin, false);
});

test('stored session restores and refreshes without exposing or storing the public key', async () => {
  const h = fixture();
  h.loadValue = { version: 1, accessToken: ACCESS, refreshToken: REFRESH, userId: USER, expiresAt: h.now() - 1, profileId: 1, lastInstalledAt: h.now() - 1000 };
  assert.equal((await h.auth.restore()).state, 'connected');
  assert.equal(h.calls.some(call => call.target.includes('grant_type=refresh_token')), true);
  assert.equal(h.calls.some(call => call.target.endsWith('/start_device_login_session')), false);
  assert.equal(h.auth.status().lastInstalledAt, h.loadValue.lastInstalledAt);
  publicOnly(h.auth.status());
});

test('invalid saved sessions are discarded without network access', async () => {
  const h = fixture();
  h.loadValue = { version: 1, refreshToken: REFRESH, userId: USER };
  assert.equal((await h.auth.restore()).state, 'idle');
  assert.equal(h.calls.length, 0);
  assert.equal(h.clears, 1);
});

test('expired revoked refresh clears the stored account and asks for reconnection', async () => {
  const h = fixture();
  h.loadValue = { version: 1, accessToken: ACCESS, refreshToken: REFRESH, userId: USER, expiresAt: h.now() - 1 };
  h.handler = request => request.target.includes('grant_type=refresh_token') ? json({ secret: REFRESH }, 400) : undefined;
  await assert.rejects(h.auth.restore(), /expiré/);
  assert.equal(h.auth.status().state, 'expired');
  assert.equal(h.clears, 1);
  publicOnly(h.auth.status());
});

test('cancel relinking preserves the existing account; close preserves its stored session', async () => {
  const h = fixture();
  await h.connect();
  await h.auth.start();
  assert.equal(h.auth.cancel().state, 'connected');
  assert.equal(h.auth.status().profiles.length, 1);
  assert.equal(h.auth.close().state, 'idle');
  assert.equal(h.clears, 0);
  assert.equal(h.saves.length, 1);
});

test('disconnect clears private state and encrypted persistence without remote logout', async () => {
  const h = fixture();
  await h.connect();
  const count = h.calls.length;
  await h.auth.disconnect();
  assert.equal(h.auth.status().state, 'idle');
  assert.equal(h.auth.status().profiles.length, 0);
  assert.equal(h.calls.length, count);
  assert.equal(h.clears, 1);
});

test('runtime configuration rejects missing or ambiguous public keys safely', async () => {
  for (const source of [`${ORIGIN} no key`, `${ORIGIN} ${PUBLIC} sb_publishable_other_fixture_configuration_1234567890`]) {
    const h = fixture();
    h.handler = request => request.target === DOCS ? new Response(source) : undefined;
    await assert.rejects(h.auth.start(), error => error instanceof NuvioAuthError && !String(error).includes(PUBLIC));
    assert.equal(h.calls.length, 1);
  }
});

test('untrusted validation links and malformed session payloads are rejected', async () => {
  const h = fixture();
  h.handler = request => request.target.endsWith('/start_device_login_session') ? json([{ device_code: DEVICE, user_code: 'ABC123', verification_uri: 'https://evil.example/link', verification_uri_complete: 'https://evil.example/link?code=ABC123', expires_at: new Date(h.now() + 300_000).toISOString(), poll_interval_seconds: 3 }]) : undefined;
  await assert.rejects(h.auth.start(), NuvioAuthError);
  assert.equal(h.auth.status().state, 'idle');
  const second = fixture();
  second.session.user.id = 'not-a-uuid';
  await assert.rejects(second.connect(), NuvioAuthError);
  assert.equal(second.saves.length, 0);
});

test('transport errors never expose bodies, tokens, causes, or public configuration', async () => {
  const h = fixture();
  h.handler = request => { if (request.target !== DOCS) throw new Error(`${ACCESS} ${REFRESH} ${PUBLIC}`); };
  await assert.rejects(h.auth.start(), error => {
    assert.equal(error.message, 'Connexion à Nuvio indisponible. Réessayez.');
    assert.equal(error.cause, undefined);
    publicOnly(error);
    return true;
  });
});

test('declared oversize and stalled response bodies are bounded', async () => {
  const large = fixture();
  large.handler = () => new Response('small', { headers: { 'content-length': '1048577' } });
  await assert.rejects(large.auth.start(), NuvioAuthError);
  const timeout = fixture({ requestTimeoutMs: 20 });
  timeout.handler = () => new Response(new ReadableStream({ start() {}, cancel() {} }));
  await assert.rejects(timeout.auth.start(), /expiré/);
});

test('cancel during local persistence prevents a late commit', async () => {
  const h = fixture();
  const wait = deferred();
  const entered = deferred();
  h.store.save = async (value, context) => { entered.resolve(); await wait.promise; if (!context.isCurrent()) return false; h.saves.push(value); return true; };
  await h.auth.start();
  const pending = h.auth.poll();
  await entered.promise;
  await h.auth.disconnect();
  wait.resolve();
  await pending;
  assert.equal(h.saves.length, 0);
  assert.equal(h.auth.status().state, 'idle');
});

test('configured JS plugin inserts one row without fetching its private fragment or changing other plugins and addons', async () => {
  const h = fixture();
  await h.connect();
  const other = pluginRow('https://other.example/manifest.json', { id: USER, enabled: false, sort_order: 7 });
  h.pluginRows = [structuredClone(other)];
  h.addonRows = [{ id: ROW_ID, url: MANIFEST, enabled: false, sort_order: 3 }];
  const result = await h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 1 });
  const writes = h.calls.filter(call => new URL(call.target).pathname === '/rest/v1/plugins' && call.init.method !== 'GET');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].init.method, 'POST');
  assert.deepEqual(writes[0].body, { user_id: USER, profile_id: 1, url: PLUGIN_URL, name: 'Alkoscan', repo_type: 'NUVIO_JS', enabled: true, sort_order: 8, updated_at: new Date(h.now()).toISOString() });
  assert.equal(writes[0].init.headers.Prefer, 'return=minimal');
  const read = new URL(h.calls.find(call => new URL(call.target).pathname === '/rest/v1/plugins' && call.init.method === 'GET').target);
  assert.equal(read.searchParams.get('select'), 'id,url,sort_order,enabled,updated_at');
  assert.equal(read.searchParams.get('user_id'), `eq.${USER}`);
  assert.equal(read.searchParams.get('profile_id'), 'eq.1');
  assert.equal(read.searchParams.get('order'), 'sort_order');
  assert.deepEqual(h.pluginRows[0], other);
  assert.equal(h.addonRows[0].enabled, false);
  assert.equal(h.calls.some(call => call.target.includes('#') || call.target.includes('sync_push_plugins') || call.target.includes('sync_push_addons') || new URL(call.target).pathname === '/rest/v1/addons'), false);
  assert.equal(result.lastPluginInstalledAt, h.now());
  assert.equal(result.lastInstalledAt, null);
  publicOnly(result);
  noPluginProfile(result);
  noPluginProfile(h.saves);
  assert.equal(h.saves.at(-1).lastPluginInstalledAt, h.now());
});

test('changing plugin settings replaces only the single same-base URL under updated_at guard', async () => {
  const h = fixture();
  await h.connect();
  const next = createPluginProfileUrl(PLUGIN_BASE, { indexPastes: ['IndexFake'], pastes: [], preferences: { displayMode: 'direct' }, allDebridApiKey: PLUGIN_KEY, pasteApiKey: PASTE_KEY, maxStreams: 5 });
  const original = pluginRow();
  const other = pluginRow('https://other.example/manifest.json', { id: USER, enabled: false, sort_order: 7 });
  h.pluginRows = [structuredClone(original), structuredClone(other)];
  await h.auth.installPlugin({ repositoryUrl: next, profileId: 1 });
  const patch = h.calls.find(call => call.init.method === 'PATCH');
  const filters = new URL(patch.target).searchParams;
  assert.equal(filters.get('id'), `eq.${ROW_ID}`);
  assert.equal(filters.get('user_id'), `eq.${USER}`);
  assert.equal(filters.get('profile_id'), 'eq.1');
  assert.equal(filters.get('updated_at'), `eq.${original.updated_at}`);
  assert.equal(filters.has('url'), false);
  assert.equal(patch.init.headers.Prefer, 'return=representation');
  assert.deepEqual(patch.body, { url: next, enabled: true, repo_type: 'NUVIO_JS', updated_at: new Date(h.now()).toISOString() });
  assert.equal(h.pluginRows.length, 2);
  assert.equal(h.pluginRows[0].url, next);
  assert.equal(h.pluginRows[0].sort_order, original.sort_order);
  assert.deepEqual(h.pluginRows[1], other);
  publicOnly(h.auth.status());
  noPluginProfile(h.auth.status());
  noPluginProfile(h.saves);
});

test('an existing base URL gains its private configuration and an exact enabled plugin is idempotent', async () => {
  const h = fixture();
  await h.connect();
  h.pluginRows = [pluginRow(PLUGIN_BASE, { enabled: false })];
  await h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 1 });
  assert.equal(h.pluginRows[0].url, PLUGIN_URL);
  assert.equal(h.pluginRows[0].enabled, true);
  const writes = h.calls.filter(call => call.init.method === 'PATCH').length;
  await h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 1 });
  assert.equal(h.calls.filter(call => call.init.method === 'PATCH').length, writes);
});

test('ambiguous plugin bases fail without writes while a query-bearing URL is preserved as unrelated', async () => {
  const h = fixture();
  await h.connect();
  h.pluginRows = [pluginRow(), pluginRow(PLUGIN_BASE, { id: USER })];
  await assert.rejects(h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 1 }), error => error.status === 409);
  assert.equal(h.calls.some(call => ['POST', 'PATCH'].includes(call.init.method) && new URL(call.target).pathname === '/rest/v1/plugins'), false);
  h.pluginRows = [pluginRow(`${PLUGIN_BASE}?other=1`)];
  await h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 1 });
  assert.equal(h.pluginRows[0].url, `${PLUGIN_BASE}?other=1`);
  assert.equal(h.pluginRows.length, 2);
});

test('plugin URL validation rejects malformed private profiles before any network and never echoes them', async () => {
  for (const repositoryUrl of [PLUGIN_BASE, PLUGIN_URL.replace('https:', 'http:'), PLUGIN_URL.replace('#', '?leak=1#'), `${PLUGIN_BASE}#alkoscan=zz`, `${PLUGIN_BASE}#alkoscan=${Buffer.from(JSON.stringify({ version: 999, allDebridApiKey: PLUGIN_KEY })).toString('hex')}`, PLUGIN_URL + '00']) {
    const h = fixture();
    await assert.rejects(h.auth.installPlugin({ repositoryUrl, profileId: 1 }), error => {
      assert.equal(error.status, 400);
      assert.equal(String(error).includes(repositoryUrl), false);
      noPluginProfile(error);
      return true;
    });
    assert.equal(h.calls.length, 0);
    assert.equal(h.saves.length, 0);
  }
});

test('plugin PIN verification and inheritance use plugin policy independently of addon inheritance', async () => {
  const h = fixture();
  h.profiles.push({ user_id: USER, profile_index: 2, name: 'Secondaire', pin_enabled: true, uses_primary_addons: true, uses_primary_plugins: false });
  h.profiles.push({ user_id: USER, profile_index: 3, name: 'Hérité', pin_enabled: false, uses_primary_addons: false, uses_primary_plugins: true });
  await h.connect();
  assert.equal('usesPrimaryPlugins' in h.auth.status().profiles[0], false);
  assert.equal('usesPrimaryPlugins' in h.auth.status().profiles[1], false);
  assert.equal(h.auth.status().profiles[2].usesPrimaryPlugins, true);
  await assert.rejects(h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 3 }), /plugins du profil principal/);
  await assert.rejects(h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 2 }), /quatre chiffres/);
  for (const retry of [0, 60]) {
    h.handler = request => request.target.endsWith('/verify_profile_pin') ? json([{ unlocked: false, retry_after_seconds: retry }]) : undefined;
    await assert.rejects(h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 2, pin: '4321' }), error => error.status === (retry ? 423 : 403));
  }
  assert.equal(h.calls.some(call => new URL(call.target).pathname === '/rest/v1/plugins'), false);
  h.handler = undefined;
  await h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 2, pin: '1234' });
  const verified = h.calls.findLastIndex(call => call.target.endsWith('/verify_profile_pin'));
  const firstPlugin = h.calls.findIndex(call => new URL(call.target).pathname === '/rest/v1/plugins');
  assert.ok(verified < firstPlugin);
  assert.deepEqual(h.calls[verified].body, { p_profile_id: 2, p_pin: '1234' });
  assert.equal(JSON.stringify(h.saves).includes('1234'), false);
  assert.equal(JSON.stringify(h.auth.status()).includes('4321'), false);
  noPluginProfile(h.auth.status());
});

test('plugin insert conflicts are accepted only after an exact enabled URL is re-read', async () => {
  for (const result of ['exact', 'disabled', 'other', 'ambiguous']) {
    const h = fixture();
    await h.connect();
    h.handler = request => {
      if (new URL(request.target).pathname === '/rest/v1/plugins' && request.init.method === 'POST') {
        h.pluginRows = result === 'other' ? [pluginRow(PLUGIN_BASE)] : [pluginRow(PLUGIN_URL, { enabled: result !== 'disabled' })];
        if (result === 'ambiguous') h.pluginRows.push(pluginRow(PLUGIN_BASE, { id: USER }));
        return json({ private: PLUGIN_URL, key: PLUGIN_KEY }, 409);
      }
    };
    const action = h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 1 });
    if (result === 'exact') assert.equal((await action).lastPluginInstalledAt, h.now());
    else await assert.rejects(action, error => { assert.equal(error.status, 409); noPluginProfile(error); return true; });
    assert.equal(h.calls.filter(call => new URL(call.target).pathname === '/rest/v1/plugins' && call.init.method === 'GET').length, 2);
    assert.equal(h.calls.some(call => call.init.method === 'PATCH'), false);
  }
});

test('optimistic plugin update races re-read exact state and never overwrite concurrent changes', async () => {
  for (const [status, exact] of [[409, true], [409, false], [200, true], [200, false]]) {
    const h = fixture();
    await h.connect();
    h.pluginRows = [pluginRow(PLUGIN_BASE)];
    h.handler = request => {
      if (new URL(request.target).pathname === '/rest/v1/plugins' && request.init.method === 'PATCH') {
        h.pluginRows = [pluginRow(exact ? PLUGIN_URL : `${PLUGIN_BASE}#another-configuration`)];
        return status === 409 ? json({ private: PLUGIN_URL }, 409) : json([]);
      }
    };
    const action = h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 1 });
    if (exact) assert.equal((await action).lastPluginInstalledAt, h.now());
    else await assert.rejects(action, error => { assert.equal(error.status, 409); noPluginProfile(error); return true; });
    assert.equal(h.calls.filter(call => call.init.method === 'PATCH').length, 1);
    assert.equal(h.calls.filter(call => new URL(call.target).pathname === '/rest/v1/plugins' && call.init.method === 'GET').length, 2);
  }
});

test('plugin updates require an exact enabled row representation, never an empty acknowledgement', async () => {
  for (const changed of [null, [{ id: ROW_ID, url: PLUGIN_URL, enabled: false }], [{ id: USER, url: PLUGIN_URL, enabled: true }], [{ id: ROW_ID, url: PLUGIN_BASE, enabled: true }]]) {
    const h = fixture();
    await h.connect();
    h.pluginRows = [pluginRow(PLUGIN_BASE)];
    h.handler = request => request.init.method === 'PATCH' ? json(changed, changed === null ? 204 : 200) : undefined;
    await assert.rejects(h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 1 }), error => { noPluginProfile(error); return true; });
    assert.equal(h.auth.status().lastPluginInstalledAt, undefined);
  }
});

test('plugin transport errors cannot reveal the configured URL, API keys or upstream causes', async () => {
  const h = fixture();
  await h.connect();
  h.handler = request => {
    if (new URL(request.target).pathname === '/rest/v1/plugins') throw new Error(`${PLUGIN_URL} ${PLUGIN_KEY} ${PASTE_KEY}`);
  };
  await assert.rejects(h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 1 }), error => {
    assert.equal(error.message, 'Connexion à Nuvio indisponible. Réessayez.');
    assert.equal(error.cause, undefined);
    publicOnly(error);
    noPluginProfile(error);
    return true;
  });
  assert.equal(h.auth.status().lastPluginInstalledAt, undefined);
});

test('successive plugin setting changes advance the optimistic guard even within one millisecond', async () => {
  const h = fixture();
  await h.connect();
  h.pluginRows = [pluginRow(PLUGIN_BASE, { updated_at: new Date(h.now()).toISOString() })];
  await h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 1 });
  assert.equal(Date.parse(h.pluginRows[0].updated_at), h.now() + 1);
  const next = createPluginProfileUrl(PLUGIN_BASE, { indexPastes: ['IndexFake'], pastes: [], preferences: { displayMode: 'direct' }, allDebridApiKey: PLUGIN_KEY, maxStreams: 5 });
  await h.auth.installPlugin({ repositoryUrl: next, profileId: 1 });
  assert.equal(Date.parse(h.pluginRows[0].updated_at), h.now() + 2);
});

test('cancellation during plugin reads prevents subsequent writes, timestamp and private session data', async () => {
  const h = fixture();
  await h.connect();
  const wait = deferred(), entered = deferred();
  h.handler = request => {
    if (new URL(request.target).pathname === '/rest/v1/plugins' && request.init.method === 'GET') { entered.resolve(); return wait.promise; }
  };
  const action = h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 1 });
  await entered.promise;
  h.auth.cancel();
  wait.resolve(json([]));
  const state = await action;
  assert.equal(state.state, 'connected');
  assert.equal(state.lastPluginInstalledAt, undefined);
  assert.equal(h.calls.some(call => new URL(call.target).pathname === '/rest/v1/plugins' && call.init.method !== 'GET'), false);
  assert.equal(h.saves.length, 1);
  noPluginProfile(state);
  noPluginProfile(h.saves);
});

test('one account-wide install mutex covers both plugin and addon sends in either direction', async () => {
  for (const firstType of ['plugin', 'addon']) {
    const h = fixture();
    await h.connect();
    const wait = deferred(), entered = deferred();
    const path = firstType === 'plugin' ? '/rest/v1/plugins' : '/rest/v1/addons';
    h.handler = request => {
      if (new URL(request.target).pathname === path && request.init.method === 'GET') { entered.resolve(); return wait.promise; }
    };
    const first = firstType === 'plugin' ? h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 1 }) : h.auth.install({ manifestUrl: MANIFEST, profileId: 1 });
    await entered.promise;
    const other = firstType === 'plugin' ? h.auth.install({ manifestUrl: MANIFEST, profileId: 1 }) : h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 1 });
    await assert.rejects(other, error => error.status === 409);
    h.handler = undefined;
    wait.resolve(json([]));
    await first;
  }
});

test('only the plugin installation timestamp persists and restores, with no configured repository or API keys', async () => {
  const h = fixture();
  await h.connect();
  await h.auth.installPlugin({ repositoryUrl: PLUGIN_URL, profileId: 1 });
  const restored = fixture();
  restored.loadValue = structuredClone(h.saves.at(-1));
  assert.equal((await restored.auth.restore()).lastPluginInstalledAt, h.now());
  assert.equal(restored.calls.some(call => new URL(call.target).pathname === '/rest/v1/plugins'), false);
  noPluginProfile(restored.auth.status());
  noPluginProfile(restored.loadValue);
  assert.equal(restored.auth.close().lastPluginInstalledAt, undefined);
  await h.auth.disconnect();
  assert.equal(h.auth.status().lastPluginInstalledAt, undefined);
});

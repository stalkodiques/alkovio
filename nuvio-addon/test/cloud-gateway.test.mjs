import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createCloudGateway, cloudPublicOrigin, cloudAdminToken } from '../lib/cloud-gateway.mjs';
import { createSettingsServer } from '../lib/settings-server.mjs';

const ADMIN = 'fixture-private-cloud-admin-token-0123456789';
const ACCESS = 'fixture-private-addon-token-0123456789';
const NONCE = 'fixture-private-settings-nonce-0123456789';
const PUBLIC = 'https://addon.example.invalid';

const listen = server => new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });

async function fixture(t) {
  const updates = [];
  const settingsRequests = [];
  const addonRequests = [];
  let running = true;
  const store = {
    config: () => ({ accessToken: ACCESS }),
    publicConfig: () => ({ indexPastes: [] }),
    credentials: () => ({ allDebrid: false }),
    update: async patch => { updates.push(patch); },
  };
  const runtime = { status: () => ({ state: 'ready' }), manifestUrls: () => [`${PUBLIC}/${ACCESS}/manifest.json`] };
  const settings = createSettingsServer({ store, runtime, token: NONCE, onApply: async () => {}, nuvioAuth: { status: () => ({ state: 'idle' }), close: () => {} } });
  settings.prependListener('request', request => settingsRequests.push({ url: request.url, headers: request.headers }));
  const addon = http.createServer((request, response) => {
    addonRequests.push({ url: request.url, headers: request.headers });
    if (request.url.endsWith('/play/demo')) {
      response.writeHead(302, { Location: 'https://cdn.example.invalid/fixture.mkv' }); response.end(); return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    response.end(JSON.stringify({ streams: [], url: request.url }));
  });
  await Promise.all([listen(settings), listen(addon)]);
  const application = { settings, url: `http://127.0.0.1:${settings.address().port}/${NONCE}/`, store, addonAddress: () => running ? addon.address() : null };
  const gateway = createCloudGateway({ application, publicUrl: PUBLIC, adminToken: ADMIN });
  await listen(gateway);
  t.after(async () => { await gateway.closeGateway(); await Promise.all([close(settings), close(addon)]); });
  function request(path, { method = 'GET', body, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port: gateway.address().port, path, method, headers: { Host: new URL(PUBLIC).host, ...headers }, agent: false }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }));
      });
      req.setTimeout(3000, () => req.destroy(new Error('Gateway fixture timed out')));
      req.on('error', reject);
      req.end(body);
    });
  }
  return { request, application, updates, settingsRequests, addonRequests, gateway, stopAddon: () => { running = false; } };
}

test('public cloud configuration requires HTTPS and a strong URL-safe admin secret', () => {
  assert.equal(cloudPublicOrigin(`${PUBLIC}/`), PUBLIC);
  for (const value of ['http://example.invalid', 'https://user:pass@example.invalid', `${PUBLIC}/path`, `${PUBLIC}/?x=1`, `${PUBLIC}/#x`, undefined]) assert.throws(() => cloudPublicOrigin(value));
  assert.equal(cloudPublicOrigin('http://127.0.0.1:8080', { allowHttpLoopback: true }), 'http://127.0.0.1:8080');
  assert.throws(() => cloudPublicOrigin('http://example.invalid', { allowHttpLoopback: true }));
  for (const host of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.20']) {
    assert.throws(() => cloudPublicOrigin(`http://${host}:8080`));
    assert.equal(cloudPublicOrigin(`http://${host}:8080`, { allowLanHttp: true }), `http://${host}:8080`);
  }
  for (const host of ['8.8.8.8', '172.15.1.1', '172.32.0.1', '192.169.1.1', 'nas.local', '10.1', '010.0.0.1', '0x0a000001']) assert.throws(() => cloudPublicOrigin(`http://${host}:8080`, { allowLanHttp: true }));
  assert.equal(cloudAdminToken('a'.repeat(30) + '+/=='), 'a'.repeat(30) + '-_');
  for (const value of ['', 'short', ' '.repeat(40), 'a'.repeat(32) + '?', undefined]) assert.throws(() => cloudAdminToken(value));
});

test('health endpoint is anonymous and reveals no private settings, paths or account data', async t => {
  const app = await fixture(t);
  const health = await app.request('/healthz', { headers: { Host: '127.0.0.1:8080' } });
  assert.equal(health.status, 200);
  assert.deepEqual(JSON.parse(health.text), { status: 'ok' });
  assert.equal((await app.request('/healthz', { method: 'HEAD' })).text, '');
  for (const path of ['/', '/config.local.json', '/catalog-cache.json', '/api/state', `/${NONCE}/api/state`, '/wrong-token/api/state']) assert.equal((await app.request(path)).status, 404);
  assert.equal(app.settingsRequests.length, 0);
  assert.equal(app.addonRequests.length, 0);
});

test('admin page, module assets and local API work through a stable private public prefix', async t => {
  const app = await fixture(t);
  const page = await app.request(`/${ADMIN}/`);
  assert.equal(page.status, 200);
  assert.match(page.text, /settings\.js/);
  assert.equal(page.text.includes(NONCE), false);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  assert.match(page.headers['content-security-policy'], /connect-src 'self'/);
  const module = await app.request(`/${ADMIN}/resolution-style.mjs`);
  assert.equal(module.status, 200);
  assert.match(module.headers['content-type'], /javascript/);
  const saved = await app.request(`/${ADMIN}/api/settings`, { method: 'POST', headers: { Origin: PUBLIC, 'Content-Type': 'application/json' }, body: JSON.stringify({ indexPastes: ['fixture-index'] }) });
  assert.equal(saved.status, 200);
  assert.deepEqual(app.updates, [{ indexPastes: ['fixture-index'] }]);
  const forwarded = app.settingsRequests.at(-1);
  assert.equal(forwarded.url, `/${NONCE}/api/settings`);
  assert.equal(forwarded.headers.origin, new URL(app.application.url).origin);
  assert.equal(forwarded.headers.host, new URL(app.application.url).host);
  assert.equal(saved.text.includes(NONCE), false);
});

test('wrong Host, hostile Origin and path parser escapes are rejected before reaching private services', async t => {
  const app = await fixture(t);
  for (const headers of [{ Host: 'evil.invalid' }, { Host: 'addon.example.invalid.evil.invalid' }, { Origin: 'https://evil.invalid' }, { Origin: 'null' }]) {
    assert.equal((await app.request(`/${ADMIN}/api/state`, { headers })).status, 403);
    assert.equal((await app.request(`/${ADMIN}/api/settings`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
  }
  for (const path of [`/${ADMIN}/../${ACCESS}/manifest.json`, `/${ADMIN}/%2e%2e/api/state`, `/${ADMIN}/%2Fapi/state`, `/${ADMIN}/%5capi/state`, '//evil.invalid/api/state', `/${ADMIN}\\api/state`, 'http://evil.invalid/api/state']) {
    assert.equal((await app.request(path)).status, 400, path);
  }
  assert.equal(app.settingsRequests.length, 0);
  assert.equal(app.addonRequests.length, 0);
  assert.equal(app.updates.length, 0);
});

test('admin request limits and JSON checks prevent oversized or cross-origin mutations', async t => {
  const app = await fixture(t);
  const oversized = await app.request(`/${ADMIN}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: 'x'.repeat(70000) }) });
  assert.equal(oversized.status, 413);
  assert.equal(app.settingsRequests.length, 0);
  const streamedOversize = await app.request(`/${ADMIN}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' }, body: JSON.stringify({ data: 'x'.repeat(70000) }) });
  assert.equal(streamedOversize.status, 413);
  assert.equal(app.settingsRequests.length, 0);
  const unsupported = await app.request(`/${ADMIN}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
  assert.equal(unsupported.status, 400);
  assert.equal(app.updates.length, 0);
  assert.equal((await app.request(`/${ADMIN}/api/settings`, { method: 'DELETE' })).status, 405);
});

test('forwarded host, network identity and credentials cannot choose a proxy target or reach account APIs', async t => {
  const app = await fixture(t);
  const response = await app.request(`/${ADMIN}/api/state`, { headers: { Forwarded: 'host=evil.invalid', 'X-Forwarded-Host': 'evil.invalid', 'X-Forwarded-Proto': 'http', 'X-Forwarded-For': '203.0.113.1', 'X-Real-IP': '203.0.113.2', Authorization: 'Bearer fixture-private-header', Cookie: 'fixture=private' } });
  assert.equal(response.status, 200);
  const headers = app.settingsRequests.at(-1).headers;
  for (const name of ['forwarded', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-for', 'x-real-ip', 'authorization', 'cookie']) assert.equal(headers[name], undefined, name);
  assert.equal(headers.host, new URL(app.application.url).host);
});

test('addon URLs retain query strings, CORS and media redirects while unavailable addons return a safe error', async t => {
  const app = await fixture(t);
  const path = `/${ACCESS}/catalog/movie/alkoscan/search=demo%20film.json?skip=1`;
  const response = await app.request(path, { headers: { Origin: 'https://nuvio.tv' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers['access-control-allow-origin'], '*');
  assert.equal(app.addonRequests.at(-1).url, path);
  assert.equal(app.addonRequests.at(-1).headers.origin, 'https://nuvio.tv');
  const punctuation = `/${ACCESS}/catalog/movie/alkoscan/search=Fate%2FZero%20Mr%2ERobot.json`;
  assert.equal((await app.request(punctuation)).status, 200);
  assert.equal(app.addonRequests.at(-1).url, punctuation);
  const playback = await app.request(`/${ACCESS}/play/demo`);
  assert.equal(playback.status, 302);
  assert.equal(playback.headers.location, 'https://cdn.example.invalid/fixture.mkv');
  app.stopAddon();
  const stopped = await app.request(`/${ACCESS}/manifest.json`);
  assert.equal(stopped.status, 503);
  assert.equal(stopped.text.includes(NONCE), false);
  assert.equal((await app.request(`/${ADMIN}/api/state`)).status, 200);
});

test('admin slash redirect stays on the public private path and remote loopback targets are forbidden', async t => {
  const app = await fixture(t);
  const redirect = await app.request(`/${ADMIN}`);
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.location, `/${ADMIN}/`);
  assert.throws(() => createCloudGateway({ application: { ...app.application, url: 'http://evil.invalid:80/private/' }, publicUrl: PUBLIC, adminToken: ADMIN }));
});

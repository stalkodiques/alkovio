import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { mkdtemp, readFile, readdir, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startCloudApplication } from '../cloud.mjs';
import { startApplication } from '../app.mjs';

const ADMIN = 'fixture-cloud-admin-secret-0123456789';
const PUBLIC = 'https://cloud.example.invalid';

function request(cloud, route, { body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: cloud.gateway.address().port, path: `/${ADMIN}/${route}`, method: body === undefined ? 'GET' : 'POST', agent: false,
      headers: { Host: new URL(PUBLIC).host, ...(body === undefined ? {} : { Origin: PUBLIC, 'Content-Type': 'application/json' }) },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.setTimeout(3000, () => req.destroy(new Error('Cloud startup fixture timed out')));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'alkoscan-cloud-startup-'));
  const clouds = [];
  t.after(async () => {
    for (const cloud of clouds) await cloud.close();
    for (const name of await readdir(directory)) {
      assert.ok(['config.local.json', 'catalog-cache.json', 'config.local.json.nuvio-session.json'].includes(name), 'Only this fixture’s own files may be removed');
      await unlink(join(directory, name));
    }
    await rmdir(directory);
  });
  const start = async options => {
    const cloud = await startCloudApplication({ env: { ALKOSCAN_PUBLIC_URL: PUBLIC, ALKOSCAN_ADMIN_TOKEN: ADMIN, ALKOSCAN_DATA_DIR: directory, PORT: '0' }, log: () => {}, ...options });
    clouds.push(cloud);
    await cloud.ready;
    return cloud;
  };
  return { directory, start };
}

test('one public listener serves private settings and persists the generated addon configuration across restart', async t => {
  const app = await fixture(t);
  let cloud = await app.start();
  assert.equal(cloud.gateway.address().address, '0.0.0.0');
  assert.equal(cloud.application.settings.address().address, '127.0.0.1');
  assert.equal(cloud.adminUrl, `${PUBLIC}/${ADMIN}/`);
  const state = await request(cloud, 'api/state');
  assert.equal(state.status, 200);
  assert.equal(state.json.runtime.state, 'incomplete');
  assert.equal(JSON.stringify(state.json).includes(ADMIN), false);
  const saved = await request(cloud, 'api/settings', { body: { indexPastes: ['fixture-index'] } });
  assert.equal(saved.status, 200);
  const config = JSON.parse(await readFile(join(app.directory, 'config.local.json'), 'utf8'));
  assert.match(config.accessToken, /^[A-Za-z0-9_-]{24,200}$/);
  assert.deepEqual(config.indexPastes, ['fixture-index']);
  assert.equal(config.allDebridApiKey, '');
  assert.equal(Object.hasOwn(config, 'adminToken'), false);
  await cloud.close();
  cloud = await app.start();
  assert.equal(cloud.application.store.config().accessToken, config.accessToken);
  assert.deepEqual((await request(cloud, 'api/state')).json.config.indexPastes, ['fixture-index']);
});

test('cloud options use only the private volume, disable browser launch and enforce managed loopback listeners', async t => {
  const app = await fixture(t);
  let received;
  const cloud = await app.start({ applicationFactory: async options => { received = options; return startApplication(options); } });
  assert.equal(received.configPath, join(app.directory, 'config.local.json'));
  assert.equal(received.cachePath, join(app.directory, 'catalog-cache.json'));
  assert.deepEqual(received.managedRuntime, { publicUrl: PUBLIC, host: '127.0.0.1', port: 0 });
  assert.equal(received.open, false);
  assert.equal(received.settingsPort, 0);
  const gatewayPort = cloud.gateway.address().port;
  const settingsPort = cloud.application.settings.address().port;
  await cloud.close();
  await cloud.close();
  for (const port of [gatewayPort, settingsPort]) {
    const probe = net.createServer();
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(port, '127.0.0.1', resolve); });
    await new Promise(resolve => probe.close(resolve));
  }
});

test('invalid deployment settings fail before creating an application or making network requests', async () => {
  let calls = 0;
  for (const env of [
    {},
    { ALKOSCAN_PUBLIC_URL: 'http://example.invalid', ALKOSCAN_ADMIN_TOKEN: ADMIN },
    { ALKOSCAN_PUBLIC_URL: PUBLIC, ALKOSCAN_ADMIN_TOKEN: 'short' },
    { ALKOSCAN_PUBLIC_URL: PUBLIC, ALKOSCAN_ADMIN_TOKEN: ADMIN, PORT: 'not-a-port' },
  ]) await assert.rejects(startCloudApplication({ env, applicationFactory: async () => { calls++; assert.fail('Unexpected application'); } }));
  assert.equal(calls, 0);
});

test('Render-style origin fallback and standard Base64 generated secrets use canonical private URLs', async t => {
  const app = await fixture(t);
  const encoded = 'a'.repeat(30) + '+/==';
  const cloud = await app.start({ env: { RENDER_EXTERNAL_URL: PUBLIC, ALKOSCAN_ADMIN_TOKEN: encoded, ALKOSCAN_DATA_DIR: app.directory, PORT: '0' } });
  assert.equal(cloud.publicUrl, PUBLIC);
  assert.equal(cloud.adminUrl, `${PUBLIC}/${'a'.repeat(30)}-_/`);
});

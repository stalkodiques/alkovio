import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { mkdtemp, writeFile, readFile, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startApplication } from '../app.mjs';

const ACCESS_TOKEN = 'fixture-app-access-token-0123456789';
const AD_KEY = 'fixture-app-private-debrid-key';
const HEADER = 'CAT;TMDB;TITLE;SAISON;GROUPES;CAST;DIRECTOR;NETWORK;YEAR;GENRES;RES;SIZE;URLS=https://alldebrid.com/f/';
const PASTES = new Map([
  ['index01', '# Films\nFilms de démonstration - films01\n\n# Séries\nSéries de démonstration - series01'],
  ['index02', '# Films\nFilms partagés - films01\nDocumentaires - docu01'],
  ['docu01', `${HEADER}\nfilm;99;Documentaire de démonstration;;[];[];[];[];2026;[99];['VFF 1080p WEB-DL'];['1.00'];['fixture-documentary']`],
  ['films01', `${HEADER}\nfilm;42;Film de démonstration;;["Sélection"];[];[];[];2026;[28];['VFF 2160p BluRay','VFF 2160p WEB-DL','VFF 1080p WEB-DL'];['10.00','9.00','2.50'];['fixture4ka','fixture4kb','fixture1080']`],
  ['series01', `${HEADER}\nserie;84;Série de démonstration;1;[];[];[];[];2026;[18];VFF 1080p;['0.50','0.75'];{1:'fixtureepisode1',2:'fixtureepisode2'}`],
]);

async function listen(server, port = 0) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return server.address().port;
}

async function closeServer(server) {
  await new Promise(resolve => server.close(resolve));
}

function request(target, { method = 'GET', body } = {}) {
  const url = new URL(target);
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method, agent: false,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const result = { status: response.statusCode, headers: response.headers, text };
        if (response.headers['content-type']?.startsWith('application/json')) result.json = JSON.parse(text);
        resolve(result);
      });
    });
    req.setTimeout(3000, () => req.destroy(new Error('Local application fixture timed out')));
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

function assertPublicState(response) {
  assert.equal(response.status, 200);
  assert.equal(response.text.includes(AD_KEY), false);
  assert.equal(/"(?:allDebridApiKey|pasteApiKey|tmdbApiKey|apikey|check)"\s*:/.test(response.text), false);
  assert.equal(Object.hasOwn(response.json.config, 'accessToken'), false);
}

async function applicationFixture(t, options = {}) {
  // Only an isolated, generated test directory is used; never read config.local.json.
  const directory = await mkdtemp(join(tmpdir(), 'alkoscan-nuvio-app-test-'));
  const configPath = join(directory, 'fixture.config.json');
  const reservation = net.createServer();
  const addonPort = await listen(reservation);
  let reservationOpen = true;
  let application;
  let applicationClosed = false;
  t.after(async () => {
    if (application && !applicationClosed) await application.close();
    if (reservationOpen) await closeServer(reservation);
    await unlink(configPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await unlink(`${configPath}.catalog-cache.json`).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(directory);
  });
  await writeFile(configPath, JSON.stringify({
    host: '127.0.0.1', port: addonPort, accessToken: ACCESS_TOKEN,
    allDebridApiKey: '', pasteApiKey: '', tmdbApiKey: '',
    indexPaste: '', pastes: [], files: [],
  }), { encoding: 'utf8', flag: 'wx' });
  const constructions = [];
  const reads = [];
  const unlocks = [];
  application = await startApplication({
    configPath, settingsPort: 0, open: false, log: () => {},
    nuvioOptions: options.nuvioOptions,
    managedRuntime: options.managedRuntime,
    authOptions: { fetchImpl: async () => { throw new Error('Unexpected mocked PIN request'); } },
    clientsFactory: config => {
      constructions.push({ port: config.port, displayMode: config.preferences.displayMode });
      return {
        readPaste: async id => {
          reads.push(id);
          assert.ok(PASTES.has(id), 'Only explicit fixture pastes may be read');
          return { content: PASTES.get(id), title: id };
        },
        resolveId: async (_type, id) => /^(?:alkoscan|tmdb):([1-9]\d*)$/.exec(id)?.[1] ?? null,
        details: async () => null,
        unlock: async key => { unlocks.push(key); return { url: 'https://media.example.invalid/fixture.mkv' }; },
      };
    },
  });
  await application.ready;
  await closeServer(reservation);
  reservationOpen = false;
  const settingsPort = application.settings.address().port;
  const api = path => new URL(`api/${path}`, application.url);
  const state = () => request(api('state'));
  const save = patch => request(api('settings'), { method: 'POST', body: patch });
  const addonBase = `http://127.0.0.1:${addonPort}/${ACCESS_TOKEN}/`;
  return {
    application, addonPort, settingsPort, configPath, state, save, addonBase,
    constructions, reads, unlocks,
    close: async () => { await application.close(); applicationClosed = true; },
  };
}

test('Application starts incomplete, configures and restarts the addon through its local UI, then releases both ports', async t => {
  const app = await applicationFixture(t);
  const initialPage = await request(app.application.url);
  assert.equal(initialPage.status, 200);
  assert.match(initialPage.headers['content-type'], /^text\/html/);
  assert.equal(app.application.settings.address().address, '127.0.0.1');
  const initial = await app.state();
  assertPublicState(initial);
  assert.equal(initial.json.runtime.state, 'incomplete');
  assert.deepEqual(initial.json.manifestUrls, []);
  assert.equal(initial.json.credentials.allDebrid, false);
  assert.equal(app.constructions.length, 0);
  assert.equal(app.application.store.config().accessToken, ACCESS_TOKEN);

  const enabled = await app.save({ indexPaste: 'index01', allDebridApiKey: AD_KEY });
  assertPublicState(enabled);
  assert.equal(enabled.json.runtime.state, 'ready');
  assert.equal(enabled.json.runtime.titles, 2);
  assert.equal(enabled.json.runtime.sources, 2);
  assert.equal(enabled.json.credentials.allDebrid, true);
  assert.deepEqual(enabled.json.manifestUrls, [new URL('manifest.json', app.addonBase).href]);
  assert.deepEqual(app.reads, ['index01', 'films01', 'series01']);
  const installedUrl = enabled.json.manifestUrls[0];
  const manifest = await request(installedUrl);
  assert.equal(manifest.status, 200);
  assert.equal(manifest.json.id, 'fr.alkoscan.pastes');
  // Per-source catalogs may expand; verify source names, never a fixed count of two.
  assert.ok(manifest.json.catalogs.some(catalog => catalog.type === 'movie' && /Films/.test(catalog.name)));
  assert.ok(manifest.json.catalogs.some(catalog => catalog.type === 'series' && /Séries/.test(catalog.name)));
  assert.equal(manifest.text.includes(AD_KEY), false);
  const compact = await request(new URL('stream/movie/alkoscan:42.json', app.addonBase));
  assert.equal(compact.status, 200);
  assert.equal(compact.json.streams.length, 3);
  assert.equal(app.unlocks.length, 0);

  for (const [displayMode, expectedStreams] of [['direct', 1], ['resolution', 2], ['detailed', 3]]) {
    const updated = await app.save({ preferences: { displayMode } });
    assertPublicState(updated);
    assert.equal(updated.json.runtime.state, 'ready');
    assert.deepEqual(updated.json.manifestUrls, [installedUrl]);
    assert.equal(updated.json.config.port, app.addonPort);
    assert.equal(updated.json.config.preferences.displayMode, displayMode);
    const streams = await request(new URL('stream/movie/alkoscan:42.json', app.addonBase));
    assert.equal(streams.status, 200);
    assert.equal(streams.json.streams.length, expectedStreams, displayMode);
    if (displayMode === 'detailed') assert.match(streams.json.streams[0].title, /Films/);
    assert.equal((await request(app.application.url)).status, 200);
    const persisted = JSON.parse(await readFile(app.configPath, 'utf8'));
    assert.equal(persisted.accessToken, ACCESS_TOKEN);
    assert.equal(persisted.port, app.addonPort);
    assert.equal(persisted.preferences.displayMode, displayMode);
  }
  assert.equal(app.constructions.length, 1);
  assert.deepEqual(app.reads, ['index01', 'films01', 'series01']);
  const refresh = await request(new URL('api/refresh', app.application.url), { method: 'POST', body: {} });
  assert.equal(refresh.status, 200);
  assert.equal(app.constructions.length, 1);
  assert.deepEqual(app.reads, ['index01', 'films01', 'series01', 'index01', 'films01', 'series01']);
  assert.ok(app.constructions.every(config => config.port === app.addonPort));
  assert.equal(app.unlocks.length, 0);

  const cleared = await app.save({ clearAllDebridApiKey: true });
  assertPublicState(cleared);
  assert.equal(cleared.json.runtime.state, 'incomplete');
  assert.deepEqual(cleared.json.manifestUrls, []);
  assert.equal(cleared.json.credentials.allDebrid, false);
  assert.equal((await request(app.application.url)).status, 200);
  await assert.rejects(request(installedUrl), error => ['ECONNREFUSED', 'ECONNRESET'].includes(error.code));
  assert.equal(app.application.store.config().accessToken, ACCESS_TOKEN);

  const resumed = await app.save({ allDebridApiKey: AD_KEY });
  assertPublicState(resumed);
  assert.equal(resumed.json.runtime.state, 'ready');
  assert.deepEqual(resumed.json.manifestUrls, [installedUrl]);
  assert.equal(resumed.json.config.preferences.displayMode, 'detailed');
  await app.close();
  await assert.rejects(request(app.application.url), error => ['ECONNREFUSED', 'ECONNRESET'].includes(error.code));
  await assert.rejects(request(installedUrl), error => ['ECONNREFUSED', 'ECONNRESET'].includes(error.code));
  for (const port of [app.settingsPort, app.addonPort]) {
    const probe = net.createServer();
    await listen(probe, port);
    await closeServer(probe);
  }
});

test('A complete disk cache lets the application restart offline without downloading any Paste', async t => {
  const app = await applicationFixture(t);
  const enabled = await app.save({ indexPaste: 'index01', allDebridApiKey: AD_KEY });
  const installedUrl = enabled.json.manifestUrls[0];
  await app.close();
  assert.ok((await readFile(`${app.configPath}.catalog-cache.json`, 'utf8')).length > 0);
  let reads = 0;
  const restored = await startApplication({ configPath: app.configPath, settingsPort: 0, open: false, log: () => {},
    clientsFactory: () => ({ readPaste: async () => { reads++; throw new Error('Offline fixture'); }, details: async () => null, resolveId: async () => '42' }),
  });
  try {
    await restored.ready;
    assert.equal(reads, 0);
    assert.equal(restored.runtime.status().state, 'ready');
    assert.equal(restored.runtime.status().cacheState, 'restored');
    assert.deepEqual(restored.runtime.manifestUrls(), [installedUrl]);
    const manifest = await request(installedUrl);
    assert.equal(manifest.status, 200);
    assert.equal(manifest.json.catalogs.length, 2);
    const streams = await request(new URL('stream/movie/alkoscan:42.json', app.addonBase));
    assert.equal(streams.json.streams.length, 3);
    assert.equal(reads, 0);
  } finally { await restored.close(); }
});

test('Hosted service uses its managed HTTPS origin and loopback port without changing saved network settings', async t => {
  const app = await applicationFixture(t, { managedRuntime: { publicUrl: 'https://fixture-addon.example.invalid', host: '127.0.0.1', port: 0 } });
  const enabled = await app.save({ indexPaste: 'index01', allDebridApiKey: AD_KEY });
  assert.equal(enabled.json.runtime.state, 'ready');
  assert.deepEqual(enabled.json.manifestUrls, [`https://fixture-addon.example.invalid/${ACCESS_TOKEN}/manifest.json`]);
  assert.equal(enabled.json.deployment.mode, 'cloud');
  assert.equal(enabled.json.config.port, app.addonPort);
  const address = app.application.addonAddress();
  assert.equal(address.address, '127.0.0.1');
  assert.notEqual(address.port, app.addonPort);
  const manifest = await request(`http://127.0.0.1:${address.port}/${ACCESS_TOKEN}/manifest.json`);
  assert.equal(manifest.status, 200);
});

test('An unavailable restored Nuvio account cannot prevent local settings and playback service startup', async t => {
  let fetches = 0;
  const app = await applicationFixture(t, { nuvioOptions: {
    fetchImpl: async () => { fetches++; throw new Error('fictional-private-restored-token'); },
    sessionStore: {
      persistent: true,
      load: async () => ({ version: 1, accessToken: 'fictional-private-restored-token', refreshToken: 'fictional-private-refresh', userId: '00000000-0000-4000-8000-000000000001', expiresAt: Date.now() + 3600000 }),
      save: async () => true,
      clear: async () => {},
    },
  } });
  assert.equal(fetches, 1);
  const initial = await app.state();
  assertPublicState(initial);
  assert.equal(initial.text.includes('fictional-private-restored-token'), false);
  const enabled = await app.save({ indexPaste: 'index01', allDebridApiKey: AD_KEY });
  assertPublicState(enabled);
  assert.equal(enabled.json.runtime.state, 'ready');
  assert.equal((await request(enabled.json.manifestUrls[0])).status, 200);
});

test('Several indexes saved through the settings API merge their pastes once and can all be cleared', async t => {
  const app = await applicationFixture(t);
  const saved = await app.save({ indexPastes: ['index01', 'index02', 'index01'], allDebridApiKey: AD_KEY });
  assertPublicState(saved);
  assert.equal(saved.json.runtime.state, 'ready');
  assert.deepEqual(saved.json.config.indexPastes, ['index01', 'index02']);
  assert.equal(saved.json.runtime.sources, 3);
  assert.equal(saved.json.runtime.titles, 3);
  assert.equal(app.reads.filter(id => id === 'index01').length, 1);
  assert.equal(app.reads.filter(id => id === 'films01').length, 1);
  const manifest = await request(saved.json.manifestUrls[0]);
  assert.equal(manifest.json.catalogs.length, 3);
  assert.ok(manifest.json.catalogs.some(entry => /Documentaires/.test(entry.name)));
  const cleared = await app.save({ indexPastes: [] });
  assertPublicState(cleared);
  assert.equal(cleared.json.runtime.state, 'incomplete');
  assert.deepEqual(cleared.json.config.indexPastes, []);
  assert.equal(cleared.json.config.indexPaste, '');
  assert.deepEqual(cleared.json.manifestUrls, []);
  assert.equal(cleared.json.credentials.allDebrid, true);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCatalog } from '../lib/catalog.mjs';
import { createCatalogCache, catalogFingerprint } from '../lib/catalog-cache.mjs';

const HEADER = 'CAT;TMDB;TITLE;SAISON;GROUPES;CAST;DIRECTOR;NETWORK;YEAR;GENRES;RES;SIZE;URLS=https://alldebrid.com/f/';
const film = (id = 42, title = 'Été français', key = 'fixture_movie') => `film;${id};${title};;['Sélection'];[];[];[];2026;[35];['VF 1080p'];['2.50'];['${key}']`;
const series = `serie;42;Une série;0;[];[];[];[];2025;[18];MULTI 720p;['1.00','1.20'];{1:'fixture_ep1',2:'fixture_ep2'}`;
const content = (...rows) => [HEADER, ...rows].join('\n');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

async function fixture(t, overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'alkoscan-catalog-cache-test-'));
  const path = join(directory, 'fixture.catalog-cache.jsonl');
  const stores = [];
  t.after(async () => {
    for (const store of stores) await store.close();
    for (const name of await readdir(directory)) { assert.ok(name === 'fixture.catalog-cache.jsonl' || /^fixture\.catalog-cache\.jsonl\.[a-f\d]{16}\.tmp$/.test(name)); await unlink(join(directory, name)); }
    await rmdir(directory);
  });
  const config = { indexPastes: ['index01'], pastes: [], files: [], pageSize: 100, pasteApiKey: 'fixture-private-paste-api', allDebridApiKey: 'fixture-private-debrid-api', tmdbApiKey: 'fixture-private-tmdb-api', ...overrides };
  const data = new Map([
    ['index01', '# Films\nPremière liste - films01\nDeuxième liste - mixed01'],
    ['films01', content(film(), film(43, 'Deuxième film', 'fixture_second'))],
    ['mixed01', content(film(43, 'Deuxième film', 'fixture_second'), series)],
  ]);
  let time = 1000;
  const reads = [];
  const clients = { readPaste: async id => { reads.push(id); const value = data.get(id); if (value instanceof Error || value === undefined) throw value ?? new Error('inaccessible'); return { title: id, content: value }; } };
  const tasks = new Set();
  const options = { cachePath: path, now: () => time,
    setTimeoutImpl: (callback, delay) => { const task = { callback: () => { tasks.delete(task); callback(); }, delay, unref() {} }; tasks.add(task); return task; },
    clearTimeoutImpl: task => tasks.delete(task),
  };
  const make = (conf = config, client = clients, extra = {}) => { const store = createCatalog(conf, client, { ...options, ...extra }); stores.push(store); return store; };
  return { path, directory, config, data, clients, reads, tasks, make, time: value => { time = value; }, now: () => time };
}

test('a complete disk snapshot restores source rows, shared memberships and episode links without source downloads', async t => {
  const f = await fixture(t);
  const initial = f.make();
  const items = await initial.snapshot();
  const definitions = await initial.catalogs();
  const pages = await Promise.all(definitions.map(def => initial.catalog(def.type, { catalogId: def.id })));
  await initial.close();
  const onDisk = await readFile(f.path, 'utf8');
  for (const secret of [f.config.pasteApiKey, f.config.allDebridApiKey, f.config.tmdbApiKey, 'https://alldebrid.com/f/', 'https://media.example']) assert.equal(onDisk.includes(secret), false);
  assert.ok(onDisk.includes('fixture_ep1'), 'the private cache retains source link keys required for playback');
  let calls = 0;
  const restored = f.make({ ...f.config, tmdbApiKey: 'different-metadata-key', allDebridApiKey: 'different-playback-key', preferences: { displayMode: 'direct' } }, { readPaste: async () => { calls++; throw new Error('offline'); } });
  assert.deepEqual(JSON.parse(JSON.stringify(await restored.snapshot())), JSON.parse(JSON.stringify(items)));
  assert.deepEqual(await restored.catalogs(), definitions);
  for (const [i, def] of definitions.entries()) assert.deepEqual(await restored.catalog(def.type, { catalogId: def.id }), pages[i]);
  assert.equal((await restored.find('series', '42')).links[0].season, 0);
  assert.equal((await restored.meta('series', '42')).videos.length, 2);
  assert.equal(calls, 0);
  assert.equal(restored.status().cacheState, 'restored');
  assert.equal(restored.status().nextRefreshAt, 1000 + 43_200_000);
});

test('changed source order, source names, index selection or Paste access invalidate the private snapshot', async t => {
  const f = await fixture(t);
  const first = f.make();
  await first.snapshot(); await first.close();
  const fingerprint = catalogFingerprint(f.config);
  const cache = createCatalogCache(f.path);
  for (const changed of [
    { ...f.config, indexPastes: ['other01'] },
    { ...f.config, pastes: [{ id: 'films01', name: 'Renommée' }] },
    { ...f.config, pasteApiKey: '' },
  ]) {
    assert.notEqual(catalogFingerprint(changed), fingerprint);
    assert.equal(await cache.load(catalogFingerprint(changed)), null);
  }
  assert.notEqual(catalogFingerprint({ ...f.config, pastes: ['films01', 'mixed01'] }), catalogFingerprint({ ...f.config, pastes: ['mixed01', 'films01'] }));
  assert.equal(catalogFingerprint({ ...f.config, pageSize: 1, refreshSeconds: 30, preferences: { displayMode: 'detailed' } }), fingerprint);
  assert.notEqual(catalogFingerprint(f.config, { maxCatalogBytes: 100 }), fingerprint);
});

test('an offline stale restart serves the previous complete catalogue and retains its persisted file', async t => {
  const f = await fixture(t);
  const first = f.make();
  const previous = await first.snapshot(); await first.close();
  const bytes = await readFile(f.path, 'utf8');
  f.time(43_201_001);
  let calls = 0;
  const restored = f.make(f.config, { readPaste: async () => { calls++; throw new Error('private upstream token'); } });
  assert.equal((await restored.snapshot()).length, previous.length);
  const result = await restored.refresh();
  assert.equal(result.length, previous.length);
  assert.ok(calls > 0);
  assert.equal(restored.status().state, 'stale');
  assert.equal(restored.status().sources, 2);
  assert.equal(JSON.stringify(restored.status()).includes('private upstream token'), false);
  await restored.close();
  assert.equal(await readFile(f.path, 'utf8'), bytes);
});

test('the 12-hour timer coalesces refreshes while searches keep serving the complete in-memory generation', async t => {
  const f = await fixture(t);
  const store = f.make();
  const previous = await store.snapshot();
  assert.equal(f.tasks.size, 1);
  const timer = [...f.tasks][0];
  assert.equal(timer.delay, 43_200_000);
  const started = deferred(), release = deferred();
  const read = f.clients.readPaste;
  let waiting = 0;
  f.clients.readPaste = async id => { waiting++; started.resolve(); await release.promise; return read(id); };
  f.data.set('films01', content(film(44, 'Une nouveauté', 'fixture_new')));
  f.time(43_201_001);
  timer.callback();
  await started.promise;
  const refresh = store.refresh();
  assert.strictEqual(await store.snapshot(), previous);
  const fast = await Promise.race([store.find('movie', '42'), new Promise(resolve => setImmediate(() => resolve('blocked')))]);
  assert.notEqual(fast, 'blocked');
  assert.equal(fast.title, 'Été français');
  assert.equal(store.status().refreshing, true);
  assert.equal(waiting, 1, 'one shared index read is waiting despite concurrent queries and explicit refresh');
  release.resolve();
  await refresh;
  assert.equal((await store.find('movie', '44')).title, 'Une nouveauté');
  assert.equal((await store.find('movie', '42')), null);
  assert.equal(store.status().nextRefreshAt, f.now() + 43_200_000);
  assert.equal(f.tasks.size, 1);
  await store.close();
  assert.equal(f.tasks.size, 0);
});

test('corrupt, incomplete, oversized, foreign and structurally invalid snapshots are ignored atomically', async t => {
  const f = await fixture(t);
  const first = f.make(); await first.snapshot(); await first.close();
  const original = await readFile(f.path, 'utf8');
  const lines = original.trimEnd().split('\n');
  const fingerprint = catalogFingerprint(f.config);
  const badMember = lines.map(line => { const row = JSON.parse(line); if (row.catalog) row.members = [999999]; return JSON.stringify(row); }).join('\n') + '\n';
  const badLink = lines.map(line => { const row = JSON.parse(line); if (row.item) row.item.links[0].key = 'https://untrusted.invalid/media.mkv'; return JSON.stringify(row); }).join('\n') + '\n';
  for (const broken of ['not json\n', lines.slice(0, -1).join('\n') + '\n', original.slice(0, -1), badMember, badLink, original + '{}\n']) {
    await writeFile(f.path, broken);
    assert.equal(await createCatalogCache(f.path).load(fingerprint), null);
  }
  await writeFile(f.path, original);
  assert.equal(await createCatalogCache(f.path, { maxBytes: 64 }).load(fingerprint), null);
  assert.equal(await createCatalogCache(f.path, { maxLineBytes: 20 }).load(fingerprint), null);
  const rows = lines.map(line => JSON.parse(line)); rows[0].version = 999;
  await writeFile(f.path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  assert.equal(await createCatalogCache(f.path).load(fingerprint), null);
  let reads = 0;
  const fresh = f.make(f.config, { readPaste: async id => { reads++; return f.clients.readPaste(id); } });
  assert.equal((await fresh.snapshot()).length, 3);
  assert.equal(reads, 3);
});

test('a failed replacement write leaves the older complete disk generation and cleans temporary files', async t => {
  const f = await fixture(t);
  const first = f.make(); await first.snapshot(); await first.close();
  const original = await readFile(f.path, 'utf8');
  const small = createCatalogCache(f.path, { maxBytes: 100 });
  const snapshot = await createCatalogCache(f.path).load(catalogFingerprint(f.config));
  assert.equal(await small.save(snapshot), false);
  assert.equal(await readFile(f.path, 'utf8'), original);
  assert.deepEqual(await readdir(f.directory), ['fixture.catalog-cache.jsonl']);
  assert.equal(await createCatalogCache(f.path).save(snapshot, { isCurrent: () => false }), false);
  assert.equal(await readFile(f.path, 'utf8'), original);
});

test('a reduced source byte budget cannot be bypassed with a previously persisted catalogue', async t => {
  const f = await fixture(t);
  const first = f.make(); await first.snapshot(); await first.close();
  const bytes = await readFile(f.path, 'utf8');
  const limited = f.make(f.config, f.clients, { maxCatalogBytes: 1 });
  await assert.rejects(limited.snapshot(), /budget/u);
  assert.equal(await readFile(f.path, 'utf8'), bytes);
});

test('repeated manual refreshes retain only the latest pending disk generation and shutdown waits for it', async t => {
  const f = await fixture(t);
  const entered = deferred(), release = deferred();
  const written = [];
  const store = f.make(f.config, f.clients, { cacheStore: {
    load: async () => null,
    save: async snapshot => { written.push(snapshot.items[0].tmdbId); if (written.length === 1) { entered.resolve(); await release.promise; } return true; },
  } });
  await store.snapshot(); await entered.promise;
  t.after(() => release.resolve());
  f.data.set('films01', content(film(44, 'Intermédiaire', 'fixture_mid')));
  await store.refresh();
  f.data.set('films01', content(film(45, 'Dernière génération', 'fixture_last')));
  await store.refresh();
  let closed = false;
  const closing = store.close().then(() => { closed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, false);
  release.resolve(); await closing;
  assert.deepEqual(written, ['42', '45']);
  assert.equal(f.tasks.size, 0);
});

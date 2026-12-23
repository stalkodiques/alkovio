import test from 'node:test';
import assert from 'node:assert/strict';
import { createCatalog } from '../lib/catalog.mjs';

const HEADER = 'CAT;TMDB;TITLE;SAISON;GROUPES;CAST;DIRECTOR;NETWORK;YEAR;GENRES;RES;SIZE;URLS=https://alldebrid.com/f/';
const film = (id = 42, title = 'Été français', key = 'film_a') => `film;${id};${title};Saga;["Sélection été"];['Alice'];['Réalisateur'];[];2026;[35, 18];['VF 1080p'];['2.50'];['${key}']`;
const series = (season = 1, urls = "{1:'episode_a',1:'episode_b',2:'episode_a'}") => `serie;42;Une série;${season};[];[];[];[];2025;[18];VF 720p;['1.00','1.20','1.00'];${urls}`;
const content = (...rows) => [HEADER, ...rows].join('\n');
const statusSnapshot = store => {
  const { nextRefreshAt, refreshing, cacheState, ...status } = store.status();
  return status;
};

function fixture(overrides = {}, data = {}) {
  const pastes = new Map(Object.entries(data));
  const reads = [];
  const clients = {
    async readPaste(id) {
      reads.push(id);
      const value = pastes.get(id);
      if (value instanceof Error || value === undefined) throw value || new Error('inaccessible');
      return typeof value === 'string' ? { content: value, title: `Source ${id}` } : value;
    },
    async details() { return null; },
  };
  const config = { indexPaste: '', pastes: [{ id: 'films01', name: 'Films' }], files: [], refreshSeconds: 300, pageSize: 100, ...overrides };
  return { clients, config, reads, pastes };
}

test('index sources and explicit pastes merge without duplicate requests or lost episode versions', async () => {
  const f = fixture({ indexPaste: 'index01' }, {
    index01: '# Films\nFilm - films01\n\n# Séries\nSérie - series01',
    films01: content(film(), film(43, 'Autre film', 'film_b')),
    series01: content(series(), series(0)),
  });
  const store = createCatalog(f.config, f.clients);
  const items = await store.snapshot();
  assert.equal(items.length, 3);
  assert.deepEqual(f.reads, ['index01', 'films01', 'series01']);
  const movie = await store.find('movie', '42');
  assert.equal(movie.title, 'Été français');
  assert.equal(movie.links[0].sourceName, 'Films');
  assert.equal(movie.links[0].sizeGiB, 2.5);
  const show = await store.find('series', '42');
  assert.equal(show.links.length, 6);
  assert.equal(show.links.filter(link => link.season === 1 && link.episode === 1).length, 2);
  assert.equal((await store.find('movie', '999')), null);
});

test('catalog supports accent-insensitive title and group search with deterministic pagination', async () => {
  const f = fixture({ pageSize: 1 }, { films01: content(film(42), film(43, 'Un été ailleurs', 'film_b')) });
  const store = createCatalog(f.config, f.clients);
  assert.deepEqual(await store.catalog('movie', { search: 'ETE', skip: 1 }), [
    { id: 'alkoscan:43', type: 'movie', name: 'Un été ailleurs', releaseInfo: '2026' },
  ]);
  assert.equal((await store.catalog('movie', { search: 'selection ete' }))[0].id, 'alkoscan:42');
  assert.deepEqual(await store.catalog('series'), []);
  assert.deepEqual(await store.catalog('movie', { skip: 100 }), []);
  assert.equal(f.reads.length, 1);
});

test('series metadata retains specials and every distinct episode, with no private link values', async () => {
  const f = fixture({}, { films01: content(series(1), series(0)) });
  const store = createCatalog(f.config, f.clients);
  const meta = await store.meta('series', 42);
  assert.deepEqual(meta.videos.map(video => video.id), [
    'alkoscan:42:0:1', 'alkoscan:42:0:2', 'alkoscan:42:1:1', 'alkoscan:42:1:2',
  ]);
  assert.deepEqual(meta.genres, ['Drame']);
  assert.equal(meta.videos[0].title, 'Épisode 1');
  assert.ok(!JSON.stringify(meta).includes('episode_a'));
  assert.ok(!JSON.stringify(meta).includes('films01'));
  assert.ok(!JSON.stringify(meta).includes('released'));
});

test('optional TMDb metadata is fetched only for details, cached and filtered to safe image paths', async () => {
  const f = fixture({}, { films01: content(film()) });
  let detailsCalls = 0;
  f.clients.details = async () => {
    detailsCalls++;
    return { overview: 'Une description.', poster_path: '/poster.jpg', backdrop_path: 'https://private.invalid/image', genres: [{ name: 'Comédie' }] };
  };
  const store = createCatalog(f.config, f.clients);
  await store.catalog('movie');
  assert.equal(detailsCalls, 0);
  const [first, second] = await Promise.all([store.meta('movie', 42), store.meta('movie', 42)]);
  assert.equal(detailsCalls, 1);
  assert.equal(first.poster, 'https://image.tmdb.org/t/p/w500/poster.jpg');
  assert.equal(first.background, undefined);
  assert.equal(second.description, 'Une description.');
  assert.deepEqual(first.genres, ['Comédie']);
  f.clients.details = async () => { throw new Error('private upstream token'); };
  const degraded = await createCatalog(f.config, f.clients).meta('movie', 42);
  assert.match(degraded.description, /Alkoscan/);
  assert.ok(!JSON.stringify(degraded).includes('private upstream token'));
});

test('simultaneous initial and refresh requests share one atomic source load', async () => {
  const f = fixture({}, { films01: content(film()) });
  let time = 0;
  let release;
  const original = f.clients.readPaste;
  f.clients.readPaste = async id => { await new Promise(resolve => { release = resolve; }); return original(id); };
  const store = createCatalog(f.config, f.clients, { now: () => time });
  const first = store.snapshot();
  const second = store.snapshot();
  release();
  assert.strictEqual(await first, await second);
  assert.equal(f.reads.length, 1);
  time = 300_001;
  const third = store.refresh();
  const fourth = store.refresh();
  release();
  assert.strictEqual(await third, await fourth);
  assert.equal(f.reads.length, 2);
});

test('failed refresh keeps the previous complete snapshot, warns safely and retries within 30 seconds', async () => {
  const f = fixture({ pastes: [{ id: 'films01' }, { id: 'films02' }] }, {
    films01: content(film()), films02: content(film(43, 'Second film', 'film_b')),
  });
  let time = 0;
  const warnings = [];
  const store = createCatalog(f.config, f.clients, { now: () => time, onWarning: text => warnings.push(text) });
  const initial = await store.snapshot();
  f.pastes.set('films01', content(film(44, 'Une nouveauté', 'film_c')));
  f.pastes.set('films02', new Error('secret-api-key'));
  time = 300_001;
  assert.strictEqual(await store.refresh(), initial);
  assert.equal(warnings.length, 1);
  assert.ok(!warnings[0].includes('secret-api-key'));
  const failedReads = f.reads.length;
  time += 29_999;
  assert.strictEqual(await store.snapshot(), initial);
  assert.equal(f.reads.length, failedReads);
  f.pastes.set('films02', content(film(43, 'Second film', 'film_b')));
  time += 1;
  const refreshed = await store.refresh();
  assert.equal(refreshed.find(item => item.tmdbId === '44').title, 'Une nouveauté');
  assert.ok(!refreshed.some(item => item.tmdbId === '42'));
});

test('initial source failures never return a partial catalogue and malformed replacement is not accepted', async () => {
  const f = fixture({ pastes: [{ id: 'films01' }, { id: 'films02' }] }, {
    films01: content(film()), films02: new Error('private-file-and-token'),
  });
  let time = 0;
  const store = createCatalog(f.config, f.clients, { now: () => time });
  await assert.rejects(store.snapshot(), error => /Chargement/.test(error.message) && !error.message.includes('private-file'));
  f.pastes.set('films02', 'invalid content');
  time += 30_000;
  await assert.rejects(store.snapshot(), /Chargement/);
  assert.equal(store.status().error.stage, 'parse');
});

test('local files are UTF8, deduplicated and bounded; excessive source lists are rejected', async () => {
  const f = fixture({ pastes: [], files: [{ path: '/synthetic/movie.txt', name: 'Local' }, { path: '/synthetic/movie.txt' }] });
  let reads = 0;
  const store = createCatalog(f.config, f.clients, { readFileImpl: async (path, encoding) => {
    reads++;
    assert.equal(path, '/synthetic/movie.txt');
    assert.equal(encoding, 'utf8');
    return content(film());
  } });
  assert.equal((await store.snapshot()).length, 1);
  assert.equal(reads, 1);
  const tooLarge = createCatalog(f.config, f.clients, { readFileImpl: async () => 'x'.repeat(10_000_001) });
  await assert.rejects(tooLarge.snapshot(), /Chargement/);
  const excessive = createCatalog({ ...f.config, files: Array.from({ length: 129 }, (_, n) => ({ path: `fixture-${n}` })) }, f.clients);
  await assert.rejects(excessive.snapshot(), /Chargement/);
});

test('remote reads stay within four concurrent requests and preserve source order', async () => {
  const ids = Array.from({ length: 11 }, (_, n) => `source${n}`);
  const f = fixture({ pastes: ids.map(id => ({ id })) });
  let active = 0;
  let maximum = 0;
  f.clients.readPaste = async id => {
    active++;
    maximum = Math.max(maximum, active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return { content: content(film(ids.indexOf(id) + 1, id, id)), title: id };
  };
  const items = await createCatalog(f.config, f.clients).snapshot();
  assert.equal(maximum, 4);
  assert.deepEqual(items.map(item => item.title), ids);
});

test('status is immediate, does not fetch, and reports idle, loading, ready and expired snapshots', async () => {
  const f = fixture({}, { films01: content(film()) });
  let time = 1_000;
  let release;
  const read = f.clients.readPaste;
  f.clients.readPaste = async id => { await new Promise(resolve => { release = resolve; }); return read(id); };
  const store = createCatalog(f.config, f.clients, { now: () => time });
  assert.deepEqual(statusSnapshot(store), { state: 'idle', titles: 0, sources: 0, lastLoadedAt: null, error: null });
  assert.equal(f.reads.length, 0);
  const loading = store.snapshot();
  assert.deepEqual(statusSnapshot(store), { state: 'loading', titles: 0, sources: 1, lastLoadedAt: null, error: null });
  release();
  await loading;
  assert.deepEqual(statusSnapshot(store), { state: 'ready', titles: 1, sources: 1, lastLoadedAt: 1_000, error: null });
  time = 301_000;
  assert.deepEqual(statusSnapshot(store), { state: 'stale', titles: 1, sources: 1, lastLoadedAt: 1_000, error: null });
  assert.equal(f.reads.length, 1);
});

test('initial read error exposes only an ordinal and backs off before automatic recovery', async () => {
  const secret = 'fixture-private-key-and-source-url';
  const f = fixture({ pastes: [{ id: 'films01', name: secret }, { id: 'films02', name: secret }] }, {
    films01: content(film()), films02: new Error(`https://private.invalid/${secret}`),
  });
  let time = 0;
  const store = createCatalog(f.config, f.clients, { now: () => time });
  await assert.rejects(store.snapshot(), error => error.message.includes('Chargement') && !error.message.includes(secret));
  assert.deepEqual(statusSnapshot(store), {
    state: 'error', titles: 0, sources: 2, lastLoadedAt: null,
    error: { stage: 'read', source: 2, line: null, message: 'Lecture d’une source Paste impossible.' },
  });
  const firstReads = f.reads.length;
  assert.equal(firstReads, 2);
  for (const action of [() => store.snapshot(), () => store.find('movie', '42'), () => store.catalog('movie')]) {
    await assert.rejects(action(), /Chargement/);
  }
  time = 29_999;
  await assert.rejects(store.snapshot(), /Chargement/);
  assert.equal(f.reads.length, firstReads);
  const exposed = store.status();
  exposed.error.message = secret;
  assert.ok(!JSON.stringify(store.status()).includes(secret));
  assert.ok(!JSON.stringify(store.status()).includes('films02'));
  f.pastes.set('films02', content(film(43, 'Nouveau film', 'film_b')));
  time = 30_000;
  assert.equal((await store.snapshot()).length, 2);
  assert.deepEqual(statusSnapshot(store), { state: 'ready', titles: 2, sources: 2, lastLoadedAt: 30_000, error: null });
  assert.equal(f.reads.length, firstReads + 2);
});

test('parse diagnostics keep only source number and numeric line, including local files', async () => {
  const secret = 'private-name-path-or-content';
  const f = fixture({ pastes: [], files: [{ path: `/synthetic/${secret}`, name: secret }] });
  const store = createCatalog(f.config, f.clients, { readFileImpl: async () => `${HEADER}\n${secret}` });
  await assert.rejects(store.snapshot(), /Chargement/);
  assert.deepEqual(store.status().error, {
    stage: 'parse', source: 1, line: 2, message: 'Le format d’une source Paste est invalide.',
  });
  const serialized = JSON.stringify(store.status());
  assert.ok(!serialized.includes(secret));
  assert.ok(!serialized.includes('/synthetic/'));
});

test('index read and parse errors are distinct from source errors without exposing index IDs', async () => {
  const f = fixture({ indexPaste: 'index-secret' }, { 'index-secret': new Error('https://secret.invalid?api_key=secret') });
  const unreadable = createCatalog(f.config, f.clients);
  await assert.rejects(unreadable.snapshot(), /Chargement/);
  assert.deepEqual(unreadable.status().error, {
    stage: 'index', source: null, line: null, message: 'Lecture de l’index Paste impossible.',
  });
  f.pastes.set('index-secret', '# Films\nprivate secret invalid entry');
  const malformed = createCatalog(f.config, f.clients);
  await assert.rejects(malformed.snapshot(), /Chargement/);
  assert.deepEqual(malformed.status().error, {
    stage: 'index', source: null, line: 2, message: 'Le format de l’index Paste est invalide.',
  });
  assert.ok(!JSON.stringify(malformed.status()).includes('secret'));
});

test('configuration diagnostics are safe and stale status preserves last successful load until recovery', async () => {
  const invalid = createCatalog({ pastes: [{ id: null, name: 'private-secret' }], files: [] }, {});
  await assert.rejects(invalid.snapshot(), /Chargement/);
  assert.deepEqual(invalid.status().error, {
    stage: 'configuration', source: null, line: null, message: 'Une source Paste est mal configurée.',
  });
  const f = fixture({}, { films01: content(film()) });
  let time = 1_000;
  const warnings = [];
  const store = createCatalog(f.config, f.clients, { now: () => time, onWarning: text => warnings.push(text) });
  const first = await store.snapshot();
  time = 301_000;
  f.pastes.set('films01', new Error('private-error'));
  assert.strictEqual(await store.refresh(), first);
  assert.deepEqual(statusSnapshot(store), {
    state: 'stale', titles: 1, sources: 1, lastLoadedAt: 1_000,
    error: { stage: 'read', source: 1, line: null, message: 'Lecture d’une source Paste impossible.' },
  });
  const readsAfterFailure = f.reads.length;
  time = 330_999;
  assert.strictEqual(await store.snapshot(), first);
  assert.equal(f.reads.length, readsAfterFailure);
  assert.equal(warnings.length, 1);
  f.pastes.set('films01', content(film(43, 'Autre film', 'film_b')));
  time = 331_000;
  await store.refresh();
  assert.deepEqual(statusSnapshot(store), { state: 'ready', titles: 1, sources: 1, lastLoadedAt: 331_000, error: null });
});

test('one catalogue is defined per source and present media type, in source order, omitting empty pastes', async () => {
  const f = fixture({ indexPaste: 'index01', pastes: [] }, {
    index01: '# Films\nFilm 1 - films01\nFilm 2 - films02\nVide - empty01\n\n# Séries\nSérie - series01',
    films01: content(film(42, 'Premier film', 'shared_key'), film(43, 'Deuxième film', 'film_b')),
    films02: content(film(44, 'Autre sélection', 'film_c')),
    empty01: HEADER,
    series01: content(series()),
  });
  const store = createCatalog(f.config, f.clients);
  const definitions = await store.catalogs();
  assert.deepEqual(definitions.map(({ type, name }) => ({ type, name })), [
    { type: 'movie', name: 'Alkoscan — Film 1' },
    { type: 'movie', name: 'Alkoscan — Film 2' },
    { type: 'series', name: 'Alkoscan — Série' },
  ]);
  for (const definition of definitions) {
    assert.match(definition.id, /^paste-[a-f0-9]{64}$/);
    assert.deepEqual(Object.keys(definition).sort(), ['id', 'name', 'type']);
  }
  assert.deepEqual((await store.catalog('movie', { catalogId: definitions[0].id })).map(item => item.id), ['alkoscan:42', 'alkoscan:43']);
  assert.deepEqual((await store.catalog('movie', { catalogId: definitions[1].id })).map(item => item.id), ['alkoscan:44']);
  assert.deepEqual((await store.catalog('series', { catalogId: definitions[2].id })).map(item => item.id), ['alkoscan:42']);
  assert.deepEqual(await store.catalog('series', { catalogId: definitions[0].id }), []);
  assert.deepEqual(await store.catalog('movie', { catalogId: 'paste-' + '0'.repeat(64) }), []);
  assert.deepEqual((await store.catalog('movie')).map(item => item.id), ['alkoscan:42', 'alkoscan:43', 'alkoscan:44']);
  definitions[0].name = 'Externally changed';
  definitions.length = 0;
  assert.equal((await store.catalogs())[0].name, 'Alkoscan — Film 1');
});

test('source memberships survive shared-link deduplication and preserve each paste ordering before search and pagination', async () => {
  const f = fixture({ pageSize: 1, pastes: [{ id: 'films01', name: 'Sélection A' }, { id: 'films02', name: 'Sélection B' }] }, {
    films01: content(film(42, 'Film partagé', 'shared_key'), film(43, 'Film A', 'film_a')),
    films02: content(film(44, 'Film B', 'film_b'), film(42, 'Film partagé', 'shared_key')),
  });
  const store = createCatalog(f.config, f.clients);
  const [first, second] = await store.catalogs();
  const merged = await store.find('movie', '42');
  assert.equal(merged.links.length, 1);
  assert.equal(merged.links[0].sourceId, 'films01');
  assert.equal((await store.catalog('movie', { catalogId: first.id }))[0].id, 'alkoscan:42');
  assert.equal((await store.catalog('movie', { catalogId: second.id }))[0].id, 'alkoscan:44');
  assert.equal((await store.catalog('movie', { catalogId: second.id, skip: 1 }))[0].id, 'alkoscan:42');
  assert.equal((await store.catalog('movie', { catalogId: second.id, search: 'PARTAGE' }))[0].id, 'alkoscan:42');
  assert.deepEqual(await store.catalog('movie', { catalogId: second.id, search: 'Film A' }), []);
  assert.deepEqual(await store.catalog('movie', { catalogId: second.id, search: 'Film B', skip: 1 }), []);
});

test('same names across movies and series and mixed pastes have type-disambiguated labels', async () => {
  const f = fixture({ pastes: [
    { id: 'films01', name: 'QC' }, { id: 'series01', name: 'QC' }, { id: 'mixed01', name: 'Mixte' },
  ] }, {
    films01: content(film()),
    series01: content(series()),
    mixed01: content(series(), film(43, 'Film mixte', 'mixed_movie')),
  });
  const store = createCatalog(f.config, f.clients);
  const definitions = await store.catalogs();
  assert.deepEqual(definitions.map(({ type, name }) => ({ type, name })), [
    { type: 'movie', name: 'Alkoscan — Films · QC' },
    { type: 'series', name: 'Alkoscan — Séries · QC' },
    { type: 'movie', name: 'Alkoscan — Films · Mixte' },
    { type: 'series', name: 'Alkoscan — Séries · Mixte' },
  ]);
  assert.equal(new Set(definitions.map(item => item.id)).size, definitions.length);
  assert.deepEqual((await store.catalog('movie', { catalogId: definitions[2].id })).map(item => item.id), ['alkoscan:43']);
  assert.deepEqual((await store.catalog('series', { catalogId: definitions[3].id })).map(item => item.id), ['alkoscan:42']);
});

test('opaque catalogue IDs remain stable across renames and source reordering, with distinct source namespaces', async () => {
  const data = {
    'fixture-private-alpha': content(film(42, 'Film alpha', 'alpha_key')),
    'fixture-private-beta': content(film(43, 'Film bêta', 'beta_key')),
  };
  const first = fixture({ pastes: [
    { id: 'fixture-private-alpha', name: 'Alpha' }, { id: 'fixture-private-beta', name: 'Bêta' },
  ] }, data);
  const second = fixture({ pastes: [
    { id: 'fixture-private-beta', name: 'Bêta renommé' }, { id: 'fixture-private-alpha', name: 'Alpha renommé' },
  ] }, data);
  const initial = await createCatalog(first.config, first.clients).catalogs();
  const reordered = await createCatalog(second.config, second.clients).catalogs();
  assert.equal(initial[0].id, reordered[1].id);
  assert.equal(initial[1].id, reordered[0].id);
  const privatePath = '/synthetic/fixture-private-person/movie-paste.txt';
  const local = fixture({ pastes: [], files: [{ path: privatePath, name: 'Export local' }] });
  const localStore = createCatalog(local.config, local.clients, { readFileImpl: async () => content(film()) });
  const [localDefinition] = await localStore.catalogs();
  assert.equal(localDefinition.name, 'Alkoscan — Export local');
  assert.match(localDefinition.id, /^paste-[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(localDefinition).includes('fixture-private-person'), false);
  assert.equal(JSON.stringify(localDefinition).includes('movie-paste.txt'), false);
  for (const definition of initial) {
    assert.equal(definition.id.includes('fixture-private'), false);
    assert.notEqual(definition.id, localDefinition.id);
  }
  const repeatedLocal = await createCatalog({ ...local.config, files: [{ path: privatePath, name: 'Nouveau nom' }] }, local.clients,
    { readFileImpl: async () => content(film()) }).catalogs();
  assert.equal(repeatedLocal[0].id, localDefinition.id);
  let localReads = 0;
  const equivalentPaths = [{ path: privatePath }, { path: privatePath.replace('/movie-paste.txt', '/folder/../movie-paste.txt') }];
  const deduplicated = await createCatalog({ ...local.config, files: equivalentPaths }, local.clients, {
    readFileImpl: async () => { localReads++; return content(film()); },
  }).catalogs();
  assert.equal(deduplicated.length, 1);
  assert.equal(localReads, 1);
  assert.equal(deduplicated[0].id, localDefinition.id);
});

test('failed refresh retains old catalogue definitions and memberships until a complete replacement succeeds', async () => {
  const f = fixture({ indexPaste: 'index01', pastes: [] }, {
    index01: '# Films\nAlpha - films01\nBêta - films02',
    films01: content(film(42, 'Film initial A', 'initial_a')),
    films02: content(film(43, 'Film initial B', 'initial_b')),
  });
  let time = 0;
  const store = createCatalog(f.config, f.clients, { now: () => time });
  const initialItems = await store.snapshot();
  const initialDefinitions = await store.catalogs();
  f.pastes.set('index01', '# Films\nNouveauté - films03\n\n# Séries\nSérie - series01');
  f.pastes.set('films03', content(film(44, 'Nouveau film', 'new_movie')));
  f.pastes.set('series01', new Error('fixture-private-error'));
  time = 300_001;
  await store.refresh();
  assert.deepEqual(await store.catalogs(), initialDefinitions);
  assert.strictEqual(await store.snapshot(), initialItems);
  assert.deepEqual((await store.catalog('movie', { catalogId: initialDefinitions[1].id })).map(item => item.id), ['alkoscan:43']);
  assert.equal(store.status().state, 'stale');
  f.pastes.set('series01', content(series()));
  time += 30_000;
  await store.refresh();
  const replacementDefinitions = await store.catalogs();
  assert.deepEqual(replacementDefinitions.map(definition => definition.name), ['Alkoscan — Nouveauté', 'Alkoscan — Série']);
  assert.equal(replacementDefinitions.some(definition => initialDefinitions.some(previous => previous.id === definition.id)), false);
  assert.deepEqual(await store.catalog('movie', { catalogId: initialDefinitions[0].id }), []);
  assert.deepEqual((await store.catalog('movie', { catalogId: replacementDefinitions[0].id })).map(item => item.id), ['alkoscan:44']);
  assert.equal(await store.find('movie', '42'), null);
  assert.equal((await store.find('series', '42')).title, 'Une série');
  assert.equal(store.status().state, 'ready');
});

test('multiple indexes merge in order, keep the first source name and read shared indexes and pastes once', async () => {
  const f = fixture({ indexPastes: ['index-a', 'index-b', 'index-a'], pastes: [{ id: 'explicit01', name: 'Mes films' }] }, {
    'index-a': '# Films\nCommun - common01\nAlpha - films01\nNom ignoré - explicit01',
    'index-b': '# Films\nAutre nom commun - common01\nAutre nom alpha - films01\n\n# Séries\nSérie - series01',
    explicit01: content(film(41, 'Film explicite', 'explicit_key')),
    common01: content(film(42, 'Film commun', 'common_key')),
    films01: content(film(43, 'Film alpha', 'alpha_key')),
    series01: content(series()),
  });
  const store = createCatalog(f.config, f.clients);
  const definitions = await store.catalogs();
  assert.deepEqual(f.reads, ['index-a', 'index-b', 'explicit01', 'common01', 'films01', 'series01']);
  assert.deepEqual(definitions.map(item => item.name), [
    'Alkoscan — Mes films', 'Alkoscan — Commun', 'Alkoscan — Alpha', 'Alkoscan — Série',
  ]);
  assert.equal(new Set(definitions.map(item => item.id)).size, 4);
  assert.deepEqual((await store.catalog('movie')).map(item => item.id), ['alkoscan:41', 'alkoscan:42', 'alkoscan:43']);
  assert.equal((await store.catalog('series')).length, 1);
  const direct = fixture({ pastes: [{ id: 'common01', name: 'Renommé' }] }, { common01: f.pastes.get('common01') });
  const [directDefinition] = await createCatalog(direct.config, direct.clients).catalogs();
  assert.equal(definitions[1].id, directDefinition.id);
});

test('an explicit empty index list disables the legacy index while an undefined list still uses it', async () => {
  const f = fixture({ indexPastes: [], indexPaste: 'ignored-legacy' }, { films01: content(film()) });
  assert.equal((await createCatalog(f.config, f.clients).catalogs()).length, 1);
  assert.deepEqual(f.reads, ['films01']);
  const legacy = fixture({ indexPastes: undefined, indexPaste: 'legacy01', pastes: [] }, {
    legacy01: '# Films\nAlpha - films01', films01: content(film()),
  });
  assert.equal((await createCatalog(legacy.config, legacy.clients).catalogs())[0].name, 'Alkoscan — Alpha');
  assert.deepEqual(legacy.reads, ['legacy01', 'films01']);
});

test('unvalidated index settings reject malformed lists and more than 32 unique codes before any read', async () => {
  for (const indexPastes of [null, 'index01', [null], ['https://private.invalid/index01'], ['bad'], Array.from({ length: 33 }, (_, n) => `index-${n}`)]) {
    const f = fixture({ indexPastes, indexPaste: 'ignored-legacy' }, { films01: content(film()) });
    const store = createCatalog(f.config, f.clients);
    await assert.rejects(store.snapshot(), /Chargement/);
    assert.equal(store.status().error.stage, 'configuration');
    assert.deepEqual(f.reads, []);
    assert.equal(JSON.stringify(store.status()).includes('private.invalid'), false);
  }
  const ids = Array.from({ length: 32 }, (_, n) => `index-${n}`);
  const f = fixture({ indexPastes: [...ids, ids[0]] }, {
    ...Object.fromEntries(ids.map(id => [id, '# Films'])), films01: content(film()),
  });
  assert.equal((await createCatalog(f.config, f.clients).catalogs()).length, 1);
  assert.deepEqual(f.reads, [...ids, 'films01']);
});

test('the 128-source limit applies to the deduplicated union of all indexes', async () => {
  const ids = Array.from({ length: 129 }, (_, n) => `source-${n}`);
  const makeIndex = entries => '# Films\n' + entries.map((id, n) => `Film ${n + 1} - ${id}`).join('\n');
  const data = Object.fromEntries(ids.slice(0, 128).map((id, n) => [id, content(film(n + 1, `Film ${n + 1}`, `key_${n}`))]));
  const f = fixture({ indexPastes: ['index-a', 'index-b'], pastes: [] }, {
    ...data, 'index-a': makeIndex(ids.slice(0, 64)), 'index-b': makeIndex(ids.slice(32, 128)),
  });
  const store = createCatalog(f.config, f.clients);
  assert.equal((await store.catalogs()).length, 128);
  assert.equal(store.status().sources, 128);
  assert.equal(f.reads.length, 130);
  assert.equal(new Set(f.reads).size, f.reads.length);
  f.pastes.set('index-b', makeIndex(ids.slice(32, 129)));
  f.reads.length = 0;
  const excessive = createCatalog(f.config, f.clients);
  await assert.rejects(excessive.snapshot(), /128/);
  assert.deepEqual(f.reads, ['index-a', 'index-b']);
  assert.equal(excessive.status().error.stage, 'configuration');
});

test('a later index read or parse failure retains old lists atomically and reports only its ordinal', async () => {
  const privateIndex = 'fixture-private-second-index';
  const f = fixture({ indexPastes: ['index-a', privateIndex], pastes: [] }, {
    'index-a': '# Films\nAlpha - films01',
    [privateIndex]: '# Films\nBêta - films02',
    films01: content(film(42, 'Film initial A', 'initial_a')),
    films02: content(film(43, 'Film initial B', 'initial_b')),
    films03: content(film(44, 'Nouveau film', 'new_movie')),
  });
  let time = 0;
  const store = createCatalog(f.config, f.clients, { now: () => time });
  const initialItems = await store.snapshot();
  const initialDefinitions = await store.catalogs();
  f.pastes.set('index-a', '# Films\nNouveauté - films03');
  f.pastes.set(privateIndex, new Error('https://private.invalid?api_key=fixture-secret'));
  time = 300_001;
  await store.refresh();
  assert.deepEqual(await store.catalogs(), initialDefinitions);
  assert.strictEqual(await store.snapshot(), initialItems);
  assert.equal(f.reads.includes('films03'), false);
  assert.deepEqual(store.status().error, {
    stage: 'index', source: 2, line: null, message: 'Lecture de l’index Paste impossible.',
  });
  f.pastes.set(privateIndex, '# Films\nfixture invalid index entry');
  time += 30_000;
  await store.refresh();
  assert.deepEqual(await store.catalogs(), initialDefinitions);
  assert.deepEqual(store.status().error, {
    stage: 'index', source: 2, line: 2, message: 'Le format de l’index Paste est invalide.',
  });
  const diagnostic = JSON.stringify(store.status());
  for (const secret of [privateIndex, 'private.invalid', 'fixture-secret', 'fixture invalid']) assert.equal(diagnostic.includes(secret), false);
  assert.deepEqual((await store.catalog('movie', { catalogId: initialDefinitions[0].id })).map(item => item.id), ['alkoscan:42']);
  f.pastes.set(privateIndex, '# Films\nBêta - films02');
  time += 30_000;
  await store.refresh();
  const replacement = await store.catalogs();
  assert.deepEqual(replacement.map(item => item.name), ['Alkoscan — Nouveauté', 'Alkoscan — Bêta']);
  assert.equal(replacement[1].id, initialDefinitions[1].id);
  assert.deepEqual(await store.catalog('movie', { catalogId: initialDefinitions[0].id }), []);
  assert.deepEqual((await store.catalog('movie')).map(item => item.id), ['alkoscan:44', 'alkoscan:43']);
});

test('an index referenced as a paste is not recursively expanded', async () => {
  const f = fixture({ indexPastes: ['index-a'], pastes: [] }, {
    'index-a': '# Films\nSous-index - index-b',
    'index-b': '# Films\nAlpha - films01', films01: content(film()),
  });
  const store = createCatalog(f.config, f.clients);
  await assert.rejects(store.catalogs(), /Chargement/);
  assert.deepEqual(f.reads, ['index-a', 'index-b']);
  assert.equal(store.status().error.stage, 'parse');
});

test('atomic cumulative budget, indexed pages and poster-only lookup survive a failed reload', async () => {
  const f = fixture({ pageSize: 1, pastes: ['films01', 'mixed01'] }, {
    films01: content(film(), film(43, 'Été 2', 'film_b')),
    mixed01: content(series(), film(43, 'Été 2', 'film_b'), film()),
  });
  let clock = 0, calls = 0;
  f.clients.details = async () => { calls++; return { poster_path: '/demo.jpg', genres: [{ name: 'Série' }] }; };
  const maxCatalogBytes = [...f.pastes.values()].reduce((sum, text) => sum + Buffer.byteLength(text), 0);
  const store = createCatalog(f.config, f.clients, { now: () => clock, maxCatalogBytes });
  const [, source] = await store.catalogs();
  assert.equal((await store.catalog('movie', { catalogId: source.id, search: 'ÉTÉ', skip: 1 }))[0].id, 'alkoscan:42');
  assert.equal((await store.catalog('series', { search: 'serie' }))[0].id, 'alkoscan:42');
  const item = await store.find('series', 42);
  const links = item.links;
  Object.defineProperty(item, 'links', { configurable: true, get: () => assert.fail('poster scanned episodes') });
  assert.equal(await store.poster('series', 42), 'https://image.tmdb.org/t/p/w500/demo.jpg');
  Object.defineProperty(item, 'links', { value: links });
  const meta = await store.meta('series', 42);
  meta.genres.pop();
  assert.deepEqual((await store.meta('series', 42)).genres, ['Série']);
  assert.equal(calls, 1);
  f.pastes.set('mixed01', f.pastes.get('mixed01') + '\n');
  clock += 301_000;
  await store.refresh();
  assert.equal((await store.catalog('movie', { search: 'ete', skip: 1 }))[0].id, 'alkoscan:43');
  assert.equal(store.status().state, 'stale');
  assert.match(store.status().error.message, /budget/);
});

test('unchanged refresh rechecks every source and reuses only the same ordered snapshot', async () => {
  let now = 0;
  const f = fixture({ pastes: ['films01', 'films02'], refreshSeconds: 1 }, {
    films01: { title: 'Un', content: content(film(1, 'Étoile', 'a')) },
    films02: { title: 'Deux', content: content(film(2, 'Deux', 'b')) },
  });
  const store = createCatalog(f.config, f.clients, { now: () => now });
  const initial = await store.snapshot();
  now += 1001;
  assert.strictEqual(await store.refresh(), initial);
  assert.deepEqual(f.reads, ['films01', 'films02', 'films01', 'films02']);
  f.pastes.get('films01').title = 'Renommé';
  now += 1001;
  assert.notStrictEqual(await store.refresh(), initial);
  assert.match((await store.catalogs())[0].name, /Renommé/);
  f.config.pastes.reverse();
  now += 1001;
  assert.deepEqual((await store.refresh()).map(item => item.tmdbId), ['2', '1']);
  f.pastes.get('films01').content = content(film(1, 'Étoilé', 'c'));
  now += 1001;
  await store.refresh();
  assert.equal((await store.find('movie', '1')).title, 'Étoilé');
  assert.equal((await store.catalog('movie', { search: 'ETOILE' })).length, 1);
  const updated = await store.snapshot();
  f.pastes.set('films02', new Error('test'));
  now += 1001;
  assert.strictEqual(await store.refresh(), updated);
  assert.notEqual(store.status().state, 'ready');
  f.pastes.set('films02', { title: 'Deux', content: content(film(2, 'Deux', 'b')) });
  now += 30001;
  assert.strictEqual(await store.refresh(), updated);
  assert.equal(store.status().state, 'ready');
});

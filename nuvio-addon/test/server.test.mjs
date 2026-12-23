import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createAddonServer } from '../server.mjs';
import { validateConfig, pasteId } from '../lib/config.mjs';
import { createClients } from '../lib/clients.mjs';

const config = validateConfig({
  accessToken: 'test-only-private-token-1234567890', allDebridApiKey: 'fixture-ad-key',
  files: ['unused-fixture.txt'], maxStreams: 50,
});

async function fixture(t, options = {}) {
  const calls = [];
  const events = [];
  const records = {
    movie: { title: 'Film test', links: [{ key: 'filmKey', quality: 'VFF 1080p', sizeGiB: 2.5, season: null, episode: null, sourceName: 'Films' }] },
    series: { title: 'Série test', links: [
      { key: 'specialKey', quality: 'VOSTFR', sizeGiB: null, season: 0, episode: 1 },
      { key: 'ep1Key', quality: '720p', sizeGiB: 1, season: 1, episode: 1 },
      { key: 'ep2Key', quality: '1080p', sizeGiB: 2, season: 1, episode: 2 },
    ] },
  };
  const clients = {
    resolveId: async (type, id) => /^(?:alkoscan|tmdb):42$/.test(id) ? '42' : null,
    unlock: async key => { calls.push(['unlock', key]); return { url: 'https://media.example.invalid/video.mkv' }; },
    ...options.clients,
  };
  const catalog = {
    snapshot: async () => Object.values(records),
    find: async (type, id) => id === '42' ? records[type] : null,
    meta: async (type, id) => id === '42' ? { id: 'alkoscan:42', type, name: 'Test' } : null,
    catalog: async (type, extras) => { calls.push(['catalog', type, extras]); return [{ id: 'alkoscan:42', name: 'Test', type }]; },
    ...options.catalog,
  };
  const server = createAddonServer({ ...config, ...options.config }, { clients, catalog, onEvent: event => events.push(event), ...options.runtime });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const base = `${origin}/${config.accessToken}`;
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return { base, origin, calls, records, events };
}

test('manifest HTTP privé compatible Nuvio, CORS et méthodes', async t => {
  const { base, origin } = await fixture(t);
  assert.equal((await fetch(`${origin}/manifest.json`)).status, 404);
  assert.equal((await fetch(`${origin}/wrong-token/manifest.json`)).status, 404);
  const response = await fetch(`${base}/manifest.json`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  const manifest = await response.json();
  assert.equal(manifest.id, 'fr.alkoscan.pastes');
  assert.equal(manifest.catalogs.length, 2);
  assert.deepEqual(manifest.resources[2].idPrefixes, ['alkoscan:', 'tmdb:', 'tt']);
  assert.equal(JSON.stringify(manifest).includes(config.allDebridApiKey), false);
  assert.equal((await fetch(`${base}/manifest.json`, { method: 'OPTIONS' })).status, 204);
  assert.equal((await fetch(`${base}/manifest.json`, { method: 'POST' })).status, 405);
  const head = await fetch(`${base}/manifest.json`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('affiches IMDb Nuvio : versions trouvées sans clé TMDb, pour films et épisodes', async t => {
  const requests = [];
  const resolver = createClients({ ...config, tmdbApiKey: '' }, { fetchImpl: async (target, options) => {
    const url = new URL(target);
    requests.push(url.pathname);
    assert.equal(url.origin, 'https://v3-cinemeta.strem.io');
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.headers['X-API-Key'], undefined);
    const type = url.pathname.includes('/series/') ? 'series' : 'movie';
    const id = url.pathname.split('/').at(-1).slice(0, -5);
    return Response.json({ meta: { id, type, moviedb_id: 42 } });
  } });
  const { base, calls, events } = await fixture(t, { clients: { resolveId: resolver.resolveId } });
  const film = await (await fetch(`${base}/stream/movie/tt0000042.json`)).json();
  assert.equal(film.streams.length, 1);
  const series = await (await fetch(`${base}/stream/series/tt0000084:0:1.json`)).json();
  assert.equal(series.streams.length, 1);
  assert.deepEqual(requests, ['/meta/movie/tt0000042.json', '/meta/series/tt0000084.json']);
  assert.deepEqual(calls, []);
  assert.deepEqual(events, [
    { event: 'stream.request', type: 'movie', idType: 'IMDb' },
    { event: 'stream.result', type: 'movie', count: 1, reason: 'found' },
    { event: 'stream.request', type: 'series', idType: 'IMDb' },
    { event: 'stream.result', type: 'series', count: 1, reason: 'found' },
  ]);
  assert.equal(JSON.stringify(events).includes(config.accessToken), false);
  assert.equal(JSON.stringify(events).includes(config.allDebridApiKey), false);
  assert.equal(JSON.stringify(events).includes('ep1Key'), false);
});

test('diagnostic distingue fiche non résolue, titre absent et épisode absent', async t => {
  const { base, events } = await fixture(t, { clients: { resolveId: async (type, id) => id === 'tmdb:99' ? '99' : id === 'tmdb:42' ? '42' : null } });
  for (const [type, id] of [['movie', 'tt0000099'], ['movie', 'tmdb:99'], ['series', 'tmdb:42:1:99']]) {
    assert.deepEqual(await (await fetch(`${base}/stream/${type}/${id}.json`)).json(), { streams: [] });
  }
  assert.deepEqual(events.filter(event => event.event === 'stream.result').map(event => event.reason), ['unresolved-id', 'not-in-pastes', 'episode-not-in-pastes']);
});

test('recherche encode une fois accents, &, + et % ; pagination validée', async t => {
  const { base, calls } = await fixture(t);
  const search = 'Été & 100% +';
  assert.equal((await fetch(`${base}/catalog/movie/alkoscan/search=${encodeURIComponent(search)}&skip=100.json`)).status, 200);
  assert.deepEqual(calls[0], ['catalog', 'movie', { search, skip: 100 }]);
  assert.equal((await fetch(`${base}/catalog/movie/alkoscan/skip=-1.json`)).status, 400);
  assert.equal((await fetch(`${base}/catalog/movie/inconnu.json`)).status, 404);
});

test('film : sélection de version sans déblocage puis redirection au clic', async t => {
  const { base, calls } = await fixture(t);
  const { streams } = await (await fetch(`${base}/stream/movie/alkoscan:42.json`)).json();
  assert.equal(streams.length, 1);
  assert.match(streams[0].title, /2\.50 Go/);
  assert.deepEqual(calls, []);
  assert.ok(streams[0].url.startsWith(`${base}/play/`));
  assert.equal(streams[0].url.includes(config.allDebridApiKey), false);
  const response = await fetch(streams[0].url, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), 'https://media.example.invalid/video.mkv');
  assert.deepEqual(calls, [['unlock', 'filmKey']]);
});

test('séries : épisode exact, saison spéciale et absence de résultat sans épisode', async t => {
  const { base, calls } = await fixture(t);
  for (const [id, expected] of [['alkoscan:42:1:2', 1], ['tmdb:42:0:1', 1], ['alkoscan:42', 0], ['alkoscan:42:1:3', 0]]) {
    const body = await (await fetch(`${base}/stream/series/${id}.json`)).json();
    assert.equal(body.streams.length, expected, id);
  }
  assert.deepEqual(calls, []);
});

test('jeton lecture modifié et version retirée ne déclenchent aucun déblocage', async t => {
  const { base, calls, records } = await fixture(t);
  const { streams } = await (await fetch(`${base}/stream/movie/alkoscan:42.json`)).json();
  const url = streams[0].url;
  assert.equal((await fetch(url.slice(0, -1) + (url.endsWith('A') ? 'B' : 'A'))).status, 404);
  records.movie.links = [];
  assert.equal((await fetch(url)).status, 404);
  assert.deepEqual(calls, []);
});

test('sonde HEAD puis GET réutilise le déblocage et les requêtes simultanées sont regroupées', async t => {
  const { base, calls } = await fixture(t);
  const { streams } = await (await fetch(`${base}/stream/movie/alkoscan:42.json`)).json();
  const url = streams[0].url;
  assert.equal((await fetch(url, { method: 'HEAD', redirect: 'manual' })).status, 302);
  for (const response of await Promise.all([fetch(url, { redirect: 'manual' }), fetch(url, { redirect: 'manual' })])) assert.equal(response.status, 302);
  assert.deepEqual(calls, [['unlock', 'filmKey']]);
});

test('réglages appliqués aux sources : résolution, taille et exclusion de codec', async t => {
  const links = [
    { key: 'first', quality: 'VFF 2160p BluRay REMUX HEVC HDR10', sizeGiB: 54.2, season: null, episode: null },
    { key: 'second', quality: 'VFF 1080p WEB-DL AVC', sizeGiB: 8.1, season: null, episode: null },
    { key: 'third', quality: 'VFF 720p WEBRip', sizeGiB: 2, season: null, episode: null },
  ];
  const { base } = await fixture(t, {
    config: { preferences: { excludedVideoCodecs: ['hevc'], resolutions: ['1080', '2160'], maxSizeGiB: 10 } },
    catalog: { find: async () => ({ title: 'Test filtres', links }) },
  });
  const { streams } = await (await fetch(`${base}/stream/movie/alkoscan:42.json`)).json();
  assert.equal(streams.length, 1);
  assert.match(streams[0].title, /1080p/);
  assert.match(streams[0].title, /8\.10 Go/);
});

test('mode par résolution : une source par résolution et repli au déblocage suivant', async t => {
  const links = [
    { key: 'broken', quality: 'VFF 2160p REMUX', sizeGiB: 54, season: null, episode: null },
    { key: 'working', quality: 'VFF 2160p BluRay', sizeGiB: 22, season: null, episode: null },
    { key: 'hd', quality: 'VFF 1080p WEB-DL', sizeGiB: 8, season: null, episode: null },
  ];
  const attempts = [];
  const { base } = await fixture(t, {
    config: { preferences: { displayMode: 'resolution' } },
    catalog: { find: async () => ({ title: 'Test résolution', links }) },
    clients: { unlock: async key => {
      attempts.push(key);
      if (key === 'broken') throw new Error('fixture-private-upstream');
      return { url: 'https://media.example.invalid/working.mkv' };
    } },
  });
  const { streams } = await (await fetch(`${base}/stream/movie/alkoscan:42.json`)).json();
  assert.equal(streams.length, 2);
  assert.match(streams[0].name, /4K/);
  assert.deepEqual(attempts, []);
  const response = await fetch(streams[0].url, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.deepEqual(attempts, ['broken', 'working']);
});

test('mode direct : un seul choix ; modes compact et détaillé : toutes les versions', async t => {
  const links = [
    { key: 'first', quality: 'MULTI 2160p REMUX HDR10 Atmos', sizeGiB: 54.2, season: null, episode: null, sourceName: 'Films' },
    { key: 'second', quality: 'VFF 1080p WEB-DL', sizeGiB: 8, season: null, episode: null, sourceName: 'Films' },
  ];
  for (const displayMode of ['direct', 'compact', 'detailed']) {
    const { base } = await fixture(t, {
      config: { preferences: { displayMode } },
      catalog: { find: async () => ({ title: 'Test affichage', links }) },
    });
    const { streams } = await (await fetch(`${base}/stream/movie/alkoscan:42.json`)).json();
    assert.equal(streams.length, displayMode === 'direct' ? 1 : 2);
    if (displayMode === 'detailed') assert.match(streams[0].title, /Films/);
  }
});

test('mode par résolution conserve les résolutions inférieures malgré beaucoup de versions 4K', async t => {
  const links = [
    ...Array.from({ length: 10 }, (_, index) => ({ key: `uhd-${index}`, quality: 'VFF 2160p BluRay', sizeGiB: 20, season: null, episode: null })),
    { key: 'hd', quality: 'VFF 1080p WEB-DL', sizeGiB: 8, season: null, episode: null },
  ];
  const { base } = await fixture(t, {
    config: { maxStreams: 3, preferences: { displayMode: 'resolution' } },
    catalog: { find: async () => ({ title: 'Test groupes', links }) },
  });
  const { streams } = await (await fetch(`${base}/stream/movie/alkoscan:42.json`)).json();
  assert.equal(streams.length, 2);
  assert.match(streams[0].name, /4K/);
  assert.match(streams[1].name, /1080p/);
});

test('mode direct lance exactement le premier lien trié sans passer à une autre version', async t => {
  const attempts = [];
  const links = [
    { key: 'first', quality: 'VFF 2160p BluRay', sizeGiB: 20, season: null, episode: null },
    { key: 'second', quality: 'VFF 1080p WEB-DL', sizeGiB: 8, season: null, episode: null },
  ];
  const { base } = await fixture(t, {
    config: { preferences: { displayMode: 'direct' } },
    catalog: { find: async () => ({ title: 'Test premier lien', links }) },
    clients: { unlock: async key => { attempts.push(key); throw new Error('fixture-unavailable'); } },
  });
  const { streams } = await (await fetch(`${base}/stream/movie/alkoscan:42.json`)).json();
  assert.equal(streams.length, 1);
  assert.equal((await fetch(streams[0].url, { redirect: 'manual' })).status, 502);
  assert.deepEqual(attempts, ['first']);
});

test('repères colorés par résolution dans tous les modes ; option désactivée sans effet sur tri, groupes ou lecture', async t => {
  const links = [
    { key: 'uhd', quality: 'VFF 2160p WEB-DL', sizeGiB: 20, season: null, episode: null },
    { key: 'qhd', quality: 'VFF 1440p WEB-DL', sizeGiB: 12, season: null, episode: null },
    { key: 'fullhd', quality: 'VFF 1080p WEB-DL', sizeGiB: 8, season: null, episode: null },
    { key: 'hd', quality: 'VFF 720p WEB-DL', sizeGiB: 4, season: null, episode: null },
    { key: 'sd', quality: 'VFF 480p WEB-DL', sizeGiB: 2, season: null, episode: null },
    { key: 'unknown', quality: 'VFF WEB-DL', sizeGiB: null, season: null, episode: null },
  ];
  const expectedPrefixes = ['🟣 4K · ', '🟠 1440p · ', '🔵 1080p · ', '🟢 720p · ', '🟡 480p · ', '⚪ Résolution inconnue · '];
  for (const displayMode of ['direct', 'resolution', 'compact', 'detailed']) {
    const make = colorResolutions => fixture(t, {
      config: { preferences: { displayMode, colorResolutions } },
      catalog: { find: async () => ({ title: 'Test couleurs', links }) },
    });
    const colored = await make(true), plain = await make(false);
    const read = async f => (await (await fetch(`${f.base}/stream/movie/alkoscan:42.json`)).json()).streams;
    const coloredStreams = await read(colored), plainStreams = await read(plain);
    assert.equal(coloredStreams.length, displayMode === 'direct' ? 1 : links.length);
    assert.equal(plainStreams.length, coloredStreams.length);
    for (const [index, stream] of coloredStreams.entries()) {
      assert.equal(stream.name.startsWith(expectedPrefixes[index]), true, `${displayMode}: ${stream.name}`);
      assert.doesNotMatch(plainStreams[index].name, /[🟣🟠🔵🟢🟡⚪]/u);
      const withoutNameAndOrigin = value => ({ ...value, name: undefined, url: new URL(value.url).pathname });
      assert.deepEqual(withoutNameAndOrigin(stream), withoutNameAndOrigin(plainStreams[index]));
    }
    assert.equal(plainStreams[0].name, {
      direct: 'Alkoscan · Lecture directe', resolution: 'Alkoscan · 4K',
      compact: 'Alkoscan · VFF 2160p WEB-DL', detailed: '[AD] Alkoscan',
    }[displayMode]);
    assert.deepEqual(colored.calls, []);
    assert.deepEqual(plain.calls, []);
    assert.equal((await fetch(coloredStreams[0].url, { redirect: 'manual' })).status, 302);
    assert.equal((await fetch(plainStreams[0].url, { redirect: 'manual' })).status, 302);
    assert.deepEqual(colored.calls, [['unlock', 'uhd']]);
    assert.deepEqual(plain.calls, [['unlock', 'uhd']]);
  }
});

test('mode direct : couleur du premier lien effectivement choisi, sans déduire celle de la plus haute résolution disponible', async t => {
  const links = [
    { key: 'sub4k', quality: 'VOSTFR 2160p REMUX', sizeGiB: 20, season: null, episode: null },
    { key: 'french1080', quality: 'VFF 1080p WEB-DL', sizeGiB: 8, season: null, episode: null },
  ];
  const { base, calls } = await fixture(t, {
    config: { preferences: { displayMode: 'direct' } },
    catalog: { find: async () => ({ title: 'Test priorité langue', links }) },
  });
  const { streams } = await (await fetch(`${base}/stream/movie/alkoscan:42.json`)).json();
  assert.equal(streams.length, 1);
  assert.equal(streams[0].name, '🔵 1080p · Alkoscan · Lecture directe');
  assert.deepEqual(calls, []);
  assert.equal((await fetch(streams[0].url, { redirect: 'manual' })).status, 302);
  assert.deepEqual(calls, [['unlock', 'french1080']]);
});

for (const publicMode of [false, true]) test(`parcours complet ${publicMode ? 'sans clé AlkoPaste (public)' : 'avec clé AlkoPaste'} : index → catalogue → épisodes → AllDebrid simulé`, async t => {
  const header = 'CAT;TMDB;TITLE;SAISON;GROUPES;CAST;DIRECTOR;NETWORK;YEAR;GENRES;RES;SIZE;URLS=https://alldebrid.com/f/';
  const rows = {
    index001: '# Films\nFilm - films001\n\n# Séries\nSérie - series01',
    films001: `${header}\nfilm;42;Film de test;;["Sélection"];[];[];[];2026;[28];['VFF 1080p', 'VOSTFR 2160p'];['2.50','4.00'];['film1080','film2160']`,
    series01: `${header}\nserie;42;Série de test;0;[];[];[];[];2026;[18];VFF 1080p;['0.50','0.75'];{1:'episode1',2:'episode2'}`,
  };
  const apiCalls = [];
  const settings = { ...config, files: [], indexPaste: 'index001', indexPastes: ['index001'], pasteApiKey: publicMode ? '' : 'fixture-paste-key' };
  const clients = createClients(settings, { fetchImpl: async (input, options) => {
    const url = new URL(input);
    apiCalls.push([url.hostname, options]);
    if (url.hostname === 'paste.lesalkodiques.com') {
      if (publicMode) {
        assert.ok(url.pathname.startsWith('/raw/'));
        assert.equal(options.headers['X-API-Key'], undefined);
        const id = url.pathname.slice('/raw/'.length);
        return new Response(rows[id], { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
      const id = url.searchParams.get('id');
      return Response.json({ success: true, paste: { slug: id, title: 'Source test', content: rows[id] } });
    }
    assert.equal(url.hostname, 'api.alldebrid.com');
    assert.equal(options.body.get('link'), 'https://alldebrid.com/f/episode2');
    return Response.json({ status: 'success', data: { link: 'https://media.example.invalid/episode2.mkv', filename: 'episode2.mkv' } });
  } });
  const server = createAddonServer(settings, { clients });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}/${config.accessToken}`;
  const { metas } = await (await fetch(`${base}/catalog/movie/alkoscan.json`)).json();
  assert.equal(metas[0].name, 'Film de test');
  const { meta } = await (await fetch(`${base}/meta/series/alkoscan:42.json`)).json();
  assert.deepEqual(meta.videos.map(video => video.id), ['alkoscan:42:0:1', 'alkoscan:42:0:2']);
  const movies = await (await fetch(`${base}/stream/movie/tmdb:42.json`)).json();
  assert.equal(movies.streams.length, 2);
  const { streams } = await (await fetch(`${base}/stream/series/alkoscan:42:0:2.json`)).json();
  assert.equal(streams.length, 1);
  assert.equal(apiCalls.filter(([host]) => host === 'paste.lesalkodiques.com').length, 3);
  assert.equal(apiCalls.filter(([host]) => host === 'api.alldebrid.com').length, 0);
  const playback = await fetch(streams[0].url, { redirect: 'manual' });
  assert.equal(playback.status, 302);
  assert.equal(playback.headers.get('location'), 'https://media.example.invalid/episode2.mkv');
  assert.equal(apiCalls.filter(([host]) => host === 'api.alldebrid.com').length, 1);
});

test('erreurs réseau et secrets restent absents de la réponse', async t => {
  const { base } = await fixture(t, { catalog: { catalog: async () => { throw new Error('https://secret.invalid?api_key=fixture-secret'); } } });
  const response = await fetch(`${base}/catalog/movie/alkoscan.json`);
  assert.equal(response.status, 502);
  const body = await response.text();
  assert.equal(body.includes('fixture-secret'), false);
  assert.equal(body.includes('secret.invalid'), false);
});

test('config : URLs Pastes officielles et chemins locaux, refus des clés/valeurs invalides', () => {
  assert.equal(pasteId('https://paste.lesalkodiques.com/abcd-1234'), 'abcd-1234');
  for (const value of ['https://evil.invalid/abcd', 'http://paste.lesalkodiques.com/abcd', '../abcd', 'abcd?secret=x']) assert.throws(() => pasteId(value));
  for (const raw of [
    { ...config, accessToken: 'short' }, { ...config, port: -1 },
    { ...config, publicUrl: 'https://test.invalid/path' }, { ...config, allDebridApiKey: 'key\r\nheader' },
  ]) assert.throws(() => validateConfig(raw));
  assert.equal(validateConfig({ ...config, files: [], indexPastes: ['abcd'], pasteApiKey: '' }).pasteApiKey, '');
});

test('playback limits distinct pending keys and aborts work when the shared deadline expires', async t => {
  const started = Promise.withResolvers();
  let calls = 0, aborted = false;
  const { base } = await fixture(t, {
    runtime: { playbackTimeoutMs: 350, queueLimit: 1 },
    catalog: { find: async () => ({ links: ['one', 'two'].map(key => ({ key, quality: 'VFF 1080p' })) }) },
    clients: { unlock: async (_, { signal }) => {
      calls++;
      started.resolve();
      await new Promise((_, reject) => signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); }));
    } },
  });
  const { streams } = await (await fetch(base + '/stream/movie/alkoscan:42.json')).json();
  const first = fetch(streams[0].url);
  await started.promise;
  assert.equal((await fetch(streams[1].url)).status, 502);
  assert.equal((await first).status, 502);
  assert.equal(calls, 1);
  assert.equal(aborted, true);
});

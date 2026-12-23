import test from 'node:test';
import assert from 'node:assert/strict';
import { createClients, RemoteError } from '../lib/clients.mjs';

const fixtureConfig = {
  pasteApiKey: 'fixture-paste-secret',
  allDebridApiKey: 'fixture-debrid-secret',
  requestTimeoutMs: 1000,
};
const json = (body, options = {}) => new Response(JSON.stringify(body), { status: 200, ...options });
const paste = (content = 'CAT;TMDB;TITLE\nFilm;42;Été français', slug = 'abcd-123_') => ({
  success: true, paste: { slug, title: 'Source française', content },
});

test('AlkoPaste uses the fixed read-only API contract with the key only in its header', async () => {
  let seen = 0;
  const clients = createClients(fixtureConfig, { fetchImpl: async (target, options) => {
    seen += 1;
    const url = new URL(target);
    assert.equal(url.origin + url.pathname, 'https://paste.lesalkodiques.com/api.php');
    assert.equal(url.search, '?action=get&id=abcd-123_');
    assert.equal(options.headers['X-API-Key'], fixtureConfig.pasteApiKey);
    assert.equal(options.headers.Accept, 'application/json');
    assert.equal(options.redirect, 'error');
    assert.equal(url.href.includes(fixtureConfig.pasteApiKey), false);
    return json(paste());
  } });
  assert.deepEqual(await clients.readPaste('abcd-123_'), {
    content: 'CAT;TMDB;TITLE\nFilm;42;Été français', title: 'Source française',
  });
  assert.equal(seen, 1);
});

test('AlkoPaste accepts empty content but rejects missing, mismatched and binary content', async () => {
  for (const body of [null, {}, { success: false }, { success: 'true', paste: paste().paste }, paste('valid', 'other-id'), paste(12), paste('text\0binary')]) {
    const clients = createClients(fixtureConfig, { fetchImpl: async () => json(body) });
    await assert.rejects(clients.readPaste('abcd-123_'), RemoteError);
  }
  const clients = createClients(fixtureConfig, { fetchImpl: async () => json(paste('')) });
  assert.equal((await clients.readPaste('abcd-123_')).content, '');
});

test('AlkoPaste limits decoded UTF-8 bytes and announced response size', async () => {
  let clients = createClients(fixtureConfig, { fetchImpl: async () => json(paste('é'.repeat(5_000_001))) });
  await assert.rejects(clients.readPaste('abcd-123_'), /10 Mo/);
  clients = createClients(fixtureConfig, { fetchImpl: async () => json(paste(), { headers: { 'Content-Length': '60065537' } }) });
  await assert.rejects(clients.readPaste('abcd-123_'), /taille autorisée/);
});

test('Invalid slugs and credentials are rejected before making a network request', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return json(paste()); };
  const clients = createClients(fixtureConfig, { fetchImpl });
  for (const id of ['', 'abc', 'a'.repeat(101), '../abcd', 'abcd/path', 'https://example.invalid/abcd', 'abcd?token=x', 'abcd\r\n', 'éééé']) {
    await assert.rejects(clients.readPaste(id), RemoteError);
  }
  for (const key of [' ', 'x\r\nsecret', 'a'.repeat(16_385)]) {
    await assert.rejects(createClients({ ...fixtureConfig, pasteApiKey: key }, { fetchImpl }).readPaste('abcd-123_'), RemoteError);
  }
  for (const key of ['../key', 'key/path', 'https://example.invalid/', 'KEY?apikey=secret']) {
    await assert.rejects(clients.unlock(key), RemoteError);
  }
  assert.equal(calls, 0);
});

test('sans clé AlkoPaste, lecture du contenu brut public sans authentification', async () => {
  for (const pasteApiKey of ['', undefined]) {
    const clients = createClients({ ...fixtureConfig, pasteApiKey }, { fetchImpl: async (target, options) => {
      const url = new URL(target);
      assert.equal(url.href, 'https://paste.lesalkodiques.com/raw/abcd-123_');
      assert.equal(options.headers.Accept, 'text/plain');
      assert.equal(options.headers['X-API-Key'], undefined);
      assert.equal(options.headers.Authorization, undefined);
      assert.equal(options.redirect, 'error');
      return new Response('CAT;TMDB;TITLE\nfilm;42;Été français', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    } });
    assert.deepEqual(await clients.readPaste('abcd-123_'), { content: 'CAT;TMDB;TITLE\nfilm;42;Été français', title: 'abcd-123_' });
  }
});

test('lecture publique refuse connexion HTML, redirection et accès non autorisé sans rechercher de clé', async () => {
  for (const response of [
    new Response('<html>Connexion</html>', { headers: { 'Content-Type': 'text/html' } }),
    new Response('<!DOCTYPE html><html>Connexion</html>'),
    new Response('redirection', { status: 302, headers: { Location: 'https://private.invalid/login' } }),
    new Response('fixture-sensitive-private-content', { status: 403 }),
    new Response('text\0binary', { headers: { 'Content-Type': 'text/plain' } }),
  ]) {
    let calls = 0;
    const clients = createClients({ ...fixtureConfig, pasteApiKey: '' }, { fetchImpl: async () => { calls++; return response; } });
    await assert.rejects(clients.readPaste('abcd-123_'), error => {
      assert.ok(error instanceof RemoteError);
      assert.equal(error.message.includes('fixture-sensitive-private-content'), false);
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('lecture publique : limite de taille conservée avec la clé facultative vide', async () => {
  const clients = createClients({ ...fixtureConfig, pasteApiKey: '' }, { fetchImpl: async () => new Response('fixture', { headers: {
    'Content-Type': 'text/plain', 'Content-Length': '10000001',
  } }) });
  await assert.rejects(clients.readPaste('abcd-123_'), /taille autorisée/);
});

test('AllDebrid unlock sends bearer authentication and a form POST without following redirects', async () => {
  const clients = createClients(fixtureConfig, { fetchImpl: async (target, options) => {
    assert.equal(target, 'https://api.alldebrid.com/v4/link/unlock');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer fixture-debrid-secret');
    assert.equal(options.headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.equal(options.body.get('link'), 'https://alldebrid.com/f/FIXTURE_42');
    assert.equal(options.body.get('agent'), 'AlkoscanNuvio');
    assert.equal(options.redirect, 'error');
    assert.equal(String(target).includes(fixtureConfig.allDebridApiKey), false);
    return json({ status: 'success', data: { link: 'https://media.example.invalid/video.mkv?token=fixture', filename: 'Été.mkv' } });
  } });
  assert.deepEqual(await clients.unlock('FIXTURE_42'), { url: 'https://media.example.invalid/video.mkv?token=fixture', filename: 'Été.mkv' });
});

test('AllDebrid rejects API errors, unavailable links, non-HTTP schemes and credentials in URLs', async () => {
  for (const response of [
    { status: 'error', error: { message: fixtureConfig.allDebridApiKey } },
    { status: 'success', data: { delayed: 42 } },
    ...['javascript:alert(1)', 'file:///secret', 'https://user:password@example.invalid/video', 'https://example.invalid/\r\nsecret', 'relative-path'].map(link => ({ status: 'success', data: { link } })),
  ]) {
    const clients = createClients(fixtureConfig, { fetchImpl: async () => json(response) });
    await assert.rejects(clients.unlock('FIXTURE'), error => {
      assert.equal(error instanceof RemoteError, true);
      assert.equal(String(error).includes(fixtureConfig.allDebridApiKey), false);
      return true;
    });
  }
});

test('Errors never expose response bodies, endpoint secrets, or underlying network messages', async () => {
  for (const fetchImpl of [
    async () => new Response(fixtureConfig.pasteApiKey, { status: 403 }),
    async () => new Response(fixtureConfig.pasteApiKey, { status: 200 }),
    async () => { throw new Error(`https://host.invalid/?key=${fixtureConfig.pasteApiKey}`); },
    async () => new Response(fixtureConfig.pasteApiKey, { status: 302, headers: { Location: 'https://host.invalid/' } }),
  ]) {
    const clients = createClients(fixtureConfig, { fetchImpl });
    await assert.rejects(clients.readPaste('abcd-123_'), error => {
      assert.equal(error instanceof RemoteError, true);
      assert.equal(error.message.includes(fixtureConfig.pasteApiKey), false);
      assert.equal(error.message.includes('host.invalid'), false);
      assert.equal(error.cause, undefined);
      return true;
    });
  }
});

test('A request deadline covers stalled headers even when a transport ignores abort', async () => {
  let signal;
  const clients = createClients({ ...fixtureConfig, requestTimeoutMs: 15 }, { fetchImpl: (_, options) => {
    signal = options.signal;
    return new Promise(() => {});
  } });
  await assert.rejects(clients.readPaste('abcd-123_'), /délai/);
  assert.equal(signal.aborted, true);
});

test('A request deadline covers stalled response bodies', async () => {
  const clients = createClients({ ...fixtureConfig, requestTimeoutMs: 15 }, { fetchImpl: async () => new Response(new ReadableStream({ start() {} })) });
  await assert.rejects(clients.readPaste('abcd-123_'), /délai/);
});

test('Unannounced response bodies are bounded while streaming', async () => {
  let cancelled = false;
  const bytes = new Uint8Array(1_000_001);
  const clients = createClients(fixtureConfig, { fetchImpl: async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(bytes); },
    cancel() { cancelled = true; },
  })) });
  await assert.rejects(clients.unlock('FIXTURE'), /taille autorisée/);
  assert.equal(cancelled, true);
});

test('TMDb and Alkoscan IDs are resolved locally and respect their media type', async () => {
  let calls = 0;
  const clients = createClients(fixtureConfig, { fetchImpl: async () => { calls += 1; throw new Error('Unexpected request'); } });
  for (const id of ['alkoscan:42', 'tmdb:42', 'tmdb:movie:42']) assert.equal(await clients.resolveId('movie', id), '42');
  for (const id of ['alkoscan:42', 'tmdb:42', 'tmdb:tv:42']) assert.equal(await clients.resolveId('series', id), '42');
  for (const id of ['tmdb:tv:42', 'tmdb:0', 'tmdb:2147483648', 'tmdb:42/path', '42', 'alkoscan:42:1:2', 'tt000042', 'tt0000042:1:2']) {
    assert.equal(await clients.resolveId('movie', id), null);
  }
  assert.equal(await clients.details('movie', '42'), null);
  assert.equal(calls, 0);
});

test('TMDb IMDb lookup selects the proper result array and uses the configured v3 key', async () => {
  const key = 'a'.repeat(32);
  const clients = createClients({ ...fixtureConfig, tmdbApiKey: key }, { fetchImpl: async (target, options) => {
    const url = new URL(target);
    assert.equal(url.origin, 'https://api.themoviedb.org');
    assert.equal(url.pathname, '/3/find/tt0000042');
    assert.equal(url.searchParams.get('external_source'), 'imdb_id');
    assert.equal(url.searchParams.get('api_key'), key);
    assert.equal(options.redirect, 'error');
    return json({ movie_results: [{ id: 42 }], tv_results: [{ id: 84 }] });
  } });
  assert.equal(await clients.resolveId('movie', 'tt0000042'), '42');
  assert.equal(await clients.resolveId('series', 'tt0000042'), '84');
});

test('TMDb bearer credentials and optional detail metadata are preserved', async () => {
  const metadata = { id: 42, overview: 'Une description.', poster_path: '/poster.jpg', backdrop_path: '/backdrop.jpg', name: 'Série' };
  const clients = createClients({ ...fixtureConfig, tmdbApiKey: 'fixture.jwt.token' }, { fetchImpl: async (target, options) => {
    const url = new URL(target);
    assert.equal(url.pathname, '/3/tv/42');
    assert.equal(url.searchParams.get('language'), 'fr-FR');
    assert.equal(url.searchParams.has('api_key'), false);
    assert.equal(options.headers.Authorization, 'Bearer fixture.jwt.token');
    return json(metadata);
  } });
  assert.deepEqual(await clients.details('series', '42'), metadata);
});

test('TMDb missing results and 404 return null, mismatched detail IDs are rejected', async () => {
  const config = { ...fixtureConfig, tmdbApiKey: 'fixture.token' };
  let clients = createClients(config, { fetchImpl: async () => json({ movie_results: [] }) });
  assert.equal(await clients.resolveId('movie', 'tt0000042'), null);
  clients = createClients(config, { fetchImpl: async () => new Response('', { status: 404 }) });
  assert.equal(await clients.details('movie', '42'), null);
  clients = createClients(config, { fetchImpl: async () => json({ id: 84 }) });
  await assert.rejects(clients.details('movie', '42'), /incohérente/);
});

test('IMDb IDs resolve through public Cinemeta without any configured credentials', async () => {
  const requests = [];
  const clients = createClients(fixtureConfig, { fetchImpl: async (target, options) => {
    const url = new URL(target);
    requests.push(url.href);
    assert.equal(url.origin, 'https://v3-cinemeta.strem.io');
    assert.equal(url.search, '');
    assert.deepEqual(options.headers, { Accept: 'application/json' });
    assert.equal(options.body, undefined);
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    const series = url.pathname.includes('/series/');
    return json({ meta: { id: series ? 'tt0944947' : 'tt0133093', imdb_id: series ? 'tt0944947' : 'tt0133093', type: series ? 'series' : 'movie', moviedb_id: series ? 1399 : 603 } });
  } });
  assert.equal(await clients.resolveId('movie', 'tt0133093'), '603');
  assert.equal(await clients.resolveId('series', 'tt0944947'), '1399');
  assert.deepEqual(requests, [
    'https://v3-cinemeta.strem.io/meta/movie/tt0133093.json',
    'https://v3-cinemeta.strem.io/meta/series/tt0944947.json',
  ]);
});

test('Cinemeta requires exact IMDb identity, media type and a positive numeric TMDb ID', async () => {
  const valid = { id: 'tt0133093', type: 'movie', moviedb_id: 603 };
  for (const meta of [
    null, {}, { ...valid, id: 'tt0133094' }, { ...valid, id: undefined, imdb_id: 'tt0133093' },
    { ...valid, imdb_id: 'tt0133094' }, { ...valid, type: 'series' },
    ...[undefined, 0, -603, 603.5, '603', 2_147_483_648, true].map(moviedb_id => ({ ...valid, moviedb_id })),
    { id: 'tt0133093', type: 'movie', name: 'The Matrix', tmdb_id: 603 },
  ]) {
    const clients = createClients(fixtureConfig, { fetchImpl: async () => json({ meta }) });
    assert.equal(await clients.resolveId('movie', 'tt0133093'), null);
  }
});

test('TMDb errors or missing matches fall back to Cinemeta without transferring any secret', async () => {
  for (const tmdbResponse of [
    () => new Response('fixture.jwt.token', { status: 401 }),
    () => json({ movie_results: [] }),
    () => { throw new Error('fixture.jwt.token'); },
  ]) {
    const requests = [];
    const clients = createClients({ ...fixtureConfig, tmdbApiKey: 'fixture.jwt.token' }, { fetchImpl: async (target, options) => {
      const url = new URL(target);
      requests.push(url.host);
      if (url.host === 'api.themoviedb.org') {
        assert.equal(options.headers.Authorization, 'Bearer fixture.jwt.token');
        return tmdbResponse();
      }
      assert.equal(url.host, 'v3-cinemeta.strem.io');
      assert.equal(url.search, '');
      assert.deepEqual(options.headers, { Accept: 'application/json' });
      return json({ meta: { id: 'tt0133093', type: 'movie', moviedb_id: 603 } });
    } });
    assert.equal(await clients.resolveId('movie', 'tt0133093'), '603');
    assert.deepEqual(requests, ['api.themoviedb.org', 'v3-cinemeta.strem.io']);
  }
});

test('Cinemeta requests retain response caps, redirect refusal, deadlines and redacted errors', async () => {
  for (const fetchImpl of [
    async () => new Response('fixture-sensitive-remote-body', { status: 302, headers: { Location: 'https://private.invalid/' } }),
    async () => new Response('fixture-sensitive-remote-body', { status: 500 }),
    async () => new Response('fixture-sensitive-remote-body', { headers: { 'Content-Length': '1000001' } }),
    async () => { throw new Error('https://private.invalid/?key=fixture-sensitive-remote-body'); },
    async () => new Response(new Uint8Array(1_000_001)),
    async () => new Promise(() => {}),
  ]) {
    const clients = createClients({ ...fixtureConfig, requestTimeoutMs: 15 }, { fetchImpl });
    await assert.rejects(clients.resolveId('movie', 'tt0133093'), error => {
      assert.ok(error instanceof RemoteError);
      assert.equal(error.message.includes('fixture-sensitive-remote-body'), false);
      assert.equal(error.message.includes('private.invalid'), false);
      assert.equal(error.cause, undefined);
      return true;
    });
  }
});

test('IMDb resolutions coalesce, cache successes for six hours and keep movie/series separate', async () => {
  let time = 0;
  let calls = 0;
  const clients = createClients(fixtureConfig, { now: () => time, fetchImpl: async target => {
    calls++;
    const type = new URL(target).pathname.includes('/series/') ? 'series' : 'movie';
    return json({ meta: { id: 'tt0133093', type, moviedb_id: type === 'movie' ? 603 : 999 } });
  } });
  assert.deepEqual(await Promise.all(Array.from({ length: 10 }, () => clients.resolveId('movie', 'tt0133093'))), Array(10).fill('603'));
  assert.equal(calls, 1);
  assert.equal(await clients.resolveId('movie', 'tt0133093'), '603');
  assert.equal(calls, 1);
  assert.equal(await clients.resolveId('series', 'tt0133093'), '999');
  assert.equal(calls, 2);
  time = 6 * 60 * 60 * 1000;
  assert.equal(await clients.resolveId('movie', 'tt0133093'), '603');
  assert.equal(calls, 3);
});

test('Missing IMDb mappings are cached for five minutes and failed requests are immediately retryable', async () => {
  let time = 0;
  let calls = 0;
  const clients = createClients(fixtureConfig, { now: () => time, fetchImpl: async () => { calls++; return json({}); } });
  assert.equal(await clients.resolveId('movie', 'tt0133093'), null);
  time = 5 * 60 * 1000 - 1;
  assert.equal(await clients.resolveId('movie', 'tt0133093'), null);
  assert.equal(calls, 1);
  time++;
  assert.equal(await clients.resolveId('movie', 'tt0133093'), null);
  assert.equal(calls, 2);
  let attempts = 0;
  const retryClients = createClients(fixtureConfig, { fetchImpl: async () => {
    attempts++;
    if (attempts === 1) throw new Error('Fixture transient failure');
    return json({ meta: { id: 'tt0133093', type: 'movie', moviedb_id: 603 } });
  } });
  await assert.rejects(retryClients.resolveId('movie', 'tt0133093'), RemoteError);
  assert.equal(await retryClients.resolveId('movie', 'tt0133093'), '603');
  assert.equal(attempts, 2);
});

test('IMDb mapping cache evicts old entries once its one-thousand-entry bound is reached', async () => {
  let calls = 0;
  const clients = createClients(fixtureConfig, { fetchImpl: async () => { calls++; return json({}); } });
  for (let index = 0; index <= 1000; index++) {
    assert.equal(await clients.resolveId('movie', `tt${String(index).padStart(7, '0')}`), null);
  }
  assert.equal(calls, 1001);
  assert.equal(await clients.resolveId('movie', 'tt0001000'), null);
  assert.equal(calls, 1001);
  assert.equal(await clients.resolveId('movie', 'tt0000000'), null);
  assert.equal(calls, 1002);
});

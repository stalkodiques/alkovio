import test from 'node:test';
import assert from 'node:assert/strict';
import { AllDebridAuthError, createAllDebridAuth } from '../lib/alldebrid-auth.mjs';

const CHECK = 'fixture-private-check';
const API_KEY = 'fixture-private-api-key';
const json = (data, options = {}) => new Response(JSON.stringify({ status: 'success', data }), options);
const pinData = (pin = 'ABCD') => ({ pin, check: CHECK, expires_in: 600, user_url: `https://alldebrid.com/pin/?pin=${pin}` });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

function assertPublic(value) {
  const text = JSON.stringify(value);
  assert.equal(text.includes(CHECK), false);
  assert.equal(text.includes(API_KEY), false);
  assert.equal(Object.hasOwn(value, 'check'), false);
  assert.equal(Object.hasOwn(value, 'apikey'), false);
  assert.equal(Object.hasOwn(value, 'apiKey'), false);
}

test('PIN auth is inert until explicitly started and exposes only public session state', async () => {
  let calls = 0;
  let time = 10_000;
  const auth = createAllDebridAuth({ now: () => time, fetchImpl: async (target, options) => {
    calls++;
    assert.equal(target, 'https://api.alldebrid.com/v4.1/pin/get');
    assert.deepEqual(options.headers, { Accept: 'application/json' });
    assert.equal(options.body, undefined);
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    return json(pinData());
  } });
  assert.deepEqual(auth.status(), { state: 'idle' });
  assert.deepEqual(await auth.poll(), { state: 'idle' });
  assert.equal(calls, 0);
  const pending = await auth.start();
  assert.deepEqual(pending, { state: 'pending', pin: 'ABCD', userUrl: 'https://alldebrid.com/pin/?pin=ABCD', expiresAt: 610_000 });
  assertPublic(pending);
  pending.pin = 'MUTATED';
  assert.equal(auth.status().pin, 'ABCD');
  time += 4999;
  assert.equal((await auth.poll()).state, 'pending');
  assert.equal(calls, 1);
});

test('PIN polling uses the fixed form POST, coalesces calls and connects exactly once', async () => {
  let time = 0;
  let calls = 0;
  let saved = 0;
  const checking = deferred();
  const auth = createAllDebridAuth({ now: () => time, fetchImpl: async (target, options) => {
    calls++;
    if (calls === 1) return json(pinData());
    assert.equal(target, 'https://api.alldebrid.com/v4/pin/check');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.equal(options.body.get('pin'), 'ABCD');
    assert.equal(options.body.get('check'), CHECK);
    assert.equal(target.includes(CHECK), false);
    return checking.promise;
  }, onConnected: async (key, context) => {
    saved++;
    assert.equal(key, API_KEY);
    assert.equal(context.isCurrent(), true);
  } });
  await auth.start();
  time = 5000;
  const polls = Array.from({ length: 10 }, () => auth.poll());
  assert.equal(calls, 2);
  checking.resolve(json({ activated: true, expires_in: 590, apikey: API_KEY }));
  for (const result of await Promise.all(polls)) { assert.deepEqual(result, { state: 'connected' }); assertPublic(result); }
  assert.equal(saved, 1);
  assert.deepEqual(await auth.poll(), { state: 'connected' });
  assert.equal(calls, 2);
  assert.equal(saved, 1);
});

test('Pending polls are throttled to five seconds and cannot extend the original expiry', async () => {
  let time = 0;
  let calls = 0;
  const auth = createAllDebridAuth({ now: () => time, fetchImpl: async () => ++calls === 1 ? json(pinData()) : json({ activated: false, expires_in: 600 }) });
  await auth.start();
  time = 5000;
  assert.equal((await auth.poll()).expiresAt, 600_000);
  time = 9999;
  assert.equal((await auth.poll()).state, 'pending');
  assert.equal(calls, 2);
  time = 10_000;
  await auth.poll();
  assert.equal(calls, 3);
  time = 600_000;
  assert.deepEqual(auth.status(), { state: 'expired' });
  assert.deepEqual(await auth.poll(), { state: 'expired' });
  assert.equal(calls, 3);
});

test('Returned remaining lifetime may shorten a pending session and expires locally', async () => {
  let time = 0;
  let calls = 0;
  const auth = createAllDebridAuth({ now: () => time, fetchImpl: async () => ++calls === 1 ? json(pinData()) : json({ activated: false, expires_in: 1 }) });
  await auth.start();
  time = 5000;
  assert.equal((await auth.poll()).expiresAt, 6000);
  time = 6000;
  assert.deepEqual(auth.status(), { state: 'expired' });
  assert.equal(calls, 2);
});

test('Only an exact HTTPS AllDebrid PIN page is accepted; untrusted URLs or hidden parameters never escape', async () => {
  for (const user_url of [
    'https://evil.invalid/pin/?pin=ABCD', 'http://alldebrid.com/pin/?pin=ABCD',
    'https://alldebrid.com.evil.invalid/pin/?pin=ABCD', 'https://user:password@alldebrid.com/pin/?pin=ABCD',
    'https://alldebrid.com:444/pin/?pin=ABCD', 'https://alldebrid.com/other/?pin=ABCD',
    'https://alldebrid.com/pin/?pin=OTHER', 'https://alldebrid.com/pin/?pin=ABCD&check=fixture-private-check',
    'https://alldebrid.com/pin/?pin=ABCD&pin=ABCD', 'https://alldebrid.com/pin/?pin=ABCD#fixture-private-api-key',
    'https://alldebrid.com/pin/?pin=ABCD\n',
  ]) {
    const auth = createAllDebridAuth({ fetchImpl: async () => json({ ...pinData(), user_url }) });
    await assert.rejects(auth.start(), AllDebridAuthError);
    assertPublic(auth.status());
  }
  const auth = createAllDebridAuth({ fetchImpl: async () => json({ ...pinData(), user_url: 'https://www.alldebrid.com/pin/?pin=ABCD' }) });
  assert.equal((await auth.start()).userUrl, 'https://www.alldebrid.com/pin/?pin=ABCD');
});

test('PIN payloads must contain a safe code/check token and a bounded positive lifetime', async () => {
  for (const data of [
    {}, { ...pinData(), pin: '' }, { ...pinData(), pin: '<script>' }, { ...pinData(), check: '' },
    { ...pinData(), check: 'a\r\nsecret' }, { ...pinData(), check: 'a'.repeat(4097) },
    ...[undefined, 0, -1, 601, '600', 1.5].map(expires_in => ({ ...pinData(), expires_in })),
  ]) {
    const auth = createAllDebridAuth({ fetchImpl: async () => json(data) });
    await assert.rejects(auth.start(), AllDebridAuthError);
    assert.deepEqual(auth.status(), { state: 'idle' });
  }
});

test('Polling never saves an API key unless activation is explicitly true', async () => {
  for (const data of [
    { activated: false, expires_in: 590, apikey: API_KEY },
    { activated: 'true', expires_in: 590, apikey: API_KEY },
    { activated: true, expires_in: 590 },
    { activated: true, expires_in: 590, apikey: 'x\r\nsecret' },
    { activated: true, apikey: API_KEY },
  ]) {
    let time = 0;
    let calls = 0;
    let saves = 0;
    const auth = createAllDebridAuth({ now: () => time, fetchImpl: async () => ++calls === 1 ? json(pinData()) : json(data), onConnected: async () => { saves++; } });
    await auth.start(); time = 5000;
    if (data.activated === false) assert.equal((await auth.poll()).state, 'pending');
    else await assert.rejects(auth.poll(), AllDebridAuthError);
    assert.equal(saves, 0);
    assertPublic(auth.status());
  }
});

test('Transport errors are retriable while pending and never expose server, URL or API secrets', async () => {
  for (const badResponse of [
    () => new Response(API_KEY, { status: 500 }),
    () => new Response(CHECK, { status: 302, headers: { Location: `https://private.invalid/?key=${API_KEY}` } }),
    () => new Response(CHECK),
    () => new Response(JSON.stringify({ status: 'error', error: { message: API_KEY } })),
    () => { throw new Error(`https://private.invalid/?check=${CHECK}&key=${API_KEY}`); },
  ]) {
    let time = 0;
    let calls = 0;
    const auth = createAllDebridAuth({ now: () => time, fetchImpl: async () => {
      calls++;
      if (calls === 1) return json(pinData());
      if (calls === 2) return badResponse();
      return json({ activated: false, expires_in: 580 });
    } });
    await auth.start(); time = 5000;
    await assert.rejects(auth.poll(), error => {
      assert.ok(error instanceof AllDebridAuthError);
      assert.equal(error.message.includes(CHECK), false);
      assert.equal(error.message.includes(API_KEY), false);
      assert.equal(error.message.includes('private.invalid'), false);
      assert.equal(error.cause, undefined);
      return true;
    });
    assert.equal(auth.status().state, 'pending');
    time = 10_000;
    assert.equal((await auth.poll()).state, 'pending');
    assert.equal(calls, 3);
  }
});

test('PIN responses are bounded by bytes even with no declared content length', async () => {
  for (const response of [
    new Response('fixture', { headers: { 'Content-Length': '65537' } }),
    new Response(new Uint8Array(65_537)),
    new Response(new Uint8Array([0xff, 0xfe])),
  ]) {
    const auth = createAllDebridAuth({ fetchImpl: async () => response });
    await assert.rejects(auth.start(), AllDebridAuthError);
  }
});

test('Deadlines cover both stalled response headers and stalled bodies', async () => {
  for (const fetchImpl of [
    async () => new Promise(() => {}),
    async () => new Response(new ReadableStream({ start() {} })),
  ]) {
    const auth = createAllDebridAuth({ requestTimeoutMs: 15, fetchImpl });
    await assert.rejects(auth.start(), /délai/);
    assert.deepEqual(auth.status(), { state: 'idle' });
  }
});

test('Cancel suppresses late PIN creation and makes pending work finish without saving', async () => {
  const waiting = deferred();
  let saved = 0;
  const auth = createAllDebridAuth({ fetchImpl: async () => waiting.promise, onConnected: async () => { saved++; } });
  const starting = auth.start();
  assert.deepEqual(auth.cancel(), { state: 'idle' });
  assert.deepEqual(await starting, { state: 'idle' });
  waiting.resolve(json(pinData()));
  await Promise.resolve();
  assert.deepEqual(auth.status(), { state: 'idle' });
  assert.equal(saved, 0);
});

test('A replacement PIN session ignores an older activation response', async () => {
  let time = 0;
  let calls = 0;
  let saved = 0;
  const checking = deferred();
  const auth = createAllDebridAuth({ now: () => time, fetchImpl: async target => {
    calls++;
    if (target.endsWith('/pin/check')) return checking.promise;
    return json(pinData(calls === 1 ? 'ABCD' : 'WXYZ'));
  }, onConnected: async () => { saved++; } });
  await auth.start(); time = 5000;
  const polling = auth.poll();
  assert.equal((await auth.start()).pin, 'WXYZ');
  await polling;
  checking.resolve(json({ activated: true, expires_in: 590, apikey: API_KEY }));
  await Promise.resolve();
  assert.equal(auth.status().pin, 'WXYZ');
  assert.equal(saved, 0);
});

test('Save failures retain the acquired API key internally and retry saving without another check request', async () => {
  let time = 0;
  let calls = 0;
  let saves = 0;
  const auth = createAllDebridAuth({ now: () => time, fetchImpl: async () => ++calls === 1 ? json(pinData()) : json({ activated: true, expires_in: 590, apikey: API_KEY }), onConnected: async key => {
    assert.equal(key, API_KEY);
    if (++saves === 1) throw new Error(`Cannot save ${API_KEY}`);
  } });
  await auth.start(); time = 5000;
  await assert.rejects(auth.poll(), error => {
    assert.equal(error.message.includes(API_KEY), false);
    assert.match(error.message, /enregistrement/);
    return true;
  });
  assertPublic(auth.status());
  time = 600_001;
  assert.equal(auth.status().state, 'pending');
  assert.deepEqual(await auth.poll(), { state: 'connected' });
  assert.equal(calls, 2);
  assert.equal(saves, 2);
});

test('The save callback is awaited and its generation guard invalidates before a cancelled deferred write', async () => {
  let time = 0;
  let calls = 0;
  let context;
  const writing = deferred();
  const entered = deferred();
  const auth = createAllDebridAuth({ now: () => time, fetchImpl: async () => ++calls === 1 ? json(pinData()) : json({ activated: true, expires_in: 590, apikey: API_KEY }), onConnected: async (key, guard) => {
    assert.equal(key, API_KEY);
    context = guard;
    assert.equal(guard.isCurrent(), true);
    entered.resolve();
    await writing.promise;
    assert.equal(guard.isCurrent(), false);
  } });
  await auth.start(); time = 5000;
  const polling = auth.poll();
  await entered.promise;
  assert.equal(auth.status().state, 'pending');
  assert.deepEqual(auth.cancel(), { state: 'idle' });
  assert.equal(context.isCurrent(), false);
  writing.resolve();
  assert.deepEqual(await polling, { state: 'idle' });
  assert.deepEqual(auth.status(), { state: 'idle' });
});

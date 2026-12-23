import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createNuvioSessionStore } from '../lib/nuvio-session-store.mjs';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'alkoscan-nuvio-vault-'));
  const path = join(directory, 'fixture.nuvio-session.json');
  t.after(async () => { await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; }); await rmdir(directory); });
  return { directory, path };
}

test('Windows session storage writes only the encrypted envelope and clears it', async t => {
  const { directory, path } = await fixture(t);
  const ciphertext = Buffer.from('fake ciphertext unrelated to the token').toString('base64');
  let protectedPlain;
  const store = createNuvioSessionStore(path, { platform: 'win32',
    protect: async value => { protectedPlain = value; return ciphertext; },
    unprotect: async value => { assert.equal(value, ciphertext); return protectedPlain; },
  });
  assert.equal(await store.load(), null);
  const session = { accessToken: 'fictional-private-token', refreshToken: 'fictional-private-refresh' };
  assert.equal(await store.save(session), true);
  const onDisk = await readFile(path, 'utf8');
  assert.equal(onDisk.includes(session.accessToken), false);
  assert.equal(onDisk.includes(session.refreshToken), false);
  assert.deepEqual(await store.load(), session);
  assert.deepEqual(await readdir(directory), ['fixture.nuvio-session.json']);
  await store.clear();
  assert.equal(await store.load(), null);
});

test('A canceled encryption cannot commit and malformed or foreign envelopes are ignored', async t => {
  const { path } = await fixture(t);
  let current = true;
  const store = createNuvioSessionStore(path, { platform: 'win32', protect: async () => { current = false; return 'YQ=='; }, unprotect: async () => { throw new Error('foreign user'); } });
  assert.equal(await store.save({ accessToken: 'fixture' }, { isCurrent: () => current }), false);
  assert.equal(await store.load(), null);
  for (const envelope of ['invalid json', JSON.stringify({ version: 1, provider: 'plaintext', data: 'YQ==' }), JSON.stringify({ version: 1, provider: 'windows-dpapi', data: 'YQ==' })]) {
    await writeFile(path, envelope);
    assert.equal(await store.load(), null);
  }
});

test('Non-Windows sessions stay in process memory with no disk file', async t => {
  const { directory, path } = await fixture(t);
  const store = createNuvioSessionStore(path, { platform: 'linux', protect: async () => assert.fail('No encryption needed') });
  const session = { accessToken: 'fixture' };
  await store.save(session);
  session.accessToken = 'changed';
  const loaded = await store.load();
  assert.equal(loaded.accessToken, 'fixture');
  loaded.accessToken = 'changed again';
  assert.equal((await store.load()).accessToken, 'fixture');
  assert.deepEqual(await readdir(directory), []);
  let checks = 0;
  assert.equal(await store.save({ accessToken: 'canceled' }, { isCurrent: () => ++checks === 1 }), false);
  assert.equal((await store.load()).accessToken, 'fixture');
  await store.clear();
  assert.equal(await store.load(), null);
});

test('Actual Windows DPAPI round trip uses fictitious credentials only', { skip: process.platform !== 'win32' }, async t => {
  const { path } = await fixture(t);
  const store = createNuvioSessionStore(path);
  const session = { accessToken: 'fixture-never-a-real-account', refreshToken: 'fixture-refresh' };
  await store.save(session);
  assert.equal((await readFile(path, 'utf8')).includes(session.accessToken), false);
  assert.deepEqual(await store.load(), session);
  await store.clear();
});

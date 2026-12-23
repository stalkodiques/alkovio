import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { createPrompter } from '../lib/prompt.mjs';

const settle = () => new Promise(resolve => setImmediate(() => setImmediate(resolve)));

function fixture(t, { readClipboard = async () => '' } = {}) {
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => {};
  let transcript = '';
  const output = new Writable({ write(chunk, encoding, callback) {
    transcript += chunk.toString();
    callback();
  } });
  output.isTTY = true;
  output.columns = 80;
  const prompter = createPrompter({ input, output, terminal: true, readClipboard, onCancel: () => {} });
  t.after(() => { prompter.close(); input.destroy(); output.destroy(); });
  return { input, prompter, transcript: () => transcript };
}

test('secret tapé ou collé : retour visuel sans afficher la clé, édition et validation préservées', async t => {
  const { input, prompter, transcript } = fixture(t);
  const key = 'fixture-secret-123';
  const result = prompter.ask('Clé API AlkoPaste', { secret: true });
  input.write(key);
  await settle();
  assert.equal(transcript().includes(key), false);
  assert.match(transcript(), new RegExp(String(key.length)));
  input.write('\x7f');
  input.write('4');
  input.write('\r');
  assert.equal(await result, key.slice(0, -1) + '4');
  assert.equal(transcript().includes('fixture-secret'), false);
});

test('collage bracketed paste accepté comme une seule clé, sans fuite du texte collé', async t => {
  const { input, prompter, transcript } = fixture(t);
  const key = 'fixture-bracketed-key';
  const result = prompter.ask('Clé API AllDebrid', { secret: true });
  input.write(`\x1b[200~${key}\x1b[201~`);
  await settle();
  assert.equal(transcript().includes(key), false);
  input.write('\r');
  assert.equal(await result, key);
  assert.equal(transcript().includes(key), false);
});

test('F2 colle la clé du fournisseur injecté dans un champ masqué', async t => {
  let reads = 0;
  const key = 'fixture-f2-clipboard-key';
  const { input, prompter, transcript } = fixture(t, { readClipboard: async () => { reads++; return key; } });
  const result = prompter.ask('Clé API AlkoPaste', { secret: true });
  input.write('\x1bOQ');
  await settle();
  assert.equal(reads, 1);
  assert.equal(transcript().includes(key), false);
  input.write('\r');
  assert.equal(await result, key);
});

test('Ctrl+V brut lit le presse-papiers injecté lorsque la console ne colle pas elle-même', async t => {
  let reads = 0;
  const key = 'fixture-ctrl-v-key';
  const { input, prompter, transcript } = fixture(t, { readClipboard: async () => { reads++; return key; } });
  const result = prompter.ask('Clé API AllDebrid', { secret: true });
  input.write('\x16');
  await settle();
  assert.equal(reads, 1);
  assert.equal(transcript().includes(key), false);
  input.write('\r');
  assert.equal(await result, key);
});

test('un presse-papiers multiligne est refusé sans passer au champ suivant ni révéler son contenu', async t => {
  const invalid = 'fixture-invalid-key\nfixture-other-field';
  const { input, prompter, transcript } = fixture(t, { readClipboard: async () => invalid });
  let completed = false;
  const result = prompter.ask('Clé API AlkoPaste', { secret: true }).then(value => { completed = true; return value; });
  input.write('\x1bOQ');
  await settle();
  assert.equal(completed, false);
  assert.equal(transcript().includes('fixture-invalid-key'), false);
  assert.equal(transcript().includes('fixture-other-field'), false);
  input.write('safe-fixture-key\r');
  assert.equal(await result, 'safe-fixture-key');
});

test('Entrée conserve une clé existante sans la réafficher', async t => {
  const { input, prompter, transcript } = fixture(t);
  const previous = 'fixture-existing-secret';
  const result = prompter.ask('Clé API AlkoPaste', { secret: true, previous });
  input.write('\r');
  assert.equal(await result, previous);
  assert.equal(transcript().includes(previous), false);
});

test('les champs ordinaires continuent à afficher et accepter leur saisie', async t => {
  const { input, prompter, transcript } = fixture(t);
  const result = prompter.ask('Code du Paste');
  input.write('paste-fixture\r');
  assert.equal(await result, 'paste-fixture');
  assert.match(transcript(), /paste-fixture/);
});

test('une erreur de lecture du presse-papiers ne révèle pas son message et laisse la saisie utilisable', async t => {
  const { input, prompter, transcript } = fixture(t, { readClipboard: async () => { throw new Error('fixture-private-clipboard-value'); } });
  const result = prompter.ask('Clé API AllDebrid', { secret: true });
  input.write('\x16');
  await settle();
  assert.equal(transcript().includes('fixture-private-clipboard-value'), false);
  input.write('manual-fixture\r');
  assert.equal(await result, 'manual-fixture');
});

test('une réponse tardive du presse-papiers ne colle aucune clé dans le champ suivant', async t => {
  let release;
  const clipboard = new Promise(resolve => { release = resolve; });
  const { input, prompter, transcript } = fixture(t, { readClipboard: () => clipboard });
  const first = prompter.ask('Clé API AlkoPaste', { secret: true, previous: 'fixture-existing' });
  input.write('\x1bOQ');
  input.write('\r');
  assert.equal(await first, 'fixture-existing');
  const second = prompter.ask('Code du Paste');
  release('fixture-late-private-key');
  await settle();
  assert.equal(transcript().includes('fixture-late-private-key'), false);
  input.write('second-fixture\r');
  assert.equal(await second, 'second-fixture');
});

test('F2 répété pendant la lecture du presse-papiers ne colle pas deux fois la clé', async t => {
  let release, reads = 0;
  const clipboard = new Promise(resolve => { release = resolve; });
  const { input, prompter, transcript } = fixture(t, { readClipboard: () => { reads++; return clipboard; } });
  const result = prompter.ask('Clé API AlkoPaste', { secret: true });
  input.write('\x1bOQ\x1bOQ');
  assert.equal(reads, 1);
  release('fixture-one-paste');
  await settle();
  input.write('\r');
  assert.equal(await result, 'fixture-one-paste');
  assert.equal(transcript().includes('fixture-one-paste'), false);
});

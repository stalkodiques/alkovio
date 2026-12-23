import test from 'node:test';
import assert from 'node:assert/strict';
import { isPaste, parsePaste, parseIndex } from '../lib/paste.mjs';

const header = 'CAT;TMDB;TITLE;SAISON;GROUPES;CAST;DIRECTOR;NETWORK;YEAR;GENRES;RES;SIZE;URLS=https://alldebrid.com/f/';
const oldHeader = header.replace('SIZE;', '');
const movie = "film;42;L'Homme du futur;Une saga;[\"Une liste:Été\",\"L'année\",\"Groupe\\u003bété\"];['Alice'];['Bob'];[];2026;[28, 12];['VFF 1080p', 'MULTI 2160p'];['2.50', ''];['key-1', 'key_2']";
const series = "serie;101;La série;0;[];[];[];[];2025;[18];VOSTFR 720p;['1.00', '2.00', '2.00'];{1:'episode-a', 1:'episode-b', 2:'episode-b'}";

test('movie links retain positional qualities and sizes and decode JSON groups', () => {
  const [record] = parsePaste('\uFEFF' + header + '\r\n' + movie, { sourceId: 'film1234', sourceName: 'Films' });
  assert.equal(record.title, "L'Homme du futur");
  assert.equal(record.tmdbId, '42');
  assert.equal(record.type, 'movie');
  assert.equal(record.season, null);
  assert.deepEqual(record.groups, ['Une liste:Été', "L'année", 'Groupe;été']);
  assert.deepEqual(record.cast, ['Alice']);
  assert.deepEqual(record.director, ['Bob']);
  assert.deepEqual(record.genres, ['28', '12']);
  assert.deepEqual(record.links, [
    { key: 'key-1', episode: null, quality: 'VFF 1080p', sizeGiB: 2.5 },
    { key: 'key_2', episode: null, quality: 'MULTI 2160p', sizeGiB: null }
  ]);
  assert.equal(record.sourceId, 'film1234');
  assert.equal(record.sourceName, 'Films');
});

test('duplicate episode keys, double files, and season zero survive parsing', () => {
  const [record] = parsePaste(header + '\n' + series);
  assert.equal(record.type, 'series');
  assert.equal(record.season, 0);
  assert.deepEqual(record.links.map(link => [link.episode, link.key]), [[1, 'episode-a'], [1, 'episode-b'], [2, 'episode-b']]);
  assert.ok(record.links.every(link => link.quality === 'VOSTFR 720p'));
});

test('legacy exports have unknown weights and support a shared movie quality', () => {
  const row = movie.replace("['2.50', ''];", '').replace("['VFF 1080p', 'MULTI 2160p']", "['1080p']");
  const [record] = parsePaste(oldHeader + '\n' + row);
  assert.deepEqual(record.links.map(link => link.sizeGiB), [null, null]);
  assert.deepEqual(record.links.map(link => link.quality), ['1080p', '1080p']);
  assert.deepEqual(parsePaste(header), []);
  assert.equal(parsePaste(row).length, 1);
});

test('Python list string escapes are data and no code is evaluated', () => {
  const row = movie.replace("['VFF 1080p', 'MULTI 2160p']", String.raw`['L\'été \\ 1080p', '2160p']`);
  assert.equal(parsePaste(row)[0].links[0].quality, "L'été \\ 1080p");
  globalThis.pasteExecuted = false;
  assert.throws(() => parsePaste(movie.replace("['Alice']", '[globalThis.pasteExecuted=true]')), /Ligne 1/);
  assert.equal(globalThis.pasteExecuted, false);
  delete globalThis.pasteExecuted;
});

test('malformed or misaligned media data fails with its line number', () => {
  for (const bad of [
    movie.replace(';42;', ';0;'),
    movie.replace(';42;', ';4.2;'),
    movie.replace("['key-1', 'key_2']", "['https://evil.invalid']"),
    movie.replace("['Alice']", "['Alice',]"),
    movie.replace("['2.50', '']", "['2.50']"),
    movie.replace("['2.50', '']", "['NaN', '']"),
    movie.replace("['VFF 1080p', 'MULTI 2160p']", "['a', 'b', 'c']"),
    series.replace(';0;', ';-1;'),
    series.replace("{1:'episode-a'", "{0:'episode-a'"),
    series.replace("{1:'episode-a'", "{4294967296:'episode-a'"),
    movie + ';extra', movie.slice(0, -1), 'some random document'
  ]) assert.throws(() => parsePaste(header + '\n' + bad), /Ligne 2/);
  assert.throws(() => parsePaste(header.replace('alldebrid.com', 'evil.invalid')), /En-tête/);
  assert.throws(() => parsePaste('a\0b'), /invalide/);
});

test('isPaste recognizes current and legacy exports without mistaking an index', () => {
  for (const content of [header, oldHeader, movie, '\uFEFF\n' + header]) assert.equal(isPaste(content), true);
  for (const content of ['', '# Films\nFilm - abcd1234', 'Aucun Paste configuré.', null]) assert.equal(isPaste(content), false);
});

test('index supports multipart labels, paste URLs, accented names, and deduplication', () => {
  assert.deepEqual(parseIndex('# Séries\nSérie - abcd1234\nSérie 2 - abcd_2\n\n# Films\nFilm - https://paste.lesalkodiques.com/efgh5678\nFilm copie - efgh5678\nhttps://paste.lesalkodiques.com/urlonly\n'), [
    { id: 'abcd1234', name: 'Série' }, { id: 'abcd_2', name: 'Série 2' },
    { id: 'efgh5678', name: 'Film' }, { id: 'urlonly', name: 'urlonly' }
  ]);
  assert.deepEqual(parseIndex('Aucun Paste configuré.'), []);
});

test('index cannot inject arbitrary hosts, credentials, paths, or parameters', () => {
  for (const line of ['Film - abc', 'Film - ../abcd1234', 'Film - https://evil.invalid/abcd1234',
    'Film - https://paste.lesalkodiques.com/abcd1234?key=private', 'Film - https://user:pass@paste.lesalkodiques.com/abcd1234',
    'Film - https://paste.lesalkodiques.com:443/abcd1234', 'Film - https://paste.lesalkodiques.com%40evil.invalid/abcd1234',
    'Film - https://paste.lesalkodiques.com\\@evil.invalid/abcd1234',
    'Film - https://paste.lesalkodiques.com/a/b', 'Film - javascript:alert(1)']) {
    assert.throws(() => parseIndex('# Films\n' + line), /Ligne 2/);
  }
});

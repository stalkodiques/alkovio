import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PREFERENCES, normalizePreferences, describeLink, selectVersions, groupVersions } from '../lib/preferences.mjs';

const link = (quality, sizeGiB = null, extra = {}) => ({ quality, sizeGiB, ...extra });

test('preferences have independent normalized arrays and frozen shared defaults', () => {
  assert.equal(DEFAULT_PREFERENCES.displayMode, 'compact');
  assert.equal(DEFAULT_PREFERENCES.colorResolutions, true);
  assert.equal(normalizePreferences({ colorResolutions: false }).colorResolutions, false);
  assert.equal(Object.isFrozen(DEFAULT_PREFERENCES), true);
  assert.equal(Object.values(DEFAULT_PREFERENCES).filter(Array.isArray).every(Object.isFrozen), true);
  const prefs = normalizePreferences();
  prefs.languages.reverse();
  prefs.bannedWords.push('test');
  assert.equal(normalizePreferences().languages[0], 'multi');
  assert.deepEqual(normalizePreferences().bannedWords, []);
  assert.deepEqual(normalizePreferences({ languages: ['ja', 'fr', 'ja'] }).languages, ['ja', 'fr']);
});

test('unknown controls, invalid enums, coercions, malformed words and unbounded values are rejected', () => {
  for (const invalid of [null, [], new Date(), { bitrate: 3000 }, { displayMode: 'grid' }, { hdr: true },
    { allow3d: 'true' }, { preferAtmos: 1 }, { colorResolutions: 'false' }, { colorResolutions: null },
    { languages: ['de'] }, { animeLanguages: [null] },
    { resolutions: '1080' }, { resolutions: ['8k'] }, { excludedVideoCodecs: ['x264'] },
    { excludedAudioCodecs: ['aac'] }, { qualities: ['dvdrip'] },
    { minSizeGiB: -1 }, { minSizeGiB: '2' }, { minSizeGiB: NaN }, { minSizeGiB: Infinity },
    { maxSizeGiB: -1 }, { maxSizeGiB: 1_000_001 }, { minSizeGiB: 5, maxSizeGiB: 4 },
    { bannedWords: [''] }, { bannedWords: ['\nsecret'] }, { bannedWords: ['x'.repeat(81)] },
    { preferredWords: Array.from({ length: 51 }, () => 'word') }, { preferredWords: [42] },
    { hdr: undefined }]) assert.throws(() => normalizePreferences(invalid), /Préférence invalide/);
  assert.throws(() => normalizePreferences(JSON.parse('{"__proto__":{"polluted":true}}')), /Préférence invalide/);
});

test('labels expose explicit resolution, remux, HDR, codecs and language tags', () => {
  const info = describeLink(link('MULTi VFF 2160p BluRay REMUX HEVC Dolby Vision HDR10+ TrueHD Atmos 7.1'));
  assert.deepEqual(info, {
    resolution: '2160', quality: 'remux', languages: ['multi', 'fr'], hdr: true, dolbyVision: true,
    videoCodecs: ['hevc', 'dolbyvision'], audioCodecs: ['truehd', 'atmos'], surround: true,
    atmos: true, is3d: false, sourceLabel: 'MULTi VFF 2160p BluRay REMUX HEVC Dolby Vision HDR10+ TrueHD Atmos 7.1'
  });
  const web = describeLink(link('VFQ WEB-DL 1080p AV1 E-AC-3 5.1'));
  assert.equal(web.quality, 'webdl');
  assert.deepEqual(web.languages, ['vfq']);
  assert.deepEqual(web.videoCodecs, ['av1']);
  assert.deepEqual(web.audioCodecs, ['eac3']);
  assert.equal(web.surround, true);
  assert.equal(describeLink(link('VOQ 720p WEBRip')).languages[0], 'vfq');
  assert.equal(describeLink(link('FR français 480p HDRip')).quality, 'hdrip');
  assert.equal(describeLink(link('VOSTFR QHD')).resolution, '1440');
});

test('VOSTFR and codecs alone never claim a French audio track, HDR or surround', () => {
  const info = describeLink(link('VOSTFR 1080p DTS-HD MA x265 2.0', 40, { filename: 'FR.2160p.HDR.Atmos.mkv', language: 'fr', hdr: true }));
  assert.deepEqual(info.languages, ['vostfr']);
  assert.equal(info.resolution, '1080');
  assert.equal(info.hdr, false);
  assert.equal(info.surround, false);
  assert.deepEqual(info.audioCodecs, ['dtshd']);
  assert.deepEqual(info.videoCodecs, ['hevc']);
  assert.deepEqual(describeLink({ filename: '1080p.MULTI.HDR.Atmos.mkv' }), {
    resolution: 'unknown', quality: 'other', languages: ['other'], hdr: false, dolbyVision: false,
    videoCodecs: [], audioCodecs: [], surround: false, atmos: false, is3d: false, sourceLabel: ''
  });
  assert.equal(describeLink(link('SDR 1080p')).hdr, false);
  assert.equal(describeLink(link('1080p DVDRip')).dolbyVision, false);
  assert.equal(describeLink(link('DTS-HD MA True-HD')).resolution, 'unknown');
  assert.equal(describeLink(link('HD SD 2K')).resolution, 'unknown');
  assert.equal(describeLink(link('FR AAC 3.0')).surround, false);
});

test('filters combine selected resolutions, quality, codecs, 3D and strict HDR/audio policies', () => {
  const plain = link('FR 1080p WEB-DL H264 EAC3 5.1');
  const hevc = link('FR 2160p BluRay HEVC HDR TrueHD Atmos');
  const av1 = link('FR 1080p WEBRip AV1 HDR 5.1');
  const vision = link('FR 2160p REMUX DV HEVC TrueHD Atmos');
  const threeD = link('FR 1080p BluRay 3D DTS 5.1');
  const versions = [plain, hevc, av1, vision, threeD];
  assert.deepEqual(selectVersions(versions, { resolutions: ['1080'], qualities: ['webdl'] }), [plain]);
  assert.deepEqual(selectVersions(versions, { hdr: 'only', excludedVideoCodecs: ['hevc'] }), [av1]);
  assert.deepEqual(selectVersions([vision], { excludedVideoCodecs: ['dolbyvision'] }), []);
  assert.deepEqual(selectVersions([threeD]), []);
  assert.deepEqual(selectVersions([threeD], { allow3d: true }), [threeD]);
  assert.deepEqual(selectVersions(versions, { excludedAudioCodecs: ['truehd', 'atmos'] }), [plain, av1]);
  assert.deepEqual(selectVersions([link('FR 1080p WEB-DL EAC3 2.0')], { surround: 'only' }), []);
  assert.equal(describeLink(link('EN 720p WEBrip DDP5.1')).audioCodecs.includes('eac3'), true);
  assert.equal(describeLink(link('FR 1080p BluRay HSBS')).is3d, true);
});

test('unknown labels and sizes stay eligible unless their categories are deselected or an only policy applies', () => {
  const unknown = link('', null), small = link('FR 1080p WEB-DL', 1), good = link('FR 1080p WEB-DL', 3), big = link('FR 1080p WEB-DL', 8);
  assert.ok(selectVersions([unknown]).includes(unknown));
  assert.deepEqual(selectVersions([unknown, small, good, big], { minSizeGiB: 2, maxSizeGiB: 5 }), [good, unknown]);
  assert.deepEqual(selectVersions([unknown], { resolutions: ['1080'] }), []);
  assert.deepEqual(selectVersions([unknown], { qualities: ['webdl'] }), []);
  assert.deepEqual(selectVersions([unknown], { hdr: 'only' }), []);
  assert.deepEqual(selectVersions([unknown], { surround: 'only' }), []);
  assert.deepEqual(selectVersions([unknown], { languages: [] }), []);
  assert.match(groupVersions([unknown], { displayMode: 'detailed' })[0].label, /Taille inconnue/);
});

test('language filters use explicit tags, their best configured rank and the anime ordering', () => {
  const multiFr = link('MULTI VFF 720p WEBRip'), fr = link('VFF 2160p REMUX'), ja = link('JA 1080p WEB-DL'), sub = link('VOSTFR 1080p WEB-DL'), en = link('EN 1080p WEB-DL');
  assert.deepEqual(selectVersions([fr, multiFr]), [multiFr, fr]);
  assert.deepEqual(selectVersions([multiFr], { languages: ['fr'] }), [multiFr]);
  assert.deepEqual(selectVersions([link('MULTI 1080p WEB-DL')], { languages: ['fr'] }), []);
  assert.deepEqual(selectVersions([en, ja, sub], { animeLanguages: ['ja', 'vostfr', 'en'] }, { anime: true }), [ja, sub, en]);
  assert.deepEqual(selectVersions([sub], { languages: ['fr'] }), []);
});

test('sorting prioritizes language then resolution then quality, preserves ties, and never mutates versions', () => {
  const ordered = ['FR 2160p REMUX', 'FR 2160p BluRay', 'FR 2160p WEB-DL', 'FR 2160p WEBRip', 'FR 2160p HDRip', 'FR 2160p', 'FR 1080p REMUX'].map(value => Object.freeze(link(value)));
  const reversed = Object.freeze([...ordered].reverse());
  assert.deepEqual(selectVersions(reversed), ordered);
  assert.equal(selectVersions(reversed)[0], ordered[0]);
  const first = link('FR 1080p WEB-DL'), second = link('FR 1080p WEB-DL');
  assert.deepEqual(selectVersions([first, second]), [first, second]);
  assert.deepEqual(reversed, [...ordered].reverse());
});

test('HDR, surround, Atmos and preferred literal words sort comparable versions without becoming mandatory', () => {
  const base = link('FR 1080p WEB-DL'), hdr = link('FR 1080p WEB-DL HDR10'), audio = link('FR 1080p WEB-DL HDR10 5.1'), atmos = link('FR 1080p WEB-DL HDR10 Atmos'), preferred = link('FR 1080p WEB-DL HDR10 Atmos Édition préférée');
  assert.deepEqual(selectVersions([base, hdr, audio, atmos, preferred], {
    hdr: 'prefer', surround: 'prefer', preferAtmos: true, preferredWords: ['EDITION PREFEREE'],
  }), [preferred, atmos, audio, hdr, base]);
  assert.equal(selectVersions([base], { hdr: 'prefer', surround: 'prefer', preferAtmos: true })[0], base);
});

test('custom words match literal folded substrings, never regular expressions or filename metadata', () => {
  const blocked = link('FR 1080p WEB-DL ÉDITION [démo]'), fine = link('FR 1080p WEB-DL', null, { filename: 'edition.demo' });
  assert.deepEqual(selectVersions([blocked, fine], { bannedWords: ['edition [demo]'] }), [fine]);
  assert.deepEqual(selectVersions([blocked, fine], { bannedWords: ['.*'] }), [blocked, fine]);
  const normalized = normalizePreferences({ preferredWords: ['  Été  ', 'ETE'] });
  assert.deepEqual(normalized.preferredWords, ['Été']);
});

test('display modes group versions without filtering or copying their original objects', () => {
  const low = link('VFF 720p WEBRip', 1), ultra = link('MULTI VFF 2160p REMUX HDR Atmos', 12), anotherUltra = link('VFQ 2160p WEB-DL', 7), unknown = link('');
  const versions = [low, ultra, anotherUltra, unknown];
  const direct = groupVersions(versions, { displayMode: 'direct' });
  assert.equal(direct.length, 1);
  assert.deepEqual(direct[0].links, versions);
  assert.notEqual(direct[0].links, versions);
  const resolution = groupVersions(versions, { displayMode: 'resolution' });
  assert.deepEqual(resolution.map(group => group.label), ['2160p', '720p', 'Résolution inconnue']);
  assert.deepEqual(resolution[0].links, [ultra, anotherUltra]);
  const compact = groupVersions(versions, { displayMode: 'compact' });
  assert.equal(compact.length, versions.length);
  assert.match(compact[1].label, /2160p.*REMUX.*MULTI\/VF.*HDR.*Atmos/);
  assert.equal(compact[1].links[0], ultra);
  assert.match(groupVersions([ultra], { displayMode: 'detailed' })[0].label, /12\.00 Go/);
  for (const displayMode of ['direct', 'resolution', 'compact', 'detailed']) assert.deepEqual(groupVersions([], { displayMode }), []);
});

test('resolution color preference does not change version filtering, ordering or grouping', () => {
  const versions = [link('VFF 720p WEBRip', 2), link('MULTI 2160p REMUX', 30), link('VFF 1080p WEB-DL', 8)];
  for (const displayMode of ['direct', 'resolution', 'compact', 'detailed']) {
    const colored = { displayMode, colorResolutions: true }, plain = { displayMode, colorResolutions: false };
    assert.deepEqual(selectVersions(versions, colored), selectVersions(versions, plain));
    assert.deepEqual(groupVersions(selectVersions(versions, colored), colored), groupVersions(selectVersions(versions, plain), plain));
  }
});

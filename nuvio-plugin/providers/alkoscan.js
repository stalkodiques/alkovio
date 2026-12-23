/* Alkoscan local 0.1.1 — generated from shared parser/preferences.
 * No embedded profile, API key, account or local cache.
 * Requires the experimental native Alkoscan Full bridge.
 */
(function () {
'use strict';
var pasteModule = (function () {
const ID = /^[A-Za-z0-9_-]{4,100}$/;
const KEY = /^[A-Za-z0-9_-]+$/;
const TYPES = new Map([['film', 'movie'], ['serie', 'series'], ['série', 'series'], ['tv', 'series']]);
const HEADER_START = 'CAT;TMDB;TITLE;SAISON;GROUPES;CAST;DIRECTOR;NETWORK;YEAR;GENRES;RES;';
const URL_HEADER = 'URLS=https://alldebrid.com/f/';

function fail(message) { throw new Error(message); }

// Separators inside structured values belong to the value. Quotes in free-text
// titles, including apostrophes, are never interpreted as CSV delimiters.
function fields(line) {
  const result = [];
  const stack = [];
  let start = 0, quote = '', escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (stack.length && (ch === "'" || ch === '"')) quote = ch;
    else if (ch === '[' || ch === '{') stack.push(ch);
    else if (ch === ']' || ch === '}') {
      if (stack.pop() !== (ch === ']' ? '[' : '{')) fail('Structure de ligne invalide.');
    } else if (ch === ';' && !stack.length) {
      result.push(line.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (quote || stack.length) fail('Structure de ligne incomplète.');
  result.push(line.slice(start).trim());
  return result;
}

// A deliberately small data grammar: quoted strings and numbers, never code.
// Episode maps are arrays of pairs to retain repeated episode keys.
function structured(raw, map = false) {
  let position = 0;
  const input = raw.trim();
  const skip = () => { while (/\s/.test(input[position] ?? '') && position < input.length) position++; };
  function scalar() {
    skip();
    const quote = input[position];
    if (quote === "'" || quote === '"') {
      position++;
      let output = '';
      while (position < input.length) {
        const ch = input[position++];
        if (ch === quote) return output;
        if (ch !== '\\') { output += ch; continue; }
        if (position >= input.length) fail('Échappement incomplet.');
        const escaped = input[position++];
        const known = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '\\': '\\', '/': '/', "'": "'", '"': '"' };
        if (escaped === 'u') {
          const hex = input.slice(position, position + 4);
          if (!/^[\da-fA-F]{4}$/.test(hex)) fail('Échappement Unicode invalide.');
          output += String.fromCharCode(parseInt(hex, 16));
          position += 4;
        } else if (Object.hasOwn(known, escaped)) output += known[escaped];
        else fail('Échappement invalide.');
      }
      fail('Guillemet non fermé.');
    }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(input.slice(position));
    if (!number) fail('Valeur de liste invalide.');
    position += number[0].length;
    return number[0];
  }
  const opening = map ? '{' : '[', closing = map ? '}' : ']';
  if (!input) return [];
  if (input[position++] !== opening) fail('Liste du Paste invalide.');
  const result = [];
  skip();
  if (input[position] !== closing) {
    while (true) {
      const first = scalar();
      if (map) {
        skip();
        if (input[position++] !== ':') fail('Épisode sans clé AllDebrid.');
        result.push([first, scalar()]);
      } else result.push(first);
      skip();
      if (input[position] === closing) break;
      if (input[position++] !== ',') fail('Séparateur de liste invalide.');
    }
  }
  if (input[position++] !== closing) fail('Liste non fermée.');
  skip();
  if (position !== input.length) fail('Contenu inattendu après la liste.');
  return result;
}

function integer(value, { positive = false } = {}) {
  if (!/^\d+$/.test(value)) fail('Numéro de saison ou d’épisode invalide.');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number > 0xffffffff || number < (positive ? 1 : 0)) {
    fail('Numéro de saison ou d’épisode invalide.');
  }
  return number;
}

function list(raw) { return structured(raw).map(String); }

function isPaste(content) {
  if (typeof content !== 'string') return false;
  const first = content.replace(/^\uFEFF/, '').split(/\r?\n/).find(line => line.trim())?.trim() ?? '';
  return first.startsWith('CAT;TMDB;TITLE;') || /^(?:film|serie|série|tv);/i.test(first);
}

function parsePaste(content, options) {
  return Array.from(iteratePaste(content, options));
}

function* iteratePaste(content, { sourceId = '', sourceName = '' } = {}) {
  if (typeof content !== 'string' || content.includes('\0')) fail('Contenu du Paste invalide.');
  let start = 0;
  for (let index = 0; start < content.length; index++) {
    const end = content.indexOf('\n', start);
    const line = content.slice(start, end === -1 ? content.length : end).trim();
    start = end === -1 ? content.length : end + 1;
    if (!line) continue;
    try {
      if (line.startsWith('CAT;')) {
        if (line !== HEADER_START + URL_HEADER && line !== HEADER_START + 'SIZE;' + URL_HEADER) {
          fail('En-tête de Paste non pris en charge.');
        }
        continue;
      }
      const values = fields(line);
      if (values.length === 12) values.splice(11, 0, '[]');
      if (values.length !== 13) fail('12 ou 13 colonnes attendues.');
      const [kind, tmdbId, title, season, groups, cast, director, , year, genres, resolution, sizes, urls] = values;
      const type = TYPES.get(kind.toLowerCase());
      if (!type) fail('Type de média inconnu.');
      if (!/^[1-9]\d*$/.test(tmdbId)) fail('Identifiant TMDb invalide.');
      if (!title) fail('Titre manquant.');
      const series = type === 'series';
      const pairs = series ? structured(urls, true) : list(urls).map(key => [null, key]);
      if (!pairs.length) fail('Aucun lien dans la ligne.');
      const qualities = series ? [resolution] : list(resolution);
      const weights = list(sizes);
      if (qualities.length > 1 && qualities.length !== pairs.length) fail('Qualités et liens désalignés.');
      if (weights.length && weights.length !== pairs.length) fail('Tailles et liens désalignés.');
      const links = pairs.map(([episode, key], position) => {
        if (!KEY.test(key)) fail('Clé AllDebrid invalide.');
        const weight = weights[position];
        const sizeGiB = weight === undefined || weight === '' ? null : Number(weight);
        if (sizeGiB !== null && (!/^\d+(?:\.\d+)?$/.test(weight) || !Number.isFinite(sizeGiB) || sizeGiB < 0)) {
          fail('Taille de fichier invalide.');
        }
        return { key, episode: series ? integer(episode, { positive: true }) : null,
          quality: qualities[position] ?? qualities[0] ?? '', sizeGiB };
      });
      yield { type, tmdbId, title, season: series ? integer(season) : null,
        groups: list(groups), cast: list(cast), director: list(director), year,
        genres: list(genres), links, sourceId, sourceName };
    } catch (error) {
      throw new Error(`Ligne ${index + 1} : ${error.message}`);
    }
  }
}

function pasteId(value) {
  if (ID.test(value)) return value;
  // Native Nuvio URL shims omit username/password. Check the original authority
  // before parsing so the shared index parser has the same rules in QuickJS.
  const address = /^https:\/\/([^/?#]+)(?:[/?#]|$)/i.exec(value);
  if (!address || address[1].toLowerCase() !== 'paste.lesalkodiques.com') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'paste.lesalkodiques.com' || url.port || url.username || url.password || url.search || url.hash) return null;
    const id = url.pathname.replace(/^\//, '').replace(/\/$/, '');
    return ID.test(id) ? id : null;
  } catch { return null; }
}

function parseIndex(content) {
  if (typeof content !== 'string' || content.includes('\0')) fail('Index des Pastes invalide.');
  const found = new Map();
  for (const [index, raw] of content.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line === 'Aucun Paste configuré.') continue;
    const pair = /^(.*?)\s+-\s+(\S+)$/.exec(line);
    const id = pasteId(pair ? pair[2] : line);
    if (!id) throw new Error(`Ligne ${index + 1} : entrée d’index invalide.`);
    const name = pair ? pair[1].trim() : id;
    if (!name) throw new Error(`Ligne ${index + 1} : nom de Paste manquant.`);
    if (!found.has(id)) found.set(id, { id, name });
  }
  return [...found.values()];
}

return { isPaste, parsePaste, iteratePaste, parseIndex };
})();

var preferencesModule = (function () {
const RESOLUTIONS = Object.freeze(['480', '720', '1080', '1440', '2160', 'unknown']);
const QUALITIES = Object.freeze(['webrip', 'hdrip', 'webdl', 'bluray', 'remux', 'other']);
const LANGUAGES = Object.freeze(['multi', 'fr', 'vfq', 'vostfr', 'en', 'ja', 'other']);
const VIDEO_CODECS = Object.freeze(['hevc', 'av1', 'dolbyvision']);
const AUDIO_CODECS = Object.freeze(['dts', 'dtshd', 'truehd', 'atmos', 'eac3']);
const MODES = Object.freeze(['direct', 'resolution', 'compact', 'detailed']);
const POLICY = Object.freeze(['any', 'prefer', 'only']);
const QUALITY_ORDER = ['remux', 'bluray', 'webdl', 'webrip', 'hdrip', 'other'];
const MAX_SIZE_GIB = 1_000_000;
const fold = value => String(value).normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('fr');

const DEFAULT_PREFERENCES = Object.freeze({
  displayMode: 'compact',
  colorResolutions: true,
  resolutions: RESOLUTIONS,
  qualities: QUALITIES,
  hdr: 'any',
  excludedVideoCodecs: Object.freeze([]),
  allow3d: false,
  languages: LANGUAGES,
  animeLanguages: Object.freeze(['multi', 'fr', 'vostfr', 'ja', 'vfq', 'en', 'other']),
  surround: 'any',
  preferAtmos: false,
  excludedAudioCodecs: Object.freeze([]),
  minSizeGiB: 0,
  maxSizeGiB: null,
  bannedWords: Object.freeze([]),
  preferredWords: Object.freeze([]),
});

function invalid(name) { throw new Error(`Préférence invalide : ${name}.`); }

function enumArray(value, name, allowed) {
  if (!Array.isArray(value) || value.length > allowed.length || value.some(entry => typeof entry !== 'string' || !allowed.includes(entry))) invalid(name);
  return [...new Set(value)];
}

function words(value, name) {
  if (!Array.isArray(value) || value.length > 50) invalid(name);
  const found = new Set();
  return value.flatMap(entry => {
    if (typeof entry !== 'string' || entry.length > 80 || /[\u0000-\u001f\u007f]/.test(entry) || !entry.trim()) invalid(name);
    const text = entry.trim(), key = fold(text);
    if (found.has(key)) return [];
    found.add(key);
    return [text];
  });
}

/** Validate user settings without coercing types or accepting unknown controls. */
function normalizePreferences(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) invalid('réglages');
  for (const key of Object.keys(raw)) if (!Object.hasOwn(DEFAULT_PREFERENCES, key)) invalid(key);
  const result = {};
  for (const key of Object.keys(DEFAULT_PREFERENCES)) result[key] = Object.hasOwn(raw, key) ? raw[key] : DEFAULT_PREFERENCES[key];
  for (const [name, allowed] of [
    ['displayMode', MODES], ['hdr', POLICY], ['surround', POLICY],
  ]) if (typeof result[name] !== 'string' || !allowed.includes(result[name])) invalid(name);
  for (const [name, allowed] of [
    ['resolutions', RESOLUTIONS], ['qualities', QUALITIES], ['languages', LANGUAGES],
    ['animeLanguages', LANGUAGES], ['excludedVideoCodecs', VIDEO_CODECS], ['excludedAudioCodecs', AUDIO_CODECS],
  ]) result[name] = enumArray(result[name], name, allowed);
  for (const name of ['allow3d', 'preferAtmos', 'colorResolutions']) if (typeof result[name] !== 'boolean') invalid(name);
  for (const name of ['minSizeGiB', 'maxSizeGiB']) {
    const value = result[name];
    if (name === 'maxSizeGiB' && value === null) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_SIZE_GIB) invalid(name);
  }
  if (result.maxSizeGiB !== null && result.maxSizeGiB < result.minSizeGiB) invalid('maxSizeGiB');
  for (const name of ['bannedWords', 'preferredWords']) result[name] = words(result[name], name);
  return result;
}

const matchers = new Map();
const descriptions = new WeakMap();

function token(text, expression) {
  // All expressions are constants defined below.
  let matcher = matchers.get(expression);
  if (!matcher) {
    matcher = new RegExp('(?:^|[^a-z0-9])(?:' + expression + ')(?=$|[^a-z0-9])', 'i');
    matchers.set(expression, matcher);
  }
  return matcher.test(text);
}

/** Read labels exported in RES, without inferring codecs/tracks from size or filename. */
function describeLink(link) {
  const cached = descriptions.get(link);
  if (cached && cached.quality === link.quality) return cached.info;
  const sourceLabel = typeof link?.quality === 'string'
    ? link.quality.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
  const text = fold(sourceLabel);
  const resolution = [
    ['2160', '2160p?|4k|uhd'], ['1440', '1440p?|qhd'],
    ['1080', '1080[pi]?|fhd|full[ ._-]*hd'], ['720', '720p?'], ['480', '480p?'],
  ].find(([, expression]) => token(text, expression))?.[0] ?? 'unknown';
  const quality = [
    ['remux', '(?:bd)?remux'], ['bluray', 'blu[ ._-]*ray|bd[ ._-]*rip|br[ ._-]*rip'],
    ['webdl', 'web[ ._-]*dl'], ['webrip', 'web[ ._-]*rip'], ['hdrip', 'hd[ ._-]*rip'],
  ].find(([, expression]) => token(text, expression))?.[0] ?? 'other';
  const dolbyVision = token(text, 'dolby[ ._-]*vision|dovi|dv');
  const hdr = dolbyVision || token(text, 'hdr(?:10(?:\\+)?)?|hlg');
  const videoCodecs = [];
  if (token(text, 'hevc|[xh][ ._-]*265')) videoCodecs.push('hevc');
  if (token(text, 'av1')) videoCodecs.push('av1');
  if (dolbyVision) videoCodecs.push('dolbyvision');
  const audioCodecs = [];
  const dtsHd = token(text, 'dts[ ._-]*hd(?:[ ._-]*ma)?|dts[ ._-]*ma');
  if (dtsHd) audioCodecs.push('dtshd');
  else if (token(text, 'dts(?:[ ._-]*x)?')) audioCodecs.push('dts');
  if (token(text, 'true[ ._-]*hd')) audioCodecs.push('truehd');
  const atmos = token(text, '(?:dolby[ ._-]*)?atmos');
  if (atmos) audioCodecs.push('atmos');
  if (token(text, 'e[ ._-]*ac[ ._-]*3|ddp|dd\\+|dolby[ ._-]*digital[ ._-]*plus') || /(?:^|[^a-z0-9])(?:ddp|dd\+)(?=\d\.[01])/i.test(text)) audioCodecs.push('eac3');
  const surround = atmos || token(text, 'surround|(?:[5-9]|[1-9]\\d)\\.[01](?:ch)?|(?:[5-9]|[1-9]\\d)[ ._-]*ch');
  const is3d = token(text, '3d|h[ ._-]*sbs|f[ ._-]*sbs|sbs|h[ ._-]*ou|[hf][ ._-]*tab|mvc');
  const languages = [];
  if (token(text, 'multi(?:langue)?')) languages.push('multi');
  if (token(text, 'vff|vf|fr|francais|french|truefrench|fra|fre|vfi')) languages.push('fr');
  if (token(text, 'vfq|voq')) languages.push('vfq');
  if (token(text, 'vostfr')) languages.push('vostfr');
  if (token(text, 'en|eng|english|anglais')) languages.push('en');
  if (token(text, 'ja|jap|jpn|japanese|japonais')) languages.push('ja');
  if (!languages.length) languages.push('other');
  const info = Object.freeze({ resolution, quality, languages: Object.freeze(languages), hdr, dolbyVision,
    videoCodecs: Object.freeze(videoCodecs), audioCodecs: Object.freeze(audioCodecs), surround, atmos, is3d, sourceLabel });
  if (link && typeof link === 'object') descriptions.set(link, { quality: link.quality, info });
  return info;
}

function knownSize(link) {
  return typeof link?.sizeGiB === 'number' && Number.isFinite(link.sizeGiB) && link.sizeGiB >= 0 ? link.sizeGiB : null;
}

/** Return the original version objects, in a stable order, with no network calls. */
function selectVersions(links, rawPreferences = {}, { anime = false } = {}) {
  if (!Array.isArray(links)) throw new TypeError('Une liste de versions est attendue.');
  const prefs = normalizePreferences(rawPreferences);
  const languageOrder = anime ? prefs.animeLanguages : prefs.languages;
  const banned = prefs.bannedWords.map(fold), preferred = prefs.preferredWords.map(fold);
  const prepared = links.map((link, index) => {
    const info = describeLink(link), text = banned.length || preferred.length ? fold(info.sourceLabel) : '', size = knownSize(link);
    const ranks = info.languages.map(language => languageOrder.indexOf(language)).filter(rank => rank >= 0);
    if (!ranks.length || !prefs.resolutions.includes(info.resolution) || !prefs.qualities.includes(info.quality)) return null;
    if (prefs.hdr === 'only' && !info.hdr || prefs.surround === 'only' && !info.surround) return null;
    if (!prefs.allow3d && info.is3d || info.videoCodecs.some(codec => prefs.excludedVideoCodecs.includes(codec)) || info.audioCodecs.some(codec => prefs.excludedAudioCodecs.includes(codec))) return null;
    if (size !== null && (size < prefs.minSizeGiB || prefs.maxSizeGiB !== null && size > prefs.maxSizeGiB)) return null;
    if (banned.some(word => text.includes(word))) return null;
    return { link, index, info, languageRank: Math.min(...ranks), wordBoost: preferred.filter(word => text.includes(word)).length };
  }).filter(Boolean);
  prepared.sort((a, b) => a.languageRank - b.languageRank
    || (Number(b.info.resolution) || 0) - (Number(a.info.resolution) || 0)
    || QUALITY_ORDER.indexOf(a.info.quality) - QUALITY_ORDER.indexOf(b.info.quality)
    || (prefs.hdr === 'prefer' ? Number(b.info.hdr) - Number(a.info.hdr) : 0)
    || (prefs.surround === 'prefer' ? Number(b.info.surround) - Number(a.info.surround) : 0)
    || (prefs.preferAtmos ? Number(b.info.atmos) - Number(a.info.atmos) : 0)
    || b.wordBoost - a.wordBoost
    || a.index - b.index);
  return prepared.map(entry => entry.link);
}

const resolutionLabel = resolution => resolution === 'unknown' ? 'Résolution inconnue' : `${resolution}p`;
const qualityLabel = { remux: 'REMUX', bluray: 'Blu-ray', webdl: 'WEB-DL', webrip: 'WEBRip', hdrip: 'HDRip', other: '' };
const languageLabel = { multi: 'MULTI', fr: 'VF', vfq: 'VFQ', vostfr: 'VOSTFR', en: 'EN', ja: 'JA', other: '' };

/** Group an already selected list; filtering stays in selectVersions, including anime rules. */
function groupVersions(links, rawPreferences = {}) {
  if (!Array.isArray(links)) throw new TypeError('Une liste de versions est attendue.');
  const prefs = normalizePreferences(rawPreferences);
  if (!links.length) return [];
  if (prefs.displayMode === 'direct') return [{ label: 'Toutes les versions', links: [...links] }];
  if (prefs.displayMode === 'resolution') {
    const groups = new Map();
    for (const link of links) {
      const { resolution } = describeLink(link);
      if (!groups.has(resolution)) groups.set(resolution, []);
      groups.get(resolution).push(link);
    }
    return [...groups].sort(([a], [b]) => (Number(b) || 0) - (Number(a) || 0))
      .map(([resolution, versions]) => ({ label: resolutionLabel(resolution), links: versions }));
  }
  return links.map(link => {
    const info = describeLink(link);
    const label = prefs.displayMode === 'detailed'
      ? [info.sourceLabel || 'Qualité inconnue', knownSize(link) === null ? 'Taille inconnue' : `${knownSize(link).toFixed(2)} Go`].join(' · ')
      : [info.resolution === 'unknown' ? '' : resolutionLabel(info.resolution), qualityLabel[info.quality],
        info.languages.map(language => languageLabel[language]).filter(Boolean).join('/'),
        info.dolbyVision ? 'Dolby Vision' : info.hdr ? 'HDR' : '', info.atmos ? 'Atmos' : '', info.is3d ? '3D' : '']
        .filter(Boolean).join(' · ') || 'Qualité inconnue';
    return { label, links: [link] };
  });
}

return { DEFAULT_PREFERENCES, normalizePreferences, describeLink, selectVersions, groupVersions };
})();

var resolutionModule = (function () {
// Browser-safe presentation data shared by the addon and its settings preview.
// Colored Unicode markers work as text; native Nuvio card colors remain its own.
const RESOLUTION_STYLES = Object.freeze({
  '2160': Object.freeze({ resolution: '2160', label: '4K', marker: '🟣', color: '#b989ff' }),
  '1440': Object.freeze({ resolution: '1440', label: '1440p', marker: '🟠', color: '#fb923c' }),
  '1080': Object.freeze({ resolution: '1080', label: '1080p', marker: '🔵', color: '#60a5fa' }),
  '720': Object.freeze({ resolution: '720', label: '720p', marker: '🟢', color: '#4ade80' }),
  '480': Object.freeze({ resolution: '480', label: '480p', marker: '🟡', color: '#facc15' }),
  unknown: Object.freeze({ resolution: 'unknown', label: 'Résolution inconnue', marker: '⚪', color: '#94a3b8' }),
});

function resolutionStyle(resolution) {
  const key = String(resolution ?? 'unknown');
  return Object.hasOwn(RESOLUTION_STYLES, key) ? RESOLUTION_STYLES[key] : RESOLUTION_STYLES.unknown;
}

function resolutionLabel(resolution, { colored = true } = {}) {
  const style = resolutionStyle(resolution);
  return colored ? `${style.marker} ${style.label}` : style.label;
}

function prefixResolutionLabel(label, resolution, { colored = true } = {}) {
  const text = String(label ?? '');
  if (!colored) return text;
  return [resolutionLabel(resolution), text].filter(Boolean).join(' · ');
}

return { RESOLUTION_STYLES, resolutionStyle, resolutionLabel, prefixResolutionLabel };
})();

// This file is wrapped with the three shared, dependency-free modules by build.mjs.
var parseIndex = pasteModule.parseIndex;
var iteratePaste = pasteModule.iteratePaste;
var normalizePreferences = preferencesModule.normalizePreferences;
var selectVersions = preferencesModule.selectVersions;
var groupVersions = preferencesModule.groupVersions;
var describeLink = preferencesModule.describeLink;
var prefixResolutionLabel = resolutionModule.prefixResolutionLabel;

var MAX_PASTE_BYTES = 10000000;
var MAX_CACHE_BYTES = 64000000;
var MAX_RESPONSE_BYTES = 64000000;
var MAX_TOTAL_PASTE_BYTES = 48 * 1024 * 1024;
var CACHE_TTL_MS = 12 * 60 * 60 * 1000;
var memoryCatalog = null;
var calls = Promise.resolve();

function localError(message) {
  var error = new Error(message);
  error.name = 'AlkoscanLocalError';
  return error;
}

function byteLength(text) {
  var bytes = 0;
  for (var i = 0; i < text.length; i++) {
    var code = text.charCodeAt(i);
    if (code < 128) bytes++;
    else if (code < 2048) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) { bytes += 4; i++; }
    else bytes += 3;
  }
  return bytes;
}

function plain(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function id(value) { return typeof value === 'string' && /^[A-Za-z0-9_-]{4,100}$/.test(value); }
function secret(value, required) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.length > 16384 || /[\u0000-\u001f\u007f]/.test(value)) throw localError('Profil Alkoscan invalide.');
  var normalized = value.trim();
  if (required && !normalized) throw localError('Connectez AllDebrid dans le profil Alkoscan.');
  return normalized;
}

function readProfile() {
  var raw = globalThis.ALKOSCAN_PROFILE;
  var bridge = globalThis.ALKOSCAN_CACHE;
  if (!plain(raw) || !bridge || typeof bridge.read !== 'function' || typeof bridge.write !== 'function') {
    throw localError('Version Full adaptée Alkoscan requise : profil et cache natifs indisponibles.');
  }
  if (raw.version !== 1 || Object.keys(raw).some(key => !['version', 'indexPastes', 'pastes', 'preferences', 'allDebridApiKey', 'pasteApiKey', 'maxStreams'].includes(key))) throw localError('Profil Alkoscan invalide.');
  try { if (byteLength(JSON.stringify(raw)) > 16384) throw new Error('size'); }
  catch (_) { throw localError('Profil Alkoscan trop volumineux.'); }
  var indexes = raw.indexPastes === undefined ? [] : raw.indexPastes;
  var pastes = raw.pastes === undefined ? [] : raw.pastes;
  if (!Array.isArray(indexes) || indexes.length > 32 || indexes.some(value => !id(value)) || !Array.isArray(pastes) || pastes.length > 128) throw localError('Sources du profil Alkoscan invalides.');
  var normalized = [];
  var seen = new Set();
  for (var source of pastes) {
    if (!plain(source) || Object.keys(source).some(key => !['id', 'name'].includes(key)) || !id(source.id) || source.name !== undefined && (typeof source.name !== 'string' || source.name.length > 200 || /[\u0000-\u001f\u007f]/.test(source.name))) throw localError('Sources du profil Alkoscan invalides.');
    if (!seen.has(source.id)) { seen.add(source.id); normalized.push({ id: source.id, name: source.name || source.id }); }
  }
  if (!indexes.length && !normalized.length) throw localError('Ajoutez un index ou un Paste au profil Alkoscan.');
  var maxStreams = raw.maxStreams === undefined ? 5 : raw.maxStreams;
  if (!Number.isInteger(maxStreams) || maxStreams < 1 || maxStreams > 5) throw localError('La limite du prototype est de une à cinq versions.');
  var preferences;
  try { preferences = normalizePreferences(raw.preferences); }
  catch (_) { throw localError('Préférences du profil Alkoscan invalides.'); }
  return { version: 1, indexPastes: Array.from(new Set(indexes)), pastes: normalized, preferences: preferences,
    allDebridApiKey: secret(raw.allDebridApiKey, true), pasteApiKey: secret(raw.pasteApiKey, false), maxStreams: maxStreams, bridge: bridge };
}

async function fingerprint(profile) {
  var value = JSON.stringify({ version: 1, indexPastes: profile.indexPastes, pastes: profile.pastes, pasteApiKey: profile.pasteApiKey });
  try {
    if (globalThis.crypto && globalThis.crypto.subtle && typeof globalThis.crypto.subtle.digest === 'function' && typeof TextEncoder === 'function') {
      var buffer = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
      var hex = Array.from(new Uint8Array(buffer)).map(byte => byte.toString(16).padStart(2, '0')).join('');
      if (/^[a-f\d]{64}$/.test(hex)) return hex;
    }
  } catch (_) { /* A compatible native CryptoJS bridge may still be available. */ }
  try {
    if (globalThis.CryptoJS && typeof globalThis.CryptoJS.SHA256 === 'function') {
      var digest = String(globalThis.CryptoJS.SHA256(value));
      if (/^[a-f\d]{64}$/i.test(digest)) return digest.toLowerCase();
    }
  } catch (_) { /* Never retain or expose the credential-containing input. */ }
  throw localError('Le pont natif Alkoscan doit fournir SHA-256 pour son cache privé.');
}

function header(response, name) {
  try { return response.headers && typeof response.headers.get === 'function' ? response.headers.get(name) : null; }
  catch (_) { return null; }
}

async function request(url, options, maximum, service) {
  try {
    if (typeof globalThis.fetch !== 'function') throw new Error('fetch');
    var response = await globalThis.fetch(url, Object.assign({}, options || {}, { redirect: 'manual' }));
    if (!response || !Number.isInteger(response.status) || response.status < 200 || response.status >= 300 || response.redirected || response.url && response.url !== url) throw new Error('http');
    var declared = header(response, 'content-length');
    if (declared && /^\d+$/.test(declared) && Number(declared) > maximum) throw new Error('size');
    if (typeof response.text !== 'function') throw new Error('body');
    var text = await response.text();
    if (typeof text !== 'string' || byteLength(text) > maximum || text.includes('\u0000')) throw new Error('body');
    // The unadapted native fetch bridge appends this marker after truncation.
    if (text.endsWith('\n...[truncated]')) throw new Error('truncated');
    return text;
  } catch (_) { throw localError('Lecture ' + service + ' impossible. Réessayez depuis votre appareil.'); }
}

function parseJson(text, service) {
  try { return JSON.parse(text); }
  catch (_) { throw localError('Réponse ' + service + ' invalide.'); }
}

async function readPaste(pasteId, profile) {
  if (!profile.pasteApiKey) return { content: await request('https://paste.lesalkodiques.com/raw/' + pasteId, { headers: { Accept: 'text/plain' } }, MAX_PASTE_BYTES, 'AlkoPaste'), title: pasteId };
  var body = parseJson(await request('https://paste.lesalkodiques.com/api.php?action=get&id=' + encodeURIComponent(pasteId), { headers: { Accept: 'application/json', 'X-API-Key': profile.pasteApiKey } }, MAX_RESPONSE_BYTES, 'AlkoPaste'), 'AlkoPaste');
  if (!body || body.success !== true || !body.paste || body.paste.slug !== pasteId || typeof body.paste.content !== 'string' || byteLength(body.paste.content) > MAX_PASTE_BYTES || body.paste.content.includes('\u0000')) throw localError('Réponse AlkoPaste invalide.');
  return { content: body.paste.content, title: typeof body.paste.title === 'string' ? body.paste.title : pasteId };
}

function validateCache(raw, expected) {
  try {
    if (typeof raw !== 'string' || byteLength(raw) > MAX_CACHE_BYTES) return null;
    var cached = JSON.parse(raw);
    if (!plain(cached) || Object.keys(cached).some(key => !['version', 'fingerprint', 'generatedAt', 'records', 'sources'].includes(key)) || cached.version !== 1 || cached.fingerprint !== expected || !Number.isFinite(cached.generatedAt) || cached.generatedAt <= 0 || cached.generatedAt > Date.now() + 300000 || !Array.isArray(cached.records) || !Array.isArray(cached.sources) || cached.sources.length > 128 || !cached.sources.length) return null;
    if (cached.sources.some(source => !plain(source) || Object.keys(source).some(key => !['id', 'name'].includes(key)) || !id(source.id) || typeof source.name !== 'string' || source.name.length > 200)) return null;
    var identities = new Set();
    for (var record of cached.records) {
      if (!plain(record) || Object.keys(record).some(key => !['type', 'tmdbId', 'title', 'links'].includes(key)) || !['movie', 'series'].includes(record.type) || typeof record.tmdbId !== 'string' || !/^[1-9]\d*$/.test(record.tmdbId) || typeof record.title !== 'string' || !Array.isArray(record.links) || !record.links.length) return null;
      var identity = record.type + ':' + record.tmdbId;
      if (identities.has(identity)) return null;
      identities.add(identity);
      for (var link of record.links) {
        if (!plain(link) || Object.keys(link).some(key => !['key', 'quality', 'sizeGiB', 'season', 'episode', 'sourceName', 'sourceId'].includes(key)) || typeof link.key !== 'string' || !/^[A-Za-z0-9_-]{1,4096}$/.test(link.key) || typeof link.quality !== 'string' || typeof link.sourceName !== 'string' || typeof link.sourceId !== 'string' || !cached.sources.some(source => source.id === link.sourceId) || !(link.sizeGiB === null || typeof link.sizeGiB === 'number' && Number.isFinite(link.sizeGiB) && link.sizeGiB >= 0)) return null;
        if (record.type === 'movie' ? link.season !== null || link.episode !== null : !Number.isSafeInteger(link.season) || link.season < 0 || !Number.isSafeInteger(link.episode) || link.episode < 1) return null;
      }
    }
    return cached;
  } catch (_) { return null; }
}

async function downloadCatalog(profile, hash) {
  var sources = new Map(profile.pastes.map(source => [source.id, source]));
  var total = 0;
  for (var indexId of profile.indexPastes) {
    var index = await readPaste(indexId, profile);
    total += byteLength(index.content);
    if (total > MAX_TOTAL_PASTE_BYTES) throw localError('Catalogue trop volumineux pour le prototype local.');
    var entries;
    try { entries = parseIndex(index.content); }
    catch (_) { throw localError('Un index Alkoscan possède un format invalide.'); }
    for (var entry of entries) if (!sources.has(entry.id)) sources.set(entry.id, entry);
    if (sources.size > 128) throw localError('Le prototype accepte au maximum 128 Pastes distincts.');
  }
  if (!sources.size) throw localError('Aucune source Paste à charger.');
  var records = new Map();
  var seen = new Map();
  var safeSources = [];
  for (var source of sources.values()) {
    var text = await readPaste(source.id, profile);
    total += byteLength(text.content);
    if (total > MAX_TOTAL_PASTE_BYTES) throw localError('Catalogue trop volumineux pour le prototype local.');
    var sourceName = String(source.name || text.title || source.id).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200);
    safeSources.push({ id: source.id, name: sourceName });
    try {
      for (var row of iteratePaste(text.content, { sourceId: source.id, sourceName: sourceName })) {
        var identity = row.type + ':' + row.tmdbId;
        var record = records.get(identity);
        if (!record) { record = { type: row.type, tmdbId: row.tmdbId, title: row.title, links: [] }; records.set(identity, record); seen.set(identity, new Set()); }
        var known = seen.get(identity);
        for (var link of row.links) {
          var linkId = String(row.season) + ':' + String(link.episode) + ':' + link.key;
          if (!known.has(linkId)) {
            known.add(linkId);
            record.links.push({ key: link.key, quality: link.quality, sizeGiB: link.sizeGiB, season: row.season, episode: link.episode, sourceName: sourceName, sourceId: source.id });
          }
        }
      }
    } catch (_) { throw localError('Une source Paste possède un format invalide.'); }
  }
  return { version: 1, fingerprint: hash, generatedAt: Date.now(), records: Array.from(records.values()), sources: safeSources };
}

async function catalogFor(profile) {
  var hash = await fingerprint(profile);
  var prior = memoryCatalog && memoryCatalog.fingerprint === hash ? memoryCatalog : null;
  if (!prior) {
    try { prior = validateCache(profile.bridge.read(), hash); }
    catch (_) { /* Cache absent or temporarily unreadable, use the normal loader. */ }
  }
  if (prior && Date.now() - prior.generatedAt < CACHE_TTL_MS) { memoryCatalog = prior; return prior; }
  try {
    var next = await downloadCatalog(profile, hash);
    var raw = JSON.stringify(next);
    if (byteLength(raw) > MAX_CACHE_BYTES) throw localError('Catalogue trop volumineux pour le cache local.');
    try { profile.bridge.write(raw); } catch (_) { /* Keep serving the complete in-memory generation. */ }
    memoryCatalog = next;
    return next;
  } catch (error) {
    if (prior) { memoryCatalog = prior; return prior; }
    if (error && error.name === 'AlkoscanLocalError') throw error;
    throw localError('Chargement du catalogue Alkoscan impossible.');
  }
}

function playbackUrl(value) {
  if (typeof value !== 'string' || value.length > 16384 || /[\u0000-\u0020\u007f]/.test(value)) return null;
  // Nuvio's URL shim exposes no username/password and retains the original href.
  // Validate the authority before parsing instead of trusting missing fields.
  var address = /^(https?):\/\/([^\/?#]+)(?:[\/?#]|$)/i.exec(value);
  if (!address || /[@\\]/.test(address[2])) return null;
  var authority = /^(\[[a-f\d:.]+\]|[a-z\d](?:[a-z\d.-]*[a-z\d.])?)(?::(\d{1,5}))?$/i.exec(address[2]);
  if (!authority) return null;
  var protocol = address[1].toLowerCase() + ':';
  var hostname = authority[1].replace(/^\[|\]$/g, '').toLowerCase();
  var port = authority[2] === undefined ? '' : String(Number(authority[2]));
  if (port && (Number(port) < 1 || Number(port) > 65535)) return null;
  if (['alldebrid.com', 'www.alldebrid.com'].includes(hostname.replace(/\.$/, ''))) return null;
  try {
    var url = new URL(value);
    if (url.protocol !== protocol || typeof url.hostname !== 'string' || url.hostname.replace(/^\[|\]$/g, '').toLowerCase() !== hostname || typeof url.port !== 'string') return null;
    // Ktor omits an explicit default port; java.net.URL retains it.
    if (url.port !== port && !(url.port === '' && port === (protocol === 'https:' ? '443' : '80'))) return null;
    return value;
  } catch (_) { return null; }
}

async function unlock(link, profile) {
  var response = parseJson(await request('https://api.alldebrid.com/v4/link/unlock', {
    method: 'POST', headers: { Accept: 'application/json', Authorization: 'Bearer ' + profile.allDebridApiKey, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'link=' + encodeURIComponent('https://alldebrid.com/f/' + link.key) + '&agent=AlkoscanNuvioLocal',
  }, 1000000, 'AllDebrid'), 'AllDebrid');
  var url = response && response.status === 'success' && response.data ? playbackUrl(response.data.link) : null;
  if (!url) throw localError('AllDebrid n’a pas fourni de lien vidéo disponible.');
  return url;
}

async function resolveImdbId(type, identity) {
  var response = parseJson(await request('https://v3-cinemeta.strem.io/meta/' + type + '/' + identity + '.json', {
    headers: { Accept: 'application/json' },
  }, 1000000, 'Cinemeta'), 'Cinemeta');
  var meta = response && response.meta;
  if (!plain(meta) || meta.id !== identity || meta.type !== type || meta.imdb_id !== undefined && meta.imdb_id !== identity || !Number.isSafeInteger(meta.moviedb_id) || !/^[1-9]\d{0,9}$/.test(String(meta.moviedb_id))) return null;
  return String(meta.moviedb_id);
}

async function run(tmdbId, mediaType, season, episode) {
  var profile = readProfile();
  var type = mediaType === 'movie' ? 'movie' : mediaType === 'tv' || mediaType === 'series' ? 'series' : null;
  var identity = typeof tmdbId === 'number' ? String(tmdbId) : tmdbId;
  if (!type || typeof identity !== 'string' || !/^(?:[1-9]\d{0,9}|tt\d{7,10})$/.test(identity)) throw localError('Identifiant TMDb/IMDb ou type de média invalide.');
  if (type === 'series' && (!Number.isSafeInteger(season) || season < 0 || !Number.isSafeInteger(episode) || episode < 1)) return [];
  if (/^tt/.test(identity)) {
    identity = await resolveImdbId(type, identity);
    if (!identity) return [];
  }
  var catalog = await catalogFor(profile);
  var record = catalog.records.find(row => row.type === type && row.tmdbId === identity);
  if (!record) return [];
  var links = record.links.filter(link => type === 'movie' || link.season === season && link.episode === episode);
  var anime = links.some(link => /manga|anim[eé]/i.test(link.sourceName));
  var selected = selectVersions(links, profile.preferences, { anime: anime });
  var groups = groupVersions(selected, profile.preferences);
  var chosen = profile.preferences.displayMode === 'direct' ? groups.slice(0, 1).map(group => ({ group: group, link: group.links[0] }))
    : groups.slice(0, profile.maxStreams).map(group => ({ group: group, link: group.links[0] }));
  var streams = [];
  for (var candidate of chosen) {
    try {
      var url = await unlock(candidate.link, profile);
      var tags = describeLink(candidate.link);
      var label = profile.preferences.displayMode === 'direct' ? 'Alkoscan · Lecture directe'
        : profile.preferences.displayMode === 'resolution' ? profile.preferences.colorResolutions ? 'Alkoscan' : 'Alkoscan · ' + resolutionModule.resolutionLabel(tags.resolution, { colored: false })
          : 'Alkoscan · ' + (tags.sourceLabel || 'Source Paste');
      var name = prefixResolutionLabel(label, tags.resolution, { colored: profile.preferences.colorResolutions });
      var title = profile.preferences.displayMode === 'detailed' ? [record.title, candidate.link.quality, candidate.link.sourceName].filter(Boolean).join('\n') : candidate.group.label;
      streams.push({ name: name, title: title, url: url, quality: tags.resolution === 'unknown' ? 'auto' : Number(tags.resolution), type: 'direct' });
    } catch (_) {
      if (profile.preferences.displayMode === 'direct') throw localError('Le premier lien AllDebrid n’est pas disponible.');
    }
  }
  if (chosen.length && !streams.length) throw localError('Aucun lien vidéo AllDebrid n’est actuellement disponible.');
  return streams;
}

function getStreams(tmdbId, mediaType, season, episode) {
  var task = calls.then(() => run(tmdbId, mediaType, season, episode));
  calls = task.catch(() => {});
  return task;
}

module.exports = { getStreams: getStreams };

})();

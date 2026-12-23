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

export const DEFAULT_PREFERENCES = Object.freeze({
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
export function normalizePreferences(raw = {}) {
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
export function describeLink(link) {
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
export function selectVersions(links, rawPreferences = {}, { anime = false } = {}) {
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
export function groupVersions(links, rawPreferences = {}) {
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

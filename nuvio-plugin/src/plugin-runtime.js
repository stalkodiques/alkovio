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

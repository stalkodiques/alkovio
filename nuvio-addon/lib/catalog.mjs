import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { iteratePaste, parseIndex } from './paste.mjs';
import { createCatalogCache, catalogFingerprint } from './catalog-cache.mjs';

const MAX_SOURCES = 128;
const MAX_INDEXES = 32;
const MAX_CONTENT_BYTES = 10_000_000;
const MAX_CATALOG_BYTES = MAX_SOURCES * MAX_CONTENT_BYTES;
const SEARCH_LABEL = Symbol('searchLabel');

async function boundedFile(path) {
  const stream = createReadStream(path, { end: MAX_CONTENT_BYTES });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, content = '';
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > MAX_CONTENT_BYTES) throw new Error('size');
    content += decoder.decode(chunk, { stream: true });
  }
  return content + decoder.decode();
}

const GENRES = new Map(Object.entries({
  12: 'Aventure', 14: 'Fantastique', 16: 'Animation', 18: 'Drame', 27: 'Horreur',
  28: 'Action', 35: 'Comédie', 36: 'Histoire', 37: 'Western', 53: 'Thriller',
  80: 'Crime', 99: 'Documentaire', 878: 'Science-fiction', 9648: 'Mystère',
  10402: 'Musique', 10749: 'Romance', 10751: 'Familial', 10752: 'Guerre',
  10759: 'Action & Aventure', 10762: 'Enfants', 10763: 'Actualités',
  10764: 'Réalité', 10765: 'Science-fiction & Fantastique', 10766: 'Feuilleton',
  10767: 'Talk-show', 10768: 'Guerre & Politique', 10770: 'Téléfilm',
}));

function fold(value) {
  const plain = String(value).normalize('NFD').replace(/\p{M}/gu, '');
  return /^[\x00-\x7F]*$/.test(plain) ? plain.toLowerCase() : plain.toLocaleLowerCase('fr');
}

// The whole window is already available. Compare identities, order, effective
// names and exact JS text without retaining the source bodies between refreshes.
function windowSignature(sources, texts) {
  const hash = createHash('sha256');
  for (const [i, source] of sources.entries()) {
    const { content, title } = texts[i];
    const name = source.name || title || 'Paste';
    if (typeof name !== 'string') return null;
    const header = JSON.stringify([source.remote, canonicalSourceIdentity(source),
      source.remote ? source.id : source.path, name, content.length]);
    hash.update(header, 'utf16le').update(content, 'utf16le');
  }
  return hash.digest('hex');
}
const unique = values => [...new Set(values.filter(Boolean))];
const itemId = (type, id) => `${type}:${id}`;

class CatalogFailure extends Error {
  constructor(stage, source, message, line = null) {
    super(`Chargement du catalogue impossible. ${message}`);
    this.diagnostic = { stage, source, line, message };
  }
}

function parseLine(error) {
  // Only a parser's leading numeric line marker is kept; never expose its text.
  const number = /^Ligne ([1-9]\d{0,7})\s*:/.exec(typeof error?.message === 'string' ? error.message : '')?.[1];
  return number ? Number(number) : null;
}

function safeText(value, maxLength = 4000) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, maxLength) : '';
}

function genreLabels(values) {
  return unique(values.map(value => GENRES.get(String(value)) || (/^\d+$/.test(String(value)) ? '' : safeText(value, 120))));
}

function preview(item) {
  const meta = { id: `alkoscan:${item.tmdbId}`, type: item.type, name: item.title };
  if (item.year) meta.releaseInfo = item.year;
  return meta;
}

function linkIdentity(link, season) { return `${season ?? ''}:${link.episode ?? ''}:${link.key}`; }

function mergeRecords(records, items, seenLinks) {
  const byType = new Map();
  for (const record of records) {
    const identity = itemId(record.type, record.tmdbId);
    let item = items.get(identity);
    if (!item) {
      item = {
        type: record.type, tmdbId: String(record.tmdbId), title: record.title,
        year: record.year || '', groups: [], cast: [], director: [], genres: [], links: [], [SEARCH_LABEL]: null,
      };
      items.set(identity, item);
    }
    // Keep references in the order of this source, even for shared links.
    if (!byType.has(item.type)) byType.set(item.type, new Set());
    byType.get(item.type).add(item);
    for (const field of ['groups', 'cast', 'director', 'genres']) {
      const values = record[field];
      if (!values.length) continue;
      if (!item[field].length && values.length === 1 && values[0]) item[field] = [values[0]];
      else item[field] = unique(item[field].concat(values));
    }
    if (!item.year && record.year) item.year = record.year;
    for (const link of record.links) {
      const season = record.type === 'series' ? record.season : null;
      // Most titles have a single link. Allocate the deduplication index only
      // when a second version is actually encountered, including across sources.
      if (item.links.length) {
        let keys = seenLinks.get(identity);
        if (!keys) {
          const first = item.links[0];
          keys = new Set([linkIdentity(first, first.season)]);
          seenLinks.set(identity, keys);
        }
        const key = linkIdentity(link, season);
        if (keys.has(key)) continue;
        keys.add(key);
      }
      item.links.push({ ...link, season, sourceId: record.sourceId, sourceName: record.sourceName });
    }
  }
  return byType;
}

function canonicalSourceIdentity(source) {
  if (source.remote) return source.id;
  const path = resolve(source.path);
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

function sourceCatalogs(sources, groups) {
  const definitions = [];
  const memberships = new Map();
  for (const [position, source] of sources.entries()) {
    const { byType, name } = groups[position];
    const identity = canonicalSourceIdentity(source);
    const sourceName = safeText(name || `Paste ${position + 1}`, 200);
    for (const type of ['movie', 'series']) {
      if (!byType.has(type)) continue;
      // Include kind and media namespace; names and positions never affect IDs.
      const canonical = JSON.stringify([source.remote ? 'paste' : 'file', identity, type]);
      const id = `paste-${createHash('sha256').update(canonical).digest('hex')}`;
      definitions.push({ id, type, sourceName });
      memberships.set(id, byType.get(type));
    }
  }
  const nameTypes = new Map();
  for (const definition of definitions) {
    const name = fold(definition.sourceName).trim();
    if (!nameTypes.has(name)) nameTypes.set(name, new Set());
    nameTypes.get(name).add(definition.type);
  }
  return {
    definitions: definitions.map(({ id, type, sourceName }) => {
      const ambiguous = nameTypes.get(fold(sourceName).trim()).size > 1;
      const label = ambiguous ? `${type === 'movie' ? 'Films' : 'Séries'} · ${sourceName}` : sourceName;
      return { id, type, name: `Alkoscan — ${label}` };
    }),
    memberships,
  };
}

async function mapLimited(values, concurrency, callback) {
  const output = new Array(values.length);
  let cursor = 0;
  let failure;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (!failure && cursor < values.length) {
      const index = cursor++;
      try { output[index] = await callback(values[index], index); }
      catch (error) { failure = error; }
    }
  }));
  if (failure) throw failure;
  return output;
}

/** Load the whole configured library atomically, retaining only an earlier complete snapshot on failure. */
export function createCatalog(config, clients, { readFileImpl = boundedFile, now = Date.now, onWarning = () => {},
  maxCatalogBytes = Number(process.env.ALKOSCAN_NUVIO_MAX_BYTES || MAX_CATALOG_BYTES),
  cachePath, cacheStore = cachePath ? createCatalogCache(cachePath) : null,
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout,
} = {}) {
  if (!Number.isSafeInteger(maxCatalogBytes) || maxCatalogBytes < 1 || maxCatalogBytes > MAX_CATALOG_BYTES) {
    throw new Error('Budget cumulé des Pastes invalide (1 à 1 280 000 000 octets).');
  }
  const refreshMs = Math.max(1000, (config.refreshSeconds ?? 43200) * 1000);
  const retryMs = 30_000;
  const pageSize = Math.max(1, Math.min(200, config.pageSize ?? 100));
  let current = null;
  let currentSignature = null;
  let currentDefinitions = [];
  let currentMemberships = new Map();
  let currentByIdentity = new Map();
  let expiresAt = 0;
  let loading = null;
  let sourceCount = 0;
  let lastLoadedAt = null;
  let lastError = null;
  let restored = null;
  let restorationDone = !cacheStore;
  let timer = null;
  let closed = false;
  let saving = Promise.resolve();
  let writing = false;
  let pendingSave = null;
  let cacheState = cacheStore ? 'empty' : 'disabled';
  let fingerprint = null;
  try { if (cacheStore) fingerprint = catalogFingerprint(config, { maxCatalogBytes }); } catch { /* Invalid config is diagnosed by the regular loader. */ }
  const detailsCache = new Map();

  function status() {
    let state = 'idle';
    if (loading) state = 'loading';
    else if (current) state = lastError || now() >= expiresAt ? 'stale' : 'ready';
    else if (lastError) state = 'error';
    return {
      state,
      titles: current?.length ?? 0,
      sources: sourceCount,
      lastLoadedAt,
      nextRefreshAt: expiresAt || null,
      refreshing: Boolean(loading && current),
      cacheState,
      error: lastError ? { ...lastError } : null,
    };
  }

  function warn() {
    // Upstream errors can include credentials, source codes or private URLs.
    try { onWarning('Actualisation des pastes impossible ; le dernier catalogue complet est conservé.'); }
    catch { /* Logging must not invalidate an otherwise usable snapshot. */ }
  }

  function schedule() {
    if (timer !== null) clearTimeoutImpl(timer);
    timer = null;
    if (closed || !current) return;
    timer = setTimeoutImpl(() => {
      timer = null;
      if (!closed) void refresh().catch(() => {});
    }, Math.max(1, expiresAt - now()));
    timer?.unref?.();
  }

  function restore() {
    if (!restored) restored = (async () => {
      if (!cacheStore || !fingerprint || closed) return;
      const cached = await cacheStore.load(fingerprint).catch(() => null);
      if (closed || !cached || cached.generatedAt > now() + 300_000) return;
      current = cached.items;
      for (const item of current) item[SEARCH_LABEL] = null;
      currentSignature = cached.signature;
      currentDefinitions = cached.definitions;
      currentMemberships = cached.memberships;
      currentByIdentity = new Map(current.map(item => [itemId(item.type, item.tmdbId), item]));
      sourceCount = cached.sourceCount;
      lastLoadedAt = cached.generatedAt;
      expiresAt = lastLoadedAt + refreshMs;
      cacheState = 'restored';
      schedule();
    })().finally(() => { restorationDone = true; });
    return restored;
  }

  function persist() {
    if (!cacheStore || !fingerprint || closed) return;
    cacheState = 'saving';
    pendingSave = { fingerprint, generatedAt: lastLoadedAt, signature: currentSignature,
      sourceCount, items: current, definitions: currentDefinitions, memberships: currentMemberships };
    if (writing) return;
    writing = true;
    saving = (async () => {
      // While an older generation is being written, retain only the newest
      // pending generation; repeated manual refreshes cannot queue whole copies.
      while (pendingSave) {
        const snapshot = pendingSave;
        pendingSave = null;
        let saved = false;
        try { saved = await cacheStore.save(snapshot); } catch { /* The in-memory generation stays usable. */ }
        cacheState = pendingSave ? 'saving' : saved ? 'saved' : 'unavailable';
      }
      writing = false;
    })();
  }

  async function load() {
    const remote = new Map();
    const addRemote = source => {
      const normalized = typeof source === 'string' ? { id: source } : source;
      if (!normalized?.id || typeof normalized.id !== 'string') throw new CatalogFailure('configuration', null, 'Une source Paste est mal configurée.');
      if (!remote.has(normalized.id)) remote.set(normalized.id, { ...normalized });
    };
    for (const source of config.pastes || []) addRemote(source);
    const configuredIndexes = config.indexPastes === undefined
      ? (config.indexPaste ? [config.indexPaste] : []) : config.indexPastes;
    if (!Array.isArray(configuredIndexes) || configuredIndexes.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{4,100}$/.test(id))) {
      throw new CatalogFailure('configuration', null, 'La liste des index Paste est mal configurée.');
    }
    const indexes = [...new Set(configuredIndexes)];
    if (indexes.length > MAX_INDEXES) throw new CatalogFailure('configuration', null, 'Le catalogue accepte au maximum 32 index Paste.');
    for (const [position, id] of indexes.entries()) {
      const ordinal = indexes.length > 1 ? position + 1 : null;
      let index;
      try { index = await clients.readPaste(id); }
      catch { throw new CatalogFailure('index', ordinal, 'Lecture de l’index Paste impossible.'); }
      try {
        if (typeof index.content !== 'string' || Buffer.byteLength(index.content, 'utf8') > MAX_CONTENT_BYTES) throw new Error('index');
        for (const source of parseIndex(index.content)) addRemote(source);
      } catch (error) {
        throw new CatalogFailure('index', ordinal, 'Le format de l’index Paste est invalide.', parseLine(error));
      }
    }
    const sources = [...remote.values()].map(source => ({ ...source, remote: true }));
    const filePaths = new Set();
    for (const file of config.files || []) {
      const source = typeof file === 'string' ? { path: file } : file;
      if (!source?.path || typeof source.path !== 'string') throw new CatalogFailure('configuration', null, 'Un fichier Paste est mal configuré.');
      const identity = canonicalSourceIdentity({ ...source, remote: false });
      if (filePaths.has(identity)) continue;
      filePaths.add(identity);
      sources.push({ ...source, remote: false });
    }
    if (!current) sourceCount = sources.length;
    if (sources.length > MAX_SOURCES) throw new CatalogFailure('configuration', null, 'Le catalogue accepte au maximum 128 sources Paste.');
    if (!sources.length) throw new CatalogFailure('configuration', null, 'Aucune source Paste n’est configurée.');
    const byIdentity = new Map(), seenLinks = new Map(), groups = [];
    let totalBytes = 0, signature = null;
    async function readSource(source, position) {
      try {
        const paste = source.remote
          ? await clients.readPaste(source.id)
          : { content: await readFileImpl(source.path, 'utf8'), title: source.name || 'Paste local' };
        const bytes = typeof paste.content === 'string' ? Buffer.byteLength(paste.content, 'utf8') : Infinity;
        if (bytes > MAX_CONTENT_BYTES) {
          throw new CatalogFailure('read', position + 1, 'Le contenu d’un Paste est absent ou dépasse la taille autorisée.');
        }
        totalBytes += bytes;
        if (totalBytes > maxCatalogBytes) {
          throw new CatalogFailure('read', position + 1, 'Le catalogue dépasse le budget cumulé des Pastes.');
        }
        return paste;
      } catch (error) {
        if (error instanceof CatalogFailure) throw error;
        throw new CatalogFailure('read', position + 1, 'Lecture d’une source Paste impossible.');
      }
    }

    // Only the current window holds raw texts. Merge in configuration order
    // into an isolated draft. A failed parse can never modify the live snapshot.
    for (let start = 0; start < sources.length; start += 4) {
      const window = sources.slice(start, start + 4);
      const texts = await mapLimited(window, 4, (source, i) => readSource(source, start + i));
      // Larger catalogs still merge progressively so we never retain more
      // than four source texts. Always validate reads and budgets first.
      if (sources.length === window.length) {
        signature = windowSignature(window, texts);
        if (signature && signature === currentSignature && current) {
          return { items: current, definitions: currentDefinitions, memberships: currentMemberships,
            byIdentity: currentByIdentity, signature, sourceCount: sources.length };
        }
      }
      for (const [i, source] of window.entries()) {
        const name = source.name || texts[i].title || 'Paste';
        try {
          const records = iteratePaste(texts[i].content, {
            sourceId: source.remote ? source.id : source.path, sourceName: name,
          });
          groups.push({ byType: mergeRecords(records, byIdentity, seenLinks), name });
          texts[i] = null;
        } catch (error) {
          throw new CatalogFailure('parse', start + i + 1, 'Le format d’une source Paste est invalide.', parseLine(error));
        }
      }
    }
    seenLinks.clear();
    const { definitions, memberships } = sourceCatalogs(sources, groups);
    const items = [...byIdentity.values()];
    return { items, definitions, memberships, byIdentity, signature, sourceCount: sources.length };
  }

  async function refresh() {
    if (!restorationDone) await restore();
    if (closed) return current ?? [];
    if (!loading) {
      loading = (async () => {
        try {
          const next = await load();
          if (closed) return current ?? [];
          current = next.items;
          currentSignature = next.signature;
          currentDefinitions = next.definitions;
          currentMemberships = next.memberships;
          currentByIdentity = next.byIdentity;
          sourceCount = next.sourceCount;
          lastLoadedAt = now();
          lastError = null;
          expiresAt = lastLoadedAt + refreshMs;
          persist();
          return current;
        } catch (error) {
          const failure = error instanceof CatalogFailure ? error
            : new CatalogFailure('configuration', null, 'Vérifiez la configuration des sources Paste.');
          lastError = { ...failure.diagnostic };
          expiresAt = now() + retryMs;
          if (!current) throw failure;
          warn();
          return current;
        } finally {
          loading = null;
          schedule();
        }
      })();
    }
    return loading;
  }

  async function snapshot() {
    if (!restorationDone) await restore();
    if (current) {
      // Searches always use the complete in-memory generation. A due refresh
      // starts in the background, including the first query after a restart.
      if (!closed && now() >= expiresAt) void refresh().catch(() => {});
      return current;
    }
    if (closed) return [];
    if (lastError && now() < expiresAt) throw new CatalogFailure(lastError.stage, lastError.source, lastError.message, lastError.line);
    return refresh();
  }

  async function close() {
    closed = true;
    if (timer !== null) clearTimeoutImpl(timer);
    timer = null;
    await restored?.catch(() => {});
    await loading?.catch(() => {});
    await saving;
  }

  async function find(type, tmdbId) {
    await snapshot();
    return currentByIdentity.get(itemId(type, String(tmdbId))) || null;
  }

  async function catalogs() {
    await snapshot();
    return currentDefinitions.map(definition => ({ ...definition }));
  }

  async function catalog(type, { search = '', skip = 0, catalogId = 'alkoscan' } = {}) {
    const query = fold(search).trim();
    const offset = Number.isSafeInteger(skip) && skip >= 0 ? skip : 0;
    await snapshot();
    const members = catalogId === 'alkoscan' ? null : currentMemberships.get(catalogId);
    if (catalogId !== 'alkoscan' && !members) return [];
    const page = [];
    let skipped = 0;
    for (const item of members ?? current) {
      if (item.type !== type) continue;
      if (query) {
        // Load labels once per generation, and only for the rows that a
        // text search visits. Paging without a query needs no label index.
        const label = item[SEARCH_LABEL] ?? fold([item.title, item.year, item.groups.join(' ')].join(' '));
        if (item[SEARCH_LABEL] === null && !Object.isFrozen(item)) item[SEARCH_LABEL] = label;
        if (!label.includes(query)) continue;
      }
      if (skipped++ < offset) continue;
      page.push(preview(item));
      if (page.length === pageSize) break;
    }
    return page;
  }

  async function detailsFor(type, tmdbId) {
    if (!clients.details) return null;
    const identity = itemId(type, tmdbId);
    const cached = detailsCache.get(identity);
    if (cached && now() < cached.expiresAt) return cached.promise;
    const pending = { expiresAt: now() + 60 * 60 * 1000 };
    pending.promise = Promise.resolve().then(() => clients.details(type, tmdbId)).then(details => {
      if (!details || typeof details !== 'object') return null;
      const result = {};
      if (details.overview) result.description = safeText(details.overview);
      for (const [field, raw, size] of [['poster', details.poster_path, 'w500'], ['background', details.backdrop_path, 'w1280']]) {
        if (typeof raw === 'string' && /^\/[A-Za-z0-9._-]+$/.test(raw)) result[field] = 'https://image.tmdb.org/t/p/' + size + raw;
      }
      if (Array.isArray(details.genres)) {
        const labels = details.genres.map(genre => safeText(genre?.name, 120)).filter(Boolean);
        if (labels.length) result.genres = unique(labels);
      }
      return result;
    }).catch(() => {
      pending.expiresAt = now() + retryMs;
      return null;
    });
    detailsCache.set(identity, pending);
    // Keep an optional metadata cache bounded independently of library size.
    if (detailsCache.size > 1000) detailsCache.delete(detailsCache.keys().next().value);
    return pending.promise;
  }

  async function meta(type, tmdbId) {
    const item = await find(type, tmdbId);
    if (!item) return null;
    const result = preview(item);
    result.genres = genreLabels(item.genres);
    result.cast = item.cast;
    result.director = item.director;
    const details = await detailsFor(type, tmdbId);
    if (details) {
      Object.assign(result, details);
      if (details.genres) result.genres = details.genres.slice();
    }
    if (!result.description) result.description = ['Disponible dans les pastes Alkoscan.', ...item.groups].join('\n');
    if (type === 'series') {
      const episodes = new Map();
      for (const link of item.links) {
        if (!Number.isSafeInteger(link.season) || !Number.isSafeInteger(link.episode)) continue;
        const key = `${link.season}:${link.episode}`;
        episodes.set(key, {
          id: `alkoscan:${item.tmdbId}:${key}`, title: `Épisode ${link.episode}`,
          season: link.season, episode: link.episode,
        });
      }
      result.videos = [...episodes.values()].sort((a, b) => a.season - b.season || a.episode - b.episode);
    }
    return result;
  }

  async function poster(type, tmdbId) {
    if (!await find(type, tmdbId)) return null;
    return (await detailsFor(type, tmdbId))?.poster ?? null;
  }

  return { snapshot, refresh, close, find, catalog, catalogs, meta, poster, status };
}

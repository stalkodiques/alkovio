import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';
import { loadConfig, defaultConfigPath } from './lib/config.mjs';
import { createClients } from './lib/clients.mjs';
import { createCatalog } from './lib/catalog.mjs';
import { normalizePreferences, selectVersions, groupVersions, describeLink } from './lib/preferences.mjs';
import { prefixResolutionLabel } from './lib/resolution-style.mjs';

const TYPES = ['movie', 'series'];
const safeEqual = (a, b) => {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

export function manifest(config, sourceCatalogs = null) {
  return {
    id: 'fr.alkoscan.pastes', version: '1.3.0', name: 'Alkoscan Pastes',
    description: 'Vos Pastes Alkoscan : films, séries et lecture avec AllDebrid.',
    types: TYPES,
    resources: [
      'catalog',
      { name: 'meta', types: TYPES, idPrefixes: ['alkoscan:'] },
      { name: 'stream', types: TYPES, idPrefixes: ['alkoscan:', 'tmdb:', 'tt'] },
    ],
    catalogs: (sourceCatalogs ?? TYPES.map(type => ({
      type, id: 'alkoscan', name: type === 'movie' ? 'Alkoscan — Films' : 'Alkoscan — Séries',
    }))).map(catalog => ({
      ...catalog,
      extra: [{ name: 'search', isRequired: false }, { name: 'skip', isRequired: false }],
    })),
    behaviorHints: { configurable: false, configurationRequired: false },
  };
}

function send(response, status, value, head = false) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(head ? undefined : JSON.stringify(value));
}

function parseVideoId(type, raw) {
  if (type === 'movie') return { id: raw, season: null, episode: null };
  const match = /^(.*):(\d{1,5}):(\d{1,5})$/.exec(raw);
  if (!match || Number(match[3]) < 1) return null;
  return { id: match[1], season: Number(match[2]), episode: Number(match[3]) };
}

function originFor(request, config) {
  if (config.publicUrl) return config.publicUrl;
  // X-Forwarded-* is deliberately ignored: set publicUrl for a reverse proxy.
  const host = request.headers.host;
  if (typeof host !== 'string' || !/^[a-zA-Z0-9.[\]:_-]+$/.test(host)) throw new Error('Adresse HTTP invalide.');
  return `http://${host}`;
}

export function createAddonServer(config, dependencies = {}) {
  const clients = dependencies.clients ?? createClients(config);
  const warn = dependencies.onWarning ?? (() => console.error('Une source est indisponible ; dernier catalogue conservé, nouvelle tentative prochainement.'));
  const catalog = dependencies.catalog ?? createCatalog(config, clients, { onWarning: warn });
  let preferences = normalizePreferences(config.preferences);
  function availableLinks(item, season, episode) {
    const links = item.links.filter(link => item.type === 'movie' || (link.season === season && link.episode === episode));
    const anime = links.some(link => /manga|anim[eé]/i.test(link.sourceName ?? ''));
    return selectVersions(links, preferences, { anime });
  }
  function report(event) {
    // Events contain only our own categories/counts, never request URLs or keys.
    try { dependencies.onEvent?.(event); } catch { /* Diagnostics cannot stop playback. */ }
  }
  const sign = payload => createHmac('sha256', config.accessToken).update(payload).digest('base64url');
  let unlockQueue = Promise.resolve();
  const pendingUnlocks = new Map();
  const recentUnlocks = new Map();
  // Keep the worker serial. Each viewer has its own deadline, while a shared
  // request is cancelled only after the last viewer leaves.
  const queueLimit = dependencies.queueLimit ?? 64;
  const playbackTimeoutMs = dependencies.playbackTimeoutMs ?? 2 * (config.requestTimeoutMs ?? 15_000);
  async function unlock(key, signal) {
    signal.throwIfAborted();
    const cached = recentUnlocks.get(key);
    if (cached && Date.now() < cached.expiresAt) return cached.result;
    recentUnlocks.delete(key);
    let entry = pendingUnlocks.get(key);
    if (!entry) {
      if (pendingUnlocks.size >= queueLimit) throw new RangeError('File de lecture complète.');
      const controller = new AbortController();
      entry = { controller, viewers: 0 };
      const task = unlockQueue.then(() => {
        controller.signal.throwIfAborted();
        return clients.unlock(key, { signal: controller.signal });
      }).then(result => {
        controller.signal.throwIfAborted();
        recentUnlocks.set(key, { result, expiresAt: Date.now() + 30_000 });
        if (recentUnlocks.size > 500) recentUnlocks.delete(recentUnlocks.keys().next().value);
        return result;
      }).finally(() => pendingUnlocks.delete(key));
      entry.task = task;
      pendingUnlocks.set(key, entry);
      unlockQueue = task.then(() => new Promise(resolve => setTimeout(resolve, 120)), () => {});
    }
    entry.viewers++;
    let onAbort;
    try {
      return await Promise.race([entry.task, new Promise((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      })]);
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (--entry.viewers === 0 && signal.aborted) entry.controller.abort();
    }
  }
  function playbackToken(type, id, keys, season, episode) {
    const payload = Buffer.from(JSON.stringify({ type, id, keys, season, episode })).toString('base64url');
    return `${payload}.${sign(payload)}`;
  }
  function readPlaybackToken(token) {
    const match = /^([A-Za-z0-9_-]{1,14000})\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!match || !safeEqual(sign(match[1]), match[2])) return null;
    try { return JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8')); } catch { return null; }
  }
  const server = http.createServer(async (request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
    response.setHeader('Access-Control-Expose-Headers', 'Location');
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const head = request.method === 'HEAD';
    let activeResource = '';
    let activeType = '';
    try {
      const path = new URL(request.url, 'http://localhost').pathname;
      const pieces = path.split('/');
      if (!safeEqual(pieces[1] ?? '', config.accessToken)) return send(response, 404, { error: 'Adresse inconnue.' }, head);
      if (request.method === 'OPTIONS') { response.writeHead(204); return response.end(); }
      if (!['GET', 'HEAD'].includes(request.method)) return send(response, 405, { error: 'Méthode non autorisée.' }, head);
      const route = pieces.slice(2).map((value, index) =>
        pieces[2] === 'catalog' && index === 3 ? value : decodeURIComponent(value));
      if (route.length === 1 && route[0] === 'manifest.json') return send(response, 200, manifest(config, catalog.catalogs ? await catalog.catalogs() : null), head);
      if (route.length === 1 && route[0] === 'health.json') {
        const items = await catalog.snapshot();
        return send(response, 200, { ok: true, titles: items.length, ...(catalog.status?.() ?? {}) }, head);
      }
      if (route[0] === 'play' && route.length === 2) {
        const selection = readPlaybackToken(route[1]);
        if (!selection || !TYPES.includes(selection.type)) return send(response, 404, { error: 'Lecture inconnue.' }, head);
        const item = await catalog.find(selection.type, selection.id);
        const keys = Array.isArray(selection.keys) ? selection.keys : [selection.key];
        if (keys.length > 200 || keys.some(key => typeof key !== 'string')) return send(response, 404, { error: 'Lecture inconnue.' }, head);
        const allowed = item ? new Set(availableLinks({ ...item, type: selection.type }, selection.season, selection.episode).map(link => link.key)) : new Set();
        const candidates = [...new Set(keys)].filter(key => allowed.has(key));
        if (!candidates.length) {
          return send(response, 404, { error: 'Cette version ne figure plus dans les Pastes.' }, head);
        }
        const controller = new AbortController();
        const abort = () => controller.abort();
        const timer = setTimeout(abort, playbackTimeoutMs);
        response.once('close', abort);
        try {
          for (const key of candidates) {
            if (response.destroyed) return;
            try {
              const { url } = await unlock(key, controller.signal);
              const destination = new URL(url);
              if (!['https:', 'http:'].includes(destination.protocol) || destination.username || destination.password) throw new Error('Lien de lecture invalide.');
              response.writeHead(302, { Location: destination.href });
              return response.end();
            } catch (error) {
              if (controller.signal.aborted || error instanceof RangeError) break;
              // Try the next eligible link within the same playback deadline.
            }
          }
        } finally {
          clearTimeout(timer);
          response.removeListener('close', abort);
        }
        throw new Error('Aucun lien de lecture disponible.');
      }
      const [resource, type] = route;
      activeResource = ['catalog', 'meta', 'stream', 'poster'].includes(resource) ? resource : 'unknown';
      activeType = TYPES.includes(type) ? type : '';
      if (!TYPES.includes(type)) return send(response, 404, { error: 'Type inconnu.' }, head);
      if (resource === 'catalog' && (route.length === 3 || route.length === 4)) {
        const file = route.at(-1);
        const catalogId = route.length === 3 ? file.slice(0, -5) : route[2];
        if (!file.endsWith('.json') || !/^(?:alkoscan|paste-[a-f0-9]{12,64})$/.test(catalogId)) return send(response, 404, { error: 'Catalogue inconnu.' }, head);
        if (catalogId !== 'alkoscan') {
          const definitions = catalog.catalogs ? await catalog.catalogs() : [];
          if (!definitions.some(definition => definition.id === catalogId && definition.type === type)) return send(response, 404, { error: 'Catalogue inconnu.' }, head);
        }
        const extras = new URLSearchParams(route.length === 4 ? file.slice(0, -5) : '');
        const skip = extras.get('skip') ?? '0', search = extras.get('search') ?? '';
        if (!/^\d{1,7}$/.test(skip) || search.length > 300) return send(response, 400, { error: 'Filtre invalide.' }, head);
        const metas = await catalog.catalog(type, { skip: Number(skip), search, ...(catalogId === 'alkoscan' ? {} : { catalogId }) });
        if (config.tmdbApiKey) {
          const base = `${originFor(request, config)}/${config.accessToken}`;
          for (const meta of metas) meta.poster = `${base}/poster/${type}/${meta.id.slice('alkoscan:'.length)}.jpg`;
        }
        return send(response, 200, { metas }, head);
      }
      if (resource === 'poster' && route.length === 3 && /^\d+\.jpg$/.test(route[2])) {
        const id = route[2].slice(0, -4);
        const image = catalog.poster ? await catalog.poster(type, id) : (await catalog.meta(type, id))?.poster;
        if (!image) return send(response, 404, { error: 'Affiche indisponible.' }, head);
        const poster = new URL(image);
        if (poster.origin !== 'https://image.tmdb.org') throw new Error('Affiche invalide.');
        response.writeHead(302, { Location: poster.href, 'Cache-Control': 'private, max-age=3600' });
        return response.end();
      }
      if (!['meta', 'stream'].includes(resource) || route.length !== 3 || !route[2].endsWith('.json')) return send(response, 404, { error: 'Ressource inconnue.' }, head);
      const rawId = route[2].slice(0, -5);
      if (rawId.length > 160) return send(response, 400, { error: 'Identifiant invalide.' }, head);
      if (resource === 'meta') {
        const id = /^alkoscan:(\d+)$/.exec(rawId)?.[1];
        return send(response, 200, { meta: id ? await catalog.meta(type, id) : null }, head);
      }
      const video = parseVideoId(type, rawId);
      const idType = rawId.startsWith('tt') ? 'IMDb' : rawId.startsWith('tmdb:') ? 'TMDb' : rawId.startsWith('alkoscan:') ? 'Alkoscan' : 'autre';
      report({ event: 'stream.request', type, idType });
      if (!video) {
        report({ event: 'stream.result', type, count: 0, reason: 'episode-required' });
        return send(response, 200, { streams: [] }, head);
      }
      const tmdbId = await clients.resolveId(type, video.id);
      if (!tmdbId) {
        report({ event: 'stream.result', type, count: 0, reason: 'unresolved-id' });
        return send(response, 200, { streams: [] }, head);
      }
      const item = await catalog.find(type, tmdbId);
      if (!item) {
        report({ event: 'stream.result', type, count: 0, reason: 'not-in-pastes' });
        return send(response, 200, { streams: [] }, head);
      }
      const base = `${originFor(request, config)}/${config.accessToken}`;
      const links = availableLinks({ ...item, type }, video.season, video.episode);
      const candidates = ['compact', 'detailed'].includes(preferences.displayMode) ? links.slice(0, config.maxStreams) : links;
      const streams = groupVersions(candidates, preferences).slice(0, config.maxStreams).map(originalGroup => {
        const group = { ...originalGroup, links: originalGroup.links.slice(0, preferences.displayMode === 'direct' ? 1 : config.maxStreams) };
        const link = group.links[0];
        const tags = describeLink(link);
        const grouped = preferences.displayMode === 'direct' || preferences.displayMode === 'resolution';
        const plainName = preferences.displayMode === 'direct' ? 'Alkoscan · Lecture directe' :
          preferences.displayMode === 'resolution' ? `Alkoscan · ${tags.resolution === '2160' ? '4K' : group.label}` :
            preferences.displayMode === 'detailed' ? '[AD] Alkoscan' : `Alkoscan · ${tags.sourceLabel}`;
        const name = prefixResolutionLabel(
          preferences.colorResolutions && preferences.displayMode === 'resolution' ? 'Alkoscan' : plainName,
          tags.resolution, { colored: preferences.colorResolutions },
        );
        const title = grouped ? [group.label, link.quality, `${group.links.length} version(s)`].filter(Boolean).join(' · ') :
          preferences.displayMode === 'detailed' ? [item.title, link.quality || 'Qualité non renseignée', link.sizeGiB != null ? `${link.sizeGiB.toFixed(2)} Go` : 'Taille inconnue', link.sourceName].filter(Boolean).join('\n') :
            [group.label, link.sizeGiB != null ? `${link.sizeGiB.toFixed(2)} Go` : ''].filter(Boolean).join(' · ');
        return {
          name, title,
          url: `${base}/play/${playbackToken(type, tmdbId, group.links.map(candidate => candidate.key), link.season, link.episode)}`,
          behaviorHints: { notWebReady: true, bingeGroup: `alkoscan-${preferences.displayMode}-${tags.resolution}-${tags.languages.join('-')}` },
        };
      });
      report({ event: 'stream.result', type, count: streams.length, reason: streams.length ? 'found' : 'episode-not-in-pastes' });
      return send(response, 200, { streams }, head);
    } catch (error) {
      if (error instanceof URIError) return send(response, 400, { error: 'Adresse invalide.' }, head);
      // Never echo exception text: upstream URLs or response bodies may contain keys.
      report({ event: 'request.error', resource: activeResource, type: activeType });
      return send(response, 502, { error: 'Source indisponible. Sans clé AlkoPaste, les Pastes doivent être accessibles sans connexion. Vérifiez leur accès, la clé facultative si renseignée, et le compte AllDebrid.' }, head);
    }
  });
  server.updatePreferences = raw => { preferences = normalizePreferences(raw); };
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  return server;
}

export async function main() {
  const configPath = process.env.ALKOSCAN_NUVIO_CONFIG || defaultConfigPath;
  const config = await loadConfig(configPath);
  const clients = createClients(config);
  const catalog = createCatalog(config, clients, { cachePath: `${configPath}.catalog-cache.json`, onWarning: () => console.error('Actualisation impossible ; le dernier catalogue complet est conservé. Nouvelle tentative prochainement.') });
  console.log('Chargement des Pastes Alkoscan…');
  let items;
  try { items = await catalog.snapshot(); }
  catch {
    const status = catalog.status?.();
    if (status?.error) console.error(`Catalogue indisponible : ${status.error.message}${status.error.source ? ` (source ${status.error.source})` : ''}${status.error.line ? `, ligne ${status.error.line}` : ''}`);
    throw new Error('Le catalogue n’a pas pu être chargé.');
  }
  console.log(`Catalogue chargé : ${items.length} titres, ${catalog.status?.().sources ?? 0} sources.`);
  const server = createAddonServer(config, { clients, catalog, onEvent: event => {
    if (event.event === 'stream.request') console.log(`[Sources] ${event.type}, fiche ${event.idType} : recherche reçue.`);
    if (event.event === 'stream.result') {
      const reasons = {
        'episode-required': 'choisissez un épisode pour cette série',
        'unresolved-id': 'correspondance de la fiche introuvable',
        'not-in-pastes': 'titre absent des Pastes configurés',
        'episode-not-in-pastes': 'épisode absent des Pastes configurés',
        found: `${event.count} version(s) trouvée(s)`,
      };
      console.log(`[Sources] ${event.type} : ${reasons[event.reason] ?? 'recherche terminée'}.`);
    }
    if (event.event === 'request.error') console.error(`[Sources] ${event.resource || 'requête'} : lecture impossible. Vérifiez le réseau et les sources configurées.`);
  } });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.port, config.host, resolve); });
  const origins = config.publicUrl ? [config.publicUrl] :
    config.host === '0.0.0.0' || config.host === '::' ?
      [...new Set(Object.values(networkInterfaces()).flat().filter(item => item && item.family === 'IPv4' && !item.internal).map(item => `http://${item.address}:${config.port}`))] :
      [`http://${config.host.includes(':') ? `[${config.host}]` : config.host}:${config.port}`];
  console.log('Alkoscan Pastes — addon Nuvio démarré. Laissez cette fenêtre ouverte.');
  console.log('Dans Nuvio, ajoutez UNE de ces adresses dans les Addons (choisissez l’adresse du même réseau) :');
  for (const origin of origins.length ? origins : [`http://127.0.0.1:${config.port}`]) console.log(`${origin}/${config.accessToken}/manifest.json`);
  console.log('Cette adresse donne accès à votre addon : gardez-la privée. Ctrl+C pour arrêter.');
  server.once('close', () => { void catalog.close(); });
  const close = () => { server.close(); server.closeIdleConnections(); };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error('Démarrage impossible : vérifiez config.local.json (clés, codes Pastes, jeton), Node.js 22+ et la disponibilité du port. Lancez Configurer-Addon-Nuvio.bat si nécessaire.');
    process.exitCode = 1;
  });
}

import { Buffer } from 'node:buffer';

const PASTE_ENDPOINT = 'https://paste.lesalkodiques.com/api.php';
const PASTE_RAW_ENDPOINT = 'https://paste.lesalkodiques.com/raw/';
const ALLDEBRID_ENDPOINT = 'https://api.alldebrid.com/v4/link/unlock';
const TMDB_ENDPOINT = 'https://api.themoviedb.org/3/';
const CINEMETA_ENDPOINT = 'https://v3-cinemeta.strem.io/meta/';
const MAX_CONTENT_BYTES = 10_000_000;
const MAX_PASTE_RESPONSE_BYTES = MAX_CONTENT_BYTES * 6 + 65_536;
const MAX_SMALL_RESPONSE_BYTES = 1_000_000;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const MAX_ID_CACHE_ENTRIES = 1000;
const ID_SUCCESS_TTL_MS = 6 * 60 * 60 * 1000;
const ID_MISSING_TTL_MS = 5 * 60 * 1000;

// Never attach the original error, response body or URL: each may contain a key.
export class RemoteError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'RemoteError';
    this.status = status;
  }
}

function apiKey(value, service) {
  if (typeof value !== 'string' || !value.trim() || value.length > 16_384 || CONTROL_CHARACTERS.test(value)) {
    throw new RemoteError(`Clé API ${service} absente ou invalide.`);
  }
  return value.trim();
}

function positiveId(value) {
  const text = typeof value === 'string' ? value : String(value ?? '');
  if (!/^[1-9]\d{0,9}$/.test(text)) return null;
  const id = Number(text);
  return Number.isSafeInteger(id) && id <= 2_147_483_647 ? text : null;
}

function tmdbType(type) {
  return type === 'movie' ? 'movie' : type === 'series' || type === 'tv' ? 'tv' : null;
}

function validPlaybackUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 16_384 || CONTROL_CHARACTERS.test(value)) return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

async function boundedText(response, limit, service) {
  const declaredLength = response.headers?.get('content-length');
  if (declaredLength && /^\d+$/.test(declaredLength) && Number(declaredLength) > limit) {
    try { await response.body?.cancel(); } catch { /* Nothing from this response is used. */ }
    throw new RemoteError(`La réponse ${service} dépasse la taille autorisée.`);
  }
  if (!response.body?.getReader) throw new RemoteError(`Réponse ${service} vide ou invalide.`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let content = '', length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        try { await reader.cancel(); } catch { /* The limit already invalidated the response. */ }
        throw new RemoteError(`La réponse ${service} dépasse la taille autorisée.`);
      }
      content += decoder.decode(value, { stream: true });
    }
    return content + decoder.decode();
  } catch (error) {
    if (error instanceof RemoteError) throw error;
    if (error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error;
    throw new RemoteError(`Réponse ${service} invalide : texte UTF-8 attendu.`);
  } finally {
    reader.releaseLock();
  }
}

async function boundedBody(response, limit, service) {
  const content = await boundedText(response, limit, service);
  try { return JSON.parse(content); }
  catch {
    throw new RemoteError(`Réponse ${service} invalide : un document JSON était attendu.`);
  }
}

/** Fixed service hosts, bounded bodies and a single deadline covering headers and body. */
export function createClients(config, { fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const timeoutMs = Number.isInteger(config.requestTimeoutMs) && config.requestTimeoutMs > 0 && config.requestTimeoutMs <= 120_000
    ? config.requestTimeoutMs : 15_000;
  const idCache = new Map();
  const pendingIds = new Map();

  async function request(url, options, service, limit = MAX_SMALL_RESPONSE_BYTES, allowNotFound = false, format = 'json') {
    const controller = new AbortController();
    let timer;
    let expired = false;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        controller.abort();
        reject(new RemoteError(`Le délai de réponse ${service} est dépassé.`));
      }, timeoutMs);
    });
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(url, {
            ...options,
            redirect: 'error',
            signal: options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal,
          });
          // Reject unexpected redirects even if an injected transport ignored redirect:'error'.
          if (response.redirected || response.status >= 300 && response.status < 400) {
            throw new RemoteError(`Redirection ${service} inattendue : lecture interrompue.`);
          }
          if (allowNotFound && response.status === 404) return null;
          if (!response.ok) {
            const message = response.status === 401 || response.status === 403
              ? `Accès ${service} refusé : vérifiez la clé API et les autorisations.`
              : response.status === 429
                ? `Trop de demandes ${service}. Réessayez plus tard.`
                : `Le service ${service} est indisponible ou a refusé la demande.`;
            throw new RemoteError(message);
          }
          if (format === 'text') {
            const contentType = response.headers?.get('content-type') ?? '';
            if (contentType && !/^(?:text\/plain|application\/octet-stream)(?:\s*;|$)/i.test(contentType)) {
              throw new RemoteError('Lecture publique AlkoPaste indisponible. Vérifiez l’accès sans connexion ou ajoutez votre clé AlkoPaste facultative.');
            }
            const content = await boundedText(response, limit, service);
            if (content.includes('\0') || /^\s*(?:<!doctype\s+html|<html\b)/i.test(content)) {
              throw new RemoteError('Le contenu public AlkoPaste n’est pas un export Paste lisible.');
            }
            return content;
          }
          return await boundedBody(response, limit, service);
        })(),
        deadline,
      ]);
    } catch (error) {
      if (expired) throw new RemoteError(`Le délai de réponse ${service} est dépassé.`);
      if (error instanceof RemoteError) throw error;
      throw new RemoteError(`Connexion ou lecture ${service} impossible. Réessayez.`);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  async function readPaste(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{4,100}$/.test(id)) {
      throw new RemoteError('Identifiant Paste invalide.');
    }
    if (config.pasteApiKey == null || config.pasteApiKey === '') {
      const content = await request(new URL(id, PASTE_RAW_ENDPOINT), {
        headers: { Accept: 'text/plain' },
      }, 'AlkoPaste public', MAX_CONTENT_BYTES, false, 'text');
      return { content, title: id };
    }
    const key = apiKey(config.pasteApiKey, 'AlkoPaste');
    const url = new URL(PASTE_ENDPOINT);
    url.searchParams.set('action', 'get');
    url.searchParams.set('id', id);
    const body = await request(url, {
      headers: { Accept: 'application/json', 'X-API-Key': key },
    }, 'AlkoPaste', MAX_PASTE_RESPONSE_BYTES);
    if (body?.success !== true || !body.paste || body.paste.slug !== id || typeof body.paste.content !== 'string') {
      throw new RemoteError('Réponse AlkoPaste refusée, incomplète ou incohérente.');
    }
    const { content, title } = body.paste;
    if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES) throw new RemoteError('Ce Paste dépasse la limite de 10 Mo.');
    if (content.includes('\0')) throw new RemoteError('Le contenu du Paste est invalide.');
    return { content, title: typeof title === 'string' && title.trim() ? title : id };
  }

  async function unlock(key, { signal } = {}) {
    if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{1,4096}$/.test(key)) {
      throw new RemoteError('Identifiant du lien AllDebrid invalide.');
    }
    const apiToken = apiKey(config.allDebridApiKey, 'AllDebrid');
    const body = await request(ALLDEBRID_ENDPOINT, {
      method: 'POST', signal,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ link: `https://alldebrid.com/f/${key}`, agent: 'AlkoscanNuvio' }),
    }, 'AllDebrid');
    if (body?.status !== 'success') throw new RemoteError('AllDebrid n’a pas autorisé la lecture de ce lien.');
    const url = validPlaybackUrl(body.data?.link);
    if (!url) throw new RemoteError('AllDebrid n’a pas fourni de lien de lecture disponible.');
    return {
      url,
      filename: typeof body.data.filename === 'string' && !CONTROL_CHARACTERS.test(body.data.filename) ? body.data.filename : '',
    };
  }

  async function tmdbRequest(path, parameters = {}) {
    if (!config.tmdbApiKey) return null;
    const key = apiKey(config.tmdbApiKey, 'TMDb');
    const url = new URL(path, TMDB_ENDPOINT);
    for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
    url.searchParams.set('language', 'fr-FR');
    const headers = { Accept: 'application/json' };
    if (/^[a-fA-F0-9]{32}$/.test(key)) url.searchParams.set('api_key', key);
    else headers.Authorization = `Bearer ${key.replace(/^Bearer\s+/i, '')}`;
    const body = await request(url, { headers }, 'TMDb', MAX_SMALL_RESPONSE_BYTES, true);
    if (body === null) return null;
    if (!body || typeof body !== 'object' || Array.isArray(body) || body.success === false) throw new RemoteError('Réponse TMDb invalide.');
    return body;
  }

  /**
   * Cinemeta's public metadata endpoint is documented by the Stremio SDK:
   * https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/advanced.md#getting-metadata-from-cinemeta
   * Match the exact IMDb ID and media type, then use its numeric moviedb_id only.
   * Never send another service's credentials or fall back to matching titles.
   */
  async function resolveImdbId(mediaType, id) {
    if (config.tmdbApiKey) {
      try {
        const result = await tmdbRequest(`find/${id}`, { external_source: 'imdb_id' });
        const matches = mediaType === 'movie' ? result?.movie_results : result?.tv_results;
        const tmdbId = Array.isArray(matches) ? positiveId(matches[0]?.id) : null;
        if (tmdbId) return tmdbId;
      } catch {
        // A missing/invalid optional TMDb key must not block public IMDb sources.
      }
    }
    const type = mediaType === 'movie' ? 'movie' : 'series';
    const response = await request(new URL(`${type}/${id}.json`, CINEMETA_ENDPOINT), {
      headers: { Accept: 'application/json' },
    }, 'Cinemeta', MAX_SMALL_RESPONSE_BYTES, true);
    const meta = response?.meta;
    if (!meta || meta.id !== id || meta.type !== type || !Number.isInteger(meta.moviedb_id)) return null;
    if (meta.imdb_id !== undefined && meta.imdb_id !== id) return null;
    return positiveId(meta.moviedb_id);
  }

  async function resolveId(type, id) {
    const mediaType = tmdbType(type);
    if (!mediaType || typeof id !== 'string') return null;
    const direct = /^(?:alkoscan|tmdb):(?:(movie|tv|series):)?([1-9]\d{0,9})$/.exec(id);
    if (direct) {
      if (direct[1] && tmdbType(direct[1]) !== mediaType) return null;
      return positiveId(direct[2]);
    }
    if (!/^tt\d{7,10}$/.test(id)) return null;
    const cacheKey = `${mediaType}:${id}`;
    const cached = idCache.get(cacheKey);
    if (cached && cached.expiresAt > now()) {
      idCache.delete(cacheKey);
      idCache.set(cacheKey, cached);
      return cached.value;
    }
    idCache.delete(cacheKey);
    if (pendingIds.has(cacheKey)) return pendingIds.get(cacheKey);
    if (pendingIds.size >= MAX_ID_CACHE_ENTRIES) throw new RemoteError('Trop de recherches d’identifiants simultanées. Réessayez.');
    const pending = resolveImdbId(mediaType, id).then(value => {
      idCache.set(cacheKey, { value, expiresAt: now() + (value === null ? ID_MISSING_TTL_MS : ID_SUCCESS_TTL_MS) });
      while (idCache.size > MAX_ID_CACHE_ENTRIES) idCache.delete(idCache.keys().next().value);
      return value;
    }).finally(() => pendingIds.delete(cacheKey));
    pendingIds.set(cacheKey, pending);
    return pending;
  }

  async function details(type, tmdbId) {
    const mediaType = tmdbType(type);
    const id = positiveId(tmdbId);
    if (!mediaType || !id || !config.tmdbApiKey) return null;
    const result = await tmdbRequest(`${mediaType}/${id}`);
    if (result === null) return null;
    if (positiveId(result.id) !== id) throw new RemoteError('Réponse TMDb incohérente.');
    return result;
  }

  return { readPaste, unlock, resolveId, details };
}

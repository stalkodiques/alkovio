import { Buffer } from 'node:buffer';

const PIN_ENDPOINT = 'https://api.alldebrid.com/v4.1/pin/get';
const CHECK_ENDPOINT = 'https://api.alldebrid.com/v4/pin/check';
const MAX_RESPONSE_BYTES = 65_536;
const POLL_INTERVAL_MS = 5_000;
const INVALID_RESPONSE = 'Réponse de connexion AllDebrid invalide. Réessayez.';

export class AllDebridAuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AllDebridAuthError';
    this.status = 502;
  }
}

function safeToken(value, maxLength) {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength && !/[\u0000-\u0020\u007f]/.test(value);
}

function lifetime(value, allowZero = false) {
  return Number.isInteger(value) && value >= (allowZero ? 0 : 1) && value <= 600;
}

function pinUserUrl(value, pin) {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\u007f]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !['alldebrid.com', 'www.alldebrid.com'].includes(url.hostname) || url.port || url.username || url.password || url.hash || url.pathname !== '/pin/') return null;
    const entries = [...url.searchParams];
    if (entries.length !== 1 || entries[0][0] !== 'pin' || entries[0][1] !== pin) return null;
    // Rebuild this public URL so no unrelated data from the response can escape.
    return `https://${url.hostname}/pin/?pin=${encodeURIComponent(pin)}`;
  } catch {
    return null;
  }
}

async function readJson(response) {
  const declaredLength = response.headers?.get('content-length');
  if (declaredLength && /^\d+$/.test(declaredLength) && Number(declaredLength) > MAX_RESPONSE_BYTES) {
    try { await response.body?.cancel(); } catch { /* Response discarded. */ }
    throw new AllDebridAuthError('La réponse de connexion AllDebrid dépasse la taille autorisée.');
  }
  if (!response.body?.getReader) throw new AllDebridAuthError(INVALID_RESPONSE);
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_RESPONSE_BYTES) {
        try { await reader.cancel(); } catch { /* Response discarded. */ }
        throw new AllDebridAuthError('La réponse de connexion AllDebrid dépasse la taille autorisée.');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length)));
  } catch {
    throw new AllDebridAuthError(INVALID_RESPONSE);
  }
}

/**
 * Explicit PIN authentication, following https://docs.alldebrid.com/#pin-auth.
 * No call is made until start() or poll(); check tokens and API keys stay private.
 * onConnected may retry after a save failure, with the same internally held key.
 */
export function createAllDebridAuth({
  fetchImpl = globalThis.fetch,
  now = Date.now,
  onConnected = async () => {},
  requestTimeoutMs = 15_000,
} = {}) {
  const timeoutMs = Number.isInteger(requestTimeoutMs) && requestTimeoutMs > 0 && requestTimeoutMs <= 120_000 ? requestTimeoutMs : 15_000;
  let generation = 0;
  let state = 'idle';
  let session = null;
  const requests = new Set();

  function isCurrent(candidate) {
    return session === candidate && candidate.generation === generation;
  }

  function status() {
    if (state === 'pending' && session && !session.apiKey && now() >= session.expiresAt) {
      generation++;
      session = null;
      state = 'expired';
      for (const controller of requests) controller.abort();
    }
    if (state === 'pending' && session) {
      return { state, pin: session.pin, userUrl: session.userUrl, expiresAt: session.expiresAt };
    }
    return { state };
  }

  function reset(nextState = 'idle') {
    generation++;
    session = null;
    state = nextState;
    for (const controller of requests) controller.abort();
    return status();
  }

  async function request(url, options = {}) {
    const controller = new AbortController();
    requests.add(controller);
    let timer;
    let timedOut = false;
    const cancelled = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new AllDebridAuthError('Connexion AllDebrid interrompue. Réessayez.')), { once: true });
    });
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new AllDebridAuthError('Le délai de connexion AllDebrid est dépassé. Réessayez.'));
        controller.abort();
      }, timeoutMs);
    });
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(url, {
            ...options,
            headers: { Accept: 'application/json', ...options.headers },
            signal: controller.signal,
            redirect: 'error',
            credentials: 'omit',
            cache: 'no-store',
          });
          if (response.redirected || !response.ok || response.status >= 300 && response.status < 400) {
            throw new AllDebridAuthError('Connexion AllDebrid indisponible ou refusée. Réessayez.');
          }
          const body = await readJson(response);
          if (body?.status !== 'success' || !body.data || typeof body.data !== 'object' || Array.isArray(body.data)) {
            throw new AllDebridAuthError('AllDebrid n’a pas autorisé cette demande de connexion. Réessayez.');
          }
          return body.data;
        })(),
        cancelled,
        deadline,
      ]);
    } catch (error) {
      if (timedOut) throw new AllDebridAuthError('Le délai de connexion AllDebrid est dépassé. Réessayez.');
      if (error instanceof AllDebridAuthError) throw error;
      // Never retain an original error/cause, URL or response containing secrets.
      throw new AllDebridAuthError('Connexion ou lecture AllDebrid impossible. Réessayez.');
    } finally {
      clearTimeout(timer);
      requests.delete(controller);
      controller.abort();
    }
  }

  async function start() {
    reset();
    const startedGeneration = generation;
    const startedAt = now();
    try {
      const data = await request(PIN_ENDPOINT);
      if (startedGeneration !== generation) return status();
      const userUrl = /^[A-Za-z0-9]{4,16}$/.test(data.pin ?? '') ? pinUserUrl(data.user_url, data.pin) : null;
      if (!userUrl || !safeToken(data.check, 4096) || !lifetime(data.expires_in)) throw new AllDebridAuthError(INVALID_RESPONSE);
      session = {
        generation, pin: data.pin, check: data.check, userUrl,
        expiresAt: startedAt + data.expires_in * 1000,
        nextPollAt: now() + POLL_INTERVAL_MS,
        apiKey: null, pendingPoll: null,
      };
      state = 'pending';
      return status();
    } catch (error) {
      if (startedGeneration !== generation) return status();
      throw error;
    }
  }

  async function saveConnected(candidate) {
    if (!isCurrent(candidate)) return status();
    try {
      await onConnected(candidate.apiKey, { isCurrent: () => isCurrent(candidate) });
    } catch {
      if (!isCurrent(candidate)) return status();
      throw new AllDebridAuthError('Connexion autorisée, mais l’enregistrement a échoué. Réessayez.');
    }
    if (!isCurrent(candidate)) return status();
    candidate.apiKey = null;
    candidate.check = null;
    session = null;
    state = 'connected';
    return status();
  }

  async function poll() {
    status();
    const candidate = session;
    if (state !== 'pending' || !candidate) return status();
    if (candidate.pendingPoll) return candidate.pendingPoll;
    if (now() < candidate.nextPollAt) return status();
    candidate.nextPollAt = now() + POLL_INTERVAL_MS;
    const pending = (async () => {
      try {
        if (candidate.apiKey) return await saveConnected(candidate);
        const checkedAt = now();
        const data = await request(CHECK_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ pin: candidate.pin, check: candidate.check }),
        });
        status();
        if (!isCurrent(candidate)) return status();
        if (typeof data.activated !== 'boolean' || !lifetime(data.expires_in, true)) throw new AllDebridAuthError(INVALID_RESPONSE);
        candidate.expiresAt = Math.min(candidate.expiresAt, checkedAt + data.expires_in * 1000);
        if (!data.activated) return status();
        if (!safeToken(data.apikey, 16_384)) throw new AllDebridAuthError(INVALID_RESPONSE);
        candidate.apiKey = data.apikey;
        return await saveConnected(candidate);
      } catch (error) {
        if (!isCurrent(candidate)) return status();
        throw error;
      }
    })();
    candidate.pendingPoll = pending;
    try {
      return await pending;
    } finally {
      if (isCurrent(candidate)) candidate.pendingPoll = null;
    }
  }

  return { start, poll, cancel: () => reset(), status };
}

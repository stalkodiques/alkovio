import { randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { MAX_PLUGIN_PROFILE_BYTES, parsePluginProfileUrl } from './plugin-profile.mjs';

const CONFIG_URL = 'https://nuvio.tv/docs/server-api';
const API_ORIGIN = 'https://api.nuvio.tv';
const LINK_URL = 'https://nuvio.tv/link';
const MAX_JSON = 262_144;
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const GENERIC_ERROR = 'Connexion à Nuvio indisponible. Réessayez.';

export class NuvioAuthError extends Error {
  constructor(message = GENERIC_ERROR, status = 502) {
    super(message);
    this.name = 'NuvioAuthError';
    this.status = status;
  }
}

const token = value => typeof value === 'string' && value.length >= 8 && value.length <= 8192 && !/[\s\u0000-\u001f\u007f]/.test(value);
const validProfileId = value => Number.isInteger(value) && value >= 1 && value <= 6;
const first = value => Array.isArray(value) && value.length === 1 && value[0] && typeof value[0] === 'object' ? value[0] : null;

function manifest(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\s\u0000-\u001f\u007f]/.test(value)) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash && url.pathname.endsWith('/manifest.json') ? url.href : null;
  } catch { return null; }
}

/**
 * Official account device login, not a third-party OAuth client impersonation.
 * Public configuration: https://nuvio.tv/docs/server-api (discovered at runtime).
 * RPC contracts: https://github.com/NuvioMedia/self-host/blob/main/database/migrations/00000000000011_hosted_sync_updates.sql
 * Exchange: https://github.com/NuvioMedia/self-host/blob/main/volumes/functions/tv-logins-exchange/index.ts
 * Profiles/PIN/table grants: https://github.com/NuvioMedia/self-host/blob/main/database/migrations/00000000000000_baseline.sql
 * A single direct addons INSERT preserves every unrelated addon and requires no
 * cloud-side fetch of the manifest. Never use destructive sync_push_addons here.
 * Configured JS plugins likewise use only a scoped INSERT or an optimistic
 * single-row PATCH; their private fragment is stored, never fetched or logged.
 */
export function createNuvioAuth({
  fetchImpl = globalThis.fetch,
  now = Date.now,
  sessionStore,
  onSession = async () => {},
  requestTimeoutMs = 15_000,
} = {}) {
  const timeoutMs = Number.isInteger(requestTimeoutMs) && requestTimeoutMs > 0 && requestTimeoutMs <= 120_000 ? requestTimeoutMs : 15_000;
  let generation = 0;
  let state = 'idle';
  let account = null;
  let pending = null;
  let profiles = [];
  let profileId = null;
  let lastInstalledAt = null;
  let lastPluginInstalledAt = null;
  let persisted = false;
  let configPromise = null;
  let startTask = null;
  let refreshTask = null;
  let installTask = null;
  const controllers = new Set();
  const current = epoch => epoch === generation;

  function invalidate() {
    generation++;
    for (const controller of controllers) controller.abort();
    controllers.clear();
    pending = null;
    startTask = null;
    refreshTask = null;
    configPromise = null;
  }

  function status() {
    if (pending && now() >= pending.expiresAt) {
      invalidate();
      state = account ? 'connected' : 'expired';
    }
    return {
      state,
      code: pending?.userCode ?? '',
      userUrl: pending?.userUrl ?? '',
      expiresAt: pending?.expiresAt ?? null,
      profiles: profiles.map(({ id, name, requiresPin, usesPrimaryAddons, usesPrimaryPlugins }) => ({ id, name, requiresPin, usesPrimaryAddons, ...(usesPrimaryPlugins ? { usesPrimaryPlugins: true } : {}) })),
      profileId,
      lastInstalledAt,
      ...(lastPluginInstalledAt !== null ? { lastPluginInstalledAt } : {}),
      sessionPersistent: Boolean(account && persisted && sessionStore?.persistent),
    };
  }

  async function request(url, { method = 'POST', headers = {}, body, text = false, maxBytes = MAX_JSON, allowEmptyCreated = false } = {}) {
    const controller = new AbortController();
    controllers.add(controller);
    let timer;
    let reader;
    const work = (async () => {
      const response = await fetchImpl(url, {
        method, headers: { Accept: text ? 'text/html' : 'application/json', ...headers },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal, redirect: 'error', credentials: 'omit',
      });
      if (controller.signal.aborted) { try { await response.body?.cancel(); } catch {} throw new NuvioAuthError(); }
      if (response.redirected || (response.url && response.url !== url)) { try { await response.body?.cancel(); } catch {} throw new NuvioAuthError(); }
      if (!response.ok) {
        try { await response.body?.cancel(); } catch {}
        const error = new NuvioAuthError();
        error.remoteStatus = response.status;
        throw error;
      }
      if (response.status === 204) return null;
      const declared = response.headers?.get('content-length');
      if (declared && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
        try { await response.body?.cancel(); } catch {}
        throw new NuvioAuthError();
      }
      if (!response.body?.getReader) {
        if (allowEmptyCreated && response.status === 201 && response.body === null && (!declared || declared === '0')) return null;
        throw new NuvioAuthError();
      }
      reader = response.body.getReader();
      const chunks = [];
      let length = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > maxBytes) { try { await reader.cancel(); } catch {} throw new NuvioAuthError(); }
        chunks.push(Buffer.from(value));
      }
      const source = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length));
      if (allowEmptyCreated && response.status === 201 && source.length === 0) return null;
      return text ? source : JSON.parse(source);
    })();
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        void reader?.cancel().catch(() => {});
        reject(new NuvioAuthError('La connexion à Nuvio a expiré. Réessayez.'));
      }, timeoutMs);
    });
    try { return await Promise.race([work, deadline]); }
    catch (error) { throw error instanceof NuvioAuthError ? error : new NuvioAuthError(); }
    finally { clearTimeout(timer); controllers.delete(controller); }
  }

  async function config() {
    if (!configPromise) {
      const task = request(CONFIG_URL, { method: 'GET', text: true, maxBytes: 1_048_576 }).then(source => {
        const keys = [...new Set(source.match(/sb_publishable_[A-Za-z0-9_-]{20,256}/g) ?? [])];
        if (keys.length !== 1 || !source.includes(API_ORIGIN)) throw new NuvioAuthError('La configuration publique de Nuvio est indisponible. Réessayez.');
        return { key: keys[0] };
      });
      configPromise = task;
      task.catch(() => { if (configPromise === task) configPromise = null; });
    }
    return configPromise;
  }

  async function api(path, { bearer, body, method = 'POST', headers = {}, epoch, allowEmptyCreated = false } = {}) {
    const { key } = await config();
    if (epoch !== undefined && !current(epoch)) throw new NuvioAuthError('La connexion Nuvio a été annulée.', 409);
    return request(API_ORIGIN + path, {
      method, body, allowEmptyCreated,
      headers: { apikey: key, 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...headers },
    });
  }

  function sessionValue() {
    return account ? { version: 1, accessToken: account.accessToken, refreshToken: account.refreshToken, userId: account.userId, expiresAt: account.expiresAt, profileId, lastInstalledAt, ...(lastPluginInstalledAt !== null ? { lastPluginInstalledAt } : {}) } : null;
  }

  async function save(epoch) {
    if (!current(epoch) || !account) return false;
    const value = sessionValue();
    const guard = { isCurrent: () => current(epoch) && account !== null };
    try {
      if (sessionStore) {
        const saved = await sessionStore.save(value, guard);
        if (!guard.isCurrent()) return false;
        persisted = saved !== false;
      }
      if (guard.isCurrent()) await onSession(value, guard);
      return guard.isCurrent();
    } catch { throw new NuvioAuthError('La session Nuvio reste connectée, mais son enregistrement local a échoué. Réessayez.'); }
  }

  function parseSession(value, epoch) {
    if (!value || !token(value.access_token) || !token(value.refresh_token) || !UUID.test(value.user?.id ?? '') || !Number.isInteger(value.expires_in) || value.expires_in < 1 || value.expires_in > 604800) throw new NuvioAuthError();
    if (!current(epoch)) return false;
    account = { accessToken: value.access_token, refreshToken: value.refresh_token, userId: value.user.id, expiresAt: now() + value.expires_in * 1000 };
    persisted = false;
    return true;
  }

  async function refresh(epoch) {
    if (refreshTask) return refreshTask;
    if (!current(epoch) || !account) throw new NuvioAuthError('Reconnectez votre compte Nuvio.', 401);
    const previous = account;
    const task = (async () => {
      try {
        const result = await api('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: previous.refreshToken }, epoch });
        if (!current(epoch) || account !== previous) return false;
        if (result?.user?.id !== previous.userId || !parseSession(result, epoch)) throw new NuvioAuthError();
        await save(epoch);
        return true;
      } catch (error) {
        if (current(epoch) && account === previous && [400, 401, 403].includes(error.remoteStatus)) {
          account = null;
          profiles = [];
          profileId = null;
          persisted = false;
          state = 'expired';
          try { await sessionStore?.clear(); } catch {}
          throw new NuvioAuthError('Votre session Nuvio a expiré. Reconnectez le compte.', 401);
        }
        throw error;
      }
    })();
    refreshTask = task;
    try { return await task; } finally { if (refreshTask === task) refreshTask = null; }
  }

  async function authenticated(path, options, epoch) {
    if (!current(epoch) || !account) throw new NuvioAuthError('Connectez votre compte Nuvio.', 401);
    if (account.expiresAt <= now() + 30_000) await refresh(epoch);
    if (!current(epoch) || !account) throw new NuvioAuthError('La connexion Nuvio a été annulée.', 409);
    try { return await api(path, { ...options, bearer: account.accessToken, epoch }); }
    catch (error) {
      if (error.remoteStatus !== 401 || !current(epoch) || !account) throw error;
      await refresh(epoch);
      if (!current(epoch) || !account) throw new NuvioAuthError('La connexion Nuvio a été annulée.', 409);
      return api(path, { ...options, bearer: account.accessToken, epoch });
    }
  }

  async function loadProfiles(epoch) {
    const rows = await authenticated('/rest/v1/rpc/sync_pull_profiles', { body: {} }, epoch);
    if (!current(epoch)) return;
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 6) throw new NuvioAuthError();
    let locks = null;
    if (rows.some(row => typeof row?.pin_enabled !== 'boolean')) {
      locks = await authenticated('/rest/v1/rpc/sync_pull_profile_locks', { body: {} }, epoch);
      if (!Array.isArray(locks) || locks.length > 6) throw new NuvioAuthError();
    }
    if (!current(epoch)) return;
    const found = new Set();
    const next = rows.map(row => {
      const lock = locks?.find(value => value?.profile_index === row?.profile_index);
      const pinEnabled = typeof row?.pin_enabled === 'boolean' ? row.pin_enabled : lock?.pin_enabled;
      if (!validProfileId(row?.profile_index) || found.has(row.profile_index) || typeof row.name !== 'string' || row.name.length < 1 || row.name.length > 128 || /[\u0000-\u001f\u007f]/.test(row.name) || typeof pinEnabled !== 'boolean' || (row.user_id && row.user_id !== account?.userId)) throw new NuvioAuthError();
      found.add(row.profile_index);
      return { id: row.profile_index, name: row.name, requiresPin: pinEnabled, usesPrimaryAddons: row.profile_index !== 1 && row.uses_primary_addons === true, ...(row.profile_index !== 1 && row.uses_primary_plugins === true ? { usesPrimaryPlugins: true } : {}) };
    });
    profiles = next.sort((a, b) => a.id - b.id);
    if (!profiles.some(profile => profile.id === profileId)) profileId = profiles.find(profile => !profile.usesPrimaryAddons)?.id ?? profiles[0].id;
  }

  async function start() {
    if (startTask) return startTask;
    invalidate();
    const epoch = generation;
    const nonce = randomBytes(32).toString('hex');
    const task = (async () => {
      try {
        const result = first(await api('/rest/v1/rpc/start_device_login_session', { body: { p_device_nonce: nonce, p_redirect_base_url: LINK_URL, p_device_name: 'Alkoscan', p_device_type: 'desktop' }, epoch }));
        if (!current(epoch)) return status();
        const expiresAt = Date.parse(result?.expires_at);
        if (!result || !/^[a-f\d]{32}$/i.test(result.device_code ?? '') || !/^[A-Z\d]{6}$/.test(result.user_code ?? '') || !Number.isFinite(expiresAt) || expiresAt <= now() || expiresAt > now() + 600_000 || !Number.isInteger(result.poll_interval_seconds) || result.poll_interval_seconds < 1 || result.poll_interval_seconds > 60 || result.verification_uri !== LINK_URL || result.verification_uri_complete !== `${LINK_URL}?code=${result.user_code}`) throw new NuvioAuthError();
        pending = { generation: epoch, nonce, deviceCode: result.device_code, userCode: result.user_code, userUrl: result.verification_uri_complete, expiresAt, intervalMs: Math.max(3000, result.poll_interval_seconds * 1000), nextPoll: now(), task: null };
        state = 'pending';
        return status();
      } catch (error) { if (!current(epoch)) return status(); throw error; }
    })();
    startTask = task;
    try { return await task; } finally { if (startTask === task) startTask = null; }
  }

  async function poll() {
    status();
    const candidate = pending;
    if (!candidate) {
      if (account) await loadProfiles(generation);
      if (account && !persisted && sessionStore) await save(generation);
      return status();
    }
    if (candidate.task) return candidate.task;
    if (now() < candidate.nextPoll) return status();
    candidate.nextPoll = now() + candidate.intervalMs;
    const epoch = candidate.generation;
    const task = (async () => {
      try {
        const result = first(await api('/rest/v1/rpc/poll_tv_login_session', { body: { p_code: candidate.deviceCode, p_device_nonce: candidate.nonce }, epoch }));
        if (!current(epoch) || pending !== candidate) return status();
        if (!result || !['pending', 'approved', 'expired', 'consumed'].includes(result.status)) throw new NuvioAuthError();
        if (result.status === 'expired' || result.status === 'consumed') {
          pending = null;
          state = account ? 'connected' : 'expired';
          return status();
        }
        if (Number.isInteger(result.poll_interval_seconds) && result.poll_interval_seconds >= 1 && result.poll_interval_seconds <= 60) candidate.intervalMs = Math.max(3000, result.poll_interval_seconds * 1000);
        if (result.status === 'pending') return status();
        const session = await api('/functions/v1/tv-logins-exchange', { body: { code: candidate.deviceCode, device_nonce: candidate.nonce }, epoch });
        if (!current(epoch) || pending !== candidate || !parseSession(session, epoch)) return status();
        pending = null;
        state = 'connected';
        profiles = [];
        profileId = null;
        lastInstalledAt = null;
        lastPluginInstalledAt = null;
        await save(epoch);
        if (current(epoch)) await loadProfiles(epoch);
        return status();
      } catch (error) { if (!current(epoch)) return status(); throw error; }
    })();
    candidate.task = task;
    try { return await task; } finally { if (candidate.task === task) candidate.task = null; }
  }

  function cancel() {
    invalidate();
    state = account ? 'connected' : 'idle';
    return status();
  }

  async function disconnect() {
    invalidate();
    account = null;
    profiles = [];
    profileId = null;
    lastInstalledAt = null;
    lastPluginInstalledAt = null;
    persisted = false;
    state = 'idle';
    try { await sessionStore?.clear(); } catch { throw new NuvioAuthError('Impossible d’effacer la session Nuvio locale. Réessayez.'); }
    return status();
  }

  function close() {
    invalidate();
    account = null;
    profiles = [];
    profileId = null;
    lastInstalledAt = null;
    lastPluginInstalledAt = null;
    persisted = false;
    state = 'idle';
    return status();
  }

  async function restore() {
    const epoch = generation;
    let stored;
    try { stored = await sessionStore?.load(); } catch { throw new NuvioAuthError('Impossible de lire la session Nuvio locale.'); }
    if (!current(epoch) || !stored) return status();
    if (stored.version !== 1 || !token(stored.accessToken) || !token(stored.refreshToken) || !UUID.test(stored.userId ?? '') || !Number.isFinite(stored.expiresAt) || stored.expiresAt <= 0 || stored.expiresAt > now() + 604_800_000) {
      try { await sessionStore?.clear(); } catch {}
      return status();
    }
    account = { accessToken: stored.accessToken, refreshToken: stored.refreshToken, userId: stored.userId, expiresAt: stored.expiresAt };
    profileId = validProfileId(stored.profileId) ? stored.profileId : null;
    lastInstalledAt = Number.isFinite(stored.lastInstalledAt) && stored.lastInstalledAt > 0 && stored.lastInstalledAt <= now() ? stored.lastInstalledAt : null;
    lastPluginInstalledAt = Number.isFinite(stored.lastPluginInstalledAt) && stored.lastPluginInstalledAt > 0 && stored.lastPluginInstalledAt <= now() ? stored.lastPluginInstalledAt : null;
    persisted = true;
    state = 'connected';
    await loadProfiles(epoch);
    return status();
  }

  async function authorizeProfile(requestedProfile, pin, scope, epoch) {
    await loadProfiles(epoch);
    if (!current(epoch) || !account) throw new NuvioAuthError('La connexion Nuvio a été annulée.', 409);
    const profile = profiles.find(value => value.id === requestedProfile);
    if (!profile) throw new NuvioAuthError('Ce profil Nuvio n’existe plus. Choisissez un autre profil.', 400);
    if (scope === 'plugins' ? profile.usesPrimaryPlugins : profile.usesPrimaryAddons) throw new NuvioAuthError(`Ce profil utilise les ${scope} du profil principal. Sélectionnez le profil principal dans la liste.`, 409);
    if (profile.requiresPin) {
      if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) throw new NuvioAuthError('Saisissez le code PIN à quatre chiffres de ce profil Nuvio.', 400);
      const result = first(await authenticated('/rest/v1/rpc/verify_profile_pin', { body: { p_profile_id: requestedProfile, p_pin: pin } }, epoch));
      if (!result || typeof result.unlocked !== 'boolean' || !Number.isInteger(result.retry_after_seconds) || result.retry_after_seconds < 0 || result.retry_after_seconds > 86400) throw new NuvioAuthError();
      if (!result.unlocked) {
        const error = new NuvioAuthError(result.retry_after_seconds > 0 ? 'Ce profil Nuvio est temporairement verrouillé. Réessayez plus tard.' : 'Le code PIN du profil Nuvio est incorrect.', result.retry_after_seconds > 0 ? 423 : 403);
        error.retryAfterSeconds = result.retry_after_seconds;
        throw error;
      }
    }
  }

  async function install({ manifestUrl, profileId: requestedProfile, pin } = {}) {
    if (installTask) throw new NuvioAuthError('Un envoi vers Nuvio est déjà en cours.', 409);
    const url = manifest(manifestUrl);
    if (!url || !validProfileId(requestedProfile)) throw new NuvioAuthError('Lien de manifeste ou profil Nuvio invalide.', 400);
    const epoch = generation;
    const task = (async () => {
      await authorizeProfile(requestedProfile, pin, 'addons', epoch);
      const readPath = `/rest/v1/addons?select=id,url,sort_order,enabled&user_id=eq.${account.userId}&profile_id=eq.${requestedProfile}&order=sort_order`;
      async function existing() {
        const rows = await authenticated(readPath, { method: 'GET' }, epoch);
        if (!Array.isArray(rows) || rows.length > 5000 || rows.some(row => !row || typeof row.url !== 'string' || row.url.length > 8192 || typeof row.enabled !== 'boolean' || !Number.isInteger(row.sort_order) || row.sort_order < -2147483648 || row.sort_order >= 2147483647)) throw new NuvioAuthError();
        return rows;
      }
      let rows = await existing();
      if (!current(epoch) || !account) throw new NuvioAuthError('La connexion Nuvio a été annulée.', 409);
      if (!rows.some(row => row.url === url)) {
        try {
          await authenticated('/rest/v1/addons', { body: { user_id: account.userId, profile_id: requestedProfile, url, name: 'Alkoscan', enabled: true, sort_order: Math.max(-1, ...rows.map(row => row.sort_order)) + 1 }, headers: { Prefer: 'return=minimal' }, allowEmptyCreated: true }, epoch);
        } catch (error) {
          if (error.remoteStatus !== 409 || !current(epoch)) throw error;
          rows = await existing();
          if (!rows.some(row => row.url === url)) throw new NuvioAuthError('L’envoi vers Nuvio a rencontré un conflit. Réessayez.', 409);
        }
      }
      const alreadyPresent = rows.find(row => row.url === url);
      if (alreadyPresent && !alreadyPresent.enabled) {
        if (!UUID.test(alreadyPresent.id ?? '')) throw new NuvioAuthError();
        const patchPath = `/rest/v1/addons?id=eq.${alreadyPresent.id}&user_id=eq.${account.userId}&profile_id=eq.${requestedProfile}&url=eq.${encodeURIComponent(url)}`;
        const changed = await authenticated(patchPath, { method: 'PATCH', body: { enabled: true }, headers: { Prefer: 'return=representation' } }, epoch);
        if (!Array.isArray(changed) || changed.length !== 1 || changed[0]?.id !== alreadyPresent.id || changed[0]?.url !== url || changed[0]?.enabled !== true) throw new NuvioAuthError('L’addon Nuvio n’a pas pu être réactivé. Réessayez.');
      }
      if (!current(epoch)) return status();
      profileId = requestedProfile;
      lastInstalledAt = now();
      await save(epoch);
      return status();
    })();
    installTask = task;
    try { return await task; }
    catch (error) { if (!current(epoch)) return status(); throw error instanceof NuvioAuthError ? error : new NuvioAuthError(); }
    finally { if (installTask === task) installTask = null; }
  }

  async function installPlugin({ repositoryUrl, profileId: requestedProfile, pin } = {}) {
    if (installTask) throw new NuvioAuthError('Un envoi vers Nuvio est déjà en cours.', 409);
    let base, url;
    try {
      ({ base } = parsePluginProfileUrl(repositoryUrl));
      url = base + repositoryUrl.slice(repositoryUrl.indexOf('#'));
    } catch { throw new NuvioAuthError('Lien de plugin configuré ou profil Nuvio invalide.', 400); }
    if (!validProfileId(requestedProfile)) throw new NuvioAuthError('Lien de plugin configuré ou profil Nuvio invalide.', 400);
    const epoch = generation;
    const conflict = () => new NuvioAuthError('L’envoi du plugin vers Nuvio a rencontré un conflit. Réessayez.', 409);
    const sameBase = row => {
      try {
        const candidate = new URL(row.url);
        candidate.hash = '';
        return !candidate.search && candidate.href === base;
      } catch { return false; }
    };
    const task = (async () => {
      await authorizeProfile(requestedProfile, pin, 'plugins', epoch);
      const readPath = `/rest/v1/plugins?select=id,url,sort_order,enabled,updated_at&user_id=eq.${account.userId}&profile_id=eq.${requestedProfile}&order=sort_order`;
      async function existing() {
        const rows = await authenticated(readPath, { method: 'GET' }, epoch);
        if (!Array.isArray(rows) || rows.length > 5000 || rows.some(row => !row || !UUID.test(row.id ?? '') || typeof row.url !== 'string' || row.url.length > 4096 + MAX_PLUGIN_PROFILE_BYTES * 2 + 11 || typeof row.enabled !== 'boolean' || !Number.isInteger(row.sort_order) || row.sort_order < -2147483648 || row.sort_order >= 2147483647 || typeof row.updated_at !== 'string' || row.updated_at.length > 128 || /[\u0000-\u001f\u007f]/.test(row.updated_at) || !Number.isFinite(Date.parse(row.updated_at)))) throw new NuvioAuthError();
        return rows;
      }
      function matching(rows) {
        const found = rows.filter(sameBase);
        if (found.length > 1) throw conflict();
        return found[0];
      }
      async function confirmConflict() {
        const found = matching(await existing());
        if (!found || found.url !== url || found.enabled !== true) throw conflict();
      }
      const rows = await existing();
      if (!current(epoch) || !account) throw new NuvioAuthError('La connexion Nuvio a été annulée.', 409);
      const found = matching(rows);
      if (!found) {
        try {
          await authenticated('/rest/v1/plugins', {
            body: { user_id: account.userId, profile_id: requestedProfile, url, name: 'Alkoscan', repo_type: 'NUVIO_JS', enabled: true, sort_order: Math.max(-1, ...rows.map(row => row.sort_order)) + 1, updated_at: new Date(now()).toISOString() },
            headers: { Prefer: 'return=minimal' }, allowEmptyCreated: true,
          }, epoch);
        } catch (error) {
          if (error.remoteStatus !== 409 || !current(epoch)) throw error;
          await confirmConflict();
        }
      } else if (found.url !== url || !found.enabled) {
        const patchPath = `/rest/v1/plugins?id=eq.${found.id}&user_id=eq.${account.userId}&profile_id=eq.${requestedProfile}&updated_at=eq.${encodeURIComponent(found.updated_at)}`;
        // Even two local sends in the same millisecond must change the guard.
        const updatedAt = new Date(Math.max(now(), Date.parse(found.updated_at) + 1)).toISOString();
        let changed;
        let conflictConfirmed = false;
        try {
          changed = await authenticated(patchPath, {
            method: 'PATCH', body: { url, enabled: true, repo_type: 'NUVIO_JS', updated_at: updatedAt }, headers: { Prefer: 'return=representation' },
          }, epoch);
        } catch (error) {
          if (error.remoteStatus !== 409 || !current(epoch)) throw error;
          await confirmConflict();
          conflictConfirmed = true;
        }
        if (Array.isArray(changed) && changed.length === 0) await confirmConflict();
        else if (!conflictConfirmed && (!Array.isArray(changed) || changed.length !== 1 || changed[0]?.id !== found.id || changed[0]?.url !== url || changed[0]?.enabled !== true)) throw new NuvioAuthError('Le plugin Nuvio n’a pas pu être mis à jour. Réessayez.');
      }
      if (!current(epoch)) return status();
      profileId = requestedProfile;
      lastPluginInstalledAt = now();
      await save(epoch);
      return status();
    })();
    installTask = task;
    try { return await task; }
    catch (error) { if (!current(epoch)) return status(); throw error instanceof NuvioAuthError ? error : new NuvioAuthError(); }
    finally { if (installTask === task) installTask = null; }
  }

  return { start, poll, status, cancel, disconnect, restore, install, installPlugin, close };
}

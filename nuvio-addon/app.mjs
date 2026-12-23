import { isDeepStrictEqual } from 'node:util';
import { networkInterfaces } from 'node:os';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { defaultConfigPath, validateConfig } from './lib/config.mjs';
import { createConfigStore } from './lib/config-store.mjs';
import { createClients } from './lib/clients.mjs';
import { createCatalog } from './lib/catalog.mjs';
import { createAddonServer } from './server.mjs';
import { createSettingsServer } from './lib/settings-server.mjs';
import { createNuvioAuth } from './lib/nuvio-auth.mjs';
import { createNuvioSessionStore } from './lib/nuvio-session-store.mjs';

function openBrowser(url) {
  const command = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] :
    process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  execFile(command[0], command[1], { windowsHide: true }, () => {});
}

export async function startApplication({
  configPath = process.env.ALKOSCAN_NUVIO_CONFIG || defaultConfigPath,
  settingsPort = 7834, open = true, clientsFactory = createClients, authOptions = {}, nuvioOptions = {}, log = console.log,
  cachePath = `${configPath}.catalog-cache.json`, managedRuntime = null,
} = {}) {
  const store = await createConfigStore(configPath);
  if (managedRuntime && (managedRuntime.host !== '127.0.0.1' || managedRuntime.port !== 0 || !managedRuntime.publicUrl)) {
    throw new Error('Configuration du service hébergé invalide.');
  }
  const token = randomBytes(32).toString('base64url');
  let addon = null;
  let catalog = null;
  let activeConfig = null;
  let currentStatus = { state: 'incomplete', titles: 0, sources: 0, message: 'Ajoutez vos Pastes et connectez AllDebrid pour démarrer.' };
  let applying = Promise.resolve();
  let closed = false;

  function effectiveConfig() {
    const saved = store.config();
    if (!managedRuntime) return saved;
    const validated = validateConfig({ ...saved, host: '127.0.0.1', publicUrl: managedRuntime.publicUrl }, undefined, { allowIncomplete: true });
    return { ...validated, port: 0 };
  }

  async function stopCatalog() {
    const previous = catalog;
    catalog = null;
    await previous?.close?.();
  }

  function manifestUrls() {
    if (!addon || !activeConfig) return [];
    const config = activeConfig;
    const boundPort = addon.address()?.port ?? config.port;
    const origins = config.publicUrl ? [config.publicUrl] :
      config.host === '0.0.0.0' || config.host === '::' ?
        [...new Set(Object.values(networkInterfaces()).flat().filter(item => item && item.family === 'IPv4' && !item.internal).map(item => `http://${item.address}:${boundPort}`))] :
        [`http://${config.host.includes(':') ? `[${config.host}]` : config.host}:${boundPort}`];
    return (origins.length ? origins : [`http://127.0.0.1:${boundPort}`]).map(origin => `${origin}/${config.accessToken}/manifest.json`);
  }

  async function stopAddon() {
    if (!addon) return;
    const previous = addon;
    addon = null;
    await new Promise(resolve => { previous.close(resolve); previous.closeIdleConnections(); });
  }

  function apply({ refresh = false } = {}) {
    const task = applying.then(async () => {
      if (closed) return;
      const draft = effectiveConfig();
      const hasIndexes = Array.isArray(draft.indexPastes) ? draft.indexPastes.length > 0 : Boolean(draft.indexPaste);
      if (!draft.allDebridApiKey || !hasIndexes && !draft.pastes.length && !draft.files.length) {
        await stopAddon();
        await stopCatalog();
        currentStatus = { state: 'incomplete', titles: 0, sources: 0, message: !draft.allDebridApiKey ? 'Connectez AllDebrid pour activer la lecture.' : 'Ajoutez un index ou des Pastes.' };
        return;
      }
      if (addon && activeConfig) {
        const { preferences, ...runtime } = draft;
        const { preferences: previous, ...active } = activeConfig;
        if (isDeepStrictEqual(runtime, active)) {
          if (refresh) {
            await catalog.refresh();
            return;
          }
          if (!isDeepStrictEqual(previous, preferences)) addon.updatePreferences(preferences);
          activeConfig = draft;
          return;
        }
      }
      await stopAddon();
      await stopCatalog();
      activeConfig = null;
      currentStatus = { state: 'loading', titles: 0, sources: 0, message: 'Chargement des Pastes…' };
      try {
        const config = { ...validateConfig({ ...draft, port: draft.port || 7833 }), port: draft.port };
        const clients = clientsFactory(config);
        const nextCatalog = createCatalog(config, clients, { cachePath, onWarning: () => log('Actualisation impossible ; dernier catalogue conservé.') });
        catalog = nextCatalog;
        const items = await nextCatalog.snapshot();
        if (closed) return;
        const next = createAddonServer(config, { clients, catalog: nextCatalog, onEvent: event => {
          if (event.event === 'stream.request') log(`[Sources] ${event.type}, fiche ${event.idType} : recherche reçue.`);
          if (event.event === 'stream.result') log(`[Sources] ${event.count} version(s) trouvée(s).`);
          if (event.event === 'request.error') log('[Sources] Service indisponible.');
        } });
        await new Promise((resolve, reject) => { next.once('error', reject); next.listen(config.port, config.host, resolve); });
        addon = next;
        catalog = nextCatalog;
        activeConfig = config;
        currentStatus = { state: 'ready', titles: items.length, sources: catalog.status().sources, message: 'Prêt à rechercher vos sources dans Nuvio.' };
        log(`Catalogue chargé : ${items.length} titres, ${currentStatus.sources} sources.`);
      } catch {
        currentStatus = { state: 'error', titles: catalog?.status().titles ?? 0, sources: catalog?.status().sources ?? 0, message: 'Chargement impossible. Vérifiez les sources, leur accès et la disponibilité du port de l’addon.' };
      }
    });
    applying = task.catch(() => {});
    return task;
  }

  const runtime = {
    status: () => {
      const details = catalog?.status();
      return {
        ...currentStatus,
        ...(details ? { titles: details.titles, sources: details.sources, catalogState: details.state,
          lastLoadedAt: details.lastLoadedAt, nextRefreshAt: details.nextRefreshAt,
          refreshing: details.refreshing, cacheState: details.cacheState } : {}),
      };
    },
    manifestUrls,
    deployment: () => ({ mode: managedRuntime ? 'cloud' : 'local', ...(managedRuntime ? { publicUrl: managedRuntime.publicUrl } : {}) }),
  };
  const nuvioAuth = createNuvioAuth({ sessionStore: createNuvioSessionStore(`${configPath}.nuvio-session.json`), ...nuvioOptions });
  try { await nuvioAuth.restore(); }
  catch { log('Compte Nuvio momentanément indisponible ; réessayez depuis Connexion.'); }
  const settings = createSettingsServer({ store, token, runtime, onApply: apply, authOptions, nuvioAuth });
  await new Promise((resolve, reject) => { settings.once('error', reject); settings.listen(settingsPort, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${settings.address().port}/${token}/`;
  log(`Réglages Alkoscan : ${url}`);
  log(managedRuntime ? 'Service hébergé démarré.' : 'Laissez cette fenêtre ouverte pour utiliser l’addon. Ctrl+C pour arrêter.');
  if (open) openBrowser(url);
  const ready = apply();
  return {
    settings, url, ready, store, runtime, addonAddress: () => addon?.address() ?? null,
    async close() {
      closed = true;
      await new Promise(resolve => { settings.close(resolve); settings.closeAllConnections(); });
      await applying;
      await stopAddon();
      await stopCatalog();
    },
  };
}

async function main() {
  const sessionPath = `${process.env.ALKOSCAN_NUVIO_CONFIG || defaultConfigPath}.settings-session.json`;
  try {
    const prior = JSON.parse(await readFile(sessionPath, 'utf8'));
    const url = new URL(prior.url);
    if (url.origin === 'http://127.0.0.1:7834' && /^\/[A-Za-z0-9_-]{43}\/$/.test(url.pathname)) {
      const response = await fetch(new URL('api/state', url), { signal: AbortSignal.timeout(1000), redirect: 'error' });
      if (response.ok) { openBrowser(url.href); console.log('La page de réglages de l’addon est déjà ouverte.'); return; }
    }
  } catch {}
  const application = await startApplication();
  await writeFile(sessionPath, JSON.stringify({ url: application.url }), { mode: 0o600 });
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await application.close();
    await unlink(sessionPath).catch(() => {});
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Réglages indisponibles : vérifiez la configuration et fermez l’ancien service avant de relancer.'); process.exitCode = 1; });
}

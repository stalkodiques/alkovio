import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createAllDebridAuth } from './alldebrid-auth.mjs';
import { createNuvioAuth } from './nuvio-auth.mjs';
import { createPluginProfileUrl } from './plugin-profile.mjs';

const ASSETS = new Map([
  ['', ['index.html', 'text/html; charset=utf-8']], ['index.html', ['index.html', 'text/html; charset=utf-8']],
  ['settings.css', ['settings.css', 'text/css; charset=utf-8']], ['settings.js', ['settings.js', 'text/javascript; charset=utf-8']],
  ['resolution-style.mjs', ['../lib/resolution-style.mjs', 'text/javascript; charset=utf-8']],
]);

async function body(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) throw new Error('Format JSON requis.');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 65536) throw new Error('Réglages trop volumineux.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('Document JSON invalide.'); }
}

export function createSettingsServer({ store, token, runtime, onApply, authOptions = {}, nuvioAuth, nuvioOptions = {} }) {
  const prefix = `/${token}/`;
  let lastActionError = '';
  const auth = createAllDebridAuth({ ...authOptions, onConnected: async (apiKey, context = {}) => {
    const changed = await store.update({ allDebridApiKey: apiKey }, context);
    if (changed) await onApply();
  } });
  const nuvio = nuvioAuth ?? createNuvioAuth(nuvioOptions);

  function state() {
    return {
      config: store.publicConfig(), credentials: store.credentials(), runtime: runtime.status(),
      manifestUrls: runtime.manifestUrls(), auth: auth.status(), nuvio: nuvio.status(),
      deployment: runtime.deployment?.() ?? { mode: 'local' },
      ...(lastActionError ? { message: lastActionError } : {}),
    };
  }

  const server = http.createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const send = (status, data) => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(data));
    };
    try {
      const port = server.address()?.port;
      const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!allowedHosts.includes(request.headers.host)) return send(403, { error: 'Adresse de réglages refusée.' });
      const origins = allowedHosts.map(host => `http://${host}`);
      if (request.headers.origin && !origins.includes(request.headers.origin)) return send(403, { error: 'Origine refusée.' });
      const path = new URL(request.url, 'http://localhost').pathname;
      if (!path.startsWith(prefix)) return send(404, { error: 'Page inconnue.' });
      const route = path.slice(prefix.length);
      if (request.method === 'GET' && ASSETS.has(route)) {
        const [file, type] = ASSETS.get(route);
        const bytes = await readFile(new URL(`../public/${file}`, import.meta.url));
        response.writeHead(200, { 'Content-Type': type });
        return response.end(bytes);
      }
      if (request.method === 'GET' && route === 'api/state') return send(200, state());
      if (request.method === 'POST' && route === 'api/settings') {
        const patch = await body(request);
        if (patch.clearAllDebridApiKey === true || typeof patch.allDebridApiKey === 'string' && patch.allDebridApiKey.trim()) auth.cancel();
        await store.update(patch);
        await onApply();
        lastActionError = '';
        return send(200, state());
      }
      if (request.method === 'POST' && route === 'api/refresh') {
        await body(request);
        await onApply({ refresh: true });
        return send(200, state());
      }
      if (request.method === 'POST' && route === 'api/alldebrid/pin') {
        await body(request);
        return send(200, { auth: await auth.start() });
      }
      if (request.method === 'GET' && route === 'api/alldebrid/pin') return send(200, { auth: await auth.poll() });
      if (request.method === 'POST' && route === 'api/alldebrid/cancel') {
        await body(request);
        auth.cancel();
        return send(200, { auth: auth.status() });
      }
      if (request.method === 'POST' && route === 'api/nuvio/link') {
        await body(request);
        return send(200, { nuvio: await nuvio.start() });
      }
      if (request.method === 'GET' && route === 'api/nuvio/link') return send(200, { nuvio: await nuvio.poll() });
      if (request.method === 'POST' && route === 'api/nuvio/cancel') {
        await body(request);
        return send(200, { nuvio: await nuvio.cancel() });
      }
      if (request.method === 'POST' && route === 'api/nuvio/disconnect') {
        await body(request);
        return send(200, { nuvio: await nuvio.disconnect() });
      }
      if (request.method === 'POST' && route === 'api/nuvio/install') {
        const payload = await body(request);
        if (!payload || Array.isArray(payload) || typeof payload !== 'object' ||
          typeof payload.manifestUrl !== 'string' || !runtime.manifestUrls().includes(payload.manifestUrl)) {
          return send(400, { error: 'Démarrez le service et choisissez son adresse avant l’envoi à Nuvio.' });
        }
        return send(200, { nuvio: await nuvio.install({ manifestUrl: payload.manifestUrl, profileId: payload.profileId, pin: payload.pin }) });
      }
      if (request.method === 'POST' && route === 'api/plugin/profile') {
        const payload = await body(request);
        const repositoryUrl = createPluginProfileUrl(payload?.repositoryUrl, store.config());
        return send(200, { repositoryUrl });
      }
      if (request.method === 'POST' && route === 'api/nuvio/install-plugin') {
        const payload = await body(request);
        const repositoryUrl = createPluginProfileUrl(payload?.repositoryUrl, store.config());
        return send(200, { nuvio: await nuvio.installPlugin({ repositoryUrl, profileId: payload.profileId, pin: payload.pin }) });
      }
      return send(404, { error: 'Action inconnue.' });
    } catch (error) {
      // Only our local validation messages are exposed; upstream auth errors are
      // already redacted by its client. Never serialize causes or request data.
      const message = ['AllDebridAuthError', 'NuvioAuthError'].includes(error?.name) ? error.message :
        /^(Configuration invalide|Réglages|Champ de|Format JSON|Document JSON|Code Paste|Utilisez un code|URL Paste|publicUrl|Adresse d’écoute|Limite|Une préférence|Préférence|Les préférences|Valeur|La taille|Les tailles|Liste|Mode|Connectez|Ajoutez|Profil du plugin|Adresse du dépôt de plugin|Utilisez l’adresse HTTPS publique|Le plugin local utilise)/u.test(error?.message ?? '') ? error.message :
          'Action impossible. Vérifiez les réglages ou réessayez la connexion.';
      lastActionError = message;
      return send(400, { error: message });
    }
  });
  server.headersTimeout = 15000;
  server.requestTimeout = 30000;
  server.once('close', () => { auth.cancel(); nuvio.close?.(); });
  return server;
}

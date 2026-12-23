import http from 'node:http';

const MAX_SETTINGS_BODY = 65_536;
const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

export function cloudPublicOrigin(value, { allowHttpLoopback = true, allowLanHttp = false } = {}) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(value)) throw new Error('Renseignez ALKOSCAN_PUBLIC_URL avec l’origine HTTPS de votre hébergement.');
  let url;
  try { url = new URL(value); } catch { throw new Error('Adresse publique cloud invalide.'); }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  const octets = url.hostname.split('.');
  const rawAuthority = /^[A-Za-z]+:\/\/([^/?#]+)/.exec(value)?.[1] ?? '';
  const rawHost = rawAuthority.replace(/:\d+$/, '').toLowerCase();
  const ipv4 = rawHost === url.hostname && octets.length === 4 && octets.every(value => /^(?:0|[1-9]\d{0,2})$/.test(value) && Number(value) <= 255);
  const privateLan = ipv4 && (octets[0] === '10' || octets[0] === '192' && octets[1] === '168' || octets[0] === '172' && Number(octets[1]) >= 16 && Number(octets[1]) <= 31);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && (allowHttpLoopback && loopback || allowLanHttp && privateLan))) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('L’adresse du serveur doit être une origine HTTPS ; HTTP local demande une adresse autorisée.');
  return url.origin;
}

export function cloudAdminToken(value) {
  // Some deployment platforms generate standard Base64 secrets. Canonicalize
  // those bytes to a URL-safe path without changing their entropy.
  if (typeof value !== 'string' || !/^[A-Za-z0-9_+/-]{32,200}={0,2}$/.test(value)) throw new Error('ALKOSCAN_ADMIN_TOKEN doit contenir au moins 32 caractères aléatoires.');
  return value.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function safeHeaders(headers) {
  const omitted = new Set(HOP_HEADERS);
  for (const name of String(headers.connection ?? '').split(',')) omitted.add(name.trim().toLowerCase());
  return Object.fromEntries(Object.entries(headers).filter(([key]) => !omitted.has(key.toLowerCase())));
}

async function settingsBody(request) {
  const declared = request.headers['content-length'];
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > MAX_SETTINGS_BODY)) { request.resume(); throw new Error('body'); }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = error => {
      if (done) return;
      done = true;
      request.off('data', data); request.off('end', end);
      if (error) { request.resume(); reject(error); }
      else resolve(Buffer.concat(chunks, size));
    };
    const data = chunk => {
      size += chunk.length;
      if (size > MAX_SETTINGS_BODY) return finish(new Error('body'));
      chunks.push(chunk);
    };
    const end = () => finish();
    request.on('data', data);
    request.once('end', end);
    request.once('error', finish);
    request.once('aborted', () => finish(new Error('body')));
  });
}

/** One public listener, two private loopback services. No user-controlled proxy target. */
export function createCloudGateway({ application, publicUrl, adminToken, allowHttpLoopback = true, allowLanHttp = false }) {
  const origin = cloudPublicOrigin(publicUrl, { allowHttpLoopback, allowLanHttp });
  const publicHost = new URL(origin).host.toLowerCase();
  const adminPrefix = `/${cloudAdminToken(adminToken)}/`;
  const settingsUrl = new URL(application.url);
  const settingsAddress = application.settings.address();
  if (settingsUrl.protocol !== 'http:' || settingsUrl.hostname !== '127.0.0.1' || settingsUrl.username || settingsUrl.password || settingsUrl.search || settingsUrl.hash || Number(settingsUrl.port) !== settingsAddress?.port || settingsAddress.address !== '127.0.0.1' || !/^\/[A-Za-z0-9_-]{24,200}\/$/.test(settingsUrl.pathname)) throw new Error('Le service de réglages cloud doit rester sur la boucle locale.');
  if (adminPrefix === `/${application.store.config().accessToken}/`) throw new Error('Les accès aux réglages et à l’addon doivent être distincts.');

  const upstreams = new Set();
  let closing = false;
  const server = http.createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (origin.startsWith('https:')) response.setHeader('Strict-Transport-Security', 'max-age=31536000');
    const send = (status, error) => {
      if (response.destroyed || response.writableEnded) return;
      if (response.headersSent) { response.destroy(); return; }
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(error ? { error } : { status: 'ok' }));
    };
    if (closing) return send(503, 'Service en cours d’arrêt.');
    const raw = request.url ?? '';
    if (!raw.startsWith('/') || raw.startsWith('//') || raw.length > 16384 || /[^\x21-\x7e]|\\/.test(raw)) return send(400, 'Adresse invalide.');
    const separator = raw.indexOf('?');
    const path = separator < 0 ? raw : raw.slice(0, separator);
    const search = separator < 0 ? '' : raw.slice(separator);
    // Keep routing and the upstream URL parser in agreement, including encoded
    // separators and dot segments that could otherwise escape the private path.
    if (path.split('/').some(segment => /^\.{1,2}$/.test(segment.replace(/%2e/ig, '.')))) return send(400, 'Adresse invalide.');
    if (path === '/healthz' && !search && ['GET', 'HEAD'].includes(request.method)) {
      if (request.method === 'HEAD') { response.writeHead(200); response.end(); return; }
      return send(200);
    }
    if (String(request.headers.host ?? '').toLowerCase() !== publicHost) return send(403, 'Adresse publique refusée.');
    const isAdmin = path.startsWith(adminPrefix) || path === adminPrefix.slice(0, -1);
    if (isAdmin && /%(?:2f|5c)/i.test(path)) return send(400, 'Adresse invalide.');
    if (isAdmin && request.headers.origin && request.headers.origin !== origin) return send(403, 'Origine refusée.');
    if (isAdmin && !['GET', 'HEAD', 'POST'].includes(request.method)) return send(405, 'Méthode refusée.');
    if (isAdmin && path === adminPrefix.slice(0, -1)) {
      if (!['GET', 'HEAD'].includes(request.method)) return send(404, 'Page inconnue.');
      response.writeHead(308, { Location: adminPrefix }); response.end(); return;
    }
    const accessToken = application.store.config().accessToken;
    const addonPrefix = typeof accessToken === 'string' && /^[A-Za-z0-9_-]{24,200}$/.test(accessToken) ? `/${accessToken}/` : null;
    const isAddon = !isAdmin && addonPrefix && path.startsWith(addonPrefix);
    if (!isAdmin && !isAddon) return send(404, 'Page inconnue.');
    const address = isAdmin ? settingsAddress : application.addonAddress();
    if (!address || address.address !== '127.0.0.1' || !Number.isInteger(address.port) || address.port < 1 || address.port > 65535) return send(503, 'L’addon n’est pas encore prêt. Ouvrez ses réglages pour le configurer.');
    let payload;
    if (isAdmin) {
      try { payload = await settingsBody(request); }
      catch { response.setHeader('Connection', 'close'); return send(413, 'Réglages trop volumineux.'); }
      if (request.aborted || response.destroyed) return;
    }
    const headers = safeHeaders(request.headers);
    for (const name of Object.keys(headers)) {
      if (/^(?:x-forwarded-|x-real-ip$|forwarded$|authorization$|cookie$|host$|origin$)/i.test(name)) delete headers[name];
    }
    headers.host = `127.0.0.1:${address.port}`;
    if (isAdmin) {
      headers['content-length'] = String(payload.length);
      if (request.headers.origin) headers.origin = settingsUrl.origin;
    } else if (request.headers.origin) {
      // The addon protocol intentionally uses CORS for native/web clients.
      headers.origin = request.headers.origin;
    }
    const upstream = http.request({
      hostname: '127.0.0.1', port: address.port, method: request.method,
      path: (isAdmin ? settingsUrl.pathname + path.slice(adminPrefix.length) : path) + search,
      headers, agent: false,
    }, incoming => {
      const output = safeHeaders(incoming.headers);
      if (isAdmin && output.location) {
        // Settings never need an external redirect. A stray loopback Location
        // must not expose the internal nonce or send the browser to the host PC.
        incoming.resume(); upstream.destroy(); return send(502, 'Réponse de réglages invalide.');
      }
      if (response.destroyed) { incoming.destroy(); return; }
      response.writeHead(incoming.statusCode ?? 502, output);
      incoming.on('error', () => send(502, 'Service momentanément indisponible.'));
      incoming.pipe(response);
    });
    upstreams.add(upstream);
    upstream.once('close', () => upstreams.delete(upstream));
    upstream.on('error', () => send(502, 'Service momentanément indisponible.'));
    upstream.setTimeout(120000, () => upstream.destroy());
    request.once('aborted', () => upstream.destroy());
    response.once('close', () => { if (!response.writableEnded) upstream.destroy(); });
    if (isAdmin) upstream.end(payload);
    else { request.on('error', () => upstream.destroy()); request.pipe(upstream); }
  });
  server.headersTimeout = 15000;
  server.requestTimeout = 30000;
  server.closeGateway = async () => {
    if (closing) return;
    closing = true;
    for (const upstream of upstreams) upstream.destroy();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  };
  return server;
}

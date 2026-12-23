import { mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startApplication } from './app.mjs';
import { createCloudGateway, cloudPublicOrigin, cloudAdminToken } from './lib/cloud-gateway.mjs';

export async function startCloudApplication({
  env = process.env,
  applicationFactory = startApplication,
  applicationOptions = {},
  allowHttpLoopback = true,
  allowLanHttp = env.ALKOSCAN_ALLOW_LAN_HTTP === '1',
  log = console.log,
} = {}) {
  const publicUrl = cloudPublicOrigin(env.ALKOSCAN_PUBLIC_URL || env.RENDER_EXTERNAL_URL, { allowHttpLoopback, allowLanHttp });
  const adminToken = cloudAdminToken(env.ALKOSCAN_ADMIN_TOKEN);
  const port = env.PORT === undefined ? 8080 : Number(env.PORT);
  if (!Number.isInteger(port) || port < (allowHttpLoopback ? 0 : 1) || port > 65535) throw new Error('PORT doit être un port TCP valide.');
  const dataDir = resolve(env.ALKOSCAN_DATA_DIR || '/data');
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  let application;
  let gateway;
  try {
    application = await applicationFactory({
      ...applicationOptions,
      configPath: join(dataDir, 'config.local.json'),
      cachePath: join(dataDir, 'catalog-cache.json'),
      managedRuntime: { publicUrl, host: '127.0.0.1', port: 0 },
      settingsPort: 0, open: false, log: () => {},
    });
    gateway = createCloudGateway({ application, publicUrl, adminToken, allowHttpLoopback, allowLanHttp });
    await new Promise((resolve, reject) => { gateway.once('error', reject); gateway.listen(port, '0.0.0.0', resolve); });
  } catch (error) {
    await gateway?.closeGateway();
    await application?.close();
    throw error;
  }
  log('Alkoscan cloud démarré ; les données et le cache restent sur le volume privé.');
  let closed = false;
  return {
    application, gateway, publicUrl, adminUrl: `${publicUrl}/${adminToken}/`,
    ready: application.ready,
    async close() {
      if (closed) return;
      closed = true;
      await gateway.closeGateway();
      await application.close();
    },
  };
}

export async function main() {
  const cloud = await startCloudApplication();
  // This is the operator's private deployment console, not an HTTP response.
  // It is the only startup log containing a private URL; never log API keys.
  console.log(`Réglages privés : ${cloud.adminUrl}`);
  const close = () => { void cloud.close().catch(() => { process.exitCode = 1; }); };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  return cloud;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Démarrage cloud impossible : vérifiez l’origine HTTPS, le secret administrateur, le port et le volume de données.'); process.exitCode = 1; });
}

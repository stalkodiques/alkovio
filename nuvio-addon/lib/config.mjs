import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { normalizePreferences } from './preferences.mjs';

export const defaultConfigPath = fileURLToPath(new URL('../config.local.json', import.meta.url));

function text(value, name, maximum = 16384) {
  if (typeof value !== 'string' || value.length > maximum || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Error(`Configuration invalide : ${name}.`);
  }
  return value.trim();
}

export function pasteId(value) {
  let id = text(value, 'code Paste', 300);
  if (/^https?:\/\//i.test(id)) {
    let url;
    try { url = new URL(id); } catch { throw new Error('URL Paste invalide.'); }
    if (url.protocol !== 'https:' || url.hostname !== 'paste.lesalkodiques.com' || url.port || url.username || url.password || url.search || url.hash) {
      throw new Error('Utilisez un code Paste ou son URL https://paste.lesalkodiques.com/code.');
    }
    id = url.pathname.replace(/^\//, '').replace(/\/$/, '');
  }
  if (!/^[A-Za-z0-9_-]{4,100}$/.test(id)) throw new Error('Code Paste invalide (4 à 100 lettres, chiffres, tirets).');
  return id;
}

function indexPastes(raw) {
  // An explicit list, including [], always wins over the legacy single value.
  const entries = raw.indexPastes === undefined ? (raw.indexPaste ? [raw.indexPaste] : []) : raw.indexPastes;
  if (!Array.isArray(entries)) throw new Error('Liste d’index Paste invalide.');
  if (entries.length > 128) throw new Error('Limite : 128 entrées d’index Paste.');
  const normalized = [...new Set(entries.map(pasteId))];
  if (normalized.length > 32) throw new Error('Limite : 32 index Paste distincts.');
  return normalized;
}

export function validateConfig(raw, baseDir = dirname(defaultConfigPath), { allowIncomplete = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Configuration JSON invalide.');
  const config = {};
  for (const [key, fallback, min, max] of [
    ['port', 7833, 1, 65535], ['refreshSeconds', 43200, 30, 86400],
    ['pageSize', 100, 1, 200], ['maxStreams', 50, 1, 200], ['requestTimeoutMs', 15000, 1000, 60000],
  ]) {
    config[key] = raw[key] ?? fallback;
    if (!Number.isInteger(config[key]) || config[key] < min || config[key] > max) throw new Error(`Configuration invalide : ${key}.`);
  }
  config.host = text(raw.host ?? '0.0.0.0', 'host', 253);
  if (!config.host || !/^[a-zA-Z0-9.:[\]_-]+$/.test(config.host)) throw new Error('Adresse d’écoute invalide.');
  for (const key of ['pasteApiKey', 'allDebridApiKey', 'tmdbApiKey']) config[key] = text(raw[key] ?? '', key);
  if (!allowIncomplete && !config.allDebridApiKey) throw new Error('Connectez AllDebrid dans les réglages.');
  config.accessToken = text(raw.accessToken ?? '', 'accessToken', 200);
  if (!/^[A-Za-z0-9_-]{24,200}$/.test(config.accessToken)) throw new Error('Lancez la configuration pour générer un accessToken privé (24 caractères minimum).');
  config.publicUrl = text(raw.publicUrl ?? '', 'publicUrl', 2048).replace(/\/$/, '');
  if (config.publicUrl) {
    let url;
    try { url = new URL(config.publicUrl); } catch { throw new Error('publicUrl doit être une URL HTTP ou HTTPS.'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
      throw new Error('publicUrl doit être une origine HTTP ou HTTPS, sans chemin ni identifiants.');
    }
    config.publicUrl = url.origin;
  }
  config.indexPastes = indexPastes(raw);
  config.indexPaste = config.indexPastes[0] ?? '';
  if (!Array.isArray(raw.pastes ?? []) || !Array.isArray(raw.files ?? [])) throw new Error('pastes et files doivent être des listes.');
  config.pastes = (raw.pastes ?? []).map(item => {
    const id = pasteId(typeof item === 'string' ? item : item?.id);
    return { id, name: text(typeof item === 'string' ? '' : item.name ?? '', 'nom Paste', 200) || id };
  });
  config.files = (raw.files ?? []).map(item => {
    const path = text(typeof item === 'string' ? item : item?.path, 'fichier Paste', 4096);
    if (!path) throw new Error('Chemin de fichier Paste vide.');
    return { path: resolve(baseDir, path), name: text(typeof item === 'string' ? '' : item.name ?? '', 'nom fichier', 200) || 'Paste local' };
  });
  if (!allowIncomplete && !config.indexPastes.length && !config.pastes.length && !config.files.length) throw new Error('Ajoutez un index ou des Pastes dans les réglages.');
  if (config.pastes.length + config.files.length > 128) throw new Error('Limite : 128 sources.');
  config.preferences = normalizePreferences(raw.preferences);
  return config;
}

export async function loadConfig(path = process.env.ALKOSCAN_NUVIO_CONFIG || defaultConfigPath) {
  let raw;
  try {
    const content = await readFile(path, 'utf8');
    if (Buffer.byteLength(content) > 65536) throw new Error();
    raw = JSON.parse(content);
  } catch {
    throw new Error('Configuration locale absente ou illisible. Lancez Configurer-Addon-Nuvio.bat ou npm run configure dans nuvio-addon.');
  }
  if (raw?.refreshSeconds === 300) raw.refreshSeconds = 43200;
  return validateConfig(raw, dirname(resolve(path)));
}

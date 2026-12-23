import { normalizePreferences } from './preferences.mjs';
import { pasteId } from './config.mjs';

export const MAX_PLUGIN_PROFILE_BYTES = 16384;
const FIELDS = new Set(['version', 'indexPastes', 'pastes', 'preferences', 'allDebridApiKey', 'pasteApiKey', 'maxStreams']);
const fail = () => { throw new Error('Profil du plugin invalide. Vérifiez les sources et les réglages enregistrés.'); };

function credential(value, required = false) {
  if (typeof value !== 'string' || value.length > 16384 || /[\u0000-\u0020\u007f]/.test(value) || required && !value) fail();
  return value;
}

export function normalizePluginProfile(value) {
  if (!value || Array.isArray(value) || typeof value !== 'object' || value.version !== 1 || Object.keys(value).some(key => !FIELDS.has(key))) fail();
  if (!Array.isArray(value.indexPastes) || value.indexPastes.length > 32 || !Array.isArray(value.pastes) || value.pastes.length > 128) fail();
  let indexPastes, pastes, preferences;
  try {
    indexPastes = [...new Set(value.indexPastes.map(pasteId))];
    pastes = value.pastes.map(item => {
      if (!item || Array.isArray(item) || typeof item !== 'object' || Object.keys(item).some(key => !['id', 'name'].includes(key)) || typeof item.name !== 'string' || item.name.length > 200 || /[\u0000-\u001f\u007f]/.test(item.name)) fail();
      return { id: pasteId(item.id), name: item.name };
    });
    preferences = normalizePreferences(value.preferences);
  } catch { fail(); }
  if (!indexPastes.length && !pastes.length || !Number.isInteger(value.maxStreams) || value.maxStreams < 1 || value.maxStreams > 200) fail();
  const result = {
    version: 1, indexPastes, pastes, preferences,
    allDebridApiKey: credential(value.allDebridApiKey, true),
    pasteApiKey: credential(value.pasteApiKey ?? ''), maxStreams: value.maxStreams,
  };
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_PLUGIN_PROFILE_BYTES) throw new Error('Profil du plugin trop volumineux. Réduisez les sources ou les mots personnalisés.');
  return result;
}

export function profileFromConfig(config) {
  if (config.files?.length) throw new Error('Le plugin local utilise des Pastes en ligne. Remplacez les exports locaux avant de créer son profil.');
  return normalizePluginProfile({
    version: 1, indexPastes: config.indexPastes ?? (config.indexPaste ? [config.indexPaste] : []),
    pastes: config.pastes ?? [], preferences: config.preferences,
    allDebridApiKey: config.allDebridApiKey, pasteApiKey: config.pasteApiKey ?? '',
    // getStreams has no deferred resolver on the official JS contract. Keep
    // account requests bounded while these experimental clients are tested.
    maxStreams: Math.min(config.maxStreams ?? 5, 5),
  });
}

export function pluginRepositoryBase(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\u0000-\u0020\u007f]/.test(value)) throw new Error('Adresse du dépôt de plugin invalide.');
  let url;
  try { url = new URL(value); } catch { throw new Error('Adresse du dépôt de plugin invalide.'); }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/manifest.json')) throw new Error('Utilisez l’adresse HTTPS publique du manifest.json du dépôt, sans paramètres ni fragment.');
  return url.href;
}

export function createPluginProfileUrl(repositoryUrl, config) {
  const base = pluginRepositoryBase(repositoryUrl);
  const profile = profileFromConfig(config);
  const encoded = Buffer.from(JSON.stringify(profile), 'utf8').toString('hex');
  return `${base}#alkoscan=${encoded}`;
}

export function parsePluginProfileUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 + MAX_PLUGIN_PROFILE_BYTES * 2 + 11) fail();
  const separator = value.indexOf('#');
  if (separator < 0) fail();
  const base = pluginRepositoryBase(value.slice(0, separator));
  const match = /^alkoscan=([a-f0-9]+)$/.exec(value.slice(separator + 1));
  if (!match || match[1].length % 2 || match[1].length > MAX_PLUGIN_PROFILE_BYTES * 2) fail();
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(match[1], 'hex'))); } catch { fail(); }
  return { base, profile: normalizePluginProfile(data) };
}

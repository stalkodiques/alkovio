import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { defaultConfigPath, validateConfig } from './config.mjs';

const FIELDS = new Set(['host', 'port', 'publicUrl', 'indexPaste', 'indexPastes', 'pastes', 'files', 'refreshSeconds', 'pageSize', 'maxStreams', 'requestTimeoutMs', 'preferences']);
const SECRETS = ['pasteApiKey', 'allDebridApiKey', 'tmdbApiKey'];
const CLEAR = { pasteApiKey: 'clearPasteApiKey', allDebridApiKey: 'clearAllDebridApiKey', tmdbApiKey: 'clearTmdbApiKey' };

export async function createConfigStore(path = process.env.ALKOSCAN_NUVIO_CONFIG || defaultConfigPath) {
  const absolutePath = resolve(path);
  const base = dirname(absolutePath);
  let raw = { accessToken: randomBytes(32).toString('base64url') };
  try {
    const text = await readFile(absolutePath, 'utf8');
    if (Buffer.byteLength(text) > 65536) throw new Error('size');
    raw = JSON.parse(text);
    // Upgrade the previous default; deliberate shorter custom intervals stay.
    if (raw?.refreshSeconds === 300) raw.refreshSeconds = 43200;
    if (!raw.accessToken) raw.accessToken = randomBytes(32).toString('base64url');
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Configuration locale illisible. Conservez votre fichier puis corrigez son format JSON.');
  }
  let current = validateConfig(raw, base, { allowIncomplete: true });
  let queue = Promise.resolve();

  function publicConfig() {
    const { accessToken, pasteApiKey, allDebridApiKey, tmdbApiKey, ...safe } = current;
    return structuredClone(safe);
  }

  function update(patch, { isCurrent = () => true } = {}) {
    const task = queue.then(async () => {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Réglages invalides.');
      if (!isCurrent()) return false;
      const candidate = structuredClone(current);
      for (const [field, value] of Object.entries(patch)) {
        if (field === 'preferences' && value && typeof value === 'object' && !Array.isArray(value)) candidate.preferences = { ...candidate.preferences, ...value };
        else if (FIELDS.has(field)) candidate[field] = value;
        else if (!SECRETS.includes(field) && !Object.values(CLEAR).includes(field)) throw new Error('Champ de réglage inconnu.');
      }
      // Older API callers replace/clear the whole index selection with indexPaste.
      // Let validation migrate that value; never resurrect a legacy alias when a
      // new caller explicitly supplied indexPastes, especially an empty list.
      if (Object.hasOwn(patch, 'indexPaste') && !Object.hasOwn(patch, 'indexPastes')) candidate.indexPastes = undefined;
      for (const field of SECRETS) {
        if (Object.hasOwn(patch, CLEAR[field]) && typeof patch[CLEAR[field]] !== 'boolean') throw new Error('Réglages de clé invalides.');
        if (patch[CLEAR[field]] === true) candidate[field] = '';
        else if (Object.hasOwn(patch, field) && (typeof patch[field] !== 'string' || patch[field].trim() !== '')) candidate[field] = patch[field];
      }
      const next = validateConfig(candidate, base, { allowIncomplete: true });
      const temporaryPath = `${absolutePath}.${randomBytes(8).toString('hex')}.tmp`;
      try {
        await writeFile(temporaryPath, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        if (!isCurrent()) return false;
        await rename(temporaryPath, absolutePath);
        current = next;
        return true;
      } finally { await unlink(temporaryPath).catch(() => {}); }
    });
    queue = task.catch(() => {});
    return task;
  }

  return {
    path: absolutePath,
    config: () => structuredClone(current),
    publicConfig,
    credentials: () => ({ allDebrid: Boolean(current.allDebridApiKey), paste: Boolean(current.pasteApiKey), tmdb: Boolean(current.tmdbApiKey) }),
    update,
  };
}

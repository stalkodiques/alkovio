import { createReadStream } from 'node:fs';
import { open, rename, unlink, stat } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

const VERSION = 1;
const MAX_BYTES = 512_000_000;
const MAX_LINE_BYTES = 16_000_000;
const ITEM_FIELDS = ['type', 'tmdbId', 'title', 'year', 'groups', 'cast', 'director', 'genres', 'links'];
const LINK_FIELDS = ['key', 'episode', 'quality', 'sizeGiB', 'season', 'sourceId', 'sourceName'];
const type = value => value === 'movie' || value === 'series';
const integer = value => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff;
const strings = value => Array.isArray(value) && value.every(item => typeof item === 'string');
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const ownFields = (value, fields) => plain(value) && Object.keys(value).every(key => fields.includes(key));

/** Hash source configuration and source access without storing API credentials. */
export function catalogFingerprint(config, { maxCatalogBytes = 1_280_000_000 } = {}) {
  const indexes = config.indexPastes === undefined ? (config.indexPaste ? [config.indexPaste] : []) : config.indexPastes;
  const files = (config.files ?? []).map(file => {
    const source = typeof file === 'string' ? { path: file } : file;
    const path = resolve(source.path);
    return [process.platform === 'win32' ? path.toLowerCase() : path, source.name ?? ''];
  });
  return createHash('sha256').update(JSON.stringify({ version: VERSION, indexes, maxCatalogBytes,
    pastes: config.pastes ?? [], files, pasteApiKey: config.pasteApiKey ?? '' })).digest('hex');
}

function validItem(item) {
  if (!ownFields(item, ITEM_FIELDS) || !type(item.type) || typeof item.tmdbId !== 'string' ||
    !/^[1-9]\d*$/.test(item.tmdbId) || typeof item.title !== 'string' ||
    typeof item.year !== 'string' || !['groups', 'cast', 'director', 'genres'].every(field => strings(item[field])) ||
    !Array.isArray(item.links) || !item.links.length) return false;
  return item.links.every(link => ownFields(link, LINK_FIELDS) && typeof link.key === 'string' && /^[A-Za-z0-9_-]+$/.test(link.key) &&
    typeof link.quality === 'string' && typeof link.sourceId === 'string' && typeof link.sourceName === 'string' &&
    (link.sizeGiB === null || typeof link.sizeGiB === 'number' && Number.isFinite(link.sizeGiB) && link.sizeGiB >= 0) &&
    (item.type === 'movie' ? link.season === null && link.episode === null : integer(link.season) && integer(link.episode) && link.episode > 0));
}

async function* lines(path, maximum, maxLine) {
  if ((await stat(path)).size > maximum) throw new Error('size');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '', total = 0;
  for await (const chunk of createReadStream(path)) {
    total += chunk.length;
    if (total > maximum) throw new Error('size');
    pending += decoder.decode(chunk, { stream: true });
    let start = 0, end;
    while ((end = pending.indexOf('\n', start)) !== -1) {
      const line = pending.slice(start, end);
      if (Buffer.byteLength(line) > maxLine) throw new Error('line');
      yield line;
      start = end + 1;
    }
    pending = pending.slice(start);
    if (Buffer.byteLength(pending) > maxLine) throw new Error('line');
  }
  pending += decoder.decode();
  if (pending) throw new Error('incomplete');
}

/** Streaming JSON-lines avoids a second giant string for a large library.
 * This file contains private Paste links. It belongs on the server's data volume.
 */
export function createCatalogCache(path, { maxBytes = MAX_BYTES, maxLineBytes = MAX_LINE_BYTES } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BYTES ||
    !Number.isSafeInteger(maxLineBytes) || maxLineBytes < 1 || maxLineBytes > MAX_LINE_BYTES) throw new Error('Limite de cache catalogue invalide.');
  let serial = Promise.resolve();
  return {
    async load(fingerprint) {
      try {
        let header = null, complete = false, inCatalogs = false;
        const items = [], definitions = [], memberships = new Map(), identities = new Set(), catalogIds = new Set();
        for await (const line of lines(path, maxBytes, maxLineBytes)) {
          if (complete || !line) throw new Error('format');
          const value = JSON.parse(line);
          if (!header) {
            if (!ownFields(value, ['format', 'version', 'fingerprint', 'generatedAt', 'signature', 'sourceCount']) ||
              value.format !== 'alkoscan-catalog' || value.version !== VERSION || value.fingerprint !== fingerprint ||
              typeof fingerprint !== 'string' || !/^[a-f\d]{64}$/.test(fingerprint) || !Number.isFinite(value.generatedAt) || value.generatedAt < 0 ||
              !Number.isSafeInteger(value.sourceCount) || value.sourceCount < 1 || value.sourceCount > 128 ||
              !(value.signature === null || typeof value.signature === 'string' && /^[a-f\d]{64}$/.test(value.signature))) throw new Error('header');
            header = value;
          } else if (ownFields(value, ['item']) && Object.hasOwn(value, 'item')) {
            if (inCatalogs || !validItem(value.item)) throw new Error('item');
            const identity = `${value.item.type}:${value.item.tmdbId}`;
            if (identities.has(identity)) throw new Error('duplicate');
            identities.add(identity);
            items.push(value.item);
          } else if (ownFields(value, ['catalog', 'members']) && plain(value.catalog)) {
            inCatalogs = true;
            const definition = value.catalog;
            if (!ownFields(definition, ['id', 'type', 'name']) || typeof definition.id !== 'string' || !/^paste-[a-f\d]{64}$/.test(definition.id) ||
              !type(definition.type) || typeof definition.name !== 'string' || catalogIds.has(definition.id) || definitions.length >= 256 ||
              !Array.isArray(value.members) || !value.members.length) throw new Error('catalog');
            const members = new Set();
            for (const index of value.members) {
              if (!Number.isSafeInteger(index) || index < 0 || index >= items.length || items[index].type !== definition.type || members.has(items[index])) throw new Error('membership');
              members.add(items[index]);
            }
            catalogIds.add(definition.id);
            definitions.push(definition);
            memberships.set(definition.id, members);
          } else if (ownFields(value, ['complete', 'items', 'catalogs']) && value.complete === true && value.items === items.length && value.catalogs === definitions.length) {
            complete = true;
          } else throw new Error('format');
        }
        if (!header || !complete || definitions.length > header.sourceCount * 2 || (items.length > 0 && !definitions.length)) return null;
        const used = new Set();
        for (const members of memberships.values()) for (const item of members) used.add(item);
        if (used.size !== items.length) return null;
        return { ...header, items, definitions, memberships };
      } catch {
        // Corruption, permission errors, old formats and changed sources fall
        // back to a normal source load. Never expose a private path or contents.
        return null;
      }
    },
    save(snapshot, { isCurrent = () => true } = {}) {
      const task = serial.then(async () => {
        if (!isCurrent()) return false;
        const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
        let handle, bytes = 0;
        try {
          handle = await open(temporary, 'wx', 0o600);
          async function write(value) {
            if (!isCurrent()) throw new Error('cancel');
            const line = JSON.stringify(value) + '\n';
            const length = Buffer.byteLength(line);
            bytes += length;
            if (length > maxLineBytes || bytes > maxBytes) throw new Error('size');
            await handle.writeFile(line, 'utf8');
          }
          await write({ format: 'alkoscan-catalog', version: VERSION, fingerprint: snapshot.fingerprint,
            generatedAt: snapshot.generatedAt, signature: snapshot.signature, sourceCount: snapshot.sourceCount });
          const indices = new Map();
          for (const [index, item] of snapshot.items.entries()) {
            indices.set(item, index);
            const projected = Object.fromEntries(ITEM_FIELDS.filter(key => key !== 'links').map(key => [key, item[key]]));
            projected.links = item.links.map(link => Object.fromEntries(LINK_FIELDS.map(key => [key, link[key]])));
            await write({ item: projected });
          }
          for (const definition of snapshot.definitions) {
            const members = [...snapshot.memberships.get(definition.id)].map(item => indices.get(item));
            await write({ catalog: definition, members });
          }
          await write({ complete: true, items: snapshot.items.length, catalogs: snapshot.definitions.length });
          await handle.sync();
          await handle.close(); handle = null;
          if (!isCurrent()) return false;
          await rename(temporary, path);
          return true;
        } catch { return false; }
        finally {
          await handle?.close().catch(() => {});
          await unlink(temporary).catch(() => {});
        }
      });
      serial = task.catch(() => {});
      return task;
    },
  };
}

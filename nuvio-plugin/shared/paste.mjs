const ID = /^[A-Za-z0-9_-]{4,100}$/;
const KEY = /^[A-Za-z0-9_-]+$/;
const TYPES = new Map([['film', 'movie'], ['serie', 'series'], ['série', 'series'], ['tv', 'series']]);
const HEADER_START = 'CAT;TMDB;TITLE;SAISON;GROUPES;CAST;DIRECTOR;NETWORK;YEAR;GENRES;RES;';
const URL_HEADER = 'URLS=https://alldebrid.com/f/';

function fail(message) { throw new Error(message); }

// Separators inside structured values belong to the value. Quotes in free-text
// titles, including apostrophes, are never interpreted as CSV delimiters.
function fields(line) {
  const result = [];
  const stack = [];
  let start = 0, quote = '', escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (stack.length && (ch === "'" || ch === '"')) quote = ch;
    else if (ch === '[' || ch === '{') stack.push(ch);
    else if (ch === ']' || ch === '}') {
      if (stack.pop() !== (ch === ']' ? '[' : '{')) fail('Structure de ligne invalide.');
    } else if (ch === ';' && !stack.length) {
      result.push(line.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (quote || stack.length) fail('Structure de ligne incomplète.');
  result.push(line.slice(start).trim());
  return result;
}

// A deliberately small data grammar: quoted strings and numbers, never code.
// Episode maps are arrays of pairs to retain repeated episode keys.
function structured(raw, map = false) {
  let position = 0;
  const input = raw.trim();
  const skip = () => { while (/\s/.test(input[position] ?? '') && position < input.length) position++; };
  function scalar() {
    skip();
    const quote = input[position];
    if (quote === "'" || quote === '"') {
      position++;
      let output = '';
      while (position < input.length) {
        const ch = input[position++];
        if (ch === quote) return output;
        if (ch !== '\\') { output += ch; continue; }
        if (position >= input.length) fail('Échappement incomplet.');
        const escaped = input[position++];
        const known = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '\\': '\\', '/': '/', "'": "'", '"': '"' };
        if (escaped === 'u') {
          const hex = input.slice(position, position + 4);
          if (!/^[\da-fA-F]{4}$/.test(hex)) fail('Échappement Unicode invalide.');
          output += String.fromCharCode(parseInt(hex, 16));
          position += 4;
        } else if (Object.hasOwn(known, escaped)) output += known[escaped];
        else fail('Échappement invalide.');
      }
      fail('Guillemet non fermé.');
    }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(input.slice(position));
    if (!number) fail('Valeur de liste invalide.');
    position += number[0].length;
    return number[0];
  }
  const opening = map ? '{' : '[', closing = map ? '}' : ']';
  if (!input) return [];
  if (input[position++] !== opening) fail('Liste du Paste invalide.');
  const result = [];
  skip();
  if (input[position] !== closing) {
    while (true) {
      const first = scalar();
      if (map) {
        skip();
        if (input[position++] !== ':') fail('Épisode sans clé AllDebrid.');
        result.push([first, scalar()]);
      } else result.push(first);
      skip();
      if (input[position] === closing) break;
      if (input[position++] !== ',') fail('Séparateur de liste invalide.');
    }
  }
  if (input[position++] !== closing) fail('Liste non fermée.');
  skip();
  if (position !== input.length) fail('Contenu inattendu après la liste.');
  return result;
}

function integer(value, { positive = false } = {}) {
  if (!/^\d+$/.test(value)) fail('Numéro de saison ou d’épisode invalide.');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number > 0xffffffff || number < (positive ? 1 : 0)) {
    fail('Numéro de saison ou d’épisode invalide.');
  }
  return number;
}

function list(raw) { return structured(raw).map(String); }

export function isPaste(content) {
  if (typeof content !== 'string') return false;
  const first = content.replace(/^\uFEFF/, '').split(/\r?\n/).find(line => line.trim())?.trim() ?? '';
  return first.startsWith('CAT;TMDB;TITLE;') || /^(?:film|serie|série|tv);/i.test(first);
}

export function parsePaste(content, options) {
  return Array.from(iteratePaste(content, options));
}

export function* iteratePaste(content, { sourceId = '', sourceName = '' } = {}) {
  if (typeof content !== 'string' || content.includes('\0')) fail('Contenu du Paste invalide.');
  let start = 0;
  for (let index = 0; start < content.length; index++) {
    const end = content.indexOf('\n', start);
    const line = content.slice(start, end === -1 ? content.length : end).trim();
    start = end === -1 ? content.length : end + 1;
    if (!line) continue;
    try {
      if (line.startsWith('CAT;')) {
        if (line !== HEADER_START + URL_HEADER && line !== HEADER_START + 'SIZE;' + URL_HEADER) {
          fail('En-tête de Paste non pris en charge.');
        }
        continue;
      }
      const values = fields(line);
      if (values.length === 12) values.splice(11, 0, '[]');
      if (values.length !== 13) fail('12 ou 13 colonnes attendues.');
      const [kind, tmdbId, title, season, groups, cast, director, , year, genres, resolution, sizes, urls] = values;
      const type = TYPES.get(kind.toLowerCase());
      if (!type) fail('Type de média inconnu.');
      if (!/^[1-9]\d*$/.test(tmdbId)) fail('Identifiant TMDb invalide.');
      if (!title) fail('Titre manquant.');
      const series = type === 'series';
      const pairs = series ? structured(urls, true) : list(urls).map(key => [null, key]);
      if (!pairs.length) fail('Aucun lien dans la ligne.');
      const qualities = series ? [resolution] : list(resolution);
      const weights = list(sizes);
      if (qualities.length > 1 && qualities.length !== pairs.length) fail('Qualités et liens désalignés.');
      if (weights.length && weights.length !== pairs.length) fail('Tailles et liens désalignés.');
      const links = pairs.map(([episode, key], position) => {
        if (!KEY.test(key)) fail('Clé AllDebrid invalide.');
        const weight = weights[position];
        const sizeGiB = weight === undefined || weight === '' ? null : Number(weight);
        if (sizeGiB !== null && (!/^\d+(?:\.\d+)?$/.test(weight) || !Number.isFinite(sizeGiB) || sizeGiB < 0)) {
          fail('Taille de fichier invalide.');
        }
        return { key, episode: series ? integer(episode, { positive: true }) : null,
          quality: qualities[position] ?? qualities[0] ?? '', sizeGiB };
      });
      yield { type, tmdbId, title, season: series ? integer(season) : null,
        groups: list(groups), cast: list(cast), director: list(director), year,
        genres: list(genres), links, sourceId, sourceName };
    } catch (error) {
      throw new Error(`Ligne ${index + 1} : ${error.message}`);
    }
  }
}

function pasteId(value) {
  if (ID.test(value)) return value;
  // Native Nuvio URL shims omit username/password. Check the original authority
  // before parsing so the shared index parser has the same rules in QuickJS.
  const address = /^https:\/\/([^/?#]+)(?:[/?#]|$)/i.exec(value);
  if (!address || address[1].toLowerCase() !== 'paste.lesalkodiques.com') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'paste.lesalkodiques.com' || url.port || url.username || url.password || url.search || url.hash) return null;
    const id = url.pathname.replace(/^\//, '').replace(/\/$/, '');
    return ID.test(id) ? id : null;
  } catch { return null; }
}

export function parseIndex(content) {
  if (typeof content !== 'string' || content.includes('\0')) fail('Index des Pastes invalide.');
  const found = new Map();
  for (const [index, raw] of content.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line === 'Aucun Paste configuré.') continue;
    const pair = /^(.*?)\s+-\s+(\S+)$/.exec(line);
    const id = pasteId(pair ? pair[2] : line);
    if (!id) throw new Error(`Ligne ${index + 1} : entrée d’index invalide.`);
    const name = pair ? pair[1].trim() : id;
    if (!name) throw new Error(`Ligne ${index + 1} : nom de Paste manquant.`);
    if (!found.has(id)) found.set(id, { id, name });
  }
  return [...found.values()];
}

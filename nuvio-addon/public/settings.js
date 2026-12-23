'use strict';

import { RESOLUTION_STYLES, resolutionStyle, resolutionLabel } from './resolution-style.mjs';

const $ = id => document.getElementById(id);
const form = $('settings-form');
const defaults = {
  displayMode: 'compact', colorResolutions: true, resolutions: ['480', '720', '1080', '1440', '2160', 'unknown'],
  qualities: ['webrip', 'hdrip', 'webdl', 'bluray', 'remux', 'other'], hdr: 'any',
  excludedVideoCodecs: [], allow3d: false,
  languages: ['multi', 'fr', 'vfq', 'vostfr', 'en', 'ja', 'other'],
  animeLanguages: ['multi', 'fr', 'vostfr', 'ja', 'vfq', 'en', 'other'],
  surround: 'any', preferAtmos: false, excludedAudioCodecs: [],
  minSizeGiB: 0, maxSizeGiB: null, bannedWords: [], preferredWords: [],
};
const labels = {
  resolutions: [['480', '480p'], ['720', '720p'], ['1080', '1080p'], ['1440', '1440p'], ['2160', '4K · 2160p'], ['unknown', 'Autres / inconnues']],
  qualities: [['webrip', 'WEBRip'], ['hdrip', 'HDRip'], ['webdl', 'WEB-DL'], ['bluray', 'Blu-ray'], ['remux', 'Remux'], ['other', 'Autres']],
  excludedVideoCodecs: [['hevc', 'HEVC / H.265'], ['av1', 'AV1'], ['dolbyvision', 'Dolby Vision']],
  excludedAudioCodecs: [['dts', 'DTS'], ['dtshd', 'DTS-HD'], ['truehd', 'TrueHD'], ['atmos', 'Dolby Atmos'], ['eac3', 'E-AC3 / DD+']],
};
const languageNames = { multi: 'MULTI', fr: 'Français', vfq: 'Français québécois', vostfr: 'VOSTFR', en: 'Anglais', ja: 'Japonais', other: 'Autres / inconnues' };
const languageLists = { languages: [], animeLanguages: [] };
let state = null;
let dirty = false;
let saving = false;
let hydrating = false;
let toastTimer;
let stateTimer;
let pinTimer;
let countdownTimer;
let pinGeneration = 0;
let pinAuth = { state: 'idle' };
let pinWasConnected = false;
let pinStarting = false;
let nuvioTimer;
let nuvioCountdownTimer;
let nuvioGeneration = 0;
let nuvioStarting = false;
let nuvioInstalling = false;
let nuvioDisconnecting = false;
let nuvioRefreshing = false;
let nuvioActionMessage = '';
let nuvioActionError = false;
let nuvioLinkError = '';
let pluginBusy = false;
let pluginMessage = '';
let pluginError = false;
const clearSecrets = { allDebrid: false, paste: false, tmdb: false };

async function api(path, body) {
  const options = { method: body === undefined ? 'GET' : 'POST', headers: { Accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer' };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  let response;
  try { response = await fetch(new URL(path, location.href), options); }
  catch { throw new Error('Connexion au service impossible. Vérifiez que la fenêtre de l’addon est ouverte.'); }
  let result;
  try { result = await response.json(); }
  catch { throw new Error('Le service a renvoyé une réponse illisible. Réessayez.'); }
  if (!response.ok || result?.error) throw new Error(typeof result?.error === 'string' ? result.error : 'La demande a échoué. Réessayez.');
  return result;
}

function toast(message, error = false) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').classList.toggle('error', error);
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, error ? 8000 : 4500);
}

function updateSaveStatus() {
  $('save-settings').disabled = !state || saving;
  $('save-settings').firstChild.textContent = saving ? 'Enregistrement… ' : 'Enregistrer les réglages ';
  $('save-status-text').textContent = saving ? 'Enregistrement en cours…' : dirty ? 'Des changements à enregistrer' : state ? 'Vos réglages sont enregistrés' : 'Chargement des réglages…';
  $('save-status-detail').textContent = dirty ? 'Ils s’appliqueront après enregistrement.' : 'Vos préférences restent sur ce PC.';
  $('save-dot').className = `status-dot${dirty ? ' dirty' : state ? ' saved' : ''}`;
  $('nuvio-draft-note').hidden = !dirty;
  renderLocalPlugin();
}

function markDirty() {
  if (hydrating || !state) return;
  dirty = true;
  updateSaveStatus();
}

function createChips(containerId, preference) {
  const container = $(containerId);
  for (const [value, title] of labels[preference]) {
    const label = document.createElement('label');
    label.className = 'chip';
    const input = document.createElement('input');
    input.type = 'checkbox'; input.value = value; input.name = preference;
    const caption = document.createElement('span'); caption.textContent = title;
    label.append(input, caption);
    container.append(label);
  }
}

function setChecks(name, values) {
  const selected = new Set(values);
  for (const input of document.querySelectorAll(`input[name="${name}"]`)) input.checked = selected.has(input.value);
}

function checks(name) {
  return [...document.querySelectorAll(`input[name="${name}"]:checked`)].map(input => input.value);
}

function setRadio(name, value) {
  for (const input of document.querySelectorAll(`input[name="${name}"]`)) input.checked = input.value === value;
}

function radio(name) {
  return document.querySelector(`input[name="${name}"]:checked`)?.value;
}

function renderLanguages(key) {
  const list = $(key === 'languages' ? 'languages-list' : 'anime-languages-list');
  list.replaceChildren();
  languageLists[key].forEach((language, index) => {
    const row = document.createElement('li');
    row.className = `language-item${language.enabled ? ' enabled' : ''}`;
    const rank = document.createElement('span'); rank.className = 'language-rank'; rank.textContent = String(index + 1).padStart(2, '0'); rank.setAttribute('aria-hidden', 'true');
    const label = document.createElement('label'); label.className = 'language-label';
    const input = document.createElement('input'); input.type = 'checkbox'; input.checked = language.enabled;
    input.addEventListener('change', () => { language.enabled = input.checked; row.classList.toggle('enabled', input.checked); markDirty(); });
    const title = document.createElement('span'); title.textContent = languageNames[language.id];
    label.append(input, title);
    const actions = document.createElement('span'); actions.className = 'language-actions';
    for (const [direction, sign, verb] of [[-1, '↑', 'Monter'], [1, '↓', 'Descendre']]) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'reorder-button'; button.textContent = sign;
      button.setAttribute('aria-label', `${verb} ${languageNames[language.id]} ${key === 'animeLanguages' ? 'pour les animés' : 'pour les films et séries'}`);
      button.disabled = index + direction < 0 || index + direction >= languageLists[key].length;
      button.dataset.language = language.id; button.dataset.direction = String(direction);
      button.addEventListener('click', () => {
        const target = index + direction;
        [languageLists[key][index], languageLists[key][target]] = [languageLists[key][target], languageLists[key][index]];
        renderLanguages(key);
        const moved = [...list.querySelectorAll('button')].find(item => item.dataset.language === language.id && item.dataset.direction === String(direction));
        if (moved && !moved.disabled) moved.focus();
        else list.children[target]?.querySelector('input')?.focus();
        markDirty();
      });
      actions.append(button);
    }
    row.append(rank, label, actions); list.append(row);
  });
}

function updatePreview() {
  const mode = radio('display-mode') || 'compact';
  const colored = $('color-resolutions').checked;
  const resolution = mode === 'resolution' ? '2160' : '1080';
  const examples = {
    direct: ['Alkoscan · Lecture directe', 'Un film de votre bibliothèque', 'Premier lien de la liste'],
    resolution: [colored ? 'Alkoscan' : 'Alkoscan · 4K', 'Un film de votre bibliothèque', 'VFF · 4K · 2,50 Go'],
    compact: ['Alkoscan · VFF 1080p', 'Un film de votre bibliothèque', 'WEB-DL · 2,50 Go'],
    detailed: ['[AD] Alkoscan', 'Un film de votre bibliothèque', 'Langue : VFF  ·  Résolution : 1080p\nQualité : WEB-DL  ·  Taille : 2,50 Go\nSource : Films'],
  };
  const example = examples[mode] || examples.compact;
  $('preview-name').replaceChildren();
  if (colored) {
    const tag = document.createElement('span'); tag.className = 'preview-resolution';
    tag.textContent = resolutionLabel(resolution); tag.style.color = resolutionStyle(resolution).color;
    $('preview-name').append(tag, document.createTextNode(` · ${example[0]}`));
  } else $('preview-name').textContent = example[0];
  $('preview-title').textContent = example[1]; $('preview-detail').textContent = example[2];
  $('preview-detail').hidden = !example[2];
  $('stream-preview').dataset.mode = mode;
  $('resolution-colors-legend').classList.toggle('colors-disabled', !colored);
}

function renderResolutionLegend() {
  const legend = $('resolution-colors-legend'); legend.replaceChildren();
  for (const key of ['2160', '1440', '1080', '720', '480', 'unknown']) {
    const style = RESOLUTION_STYLES[key];
    const tag = document.createElement('span'); tag.className = 'resolution-tag';
    tag.dataset.resolution = key; tag.textContent = resolutionLabel(key);
    tag.style.setProperty('--resolution-color', style.color); legend.append(tag);
  }
}

function renderCredentials() {
  const credentials = state?.credentials || {};
  const connected = !!credentials.allDebrid && !clearSecrets.allDebrid;
  $('connection-badge').classList.toggle('connected', connected);
  $('connection-badge').lastChild.textContent = connected ? 'AllDebrid connecté' : clearSecrets.allDebrid ? 'Déconnexion à enregistrer' : 'AllDebrid non connecté';
  $('debrid-state').textContent = connected ? 'COMPTE CONNECTÉ' : clearSecrets.allDebrid ? 'DÉCONNEXION À ENREGISTRER' : 'NON CONNECTÉ';
  $('debrid-state').classList.toggle('connected', connected);
  $('connect-alldebrid').firstChild.textContent = connected ? 'Reconnecter AllDebrid ' : 'Connecter AllDebrid ';
  $('remove-alldebrid-key').hidden = !credentials.allDebrid || clearSecrets.allDebrid;
  for (const [service, field] of [['paste', 'paste'], ['tmdb', 'tmdb']]) {
    const saved = !!credentials[service];
    const typed = !!$(`${field}-api-key`).value.trim();
    const label = $(`${field}-key-status`);
    label.textContent = typed ? 'Nouvelle clé à enregistrer' : clearSecrets[service] ? 'Suppression à enregistrer' : saved ? 'Clé enregistrée' : 'Aucune clé enregistrée';
    label.className = `key-status${typed || clearSecrets[service] ? ' pending' : saved ? ' saved' : ''}`;
    $(`remove-${field}-key`).disabled = !saved && !typed || clearSecrets[service];
  }
}

function renderRuntime() {
  const runtime = state?.runtime || {};
  const names = { ready: 'Votre bibliothèque est prête', loading: 'Actualisation de vos pastes…', incomplete: 'Votre bibliothèque demande votre attention', error: 'Le chargement a rencontré un problème', idle: 'Votre addon attend ses sources' };
  const value = runtime.state || 'idle';
  $('runtime-title').textContent = names[value] || 'Votre addon';
  $('runtime-message').textContent = runtime.message || (value === 'ready' ? `${Number(runtime.sources || 0)} source${runtime.sources === 1 ? '' : 's'} dans votre bibliothèque.` : 'Ajoutez vos sources et connectez AllDebrid pour commencer.');
  $('runtime-titles').textContent = Number.isFinite(runtime.titles) ? new Intl.NumberFormat('fr-FR').format(runtime.titles) : '—';
  $('runtime-indicator').className = `runtime-indicator ${value}`;
  const cached = ['saved', 'restored', 'saving'].includes(runtime.cacheState);
  $('catalog-cache-status').textContent = runtime.refreshing
    ? 'Actualisation en cours. La recherche reste disponible depuis le catalogue précédent.'
    : runtime.catalogState === 'stale'
      ? 'Le dernier catalogue complet est disponible. L’actualisation sera réessayée automatiquement.'
      : cached ? runtime.cacheState === 'restored' ? 'Catalogue chargé depuis la copie enregistrée.' : 'Catalogue disponible et conservé sur le disque du service.'
        : runtime.cacheState === 'unavailable' ? 'Catalogue disponible en mémoire. La sauvegarde sur disque est indisponible.'
          : 'La copie sera créée au premier chargement.';
  const date = stamp => Number.isFinite(stamp) && stamp > 0 ? new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' }).format(stamp) : null;
  $('catalog-cache-dates').textContent = [runtime.lastLoadedAt ? `Dernière mise à jour : ${date(runtime.lastLoadedAt)}` : '', runtime.nextRefreshAt ? `Prochaine actualisation : ${date(runtime.nextRefreshAt)}` : ''].filter(Boolean).join(' · ');
  const hosted = state?.deployment?.mode === 'cloud';
  $('local-files-details').hidden = hosted;
  for (const id of ['service-host', 'service-port', 'public-url']) $(id).disabled = hosted;
  if (hosted) $('public-url').value = state.deployment.publicUrl;
  clearTimeout(stateTimer);
  if (value === 'loading' || runtime.refreshing || runtime.cacheState === 'saving') stateTimer = setTimeout(refreshStateQuietly, 3000);
}

function renderManifest() {
  const select = $('manifest-url');
  const previous = select.value;
  select.replaceChildren();
  const urls = Array.isArray(state?.manifestUrls) ? state.manifestUrls : [];
  for (const url of urls) {
    if (typeof url !== 'string') continue;
    let address;
    try { address = new URL(url); } catch { continue; }
    if (!['http:', 'https:'].includes(address.protocol)) continue;
    const option = document.createElement('option'); option.value = url; option.textContent = address.host; select.append(option);
  }
  if (!select.options.length) {
    const option = document.createElement('option'); option.value = ''; option.textContent = 'Adresse disponible une fois le service démarré'; select.append(option);
  } else if (urls.includes(previous)) select.value = previous;
  $('copy-manifest').disabled = !select.value;
  renderManifestAddress();
}

function renderManifestAddress() {
  $('manifest-address').value = $('manifest-address-details').open ? $('manifest-url').value : '';
}

function hydrateConfig() {
  const config = state?.config || {};
  const preferences = { ...defaults, ...(config.preferences || {}) };
  hydrating = true;
  $('index-paste').value = (Array.isArray(config.indexPastes) ? config.indexPastes : config.indexPaste ? [config.indexPaste] : []).join('\n');
  $('pastes').value = (config.pastes || []).map(item => typeof item === 'string' ? item : item.id).join('\n');
  $('local-files').value = (config.files || []).map(item => typeof item === 'string' ? item : item.path).join('\n');
  $('local-files-details').open = !!config.files?.length;
  for (const [id, key, fallback] of [['service-host', 'host', '0.0.0.0'], ['service-port', 'port', 7833], ['public-url', 'publicUrl', ''], ['refresh-seconds', 'refreshSeconds', 43200], ['page-size', 'pageSize', 100], ['max-streams', 'maxStreams', 50], ['request-timeout', 'requestTimeoutMs', 15000]]) $(id).value = config[key] ?? fallback;
  for (const key of Object.keys(labels)) setChecks(key, preferences[key] || []);
  for (const [name, key] of [['display-mode', 'displayMode'], ['hdr', 'hdr'], ['surround', 'surround']]) setRadio(name, preferences[key]);
  $('allow-3d').checked = preferences.allow3d; $('prefer-atmos').checked = preferences.preferAtmos;
  $('color-resolutions').checked = preferences.colorResolutions;
  $('min-size').value = preferences.minSizeGiB; $('max-size').value = preferences.maxSizeGiB ?? '';
  $('preferred-words').value = preferences.preferredWords.join('\n'); $('banned-words').value = preferences.bannedWords.join('\n');
  for (const key of ['languages', 'animeLanguages']) {
    const enabled = preferences[key] || defaults[key];
    const order = [...new Set([...enabled, ...Object.keys(languageNames)])].filter(id => id in languageNames);
    languageLists[key] = order.map(id => ({ id, enabled: enabled.includes(id) }));
    renderLanguages(key);
  }
  for (const id of ['alldebrid-api-key', 'paste-api-key', 'tmdb-api-key']) $(id).value = '';
  for (const key of Object.keys(clearSecrets)) clearSecrets[key] = false;
  $('settings-fields').disabled = false;
  hydrating = false;
  dirty = false;
  updatePreview();
}

function applyState(result, hydrate = false) {
  if (!result || typeof result !== 'object') return;
  state = { ...(state || {}), ...result };
  if (hydrate) hydrateConfig();
  renderCredentials(); renderRuntime(); renderManifest(); renderNuvio(); renderLocalPlugin(); updateSaveStatus();
  $('load-error').hidden = true;
}

async function load() {
  $('retry-load').disabled = true;
  try { applyState(await api('api/state'), true); }
  catch (error) {
    $('runtime-title').textContent = 'Réglages inaccessibles'; $('runtime-message').textContent = error.message;
    $('runtime-indicator').className = 'runtime-indicator error';
    $('load-error').hidden = false; toast(error.message, true);
  } finally { $('retry-load').disabled = false; }
}

async function refreshStateQuietly() {
  try { applyState(await api('api/state')); }
  catch { stateTimer = setTimeout(refreshStateQuietly, 8000); }
}

const lines = value => [...new Set(value.split(/\r?\n|,/).map(line => line.trim()).filter(Boolean))];
function sourceId(value) {
  try { return new URL(value).pathname.split('/').filter(Boolean).at(-1); }
  catch { return value; }
}

function settingsBody() {
  const min = Number($('min-size').value || 0);
  const max = $('max-size').value === '' ? null : Number($('max-size').value);
  if (max !== null && max < min) throw new Error('La taille maximum doit être supérieure ou égale à la taille minimum.');
  const previousPastes = state?.config?.pastes || [];
  const previousFiles = state?.config?.files || [];
  const body = {
    indexPastes: lines($('index-paste').value),
    pastes: lines($('pastes').value).map(value => ({ id: value, name: previousPastes.find(item => typeof item !== 'string' && item.id === sourceId(value))?.name || '' })),
    files: [...new Set($('local-files').value.split(/\r?\n/).map(path => path.trim()).filter(Boolean))].map(path => ({ path, name: previousFiles.find(item => typeof item !== 'string' && item.path === path)?.name || '' })),
    host: $('service-host').value.trim(), port: Number($('service-port').value), publicUrl: $('public-url').value.trim(),
    refreshSeconds: Number($('refresh-seconds').value), pageSize: Number($('page-size').value), maxStreams: Number($('max-streams').value), requestTimeoutMs: Number($('request-timeout').value),
    preferences: {
      displayMode: radio('display-mode'), colorResolutions: $('color-resolutions').checked, resolutions: checks('resolutions'), qualities: checks('qualities'), hdr: radio('hdr'),
      excludedVideoCodecs: checks('excludedVideoCodecs'), allow3d: $('allow-3d').checked,
      languages: languageLists.languages.filter(item => item.enabled).map(item => item.id),
      animeLanguages: languageLists.animeLanguages.filter(item => item.enabled).map(item => item.id),
      surround: radio('surround'), preferAtmos: $('prefer-atmos').checked, excludedAudioCodecs: checks('excludedAudioCodecs'),
      minSizeGiB: min, maxSizeGiB: max, preferredWords: lines($('preferred-words').value), bannedWords: lines($('banned-words').value),
    },
  };
  for (const [service, field, key] of [['allDebrid', 'alldebrid-api-key', 'allDebridApiKey'], ['paste', 'paste-api-key', 'pasteApiKey'], ['tmdb', 'tmdb-api-key', 'tmdbApiKey']]) {
    const value = $(field).value.trim();
    if (value) body[key] = value;
    else if (clearSecrets[service]) body[`clear${key[0].toUpperCase()}${key.slice(1)}`] = true;
  }
  return body;
}

form.addEventListener('input', event => { if (event.target.closest('[data-transient]')) return; markDirty(); updatePreview(); renderCredentials(); });
form.addEventListener('change', event => { if (!event.target.closest('[data-transient]')) markDirty(); });
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!state || saving || !form.reportValidity()) return;
  let body;
  try { body = settingsBody(); } catch (error) { toast(error.message, true); return; }
  saving = true; $('settings-fields').disabled = true; updateSaveStatus();
  try {
    const result = await api('api/settings', body);
    applyState(result, true);
    toast('Vos réglages sont enregistrés.');
  } catch (error) { toast(error.message, true); }
  finally { saving = false; $('settings-fields').disabled = false; updateSaveStatus(); }
});

function activateTab(key, focus = false) {
  for (const button of document.querySelectorAll('[data-tab]')) {
    const selected = button.dataset.tab === key;
    button.classList.toggle('active', selected); button.setAttribute('aria-selected', String(selected)); button.tabIndex = selected ? 0 : -1;
    $(`panel-${button.dataset.tab}`).hidden = !selected;
    if (selected && focus) button.focus();
  }
}

for (const button of document.querySelectorAll('[data-tab]')) {
  button.addEventListener('click', () => activateTab(button.dataset.tab));
  button.addEventListener('keydown', event => {
    const buttons = [...document.querySelectorAll('[data-tab]')];
    const index = buttons.indexOf(button);
    let target;
    if (['ArrowDown', 'ArrowRight'].includes(event.key)) target = (index + 1) % buttons.length;
    if (['ArrowUp', 'ArrowLeft'].includes(event.key)) target = (index - 1 + buttons.length) % buttons.length;
    if (event.key === 'Home') target = 0;
    if (event.key === 'End') target = buttons.length - 1;
    if (target !== undefined) { event.preventDefault(); activateTab(buttons[target].dataset.tab, true); }
  });
}

for (const [service, field] of [['allDebrid', 'alldebrid'], ['paste', 'paste'], ['tmdb', 'tmdb']]) {
  $(`remove-${field}-key`).addEventListener('click', () => {
    clearSecrets[service] = true; $(`${field}-api-key`).value = ''; markDirty(); renderCredentials();
    toast(service === 'allDebrid' ? 'La déconnexion sera appliquée après enregistrement.' : 'La suppression sera appliquée après enregistrement.');
  });
  $(`${field}-api-key`).addEventListener('input', () => { if ($(`${field}-api-key`).value.trim()) clearSecrets[service] = false; renderCredentials(); });
}

$('retry-load').addEventListener('click', load);
$('refresh-sources').addEventListener('click', async () => {
  const button = $('refresh-sources'); button.disabled = true;
  try {
    applyState(await api('api/refresh', {}));
    toast(dirty ? 'Sources enregistrées actualisées. Enregistrez pour appliquer vos modifications.' : 'Actualisation des sources demandée.');
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
});

$('copy-manifest').addEventListener('click', async () => {
  const value = $('manifest-url').value;
  if (!value) return;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
    else {
      const input = document.createElement('textarea'); input.value = value; input.style.position = 'fixed'; input.style.opacity = '0'; document.body.append(input); input.select();
      const copied = document.execCommand('copy'); input.remove();
      if (!copied) throw new Error();
    }
    toast('Adresse copiée. Ajoutez-la dans les addons Nuvio.');
  } catch { toast('Copie automatique indisponible. Sélectionnez l’adresse et copiez-la manuellement.', true); }
});

function renderLocalPlugin() {
  const account = state?.nuvio || {};
  const profiles = Array.isArray(account.profiles) ? account.profiles : [];
  const select = $('plugin-nuvio-profile');
  const previous = select.value;
  select.replaceChildren();
  for (const profile of profiles) {
    const option = document.createElement('option'); option.value = String(profile.id);
    option.textContent = `${profile.name}${profile.usesPrimaryPlugins ? ' · Plugins du profil principal' : profile.requiresPin ? ' · PIN requis' : ''}`;
    select.append(option);
  }
  if (!select.options.length) { const option = document.createElement('option'); option.value = ''; option.textContent = 'Compte Nuvio non lié'; select.append(option); }
  else if (profiles.some(profile => String(profile.id) === previous)) select.value = previous;
  else if (account.profileId != null && profiles.some(profile => profile.id === account.profileId)) select.value = String(account.profileId);
  const profile = profiles.find(value => String(value.id) === select.value);
  if (previous !== select.value) $('plugin-profile-pin').value = '';
  const requiresPin = !!profile?.requiresPin && !profile?.usesPrimaryPlugins;
  $('plugin-pin-group').hidden = !requiresPin;
  let validBase = false;
  try { const url = new URL($('plugin-repository-url').value); validBase = url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.pathname.endsWith('/manifest.json'); } catch {}
  const saved = state?.config || {};
  const hasSources = (saved.indexPastes?.length || saved.indexPaste || saved.pastes?.length) && !saved.files?.length;
  const canCreate = validBase && state?.credentials?.allDebrid && hasSources && !pluginBusy;
  $('copy-plugin-profile').disabled = !canCreate;
  $('send-plugin-profile').disabled = !canCreate || account.state !== 'connected' || !profile || profile.usesPrimaryPlugins || requiresPin && !/^\d{4}$/.test($('plugin-profile-pin').value);
  select.disabled = pluginBusy || !profiles.length;
  $('plugin-repository-url').disabled = pluginBusy;
  $('plugin-profile-pin').disabled = pluginBusy;
  $('send-plugin-profile').textContent = pluginBusy ? 'Préparation…' : 'Partager dans Nuvio';
  $('plugin-profile-help').textContent = !state?.credentials?.allDebrid ? 'Connectez AllDebrid puis enregistrez vos sources.'
    : !hasSources ? 'Enregistrez au moins un index ou Paste en ligne.'
      : !validBase ? 'Renseignez l’adresse HTTPS du manifest.json public du plugin.'
        : account.state !== 'connected' ? 'Liez votre compte Nuvio ci-dessus, ou copiez le lien pour une installation manuelle.'
          : profile?.usesPrimaryPlugins ? 'Ce profil utilise les plugins du profil principal. Choisissez le profil principal.'
            : dirty ? 'Le partage utilise vos réglages déjà enregistrés. Enregistrez les modifications en attente avant de les partager.'
              : 'Les appareils connectés à ce profil retrouveront la même configuration après synchronisation.';
  $('plugin-action-result').hidden = !pluginMessage;
  $('plugin-action-result').textContent = pluginMessage;
  $('plugin-action-result').classList.toggle('error', pluginError);
}

for (const id of ['plugin-repository-url', 'plugin-nuvio-profile', 'plugin-profile-pin']) $(id).addEventListener(id === 'plugin-nuvio-profile' ? 'change' : 'input', () => { pluginMessage = ''; if (id === 'plugin-nuvio-profile') $('plugin-profile-pin').value = ''; renderLocalPlugin(); });
$('copy-plugin-profile').addEventListener('click', async () => {
  if (pluginBusy) return;
  pluginBusy = true; pluginMessage = ''; pluginError = false; renderLocalPlugin();
  try {
    const result = await api('api/plugin/profile', { repositoryUrl: $('plugin-repository-url').value });
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(result.repositoryUrl);
    else {
      const input = document.createElement('textarea'); input.value = result.repositoryUrl; input.style.position = 'fixed'; input.style.opacity = '0'; document.body.append(input); input.select();
      const copied = document.execCommand('copy'); input.remove(); if (!copied) throw new Error('Copie automatique indisponible sur ce navigateur.');
    }
    pluginMessage = 'Lien privé copié. Installez-le dans les Plugins de Nuvio Alkoscan Test.';
    toast(pluginMessage);
  } catch (error) { pluginMessage = error.message; pluginError = true; toast(error.message, true); }
  finally { pluginBusy = false; renderLocalPlugin(); }
});
$('send-plugin-profile').addEventListener('click', async () => {
  if ($('send-plugin-profile').disabled) return;
  const payload = { repositoryUrl: $('plugin-repository-url').value, profileId: Number($('plugin-nuvio-profile').value) };
  if (!$('plugin-pin-group').hidden) payload.pin = $('plugin-profile-pin').value;
  pluginBusy = true; pluginMessage = ''; pluginError = false; renderLocalPlugin();
  try {
    applyState(await api('api/nuvio/install-plugin', payload));
    $('plugin-profile-pin').value = '';
    pluginMessage = 'Profil partagé. Ouvrez Nuvio Alkoscan Test sur chaque appareil pour synchroniser ses plugins.';
    toast(pluginMessage);
  } catch (error) { pluginMessage = error.message; pluginError = true; toast(error.message, true); }
  finally { pluginBusy = false; renderLocalPlugin(); }
});
$('plugin-install-form').addEventListener('submit', event => { event.preventDefault(); if (!$('send-plugin-profile').disabled) $('send-plugin-profile').click(); });

function stopPinTimers() { clearTimeout(pinTimer); clearInterval(countdownTimer); pinTimer = null; countdownTimer = null; }

function expiryTime() {
  if (!pinAuth.expiresAt) return null;
  if (typeof pinAuth.expiresAt === 'string') {
    const parsed = Date.parse(pinAuth.expiresAt);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return pinAuth.expiresAt < 1e12 ? pinAuth.expiresAt * 1000 : pinAuth.expiresAt;
}

function updateCountdown() {
  const expires = expiryTime();
  if (pinAuth.state !== 'pending') return;
  if (expires === null) { $('pin-countdown').textContent = 'Code en attente de votre autorisation.'; return; }
  const seconds = Math.max(0, Math.ceil((expires - Date.now()) / 1000));
  $('pin-countdown').textContent = `Code valable encore ${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, '0')} s`;
  if (seconds === 0) {
    pinAuth = { ...pinAuth, state: 'expired' }; stopPinTimers(); renderPin();
  }
}

function renderPin() {
  $('pin-code').textContent = pinAuth.pin ? String(pinAuth.pin) : pinAuth.state === 'connected' ? '✓' : '••••';
  $('pin-user-link').hidden = true;
  if (pinAuth.state === 'pending' && typeof pinAuth.userUrl === 'string') {
    try {
      const url = new URL(pinAuth.userUrl);
      if (['https:', 'http:'].includes(url.protocol)) { $('pin-user-link').href = url.href; $('pin-user-link').hidden = false; }
    } catch { /* No navigation when the service did not supply a valid address. */ }
  }
  if (pinAuth.state === 'connected') {
    $('pin-dialog-title').textContent = 'Votre compte est connecté.';
    $('pin-dialog-help').textContent = 'AllDebrid est prêt à ouvrir les versions disponibles dans vos pastes.';
    $('pin-countdown').textContent = 'Connexion autorisée.';
    $('pin-result').textContent = 'Vous pouvez fermer cette fenêtre et retrouver vos sources dans Nuvio.';
    $('cancel-pin').textContent = 'Terminer';
  } else if (pinAuth.state === 'expired') {
    $('pin-dialog-title').textContent = 'Ce code a expiré.';
    $('pin-dialog-help').textContent = 'Fermez cette fenêtre, puis demandez un nouveau code de connexion.';
    $('pin-countdown').textContent = 'Le code n’est plus valable.';
    $('pin-result').textContent = 'Aucune connexion n’a été enregistrée.';
    $('cancel-pin').textContent = 'Fermer';
  } else {
    $('pin-dialog-title').textContent = 'Un code, et c’est connecté.';
    $('pin-dialog-help').textContent = 'Ouvrez AllDebrid, connectez-vous à votre compte et saisissez ce code pour autoriser l’addon.';
    $('pin-result').textContent = 'La connexion sera détectée automatiquement.';
    $('cancel-pin').textContent = 'Annuler la connexion'; updateCountdown();
  }
}

async function pollPin(generation) {
  if (generation !== pinGeneration || !$('pin-dialog').open || pinAuth.state !== 'pending') return;
  try {
    const result = await api('api/alldebrid/pin');
    if (generation !== pinGeneration) return;
    pinAuth = { ...pinAuth, ...(result.auth || {}) };
    if (result.config || result.credentials || result.runtime) applyState(result);
    if (pinAuth.state === 'connected') {
      pinWasConnected = true; clearSecrets.allDebrid = false;
      state = { ...(state || {}), credentials: { ...(state?.credentials || {}), allDebrid: true } };
      $('alldebrid-api-key').value = ''; renderCredentials(); stopPinTimers(); renderPin();
      toast('AllDebrid est connecté.');
      try { applyState(await api('api/state')); } catch { /* PIN authorization already succeeded. */ }
      return;
    }
    renderPin();
    if (pinAuth.state !== 'pending') { stopPinTimers(); return; }
  } catch (error) { $('pin-result').textContent = `${error.message} Nouvelle tentative automatique.`; }
  if (generation === pinGeneration && pinAuth.state === 'pending') pinTimer = setTimeout(() => pollPin(generation), 5000);
}

async function cancelPin() {
  const wasPending = pinAuth.state === 'pending' || pinStarting;
  pinGeneration++; stopPinTimers();
  if ($('pin-dialog').open) $('pin-dialog').close();
  if (wasPending && !pinWasConnected) {
    try { await api('api/alldebrid/cancel', {}); } catch (error) { toast(error.message, true); }
  }
  pinAuth = { state: 'idle' };
}

$('connect-alldebrid').addEventListener('click', async () => {
  const button = $('connect-alldebrid'); button.disabled = true;
  pinGeneration++; stopPinTimers(); const generation = pinGeneration; pinWasConnected = false;
  pinStarting = true;
  pinAuth = { state: 'idle' };
  $('pin-code').textContent = '••••'; $('pin-countdown').textContent = 'Préparation de votre code…';
  $('pin-dialog-title').textContent = 'Préparons votre connexion.'; $('pin-dialog-help').textContent = 'Votre code AllDebrid va apparaître ici.';
  $('pin-user-link').hidden = true; $('pin-result').textContent = ''; $('cancel-pin').textContent = 'Annuler';
  $('pin-dialog').showModal();
  try {
    const result = await api('api/alldebrid/pin', {});
    if (generation !== pinGeneration) return;
    pinAuth = result.auth || { state: 'idle' };
    if (result.config || result.credentials || result.runtime) applyState(result);
    renderPin();
    if (pinAuth.state === 'pending') {
      countdownTimer = setInterval(updateCountdown, 1000);
      pinTimer = setTimeout(() => pollPin(generation), 5000);
    } else if (pinAuth.state === 'connected') {
      pinWasConnected = true; await refreshStateQuietly();
    }
  } catch (error) {
    if (generation === pinGeneration) { $('pin-dialog-title').textContent = 'Connexion indisponible'; $('pin-dialog-help').textContent = error.message; $('pin-countdown').textContent = ''; $('cancel-pin').textContent = 'Fermer'; }
  } finally { pinStarting = false; button.disabled = false; }
});
$('cancel-pin').addEventListener('click', cancelPin);
$('close-pin').addEventListener('click', cancelPin);
$('pin-dialog').addEventListener('cancel', event => { event.preventDefault(); cancelPin(); });

function dateMilliseconds(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function stopNuvioTimers() {
  clearTimeout(nuvioTimer); clearInterval(nuvioCountdownTimer);
  nuvioTimer = null; nuvioCountdownTimer = null;
}

function renderNuvio() {
  const account = state?.nuvio || { state: 'idle' };
  const connected = account.state === 'connected';
  const busy = nuvioStarting || nuvioInstalling || nuvioDisconnecting || nuvioRefreshing;
  $('nuvio-state').textContent = connected ? 'COMPTE LIÉ' : account.state === 'pending' ? 'LIAISON EN ATTENTE' : account.state === 'expired' ? 'CODE EXPIRÉ' : 'COMPTE NON LIÉ';
  $('nuvio-state').classList.toggle('connected', connected);
  $('connect-nuvio').textContent = nuvioStarting ? 'Préparation du code…' : connected ? 'Lier un autre compte' : account.state === 'pending' ? 'Afficher le code' : 'Lier mon compte Nuvio';
  $('connect-nuvio').disabled = busy;
  $('nuvio-profile-settings').hidden = !connected;
  const select = $('nuvio-profile');
  const previous = select.value;
  const profiles = Array.isArray(account.profiles) ? account.profiles : [];
  select.replaceChildren();
  for (const profile of profiles) {
    if (profile?.id == null) continue;
    const option = document.createElement('option'); option.value = String(profile.id);
    option.textContent = `${typeof profile.name === 'string' && profile.name ? profile.name : 'Profil Nuvio'}${profile.usesPrimaryAddons ? ' · Addons du profil principal' : profile.requiresPin ? ' · PIN requis' : ''}`;
    select.append(option);
  }
  if (!select.options.length) {
    const option = document.createElement('option'); option.value = ''; option.textContent = 'Aucun profil disponible'; select.append(option);
  } else {
    const preferred = previous || (account.profileId == null ? '' : String(account.profileId));
    if ([...select.options].some(option => option.value === preferred)) select.value = preferred;
  }
  if (!connected) select.value = '';
  if (previous !== select.value) $('nuvio-profile-pin').value = '';
  const profile = profiles.find(item => item && String(item.id) === select.value);
  const inherited = !!profile?.usesPrimaryAddons;
  const requiresPin = connected && !inherited && !!profile?.requiresPin;
  $('nuvio-profile-pin-group').hidden = !requiresPin;
  select.disabled = !connected || !profile || nuvioInstalling || nuvioRefreshing;
  $('nuvio-profile-pin').disabled = !requiresPin || nuvioInstalling;
  const manifestUrl = $('manifest-url').value;
  let host = '';
  try { host = new URL(manifestUrl).host; } catch { /* No address until the runtime starts. */ }
  $('nuvio-target-host').textContent = host || 'Aucune adresse disponible';
  $('manifest-url').disabled = nuvioInstalling;
  const ready = state?.runtime?.state === 'ready';
  const pinReady = !requiresPin || /^[0-9]{4}$/.test($('nuvio-profile-pin').value);
  $('install-nuvio').disabled = !connected || !manifestUrl || !ready || !profile || inherited || !pinReady || busy;
  $('install-nuvio').textContent = nuvioInstalling ? 'Envoi en cours…' : 'Envoyer maintenant';
  $('disconnect-nuvio').disabled = busy;
  $('disconnect-nuvio').textContent = nuvioDisconnecting ? 'Déconnexion…' : 'Déconnecter Nuvio';
  $('nuvio-send-help').textContent = !manifestUrl ? 'Une adresse sera disponible lorsque le service sera démarré.'
    : !ready ? 'La bibliothèque doit être prête avant l’envoi.'
      : !profile ? 'Reliez votre compte pour retrouver vos profils.'
        : inherited ? 'Ce profil reprend les addons du profil principal. Sélectionnez le profil principal pour effectuer l’envoi.'
          : requiresPin && !pinReady ? 'Renseignez les quatre chiffres du PIN de ce profil pour autoriser l’envoi.'
          : 'Cette adresse privée sera ajoutée au profil choisi dans votre compte Nuvio.';
  $('nuvio-profile-help').textContent = profiles.length ? inherited ? 'Ce profil utilise la liste d’addons du profil principal.' : 'L’addon sera ajouté à ce profil.' : 'Actualisez les profils pour les charger depuis votre compte Nuvio.';
  $('refresh-nuvio-profiles').disabled = !connected || busy;
  $('refresh-nuvio-profiles').textContent = nuvioRefreshing ? 'Chargement des profils…' : 'Actualiser les profils';
  const installedAt = dateMilliseconds(account.lastInstalledAt);
  $('nuvio-last-installed').textContent = installedAt === null ? 'Aucun envoi effectué avec cette connexion.'
    : `Dernier envoi : ${new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' }).format(installedAt)}.`;
  $('nuvio-draft-note').hidden = !dirty;
  $('nuvio-session-note').hidden = !connected || typeof account.sessionPersistent !== 'boolean';
  $('nuvio-session-note').textContent = account.sessionPersistent ? 'La liaison est conservée sur ce PC.' : 'La liaison reste active jusqu’au redémarrage du service.';
  $('nuvio-action-result').hidden = !nuvioActionMessage;
  $('nuvio-action-result').textContent = nuvioActionMessage;
  $('nuvio-action-result').classList.toggle('error', nuvioActionError);
  if ($('nuvio-dialog').open && !nuvioStarting) renderNuvioLink();
}

function updateNuvioCountdown() {
  const account = state?.nuvio || {};
  if (account.state !== 'pending') return;
  const expiry = dateMilliseconds(account.expiresAt);
  if (expiry === null) { $('nuvio-link-countdown').textContent = 'Ce code de liaison est valable cinq minutes.'; return; }
  const seconds = Math.max(0, Math.ceil((expiry - Date.now()) / 1000));
  $('nuvio-link-countdown').textContent = `Code valable encore ${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, '0')} s`;
  if (seconds === 0) {
    nuvioGeneration++; stopNuvioTimers();
    state = { ...(state || {}), nuvio: { ...account, state: 'expired' } };
    renderNuvio();
  }
}

function renderNuvioLink() {
  const account = state?.nuvio || { state: 'idle' };
  $('nuvio-user-link').hidden = true;
  if (nuvioLinkError) {
    $('nuvio-dialog-title').textContent = 'Liaison indisponible';
    $('nuvio-dialog-help').textContent = nuvioLinkError;
    $('nuvio-link-countdown').textContent = '';
    $('nuvio-link-result').textContent = '';
    $('cancel-nuvio-link').textContent = 'Fermer';
    return;
  }
  $('nuvio-link-code').textContent = account.state === 'connected' ? '✓' : account.code ? String(account.code) : '••••••';
  if (account.state === 'connected') {
    stopNuvioTimers();
    $('nuvio-dialog-title').textContent = 'Votre compte Nuvio est lié.';
    $('nuvio-dialog-help').textContent = 'Choisissez ensuite un profil et utilisez « Envoyer maintenant » pour y ajouter l’addon.';
    $('nuvio-link-countdown').textContent = 'Liaison autorisée.';
    $('nuvio-link-result').textContent = 'Aucun addon n’est envoyé avant votre clic sur « Envoyer maintenant ».';
    $('cancel-nuvio-link').textContent = 'Terminer';
  } else if (account.state === 'expired') {
    stopNuvioTimers();
    $('nuvio-dialog-title').textContent = 'Ce code de liaison a expiré.';
    $('nuvio-dialog-help').textContent = 'Fermez cette fenêtre, puis demandez un nouveau code.';
    $('nuvio-link-countdown').textContent = 'Le code n’est plus valable.';
    $('nuvio-link-result').textContent = 'Aucun addon n’a été envoyé.';
    $('cancel-nuvio-link').textContent = 'Fermer';
  } else if (account.state === 'pending') {
    $('nuvio-dialog-title').textContent = 'Lier votre compte Nuvio';
    $('nuvio-dialog-help').textContent = 'Ouvrez votre compte Nuvio et saisissez ce code pour autoriser la liaison.';
    $('nuvio-link-result').textContent = 'La liaison sera détectée automatiquement. Vous choisirez ensuite le profil destinataire.';
    $('cancel-nuvio-link').textContent = 'Annuler la liaison';
    if (typeof account.userUrl === 'string') {
      try {
        const url = new URL(account.userUrl);
        if (url.protocol === 'https:' && !url.username && !url.password) {
          $('nuvio-user-link').href = url.href; $('nuvio-user-link').hidden = false;
        }
      } catch { /* Only use the HTTPS address supplied by the linking service. */ }
    }
    updateNuvioCountdown();
  }
}

async function pollNuvioLink(generation) {
  if (generation !== nuvioGeneration || !$('nuvio-dialog').open || state?.nuvio?.state !== 'pending') return;
  try {
    const result = await api('api/nuvio/link');
    if (generation !== nuvioGeneration) return;
    applyState(result);
    if (state?.nuvio?.state === 'connected') { stopNuvioTimers(); toast('Votre compte Nuvio est lié. Choisissez un profil pour envoyer l’addon.'); return; }
    if (state?.nuvio?.state !== 'pending') { stopNuvioTimers(); return; }
  } catch (error) {
    if (generation === nuvioGeneration) $('nuvio-link-result').textContent = `${error.message} Nouvelle tentative automatique.`;
  }
  if (generation === nuvioGeneration && state?.nuvio?.state === 'pending') nuvioTimer = setTimeout(() => pollNuvioLink(generation), 5000);
}

function resumeNuvioPolling(generation) {
  stopNuvioTimers();
  nuvioCountdownTimer = setInterval(updateNuvioCountdown, 1000);
  nuvioTimer = setTimeout(() => pollNuvioLink(generation), 5000);
}

async function closeNuvioLink() {
  const shouldCancel = nuvioStarting || state?.nuvio?.state === 'pending';
  nuvioGeneration++; stopNuvioTimers();
  if ($('nuvio-dialog').open) $('nuvio-dialog').close();
  nuvioLinkError = '';
  if (shouldCancel) {
    try { applyState(await api('api/nuvio/cancel', {})); }
    catch (error) { toast(error.message, true); }
  }
}

$('connect-nuvio').addEventListener('click', async () => {
  if (nuvioStarting || nuvioInstalling || nuvioDisconnecting) return;
  nuvioActionMessage = ''; nuvioActionError = false; nuvioLinkError = '';
  const generation = ++nuvioGeneration;
  stopNuvioTimers();
  if (state?.nuvio?.state === 'pending') {
    $('nuvio-dialog').showModal(); renderNuvioLink(); resumeNuvioPolling(generation); return;
  }
  nuvioStarting = true; renderNuvio();
  $('nuvio-dialog-title').textContent = 'Préparation de votre liaison';
  $('nuvio-dialog-help').textContent = 'Votre code Nuvio va apparaître ici.';
  $('nuvio-link-code').textContent = '••••••'; $('nuvio-link-countdown').textContent = 'Préparation de votre code…';
  $('nuvio-user-link').hidden = true; $('nuvio-link-result').textContent = ''; $('cancel-nuvio-link').textContent = 'Annuler';
  $('nuvio-dialog').showModal();
  try {
    const result = await api('api/nuvio/link', {});
    if (generation !== nuvioGeneration) return;
    nuvioStarting = false; applyState(result);
    if (state?.nuvio?.state === 'pending') resumeNuvioPolling(generation);
  } catch (error) {
    if (generation === nuvioGeneration) {
      nuvioLinkError = error.message;
      $('nuvio-dialog-title').textContent = 'Liaison indisponible'; $('nuvio-dialog-help').textContent = error.message;
      $('nuvio-link-countdown').textContent = ''; $('cancel-nuvio-link').textContent = 'Fermer';
    }
  } finally {
    nuvioStarting = false;
    if (generation === nuvioGeneration) {
      // Preserve an explicit start error in the modal until the user closes it.
      const open = $('nuvio-dialog').open;
      if (state?.nuvio?.state === 'pending' || state?.nuvio?.state === 'connected') renderNuvio();
      else if (!open) renderNuvio();
      $('connect-nuvio').disabled = false;
    } else renderNuvio();
  }
});

$('cancel-nuvio-link').addEventListener('click', closeNuvioLink);
$('close-nuvio-dialog').addEventListener('click', closeNuvioLink);
$('nuvio-dialog').addEventListener('cancel', event => { event.preventDefault(); closeNuvioLink(); });
$('nuvio-profile').addEventListener('change', () => { $('nuvio-profile-pin').value = ''; nuvioActionMessage = ''; renderNuvio(); });
$('nuvio-profile-pin').addEventListener('input', renderNuvio);
$('manifest-url').addEventListener('change', () => { renderManifestAddress(); renderNuvio(); });
$('manifest-address-details').addEventListener('toggle', renderManifestAddress);
$('nuvio-install-form').addEventListener('submit', event => { event.preventDefault(); if (!$('install-nuvio').disabled) $('install-nuvio').click(); });

$('refresh-nuvio-profiles').addEventListener('click', async () => {
  if (nuvioRefreshing || state?.nuvio?.state !== 'connected') return;
  nuvioRefreshing = true; nuvioActionMessage = ''; nuvioActionError = false; renderNuvio();
  try { applyState(await api('api/nuvio/link')); toast('Profils Nuvio actualisés.'); }
  catch (error) { nuvioActionMessage = error.message; nuvioActionError = true; toast(error.message, true); }
  finally { nuvioRefreshing = false; renderNuvio(); }
});

$('install-nuvio').addEventListener('click', async () => {
  if ($('install-nuvio').disabled) return;
  const body = { manifestUrl: $('manifest-url').value, profileId: Number($('nuvio-profile').value) };
  if (!$('nuvio-profile-pin-group').hidden) body.pin = $('nuvio-profile-pin').value.trim();
  nuvioInstalling = true; nuvioActionMessage = ''; nuvioActionError = false; renderNuvio();
  try {
    const result = await api('api/nuvio/install', body);
    $('nuvio-profile-pin').value = '';
    nuvioActionMessage = 'L’addon a été envoyé au profil Nuvio choisi.';
    applyState(result); toast(nuvioActionMessage);
  } catch (error) {
    nuvioActionMessage = error.message; nuvioActionError = true; toast(error.message, true);
  } finally { nuvioInstalling = false; renderNuvio(); }
});

$('disconnect-nuvio').addEventListener('click', async () => {
  if (nuvioInstalling || nuvioDisconnecting) return;
  nuvioGeneration++; stopNuvioTimers(); nuvioDisconnecting = true; nuvioActionMessage = ''; nuvioActionError = false; renderNuvio();
  try {
    const result = await api('api/nuvio/disconnect', {});
    $('nuvio-profile-pin').value = ''; nuvioActionMessage = 'Le compte Nuvio a été déconnecté de cet addon.';
    applyState(result); toast(nuvioActionMessage);
  } catch (error) { nuvioActionMessage = error.message; nuvioActionError = true; toast(error.message, true); }
  finally { nuvioDisconnecting = false; renderNuvio(); }
});

window.addEventListener('beforeunload', event => {
  if (dirty) { event.preventDefault(); event.returnValue = ''; }
});
window.addEventListener('pagehide', () => { stopPinTimers(); stopNuvioTimers(); clearTimeout(stateTimer); });

createChips('resolutions-options', 'resolutions');
createChips('qualities-options', 'qualities');
createChips('video-codecs-options', 'excludedVideoCodecs');
createChips('audio-codecs-options', 'excludedAudioCodecs');
renderResolutionLegend();
load();

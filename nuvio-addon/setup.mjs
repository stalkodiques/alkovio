import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { defaultConfigPath, validateConfig, pasteId } from './lib/config.mjs';
import { createPrompter } from './lib/prompt.mjs';

const { ask, close } = createPrompter({ onCancel: () => { process.exitCode = 130; } });

async function askKey(label, previous, required = false) {
  while (true) {
    const value = await ask(label, { secret: true, previous });
    if (value || !required) return value;
    console.log('Cette clé est nécessaire. Collez-la puis appuyez sur Entrée.');
  }
}

try {
  console.log('Configuration de l’addon Nuvio Alkoscan. Les clés saisies sont masquées.');
  let previous = {};
  try { previous = JSON.parse(await readFile(defaultConfigPath, 'utf8')); } catch {}
  console.log('Indiquez les codes ou URLs de vos index séparés par des virgules, ou des Pastes individuels.');
  const indexInput = await ask('Codes ou URLs des index (facultatif, « - » pour effacer)', { previous: (previous.indexPastes ?? (previous.indexPaste ? [previous.indexPaste] : [])).join(', ') });
  const pastes = await ask('Codes ou URLs des Pastes supplémentaires (facultatif, « - » pour effacer)', {
    previous: (previous.pastes ?? []).map(item => typeof item === 'string' ? item : item.id).join(', '),
  });
  console.log('La clé AlkoPaste est FACULTATIVE : appuyez sur Entrée pour l’ignorer.');
  console.log('Sans clé : lecture des pastes/index accessibles sans connexion, ou de fichiers exportés sur le PC.');
  console.log('Avec clé : lecture par l’API des pastes autorisés à votre compte AlkoPaste.');
  console.log('Un paste privé exige les droits adaptés ; la clé ne remplace pas un mot de passe ou le chiffrement.');
  console.log('La clé AllDebrid sert ensuite à lire la vidéo.');
  const config = {
    host: previous.host ?? '0.0.0.0', port: previous.port ?? 7833,
    publicUrl: previous.publicUrl ?? '',
    accessToken: previous.accessToken || randomBytes(32).toString('base64url'),
    indexPastes: indexInput === '-' || !indexInput ? [] : indexInput.split(',').map(id => pasteId(id.trim())),
    pastes: pastes === '-' || !pastes ? [] : pastes.split(',').map(id => pasteId(id.trim())),
    files: previous.files ?? [],
    pasteApiKey: await askKey('Clé API AlkoPaste (facultative ; « - » pour effacer)', previous.pasteApiKey ?? ''),
    allDebridApiKey: await askKey('Clé API AllDebrid (lecture vidéo)', previous.allDebridApiKey ?? '', true),
    tmdbApiKey: await askKey('Clé API TMDb ou jeton de lecture (facultatif : affiches/résumés, « - » pour effacer)', previous.tmdbApiKey ?? ''),
    refreshSeconds: previous.refreshSeconds === 300 ? 43200 : previous.refreshSeconds ?? 43200, pageSize: previous.pageSize ?? 100,
    maxStreams: previous.maxStreams ?? 50, requestTimeoutMs: previous.requestTimeoutMs ?? 15000,
  };
  if (config.pasteApiKey === '-') config.pasteApiKey = '';
  if (config.tmdbApiKey === '-') config.tmdbApiKey = '';
  validateConfig(config);
  await writeFile(defaultConfigPath, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  console.log('Configuration enregistrée dans config.local.json. Lancez Lancer-Addon-Nuvio.bat.');
} catch (error) {
  if (error?.name === 'AbortError') process.exitCode = 130;
  else {
    console.error(error?.message?.startsWith('Configuration') || error?.message?.startsWith('Code Paste') || error?.message?.startsWith('Ajoutez') || error?.message?.startsWith('Renseignez') ? error.message : 'Configuration non enregistrée. Vérifiez les codes, les clés et les sources.');
    process.exitCode = 1;
  }
} finally { close(); }

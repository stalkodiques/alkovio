import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const canonical = resolve(root, '../nuvio-addon/lib');

async function wrap(name, filename) {
  let source;
  try {
    source = await readFile(resolve(canonical, filename), 'utf8');
    await mkdir(resolve(root, 'shared'), { recursive: true });
    await writeFile(resolve(root, 'shared', filename), source, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    source = await readFile(resolve(root, 'shared', filename), 'utf8');
  }
  if (/^\s*import\s/m.test(source)) throw new Error('Un module partagé nécessite une adaptation explicite.');
  const exports = [...source.matchAll(/^export\s+(?:const|function\*?)\s+([A-Za-z_$][\w$]*)/gm)].map(match => match[1]);
  if (!exports.length) throw new Error('Module partagé sans export reconnu.');
  return `var ${name} = (function () {\n${source.replace(/^export\s+/gm, '')}\nreturn { ${exports.join(', ')} };\n})();\n`;
}

export async function build({ outputPath = resolve(root, 'providers/alkoscan.js') } = {}) {
  const shared = await Promise.all([
    wrap('pasteModule', 'paste.mjs'),
    wrap('preferencesModule', 'preferences.mjs'),
    wrap('resolutionModule', 'resolution-style.mjs'),
  ]);
  const engine = await readFile(resolve(root, 'src/plugin-runtime.js'), 'utf8');
  const bundle = `/* Alkoscan local 0.1.1 — generated from shared parser/preferences.\n * No embedded profile, API key, account or local cache.\n * Requires the experimental native Alkoscan Full bridge.\n */\n(function () {\n'use strict';\n${shared.join('\n')}\n${engine}\n})();\n`;
  if (/^\s*(?:import|export)\s/m.test(bundle) || /\bnode:/.test(bundle)) throw new Error('Le bundle contient une dépendance Node ou un module non regroupé.');
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, bundle, 'utf8');
  return { outputPath, bundle };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await build();
  console.log(`Bundle local généré : ${result.outputPath}`);
}

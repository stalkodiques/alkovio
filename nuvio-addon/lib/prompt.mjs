import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { execFile } from 'node:child_process';

async function windowsClipboard() {
  if (process.platform !== 'win32') throw new Error('Collage automatique indisponible.');
  return new Promise((resolve, reject) => {
    // The clipboard is read only after F2 or a raw Ctrl+V in the secret field.
    // No clipboard content is passed as a process argument or printed.
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command',
      '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-Clipboard -Raw'],
    { windowsHide: true, encoding: 'utf8', timeout: 5000, maxBuffer: 65536 }, (error, stdout) => {
      if (error) reject(new Error('Presse-papiers indisponible.'));
      else resolve(stdout);
    });
  });
}

/** Readline editing with visible feedback for secrets, without echoing their value. */
export function createPrompter({
  input = process.stdin, output = process.stdout, terminal = Boolean(input.isTTY),
  readClipboard = windowsClipboard, onCancel = () => {},
} = {}) {
  let active = null;
  const sink = new Writable({ write(chunk, encoding, callback) {
    if (!active?.secret) output.write(chunk);
    callback();
  } });
  const rl = createInterface({ input, output: sink, terminal, historySize: 0 });

  function render() {
    if (!active?.secret || !terminal) return;
    const length = Array.from(rl.line).length;
    const mask = length ? '*'.repeat(Math.min(length, 16)) : '(vide)';
    const state = active.feedback || `${length} caractère${length === 1 ? '' : 's'}`;
    output.write(`\r\x1b[2K  ${mask} [${state}]`);
  }

  async function paste(current) {
    if (current.pasting) return;
    current.pasting = true;
    current.feedback = 'Collage en cours…';
    render();
    try {
      const raw = await readClipboard();
      if (active !== current || current.controller.signal.aborted) return;
      const value = typeof raw === 'string' ? raw.trim() : '';
      if (!value || value.length > 16384 || /[\x00-\x1f\x7f]/.test(value)) {
        current.feedback = 'Presse-papiers vide ou clé invalide';
      } else {
        current.feedback = '';
        rl.write(value);
      }
    } catch {
      if (active === current) current.feedback = 'Collage impossible ; essayez clic droit';
    } finally {
      current.pasting = false;
      if (active === current) render();
    }
  }

  function keypress(character, key = {}) {
    if (!active?.secret || key.name === 'return' || key.name === 'enter') return;
    if (key.name === 'f2' || key.ctrl && key.name === 'v') { void paste(active); return; }
    active.feedback = '';
    render();
  }
  // Readline must process the key first so its public `line` reflects edits.
  input.on('keypress', keypress);
  const cancel = () => {
    active?.controller.abort();
    rl.close();
    onCancel();
  };
  rl.on('SIGINT', cancel);

  async function ask(label, { secret = false, previous = '' } = {}) {
    if (active) throw new Error('Une saisie est déjà en cours.');
    output.write(`${label}${previous ? ' [Entrée = conserver]' : ''} : `);
    const current = { secret, controller: new AbortController(), pasting: false, feedback: '' };
    active = current;
    if (secret) {
      output.write('\n  Collez avec Ctrl+V ou clic droit ; F2 pour coller. Puis Entrée.\n');
    }
    try {
      const pending = rl.question('', { signal: current.controller.signal });
      render();
      const typed = (await pending).trim();
      if (secret) output.write(`\n${typed ? `Clé reçue (${Array.from(typed).length} caractères).` : previous ? 'Clé conservée.' : 'Aucune clé saisie.'}\n`);
      return typed || previous;
    } finally { active = null; }
  }

  function close() {
    active?.controller.abort();
    input.removeListener('keypress', keypress);
    rl.removeListener('SIGINT', cancel);
    rl.close();
  }

  return { ask, close };
}

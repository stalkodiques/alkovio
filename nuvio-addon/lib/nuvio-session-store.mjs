import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';

const MAX_BYTES = 131072;
const SCRIPTS = {
  protect: "Add-Type -AssemblyName System.Security; $inputText = [Console]::In.ReadToEnd(); $bytes = [Text.Encoding]::UTF8.GetBytes($inputText); $entropy = [Text.Encoding]::UTF8.GetBytes('Alkoscan.Nuvio.Session.v1'); [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)))",
  unprotect: "Add-Type -AssemblyName System.Security; $inputText = [Console]::In.ReadToEnd(); $bytes = [Convert]::FromBase64String($inputText); $entropy = [Text.Encoding]::UTF8.GetBytes('Alkoscan.Nuvio.Session.v1'); [Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)))",
};

function dpapi(operation, input) {
  return new Promise((resolve, reject) => {
    // Secrets travel through stdin, never through process arguments or a shell.
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPTS[operation]],
      { windowsHide: true, timeout: 15000, maxBuffer: MAX_BYTES, encoding: 'utf8' },
      (error, stdout) => error ? reject(new Error('Session Nuvio locale indisponible.')) : resolve(stdout));
    child.stdin.on('error', () => {});
    child.stdin.end(input, 'utf8');
  });
}

/** Local account tokens are encrypted for the current Windows user with DPAPI.
 * Other platforms keep only the current process's memory, with no plaintext file.
 */
export function createNuvioSessionStore(path, {
  platform = process.platform,
  protect = input => dpapi('protect', input),
  unprotect = input => dpapi('unprotect', input),
} = {}) {
  let memory = null;
  let serial = Promise.resolve();
  const persistent = platform === 'win32';
  const enqueue = operation => {
    const task = serial.then(operation);
    serial = task.catch(() => {});
    return task;
  };
  return {
    persistent,
    load: () => enqueue(async () => {
      if (!persistent) return memory === null ? null : structuredClone(memory);
      try {
        const bytes = await readFile(path);
        if (bytes.length > MAX_BYTES) return null;
        const envelope = JSON.parse(bytes.toString('utf8'));
        if (envelope.version !== 1 || envelope.provider !== 'windows-dpapi' ||
          typeof envelope.data !== 'string' || envelope.data.length > MAX_BYTES || !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.data)) return null;
        const plain = await unprotect(envelope.data);
        if (Buffer.byteLength(plain) > MAX_BYTES) return null;
        const value = JSON.parse(plain);
        return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
      } catch {
        // A copied file cannot be decrypted by another Windows account.
        return null;
      }
    }),
    save: (value, { isCurrent = () => true } = {}) => enqueue(async () => {
      if (!isCurrent()) return false;
      const plain = JSON.stringify(value);
      if (!value || Array.isArray(value) || typeof value !== 'object' || Buffer.byteLength(plain) > MAX_BYTES / 2) throw new Error('Session Nuvio locale invalide.');
      if (!persistent) {
        const next = structuredClone(value);
        if (!isCurrent()) return false;
        memory = next;
        return true;
      }
      const data = await protect(plain);
      if (!isCurrent()) return false;
      if (typeof data !== 'string' || data.length > MAX_BYTES || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error('Session Nuvio locale indisponible.');
      const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify({ version: 1, provider: 'windows-dpapi', data }), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        if (!isCurrent()) return false;
        await rename(temporary, path);
        return true;
      } finally {
        await unlink(temporary).catch(() => {});
      }
    }),
    clear: () => enqueue(async () => {
      memory = null;
      if (persistent) await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw new Error('Session Nuvio locale indisponible.'); });
    }),
  };
}

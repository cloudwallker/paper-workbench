import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const failure = () => new Error('系统凭据加密不可用或失败；密钥未以明文保存。');
function endpoint(value) {
  let url;
  try { url = new URL(value); } catch { throw failure(); }
  if (url.username || url.password || url.search || url.hash || !['https:', 'http:'].includes(url.protocol)) throw failure();
  return createHash('sha256').update(url.href.replace(/\/+$/, '')).digest('hex');
}

/** Only ciphertext enters this file. OS decryption is never exposed via IPC. */
export function createVault(directory, safeStorage) {
  const filename = path.join(directory, 'credentials.enc.json');
  function encryptionAvailable() {
    try {
      if (safeStorage?.isEncryptionAvailable() !== true || safeStorage.getSelectedStorageBackend?.() === 'basic_text') return false;
      // Windows reports availability after ready even if this logon cannot
      // perform DPAPI. Probe a fixed non-secret string, never the user's key.
      const probe = 'paper-workbench-encryption-probe';
      const encrypted = safeStorage.encryptString(probe);
      return Buffer.isBuffer(encrypted) && encrypted.length > 0 && safeStorage.decryptString(encrypted) === probe;
    } catch { return false; }
  }
  function records() {
    if (!fs.existsSync(filename)) return {};
    try {
      const content = fs.readFileSync(filename, 'utf8');
      if (content.length > 1024 * 1024) throw failure();
      const data = JSON.parse(content);
      if (data.version !== 1 || !data.records || typeof data.records !== 'object' || Array.isArray(data.records)) throw failure();
      for (const [key, value] of Object.entries(data.records)) if (!/^[a-f0-9]{64}$/.test(key) || typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length > 20000) throw failure();
      return data.records;
    } catch { throw failure(); }
  }
  function persist(data) {
    fs.mkdirSync(directory, { recursive: true });
    const temporary = `${filename}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify({ version: 1, records: data }), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, filename);
    } catch { throw failure(); }
    finally { try { fs.unlinkSync(temporary); } catch {} }
  }
  return {
    encryptionAvailable,
    has(baseUrl) { return typeof records()[endpoint(baseUrl)] === 'string'; },
    get(baseUrl) {
      const encrypted = records()[endpoint(baseUrl)];
      if (!encrypted) return '';
      if (!encryptionAvailable()) throw failure();
      try { return safeStorage.decryptString(Buffer.from(encrypted, 'base64')); }
      catch { throw failure(); }
    },
    set(baseUrl, secret) {
      if (!encryptionAvailable() || typeof secret !== 'string' || !secret.trim() || secret.length > 4096 || /[\r\n]/.test(secret)) throw failure();
      let encrypted;
      try { encrypted = safeStorage.encryptString(secret); }
      catch { throw failure(); }
      if (!Buffer.isBuffer(encrypted) || !encrypted.length) throw failure();
      const data = records(); data[endpoint(baseUrl)] = encrypted.toString('base64'); persist(data);
    },
    clear(baseUrl) { const data = records(); delete data[endpoint(baseUrl)]; persist(data); },
  };
}

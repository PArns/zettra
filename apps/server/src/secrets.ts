import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/**
 * Connector secrets (IMAP / CalDAV passwords) are stored encrypted with AES-256-GCM, never in
 * plain text and never returned by the API. The key comes from ZETTRA_SECRET_KEY (32 bytes, hex
 * or base64) or — for self-hosted single-box setups — a key file generated in DATA_DIR.
 */
export class SecretBox {
  private constructor(private readonly key: Buffer) {}

  static async load(envKey: string | undefined, dataDir: string): Promise<SecretBox> {
    if (envKey) {
      const key = /^[0-9a-f]{64}$/i.test(envKey) ? Buffer.from(envKey, 'hex') : Buffer.from(envKey, 'base64');
      if (key.length !== 32) throw new Error('ZETTRA_SECRET_KEY must be 32 bytes (64 hex chars or base64)');
      return new SecretBox(key);
    }
    const path = join(resolve(dataDir), 'secret.key');
    try {
      return new SecretBox(Buffer.from((await readFile(path, 'utf8')).trim(), 'hex'));
    } catch {
      const key = randomBytes(32);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, key.toString('hex'), { mode: 0o600, flag: 'wx' }).catch(async (err: NodeJS.ErrnoException) => {
        if (err.code !== 'EEXIST') throw err;
      });
      return new SecretBox(Buffer.from((await readFile(path, 'utf8')).trim(), 'hex'));
    }
  }

  /**
   * Seals a secret. `aad` binds it to where it is stored (e.g. `account:<id>`), so a sealed value
   * copied into another row does not decrypt there. Format v2; v1 (no AAD) is still read.
   */
  encrypt(plain: string, aad: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return `enc:v2:${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${ct.toString('base64')}`;
  }

  decrypt(sealed: string, aad: string): string {
    const m = /^enc:(v1|v2):([^.]+)\.([^.]+)\.(.*)$/.exec(sealed);
    if (!m) throw new Error('not an encrypted secret');
    const tag = Buffer.from(m[3]!, 'base64');
    // A short tag would make forgeries cheap: only full 16-byte tags are accepted.
    if (tag.length !== TAG_BYTES) throw new Error('not an encrypted secret');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(m[2]!, 'base64'), { authTagLength: TAG_BYTES });
    if (m[1] === 'v2') decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(m[4]!, 'base64')), decipher.final()]).toString('utf8');
  }

  /** True for values sealed in the old format (re-sealed on the next write). */
  static isLegacy(sealed: string | null | undefined): boolean {
    return !!sealed?.startsWith('enc:v1:');
  }
}

const TAG_BYTES = 16;

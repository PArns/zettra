import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SecretBox } from '../src/secrets.js';

// Audit INFO: sealed secrets had no AAD (a value copied into another row decrypted there) and the
// GCM tag length was not pinned (truncated tags were accepted).
const KEY = 'ab'.repeat(32);

describe('SecretBox', () => {
  it('binds a secret to its row: another AAD does not decrypt', async () => {
    const box = await SecretBox.load(KEY, await mkdtemp(join(tmpdir(), 'zettra-sb-')));
    const sealed = box.encrypt('imap-password', 'account:1');
    expect(sealed).toMatch(/^enc:v2:/);
    expect(box.decrypt(sealed, 'account:1')).toBe('imap-password');
    expect(() => box.decrypt(sealed, 'account:2')).toThrow();
  });

  it('still reads v1 values (no AAD) but refuses truncated tags', async () => {
    const box = await SecretBox.load(KEY, await mkdtemp(join(tmpdir(), 'zettra-sb-')));
    const v1 = (tagBytes: number) => {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', Buffer.from(KEY, 'hex'), iv, { authTagLength: tagBytes });
      const ct = Buffer.concat([c.update('legacy', 'utf8'), c.final()]);
      return `enc:v1:${iv.toString('base64')}.${c.getAuthTag().toString('base64')}.${ct.toString('base64')}`;
    };
    expect(box.decrypt(v1(16), 'account:1')).toBe('legacy');
    expect(SecretBox.isLegacy(v1(16))).toBe(true);
    expect(() => box.decrypt(v1(4), 'account:1')).toThrow();
    const full = v1(16);
    const [head, tag, ct] = full.slice('enc:v1:'.length).split('.') as [string, string, string];
    const short = `enc:v1:${head}.${Buffer.from(tag, 'base64').subarray(0, 4).toString('base64')}.${ct}`;
    expect(() => box.decrypt(short, 'account:1')).toThrow();
  });
});

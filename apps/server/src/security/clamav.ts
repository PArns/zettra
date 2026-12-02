import { connect } from 'node:net';

export type AvStatus = 'clean' | 'infected' | 'error' | 'not_scanned';

export interface AvResult {
  status: AvStatus;
  signature?: string;
  engine?: string;
  /** Engine and signature database, e.g. "ClamAV 1.4.3/27482/Mon Dec  1 08:00:00 2026". */
  version?: string;
  message?: string;
}

/**
 * Minimal clamd client (TCP, INSTREAM). The scanner runs as its own container (`clamav/clamav`);
 * Zettra only streams bytes to it and reads the verdict — no native code in this process.
 */
export class ClamAv {
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs = 60_000,
  ) {}

  /** e.g. "ClamAV 1.4.3/27482/Mon Dec  1 08:00:00 2026" — engine + signature database version. */
  async version(): Promise<string> {
    return (await this.command('zVERSION\0')).replace(/\0/g, '').trim();
  }

  private version_: { at: number; value: string | undefined } | undefined;
  /** The signature version, asked at most once an hour (it changes with freshclam updates). */
  private async cachedVersion(): Promise<string | undefined> {
    if (!this.version_ || Date.now() - this.version_.at > 3_600_000) {
      this.version_ = { at: Date.now(), value: await this.version().catch(() => undefined) };
    }
    return this.version_.value;
  }

  async scan(bytes: Uint8Array): Promise<AvResult> {
    let reply: string;
    try {
      reply = await this.command('zINSTREAM\0', bytes);
    } catch (err) {
      return { status: 'error', message: (err as Error).message };
    }
    const text = reply.replace(/\0/g, '').trim();
    const found = text.match(/^stream: (.+) FOUND$/);
    const version = await this.cachedVersion();
    if (found) return { status: 'infected', signature: found[1]!, engine: 'clamav', ...(version ? { version } : {}) };
    if (/^stream: OK$/.test(text)) return { status: 'clean', engine: 'clamav', ...(version ? { version } : {}) };
    // e.g. "INSTREAM size limit exceeded. ERROR" — too big to scan is not "clean".
    return { status: 'error', engine: 'clamav', message: text.slice(0, 200) };
  }

  private command(cmd: string, payload?: Uint8Array): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: this.host, port: this.port });
      const chunks: Buffer[] = [];
      const timer = setTimeout(() => socket.destroy(new Error('clamd timeout')), this.timeoutMs);
      socket.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      socket.on('data', (d: Buffer) => chunks.push(d));
      socket.on('end', () => {
        clearTimeout(timer);
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
      socket.on('connect', () => {
        socket.write(cmd);
        if (payload) {
          const CHUNK = 64 * 1024;
          for (let i = 0; i < payload.length; i += CHUNK) {
            const part = payload.subarray(i, i + CHUNK);
            const len = Buffer.alloc(4);
            len.writeUInt32BE(part.length);
            socket.write(len);
            socket.write(part);
          }
          socket.write(Buffer.alloc(4)); // zero-length chunk terminates the stream
        }
      });
    });
  }
}

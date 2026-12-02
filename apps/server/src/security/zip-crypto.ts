import { randomBytes, randomInt } from 'node:crypto';

/**
 * A password-protected ZIP for handing out quarantined files (the usual way malware samples are
 * passed around: no scanner or mail filter unpacks it by accident). Traditional PKWARE encryption
 * ("ZipCrypto"), stored without compression: weak as cryptography, but it opens with the built-in
 * tools of Windows and macOS, which do not read AES ZIPs. The password protects against accidental
 * opening, not against an attacker.
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

const crcByte = (crc: number, b: number) => (CRC_TABLE[(crc ^ b) & 0xff]! ^ (crc >>> 8)) >>> 0;

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = crcByte(c, b);
  return (c ^ 0xffffffff) >>> 0;
}

/** The PKWARE stream cipher (APPNOTE 6.1). */
function cipher(password: string) {
  let k0 = 0x12345678;
  let k1 = 0x23456789;
  let k2 = 0x34567890;
  const update = (b: number) => {
    k0 = crcByte(k0, b);
    k1 = (Math.imul((k1 + (k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
    k2 = crcByte(k2, k1 >>> 24);
  };
  for (const b of Buffer.from(password, 'utf8')) update(b);
  return (plain: number) => {
    const t = (k2 | 2) & 0xffff;
    const out = plain ^ ((Math.imul(t, t ^ 1) >>> 8) & 0xff);
    update(plain);
    return out;
  };
}

/** A random password that is easy to read out and type: no 0/O, 1/l/I. */
export function zipPassword(length = 16): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length }, () => alphabet[randomInt(alphabet.length)]).join('');
}

export function encryptedZip(files: Array<{ name: string; data: Uint8Array; date?: Date }>, password: string): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name.replace(/[\\/]/g, '_'), 'utf8');
    const crc = crc32(f.data);
    const d = f.date ?? new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const enc = cipher(password);
    // 12-byte header: random, the last byte is the CRC's high byte (the password check of unzip).
    const header = randomBytes(12);
    header[11] = crc >>> 24;
    const body = Buffer.alloc(12 + f.data.length);
    for (let i = 0; i < 12; i++) body[i] = enc(header[i]!);
    for (let i = 0; i < f.data.length; i++) body[12 + i] = enc(f.data[i]!);
    const flags = 0x0001 | 0x0800; // encrypted, UTF-8 name
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(f.data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    central.push(cd, name);
    offset += local.length + name.length + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, end]);
}

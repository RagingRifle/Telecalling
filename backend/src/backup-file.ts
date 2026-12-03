import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { finished, pipeline } from 'node:stream/promises';
import { Readable, Writable } from 'node:stream';

const magic = Buffer.from('CRM-PGDUMP-1\n');
const nonceSize = 12;
const tagSize = 16;

export function backupKey() {
  const secret = process.env.BACKUP_ENCRYPTION_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(secret)) throw new Error('Configure BACKUP_ENCRYPTION_KEY with 64 hex characters.');
  return Buffer.from(secret, 'hex');
}

export async function encryptDump(input: Readable, path: string, key: Buffer) {
  const nonce = randomBytes(nonceSize);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(magic);
  const archive = createWriteStream(path, { flags: 'wx', mode: 0o600 });
  const done = finished(archive);
  void done.catch(() => undefined);
  archive.write(Buffer.concat([magic, nonce]));
  try {
    await pipeline(input, cipher, archive, { end: false });
    archive.end(cipher.getAuthTag());
    await done;
  } catch (error) {
    archive.destroy();
    await done.catch(() => undefined);
    throw error;
  }
}

export async function readBackup(path: string, key: Buffer, output?: string) {
  const handle = await open(path, 'r');
  const header = Buffer.alloc(magic.length + nonceSize);
  const tag = Buffer.alloc(tagSize);
  let size: number;
  try {
    size = (await handle.stat()).size;
    if (size <= header.length + tagSize) throw new Error('Incomplete backup archive');
    await handle.read(header, 0, header.length, 0);
    await handle.read(tag, 0, tag.length, size - tagSize);
    if (!header.subarray(0, magic.length).equals(magic)) throw new Error('Unknown backup archive format');
  } finally { await handle.close(); }
  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(magic.length));
  decipher.setAAD(magic);
  decipher.setAuthTag(tag);
  const destination = output ? await open(output, 'wx', 0o600) : null;
  const sink = destination?.createWriteStream() || new Writable({ write(_chunk, _encoding, done) { done(); } });
  try { await pipeline(createReadStream(path, { start: header.length, end: size - tagSize - 1 }), decipher, sink); }
  catch (error) {
    if (destination && output) await rm(output, { force: true });
    throw error;
  }
}

if (import.meta.main) {
  const [command, source, destination] = process.argv.slice(2);
  if (!source || command !== '--verify' && !(command === '--decrypt' && destination)) {
    process.stderr.write('Use --verify ARCHIVE or --decrypt ARCHIVE NEW_OUTPUT_FILE\n');
    process.exitCode = 1;
  } else {
    try {
      await readBackup(source, backupKey(), command === '--decrypt' ? destination : undefined);
      process.stdout.write('Backup authentication verified.\n');
    } catch (error) {
      process.stderr.write(`Backup could not be opened. ${error instanceof Error ? error.message : ''}\n`);
      process.exitCode = 1;
    }
  }
}

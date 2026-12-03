import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

function key() {
  const secret = process.env.AUTH_SECRET || '';
  if (secret.length < 32) throw new Error('Set AUTH_SECRET before configuring two-factor authentication');
  return createHmac('sha256', secret).update('folio-totp-at-rest-v1').digest();
}
export function encryptTotp(secret: Buffer, id: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(id));
  return Buffer.concat([iv, cipher.update(secret), cipher.final(), cipher.getAuthTag()]).toString('base64url');
}
export function decryptTotp(value: string, id: string) {
  const bytes = Buffer.from(value, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(id));
  cipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]);
}
export function base32(secret: Buffer) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map(byte => byte.toString(2).padStart(8, '0')).join('');
  return Array.from({ length: Math.ceil(bits.length / 5) }, (_, index) => alphabet[Number.parseInt(bits.slice(index * 5, index * 5 + 5).padEnd(5, '0'), 2)]).join('');
}
export function codeFor(secret: Buffer, counter: number) {
  const value = Buffer.alloc(8); value.writeBigUInt64BE(BigInt(counter));
  const hash = createHmac('sha1', secret).update(value).digest();
  const offset = hash[hash.length - 1] & 15;
  return ((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
}
export function matchCode(secret: Buffer, code: string | undefined, previous: number) {
  if (!code || !/^\d{6}$/.test(code)) return undefined;
  const current = Math.floor(Date.now() / 30_000);
  const received = Buffer.from(code);
  return [current - 1, current, current + 1].find(counter => counter > previous && timingSafeEqual(received, Buffer.from(codeFor(secret, counter))));
}

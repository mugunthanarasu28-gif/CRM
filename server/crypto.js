// Field-level encryption for personal data (PDPA "encryption at rest").
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.js';

const derive = label => Buffer.from(crypto.hkdfSync('sha256', config.key, 'crm', label, 32));
const encKey = derive('encrypt'), idxKey = derive('blind-index');
const scrypt = promisify(crypto.scrypt);

export function encryptBuf(buf) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  const body = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
export function decryptBuf(buf) {
  const d = crypto.createDecipheriv('aes-256-gcm', encKey, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
}
export const enc = s => (s == null || s === '' ? null : encryptBuf(Buffer.from(String(s), 'utf8')).toString('base64'));
export const dec = s => (s == null ? null : decryptBuf(Buffer.from(s, 'base64')).toString('utf8'));
/** Keyed hash: lets us match duplicates without storing readable values. */
export const blind = s => (s == null || s === '' ? null : crypto.createHmac('sha256', idxKey).update(String(s)).digest('hex'));
export const sha = s => crypto.createHash('sha256').update(s).digest('hex');
export const token = (n = 32) => crypto.randomBytes(n).toString('base64url');
export const safeEqual = (a, b) => {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(pw, salt, 64)).toString('hex')}`;
}
export async function checkPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  return crypto.timingSafeEqual(await scrypt(pw, Buffer.from(salt, 'hex'), 64), Buffer.from(hash, 'hex'));
}

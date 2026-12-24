import { randomBytes, randomInt, scrypt, timingSafeEqual, createHash, createHmac } from 'node:crypto';
import { promisify } from 'node:util';
const kdf = promisify(scrypt); const P = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export async function hashSecret(s) { const salt = randomBytes(16); return `s1$${salt.toString('base64')}$${(await kdf(s.normalize('NFKC'), salt, 32, P)).toString('base64')}`; }
export async function checkSecret(s, stored) {
  const [, salt, key] = (stored || 's1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=').split('$');
  const same = timingSafeEqual(await kdf(s.normalize('NFKC'), Buffer.from(salt, 'base64'), 32, P), Buffer.from(key, 'base64'));
  return same && !!stored;
}
export const sha = (s) => createHash('sha256').update(s).digest('hex');
export const token = () => randomBytes(32).toString('base64url');
const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
export const code = (n) => Array.from({ length: n }, () => ABC[randomInt(ABC.length)]).join('');
export const cleanCode = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
/** Short-lived TURN login, understood by coturn's use-auth-secret mode. */
export function turnLogin(secret, id, ttl = 12 * 3600) { const username = `${Math.floor(Date.now() / 1000) + ttl}:${id}`; return { username, credential: createHmac('sha1', secret).update(username).digest('base64') }; }

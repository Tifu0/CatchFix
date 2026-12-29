import { createHash } from 'node:crypto';

const KEY_BYTES = 32;

/** `random` must come from a cryptographic source. */
export function formatApiKey(random: Uint8Array): string {
  if (random.length !== KEY_BYTES) throw new RangeError(`An API key needs ${KEY_BYTES} bytes`);
  return `cfx_${Buffer.from(random).toString('base64url')}`;
}

export function isApiKey(text: string): boolean {
  return /^cfx_[A-Za-z0-9_-]{43}$/.test(text);
}

export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

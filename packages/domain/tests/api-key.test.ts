import { describe, expect, it } from 'vitest';
import { formatApiKey, hashApiKey, isApiKey } from '../src/index.ts';

describe('API key', () => {
  it('encodes 32 bytes and recognises its own format', () => {
    const key = formatApiKey(new Uint8Array(32).fill(255));
    expect(key).toBe(`cfx_${'_'.repeat(42)}8`);
    expect(isApiKey(key)).toBe(true);
  });

  it('refuses to build a key from another number of bytes', () => {
    expect(() => formatApiKey(new Uint8Array(16))).toThrow();
  });

  it.each(['', 'cfx_', `cfx_${'a'.repeat(42)}`, `cfx_${'a'.repeat(44)}`, `cfx_${'a'.repeat(42)}!`])(
    'does not recognise %j',
    (text) => {
      expect(isApiKey(text)).toBe(false);
    },
  );

  it('hashes with SHA-256', () => {
    expect(hashApiKey('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

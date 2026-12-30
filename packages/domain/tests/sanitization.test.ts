import { readFileSync } from 'node:fs';
import { type ErrorEvent, parseErrorEvent } from '@catchfix/contracts';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  sanitizeErrorType,
  sanitizeEvent,
  sanitizeFunction,
  sanitizeMessage,
  sanitizePath,
} from '../src/index.ts';
import { TEMPLATES, WORDS } from '../src/sanitization/vocabulary.ts';

interface Vector {
  name: string;
  input: string;
  projectRoot?: string;
  output: string;
}
interface Vectors {
  message: Vector[];
  path: Vector[];
  function: { input: string | null; output: string | null }[];
  errorType: Vector[];
}

const load = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`../../../specs/vectors/${name}`, import.meta.url), 'utf8'));
const vectors = load<Vectors>('sanitization.json');
const vocabulary = load<{ templates: string[]; words: string[] }>('vocabulary.json');

const MARKER = /<(?:text|number|url|email|uuid|ip)>/g;

/** Fragments that reach the interesting branches far more often than random text does. */
const fragment = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 12 }),
  fc.constantFrom(...vocabulary.words, ...vocabulary.templates),
  fc.constantFrom('<text>', '<number>', '<', '>', '://', '@', '[SQL:', 'DETAIL:', '%', '\n', "'"),
  fc.constantFrom('/', '\\', '..', 'C:', '/home/', 'node_modules', '(rsc)', '?', 'node:', 'async '),
  fc.nat().map(String),
);
const hostile = fc
  .array(fc.tuple(fragment, fc.constantFrom('', ' ', '  ', '/')), { maxLength: 40 })
  .map((parts) => parts.flat().join(''));

describe('shared vectors', () => {
  it.each(vectors.message)('message: $name', ({ input, output }) => {
    expect(sanitizeMessage(input)).toBe(output);
  });
  it.each(vectors.path)('path: $input', ({ input, projectRoot, output }) => {
    expect(sanitizePath(input, projectRoot)).toBe(output);
  });
  it.each(vectors.function)('function: $input', ({ input, output }) => {
    expect(sanitizeFunction(input)).toBe(output);
  });
  it.each(vectors.errorType)('type: $input', ({ input, output }) => {
    expect(sanitizeErrorType(input)).toBe(output);
  });
  it('uses the vocabulary of the spec', () => {
    expect([...WORDS]).toEqual(vocabulary.words);
    expect(TEMPLATES).toEqual(vocabulary.templates);
  });
});

describe('properties', () => {
  it('is idempotent for any input', () => {
    fc.assert(
      fc.property(hostile, (text) => {
        const message = sanitizeMessage(text);
        expect(sanitizeMessage(message)).toBe(message);
        const path = sanitizePath(text);
        expect(sanitizePath(path)).toBe(path);
        const name = sanitizeFunction(text);
        expect(sanitizeFunction(name)).toBe(name);
        const type = sanitizeErrorType(text);
        expect(sanitizeErrorType(type)).toBe(type);
      }),
      { numRuns: 3000 },
    );
  });

  it('gives a valid event for any input', () => {
    fc.assert(
      fc.property(hostile, hostile, hostile, (a, b, c) => {
        const event: ErrorEvent = {
          schemaVersion: 2,
          eventId: '0b9f6a52-3c1e-4d7a-9a51-2f6d1c0e8b47',
          component: 'browser',
          errorType: a,
          message: b,
          frames: [{ file: c, function: a, line: 1, column: 1, inApp: true }],
          environment: 'production',
          commit: 'a'.repeat(40),
          occurredAt: '2026-01-02T03:04:05Z',
          repeatCount: 1,
          page: null,
          authenticated: false,
        };
        const clean = sanitizeEvent(event);
        expect(parseErrorEvent(JSON.stringify(clean))).toEqual({ ok: true, event: clean });
      }),
      { numRuns: 2000 },
    );
  });

  it('leaves only vocabulary words and markers in a message that fits no template', () => {
    const words = new Set<string>(vocabulary.words);
    fc.assert(
      fc.property(hostile, (text) => {
        // The leading marker keeps the text out of every identifier template.
        const rest = sanitizeMessage(`<number> ${text}`).replace(MARKER, ' ');
        for (const word of rest.match(/[^\s()[\]{}'":,;.=]+/g) ?? []) {
          expect(words).toContain(word.toLowerCase());
        }
      }),
      { numRuns: 3000 },
    );
  });

  it('lets no planted secret through', () => {
    const digits = (length: number) =>
      fc.array(fc.nat(9), { minLength: length, maxLength: length }).map((d) => d.join(''));
    const secret = fc.oneof(
      fc.emailAddress(),
      fc.uuid(),
      fc.ipV4(),
      digits(16),
      digits(22).map((d) => `ES${d}`),
      fc.tuple(digits(4), digits(2)).map(([a, b]) => `${a},${b}€`),
      digits(20).map((d) => `eyJ${d}.eyJ${d}.x${d}`),
      digits(8).map((d) => `Zz${d}`),
    );
    const slot = fc.constantFrom(
      ...vocabulary.templates.map((t) => t.replaceAll('{id}', '§')),
      'invalid value: §',
      '(§)',
      'x=§;',
      'a\n§\nb',
      'https://example.com/§',
    );
    fc.assert(
      fc.property(secret, slot, (value, template) => {
        expect(sanitizeMessage(template.replaceAll('§', () => value))).not.toContain(value);
      }),
      { numRuns: 3000 },
    );
  });
});

describe('hostile input', () => {
  it.each([
    ['one long word', 'a'],
    ['digit groups', '1,'],
    ['openers', "(['"],
    ['template prefix', "Cannot read properties of undefined (reading '"],
    ['slashes', '/'],
    ['parents', '../'],
    ['scheme', 'a://'],
    ['spaces', ' '],
    ['wide characters', '😀'],
    ['async', 'async '],
  ])('handles 2 MB of %s in bounded time', (_, unit) => {
    const text = unit.repeat(2_000_000 / unit.length);
    const start = performance.now();
    expect(sanitizeMessage(text).length).toBeLessThanOrEqual(1000);
    expect(sanitizePath(text).length).toBeLessThanOrEqual(300);
    sanitizeFunction(text);
    sanitizeErrorType(text);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

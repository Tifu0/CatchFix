import type { ErrorEvent, Frame } from '@catchfix/contracts';
import { describe, expect, it } from 'vitest';
import { fingerprint } from '../src/index.ts';

const frame = (file: string, fn: string | null, inApp = true): Frame => ({
  file,
  function: fn,
  line: 10,
  column: 5,
  inApp,
});

const base: ErrorEvent = {
  schemaVersion: 2,
  page: null,
  eventId: '0b9f6a52-3c1e-4d7a-9a51-2f6d1c0e8b47',
  component: 'backend',
  errorType: 'ValueError',
  message: 'invalid <text>',
  frames: [frame('app/prices.py', 'parse'), frame('app/api.py', 'get_prices')],
  environment: 'production',
  commit: 'a'.repeat(40),
  occurredAt: '2026-01-02T03:04:05Z',
  repeatCount: 1,
  authenticated: true,
};

const hashOf = (change: Partial<ErrorEvent>, project = 'shop') =>
  fingerprint(project, { ...base, ...change }).value;

describe('fingerprint', () => {
  it('gives the same versioned hash for the same error', () => {
    const { value, basis } = fingerprint('shop', base);
    expect(value).toMatch(/^v1:[0-9a-f]{64}$/);
    expect(basis).toBe('app');
    expect(fingerprint('shop', structuredClone(base)).value).toBe(value);
  });

  it('never changes for the same input between releases', () => {
    // Pinned, and computed independently of this code. If it fails, stored groups no longer match:
    // bump the version prefix instead of updating the value.
    expect(fingerprint('shop', base).value).toBe(
      'v1:8f4380ebaab063ba2562195195145fce9577ab08ebfc810115f302c416b4e2e3',
    );
  });

  it('ignores what changes without the bug changing', () => {
    expect(
      hashOf({
        eventId: '7d444840-9dc0-41d2-b8f3-0f8f1b1a2c3d',
        message: 'another message',
        commit: 'b'.repeat(40),
        occurredAt: '2026-05-06T07:08:09Z',
        environment: 'preview',
        repeatCount: 9,
        authenticated: false,
        frames: base.frames.map((f) => ({ ...f, line: 99, column: null })),
      }),
    ).toBe(hashOf({}));
  });

  it.each<[string, Partial<ErrorEvent>]>([
    ['error type', { errorType: 'KeyError' }],
    ['component', { component: 'web-server' }],
    ['failing function', { frames: [frame('app/prices.py', 'load'), ...base.frames.slice(1)] }],
    ['failing file', { frames: [frame('app/other.py', 'parse'), ...base.frames.slice(1)] }],
    ['caller', { frames: [...base.frames.slice(0, 1), frame('app/api.py', 'get_history')] }],
  ])('changes with the %s', (_, change) => {
    expect(hashOf(change)).not.toBe(hashOf({}));
  });

  it('separates projects', () => {
    expect(hashOf({}, 'blog')).not.toBe(hashOf({}, 'shop'));
  });

  it('keeps the boundary between fields', () => {
    const joined = (file: string, fn: string) => hashOf({ frames: [frame(file, fn)] });
    expect(joined('ab', 'c')).not.toBe(joined('a', 'bc'));
  });

  it('ignores library frames when there is own code', () => {
    const library = frame('site-packages/pandas/core.py', 'read', false);
    expect(hashOf({ frames: [library, ...base.frames, library] })).toBe(hashOf({}));
  });

  it('uses only the first 3 own frames', () => {
    const own = ['a', 'b', 'c', 'd'].map((name) => frame('app/x.py', name));
    expect(hashOf({ frames: own })).toBe(hashOf({ frames: own.slice(0, 3) }));
    expect(hashOf({ frames: own })).not.toBe(hashOf({ frames: own.slice(0, 2) }));
  });

  it('does not depend on recursion depth', () => {
    const [top, ...callers] = base.frames as [Frame, ...Frame[]];
    const deep = [...Array(20)].map((_, line) => ({ ...top, line: line + 1 }));
    expect(hashOf({ frames: [...deep, ...callers] })).toBe(hashOf({}));
  });

  it('uses the first frames and the message when no frame is own code', () => {
    const frames = [frame('site-packages/x.py', 'f', false)];
    expect(fingerprint('shop', { ...base, frames }).basis).toBe('library');
    expect(hashOf({ frames, message: 'other' })).not.toBe(hashOf({ frames }));
    expect(hashOf({ frames: [frame('site-packages/x.py', 'g', false)] })).not.toBe(
      hashOf({ frames }),
    );
  });

  it('uses the message when there are no frames', () => {
    expect(fingerprint('shop', { ...base, frames: [] }).basis).toBe('message');
    expect(hashOf({ frames: [], message: 'other' })).not.toBe(hashOf({ frames: [] }));
  });
});

describe('browser errors', () => {
  const browser: ErrorEvent = { ...base, component: 'browser', errorType: 'TypeError' };
  const minified = (chunk: string, commit: string): ErrorEvent => ({
    ...browser,
    commit: commit.repeat(40),
    frames: [frame(`_next/static/chunks/${chunk}.js`, 'a')],
  });

  it('gives the same hash in two builds once translated', () => {
    const unresolved = frame('_next/static/chunks/1f.js', 'e', false);
    const nextBuild = {
      ...browser,
      commit: 'b'.repeat(40),
      frames: [...browser.frames, unresolved],
    };
    const first = fingerprint('shop', browser, { translated: true });
    expect(first.basis).toBe('app');
    expect(fingerprint('shop', nextBuild, { translated: true })).toEqual(first);
  });

  it('marks an untranslated stack and leaves its minified frames out', () => {
    const first = fingerprint('shop', minified('1f', 'a'));
    expect(first.basis).toBe('untranslated');
    expect(fingerprint('shop', minified('9c', 'b'))).toEqual(first);
  });

  it('treats an untranslated server stack in the same way', () => {
    const server: ErrorEvent = { ...base, component: 'web-server' };
    expect(fingerprint('shop', server).basis).toBe('app');
    expect(fingerprint('shop', server, { translated: false }).basis).toBe('untranslated');
  });

  it('never mixes an untranslated error with one that has no frames', () => {
    const empty = fingerprint('shop', { ...browser, frames: [] });
    expect(empty.basis).toBe('message');
    expect(empty.value).not.toBe(fingerprint('shop', minified('1f', 'a')).value);
  });
});

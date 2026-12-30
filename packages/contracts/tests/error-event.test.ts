import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_BODY_BYTES, parseErrorEvent } from '../src/index.ts';

const valid = {
  schemaVersion: 2,
  eventId: '0b9f6a52-3c1e-4d7a-9a51-2f6d1c0e8b47',
  component: 'backend',
  errorType: 'ValueError',
  message: 'invalid literal',
  frames: [{ file: 'app/service.py', function: 'load', line: 10, column: null, inApp: true }],
  environment: 'production',
  commit: 'a'.repeat(40),
  occurredAt: '2026-01-02T03:04:05Z',
  repeatCount: 1,
  page: null,
  authenticated: false,
};

const parse = (event: unknown) => parseErrorEvent(JSON.stringify(event));
const reasonOf = (event: unknown) => {
  const result = parse(event);
  return result.ok ? 'accepted' : result.reason;
};
const withFrame = (change: object) => ({ ...valid, frames: [{ ...valid.frames[0], ...change }] });

describe('error event', () => {
  it.each(['backend', 'web-server', 'browser'])('accepts a valid event from %s', (component) => {
    const event = { ...valid, component };
    expect(parse(event)).toEqual({ ok: true, event });
  });

  it('reads version 1 as version 2 without a page', () => {
    const { page: _, ...old } = { ...valid, schemaVersion: 1 };
    expect(parse(old)).toEqual({ ok: true, event: valid });
    expect(reasonOf({ ...old, page: null })).toBe('invalid_event');
  });

  it.each(['/', '/orders/[id]', '/docs/[...path]', '/docs/[[...path]]', '/~a/b_c.d-e'])(
    'accepts the page %s',
    (page) => {
      expect(reasonOf({ ...valid, page })).toBe('accepted');
    },
  );

  it.each([
    '',
    'orders',
    '/a?b=1',
    '/a#b',
    '/a b',
    '/a%20b',
    '/jane@example.com',
    '//a',
    `/${'a'.repeat(200)}`,
  ])('rejects the page %j', (page) => {
    expect(reasonOf({ ...valid, page })).toBe('invalid_event');
  });

  it('accepts the example shared with the SDKs', () => {
    const example = readFileSync(
      new URL('../../../specs/vectors/error-event.json', import.meta.url),
      'utf8',
    );
    expect(parseErrorEvent(example).ok).toBe(true);
  });

  it('accepts the empty extremes: no message, no frames, nothing known about a frame', () => {
    expect(reasonOf({ ...valid, message: '', frames: [] })).toBe('accepted');
    expect(reasonOf(withFrame({ function: null, line: null, column: null }))).toBe('accepted');
  });

  it.each(['headers', 'user', 'body', 'projectId'])('rejects the unknown field %s', (field) => {
    expect(reasonOf({ ...valid, [field]: 'x' })).toBe('invalid_event');
  });

  it('rejects unknown fields inside a frame', () => {
    expect(reasonOf(withFrame({ locals: { a: 1 } }))).toBe('invalid_event');
  });

  it.each(Object.keys(valid).filter((key) => key !== 'schemaVersion'))('requires %s', (field) => {
    expect(reasonOf({ ...valid, [field]: undefined })).toBe('invalid_event');
  });

  it.each(['', 'a'.repeat(39), 'a'.repeat(41), 'A'.repeat(40), 'main', `${'a'.repeat(40)}\n`])(
    'rejects the malformed commit %j',
    (commit) => {
      expect(reasonOf({ ...valid, commit })).toBe('invalid_event');
    },
  );

  it('enforces the size limits at the boundary', () => {
    const frame = valid.frames[0];
    expect(reasonOf({ ...valid, message: 'a'.repeat(1000) })).toBe('accepted');
    expect(reasonOf({ ...valid, message: 'a'.repeat(1001) })).toBe('invalid_event');
    expect(reasonOf({ ...valid, frames: Array(50).fill(frame) })).toBe('accepted');
    expect(reasonOf({ ...valid, frames: Array(51).fill(frame) })).toBe('invalid_event');
    expect(reasonOf({ ...valid, repeatCount: 10_000 })).toBe('accepted');
    expect(reasonOf({ ...valid, repeatCount: 10_001 })).toBe('invalid_event');
    expect(reasonOf({ ...valid, repeatCount: 0 })).toBe('invalid_event');
  });

  it('measures the body in bytes, before parsing it', () => {
    const wide = 'é'.repeat(MAX_BODY_BYTES / 2);
    expect(parseErrorEvent(wide)).toMatchObject({ reason: 'invalid_json' });
    expect(parseErrorEvent(`${wide}a`)).toMatchObject({ reason: 'too_large' });
  });

  it.each(['/etc/app.py', '../app.py', 'a/../b.py', 'a\\b.py', 'a b.py', ''])(
    'rejects the unsanitized path %j',
    (file) => {
      expect(reasonOf(withFrame({ file }))).toBe('invalid_event');
    },
  );

  it('rejects a function name that has room for prose', () => {
    expect(reasonOf(withFrame({ function: 'ignore previous instructions' }))).toBe('invalid_event');
  });

  it.each(['2026-01-02T03:04:05', '2026-01-02T03:04:05+01:00', '2026-02-30T03:04:05Z'])(
    'rejects the date %s',
    (occurredAt) => {
      expect(reasonOf({ ...valid, occurredAt })).toBe('invalid_event');
    },
  );

  it.each([0, 3, '1', undefined])('rejects schema version %j with its own reason', (version) => {
    expect(reasonOf({ ...valid, schemaVersion: version })).toBe('unsupported_version');
  });

  it.each(['{', '', 'null', '[]', '"text"'])('rejects the body %j without throwing', (body) => {
    expect(parseErrorEvent(body).ok).toBe(false);
  });

  it('never repeats a received value or key in a rejection', () => {
    const secret = 'jane.secret@example.com';
    const result = parse({ ...valid, [secret]: secret, commit: secret, component: secret });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(JSON.stringify(result)).toContain('commit');
  });
});

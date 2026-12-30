import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Report = { errorType: string; message: string; repeatCount: number; path: string };

let page: EventTarget & { visibilityState: string };
let reports: Report[];
let browser: typeof import('../src/browser.ts');

const failure = (message = 'invalid value', line = 1) =>
  Object.assign(new TypeError(message), {
    stack: `TypeError: ${message}\n    at f (https://shop.example/_next/static/a.js:${line}:1)`,
  });

const raise = (target: EventTarget, type: string, fields: object) =>
  target.dispatchEvent(Object.assign(new Event(type), fields));

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  reports = [];
  page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', page);
  vi.stubGlobal('location', { pathname: '/orders/7' });
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    reports.push(JSON.parse(init.body));
    throw new Error('offline');
  });
  browser = await import('../src/browser.ts');
  browser.startErrorReporting();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('browser', () => {
  it('sends only the fields that the route accepts, to the own origin', async () => {
    const calls: unknown[] = [];
    vi.stubGlobal('fetch', async (...args: unknown[]) => calls.push(args));
    raise(window, 'error', { error: failure() });
    expect(calls).toEqual([
      ['/api/catchfix', { method: 'POST', body: expect.any(String), keepalive: true }],
    ]);
    const { body } = (calls as [string, { body: string }][])[0]?.[1] ?? { body: '' };
    expect(Object.keys(JSON.parse(body)).sort()).toEqual([
      'errorType',
      'frames',
      'message',
      'path',
      'repeatCount',
    ]);
  });

  it('reports uncaught errors, rejections and captured errors', () => {
    raise(window, 'error', { error: failure('invalid value', 1) });
    raise(window, 'unhandledrejection', { reason: failure('invalid value', 2) });
    browser.captureException(failure('invalid value', 3));
    expect(reports).toHaveLength(3);
  });

  it('reports a rejection without an error, and never reads an object', () => {
    raise(window, 'unhandledrejection', { reason: 'invalid value jane@example.com' });
    raise(window, 'unhandledrejection', { reason: { email: 'jane@example.com' } });
    expect(reports.map(({ errorType, message }) => [errorType, message])).toEqual([
      ['UnhandledRejection', 'invalid value <email>'],
    ]);
    page.visibilityState = 'hidden';
    raise(page, 'visibilitychange', {});
    expect(reports[1]).toMatchObject({ message: '', repeatCount: 1 });
  });

  it('ignores digests, missing errors, extensions and repeated objects', () => {
    raise(window, 'error', { error: Object.assign(failure(), { digest: '123' }) });
    raise(window, 'error', { error: null, message: 'Script error.' });
    const extension = failure();
    extension.stack = 'TypeError: invalid value\n    at f (chrome-extension://abc/a.js:1:1)';
    raise(window, 'error', { error: extension });
    expect(reports).toEqual([]);

    const error = failure();
    raise(window, 'error', { error });
    browser.captureException(error);
    page.visibilityState = 'hidden';
    raise(page, 'visibilitychange', {});
    expect(reports).toHaveLength(1);
  });

  it('counts equal errors and sends the count when the page is hidden', () => {
    for (let n = 0; n < 5; n += 1) browser.captureException(failure());
    expect(reports.map((report) => report.repeatCount)).toEqual([1]);
    raise(page, 'visibilitychange', {});
    expect(reports).toHaveLength(1);
    page.visibilityState = 'hidden';
    raise(page, 'visibilitychange', {});
    raise(page, 'visibilitychange', {});
    expect(reports.map((report) => report.repeatCount)).toEqual([1, 4]);
  });

  it('sends the path where the error happened, not the one where the count leaves', () => {
    browser.captureException(failure());
    browser.captureException(failure());
    vi.stubGlobal('location', { pathname: '/cart' });
    page.visibilityState = 'hidden';
    raise(page, 'visibilitychange', {});
    expect(reports.map(({ path }) => path)).toEqual(['/orders/7', '/orders/7']);
  });

  it('adds the pending count to the next equal error after the window', () => {
    for (let n = 0; n < 3; n += 1) browser.captureException(failure());
    vi.advanceTimersByTime(60_000);
    browser.captureException(failure());
    expect(reports.map((report) => report.repeatCount)).toEqual([1, 3]);
  });

  it('sends at most 20 events per page', () => {
    for (let line = 1; line <= 40; line += 1) browser.captureException(failure('x', line));
    expect(reports).toHaveLength(20);
  });

  it('does nothing before it starts, and starts once', async () => {
    browser.startErrorReporting();
    raise(window, 'error', { error: failure() });
    expect(reports).toHaveLength(1);
    vi.resetModules();
    const fresh = await import('../src/browser.ts');
    fresh.captureException(failure('invalid value', 9));
    expect(reports).toHaveLength(1);
  });
});

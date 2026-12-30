import { parseErrorEvent } from '@catchfix/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createErrorReporter, type ReporterOptions } from '../src/server.ts';

const KEY = `cfx_${'k'.repeat(43)}`;
const SETTINGS: ReporterOptions = {
  endpoint: 'https://catchfix.example/',
  apiKey: KEY,
  commit: 'a'.repeat(40),
  environment: 'production',
};
const REQUEST = { path: '/prices?user=jane', method: 'GET', headers: { cookie: 'session=1' } };

let answers: (number | Error)[];
let sent: { url: string; init: RequestInit; body: Record<string, unknown> }[];

const failure = (line = 1) =>
  Object.assign(new TypeError('invalid value'), {
    stack: `TypeError: invalid value\n    at f (/var/task/a.js:${line}:1)`,
  });

const report = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('https://shop.example/api/catchfix', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { host: 'shop.example', origin: 'https://shop.example', ...headers },
  });

const BROWSER_REPORT = {
  errorType: 'TypeError',
  message: 'invalid value',
  frames: [{ file: '_next/a.js', function: null, line: 1, column: 2, inApp: true }],
  repeatCount: 3,
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-01-02T03:04:05.678Z'), toFake: ['Date'] });
  answers = [];
  sent = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url, init, body: JSON.parse(String(init.body)) });
    const answer = answers.shift() ?? 202;
    if (answer instanceof Error) throw answer;
    return new Response(null, { status: answer, headers: { 'retry-after': '30' } });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('onRequestError', () => {
  it('sends an event that the contract accepts, with the key and nothing of the request', async () => {
    await createErrorReporter(SETTINGS).onRequestError(failure(), REQUEST);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe('https://catchfix.example/api/v1/events');
    expect(sent[0]?.init).toMatchObject({
      method: 'POST',
      redirect: 'manual',
      headers: { authorization: `Bearer ${KEY}` },
    });
    expect(parseErrorEvent(String(sent[0]?.init.body)).ok).toBe(true);
    expect(sent[0]?.body).toMatchObject({
      component: 'web-server',
      authenticated: false,
      occurredAt: '2026-01-02T03:04:05.678Z',
    });
    expect(JSON.stringify(sent[0]?.body)).not.toMatch(/jane|session|prices/);
  });

  it.each([
    [(headers: Headers) => headers.get('cookie') === 'session=1', true],
    [async () => true, true],
    [() => false, false],
    [
      () => {
        throw new Error('no');
      },
      false,
    ],
    [async () => Promise.reject(new Error('no')), false],
  ])('asks the project whether there was a session (%#)', async (isAuthenticated, expected) => {
    await createErrorReporter({ ...SETTINGS, isAuthenticated }).onRequestError(failure(), REQUEST);
    expect(sent[0]?.body).toMatchObject({ authenticated: expected });
  });

  it('counts equal errors and adds them to the next one after the window', async () => {
    const { onRequestError } = createErrorReporter(SETTINGS);
    for (let n = 0; n < 3; n += 1) await onRequestError(failure(), REQUEST);
    await onRequestError(failure(2), REQUEST);
    vi.setSystemTime(Date.now() + 60_000);
    await onRequestError(failure(), REQUEST);
    expect(sent.map(({ body }) => body['repeatCount'])).toEqual([1, 1, 3]);
  });

  it('retries once with the same ID and never raises', async () => {
    answers = [new Error('down'), 503];
    await createErrorReporter(SETTINGS).onRequestError(failure(), REQUEST);
    expect(sent).toHaveLength(2);
    expect(sent[0]?.body['eventId']).toBe(sent[1]?.body['eventId']);
  });

  it.each([302, 400, 401, 413])('does not retry after a %i', async (status) => {
    answers = [status];
    await createErrorReporter(SETTINGS).onRequestError(failure(), REQUEST);
    expect(sent).toHaveLength(1);
  });

  it('stays quiet after a 429 for as long as it is told', async () => {
    answers = [429];
    const { onRequestError } = createErrorReporter(SETTINGS);
    await onRequestError(failure(1), REQUEST);
    await onRequestError(failure(2), REQUEST);
    expect(sent).toHaveLength(1);
    vi.setSystemTime(Date.now() + 30_000);
    await onRequestError(failure(3), REQUEST);
    expect(sent).toHaveLength(2);
  });
});

describe('configuration', () => {
  it.each([
    ['endpoint', 'http://catchfix.example'],
    ['endpoint', undefined],
    ['apiKey', 'wrong-key'],
    ['commit', 'main'],
    ['environment', 'staging'],
  ])('turns itself off without a valid %s', async (setting, value) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reporter = createErrorReporter({ ...SETTINGS, [setting]: value });
    await reporter.onRequestError(failure(), REQUEST);
    expect((await reporter.handleBrowserReport(report(BROWSER_REPORT))).status).toBe(204);
    expect(sent).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0])).toContain(setting);
    if (value) expect(String(warn.mock.calls[0])).not.toContain(value);
  });

  it('allows plain HTTP to the local machine', async () => {
    const reporter = createErrorReporter({ ...SETTINGS, endpoint: 'http://localhost:3000' });
    await reporter.onRequestError(failure(), REQUEST);
    expect(sent).toHaveLength(1);
  });
});

describe('handleBrowserReport', () => {
  it('sets every field that the browser cannot be trusted with', async () => {
    const forged = {
      ...BROWSER_REPORT,
      eventId: 'x',
      component: 'backend',
      authenticated: true,
      environment: 'preview',
      commit: 'b'.repeat(40),
      occurredAt: '1999-01-01T00:00:00Z',
      repeatCount: 9_999,
    };
    const response = await createErrorReporter(SETTINGS).handleBrowserReport(report(forged));
    expect(response.status).toBe(204);
    expect(sent[0]?.body).toMatchObject({
      component: 'browser',
      authenticated: false,
      environment: 'production',
      commit: 'a'.repeat(40),
      occurredAt: '2026-01-02T03:04:05.678Z',
      repeatCount: 100,
    });
    expect(parseErrorEvent(String(sent[0]?.init.body)).ok).toBe(true);
  });

  it.each([
    ['/orders/jane', '/orders/[id]'],
    ['/unknown/jane', null],
    ['/orders/[id]', '/orders/[id]'],
    [undefined, null],
    [{ jane: 1 }, null],
  ])('turns the path %j into the route %j', async (path, page) => {
    const reporter = createErrorReporter({ ...SETTINGS, pages: ['/', '/orders/[id]'] });
    await reporter.handleBrowserReport(report({ ...BROWSER_REPORT, path, page: '/jane' }));
    expect(sent[0]?.body).toMatchObject({ schemaVersion: 2, page });
    expect(JSON.stringify(sent[0]?.body)).not.toContain('jane');
  });

  it('sends no page if the project gives no routes', async () => {
    await createErrorReporter(SETTINGS).handleBrowserReport(
      report({ ...BROWSER_REPORT, path: '/orders/jane' }),
    );
    expect(sent[0]?.body['page']).toBeNull();
  });

  it('masks again what the browser says is masked', async () => {
    const body = { ...BROWSER_REPORT, message: 'invalid value jane@example.com' };
    await createErrorReporter(SETTINGS).handleBrowserReport(report(body));
    expect(sent[0]?.body['message']).toBe('invalid value <email>');
  });

  it.each([
    ['another site', { origin: 'https://evil.example' }, 403],
    ['an opaque origin', { origin: 'null' }, 403],
  ])('rejects %s', async (_, headers, status) => {
    const response = await createErrorReporter(SETTINGS).handleBrowserReport(
      report(BROWSER_REPORT, headers),
    );
    expect(response.status).toBe(status);
    expect(sent).toEqual([]);
  });

  it('rejects a request without origin', async () => {
    const request = report(BROWSER_REPORT);
    request.headers.delete('origin');
    const response = await createErrorReporter(SETTINGS).handleBrowserReport(request);
    expect(response.status).toBe(403);
  });

  it.each([
    ['invalid JSON', '{', 400],
    ['no object', 'null', 400],
    ['a missing field', { errorType: 'TypeError' }, 400],
    ['a huge body', 'x'.repeat(70_000), 413],
  ])('rejects %s', async (_, body, status) => {
    const response = await createErrorReporter(SETTINGS).handleBrowserReport(report(body));
    expect(response.status).toBe(status);
    expect(sent).toEqual([]);
  });

  it('takes 30 reports per minute, without affecting server errors', async () => {
    const { handleBrowserReport, onRequestError } = createErrorReporter(SETTINGS);
    const statuses: number[] = [];
    for (let n = 0; n < 32; n += 1) {
      statuses.push((await handleBrowserReport(report(BROWSER_REPORT))).status);
    }
    expect(statuses.filter((status) => status === 204)).toHaveLength(30);
    expect(statuses.at(-1)).toBe(429);
    await onRequestError(failure(), REQUEST);
    expect(sent).toHaveLength(31);
    vi.setSystemTime(Date.now() + 60_000);
    expect((await handleBrowserReport(report(BROWSER_REPORT))).status).toBe(204);
  });

  it('does not reveal what CatchFix answered', async () => {
    answers = [401];
    const response = await createErrorReporter(SETTINGS).handleBrowserReport(
      report(BROWSER_REPORT),
    );
    expect([response.status, await response.text()]).toEqual([204, '']);
  });
});

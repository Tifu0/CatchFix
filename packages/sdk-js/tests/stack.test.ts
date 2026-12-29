import { describe, expect, it } from 'vitest';
import { describeError } from '../src/event.ts';

const withStack = (stack: string, message = 'invalid value') =>
  Object.assign(new TypeError(message), { stack });

const framesOf = (stack: string, message?: string) =>
  describeError(withStack(stack, message)).frames;

describe('stack', () => {
  it('reads V8 frames', () => {
    const frames = framesOf(
      [
        'TypeError: invalid value',
        '    at parsePrice (/var/task/.next/server/chunks/12.js:1:200)',
        '    at async Page.load [as run] (file:///var/task/app/(shop)/page.js:3:4)',
        '    at https://shop.example/_next/static/chunks/a1.js?dpl=x:1:48213',
        '    at Array.map (<anonymous>)',
        '    at async Promise.all (index 0)',
        '    at run (/var/task/node_modules/next/dist/server.js:5:6)',
        '    at node:internal/process/task_queues:95:5',
      ].join('\n'),
    );
    expect(frames).toEqual([
      {
        file: '.next/server/chunks/12.js',
        function: 'parsePrice',
        line: 1,
        column: 200,
        inApp: true,
      },
      { file: 'app/(shop)/page.js', function: 'Page.load', line: 3, column: 4, inApp: true },
      { file: '_next/static/chunks/a1.js', function: null, line: 1, column: 48213, inApp: true },
      {
        file: 'node_modules/next/dist/server.js',
        function: 'run',
        line: 5,
        column: 6,
        inApp: false,
      },
      {
        file: 'internal/process/task_queues',
        function: null,
        line: 95,
        column: 5,
        inApp: false,
      },
    ]);
  });

  it('reads Firefox and Safari frames', () => {
    const frames = framesOf(
      [
        'parsePrice@https://shop.example/_next/static/chunks/a1.js:1:20',
        '@https://shop.example/_next/static/chunks/a1.js:1:30',
        'https://shop.example/_next/static/chunks/a1.js:1:40',
        '[native code]',
      ].join('\n'),
    );
    expect(frames.map((frame) => [frame.function, frame.column])).toEqual([
      ['parsePrice', 20],
      [null, 30],
      [null, 40],
    ]);
  });

  it('does not take a line of the message for a frame', () => {
    const message = 'bad input\n    at jane (/home/jane/secret.js:1:2)';
    const frames = framesOf(`TypeError: ${message}\n    at run (/var/task/a.js:1:2)`, message);
    expect(frames.map((frame) => frame.file)).toEqual(['a.js']);
  });

  it('keeps 50 frames and stays fast with a hostile stack', () => {
    const start = performance.now();
    const frames = framesOf(`TypeError: x\n${'    at f (/a.js:1:2)\n'.repeat(100_000)}`);
    framesOf(`at ${' ('.repeat(1_000_000)}`);
    framesOf(`${'@http://'.repeat(1_000_000)}:1:1`);
    expect(frames).toHaveLength(50);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('masks the message and never raises', () => {
    expect(describeError(withStack('', 'invalid value for Jane 123'))).toEqual({
      errorType: 'TypeError',
      message: 'invalid value for <text> <number>',
      frames: [],
    });
    const hostile = new Proxy(new Error('x'), {
      get() {
        throw new Error('no');
      },
    });
    expect(describeError(hostile)).toEqual({ errorType: 'UnknownError', message: '', frames: [] });
  });
});

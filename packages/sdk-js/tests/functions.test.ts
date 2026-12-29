import { describe, expect, it } from 'vitest';
import { findFunctions } from '../src/source-maps/functions.ts';

const namesOf = (code: string, file = 'a.tsx') => findFunctions(code, file).map(([name]) => name);

describe('functions of a source file', () => {
  it.each([
    ['function load() {}', ['load']],
    ['const load = async () => {}', ['load']],
    ['exports.load = function () {}', ['load']],
    ['export default function () {}', ['default']],
    ['export default () => {}', ['default']],
    [
      'class Cart { total() {} static of = () => {}; #sum() {} get x() { return 1 } }',
      ['Cart.total', 'Cart.of', 'Cart.sum', 'Cart.x'],
    ],
    ['const api = { load() {}, save: () => {}, "a-b": () => {} }', ['load', 'save', 'a-b']],
    ['function Page() { return <a onClick={() => go()} /> }', ['Page', 'Page.onClick']],
    ['function f<T>(x: T): x is T { function g() {} return true }', ['f', 'f.g']],
  ])('names %s', (code, names) => {
    expect(namesOf(code)).toEqual(names.map((name) => name.replace('-', '_')));
  });

  it('leaves out callbacks, so that they take the name around them', () => {
    expect(namesOf('function f() { items.map((x) => x.id); }')).toEqual(['f']);
    expect(namesOf('const Page = memo(() => null)')).toEqual(['Page']);
  });

  it('gives positions as source maps count them', () => {
    expect(findFunctions('\n  function f() {\n}', 'a.ts')).toEqual([['f', 2, 2, 3, 1]]);
  });

  it('reads type assertions in .ts and decorators, and gives up quietly on other text', () => {
    expect(namesOf('const f = () => <string>x', 'a.ts')).toEqual(['f']);
    expect(namesOf('@dec class A { m() {} }', 'a.ts')).toEqual(['A.m']);
    expect(namesOf('body { color: red }}}', 'a.css')).toEqual([]);
  });
});

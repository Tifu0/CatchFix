import { describe, expect, it } from 'vitest';
import { parsePage, parseRepository, parseView, toProjectId } from '../src/panel-input.ts';

describe('what comes from forms and addresses', () => {
  it.each([
    ['Mi Tienda', 'mi-tienda'],
    ['  Gestión -- de  Año!  ', 'gestion-de-ano'],
    ['x'.repeat(80), 'x'.repeat(63)],
    [`${'x'.repeat(62)} y`, 'x'.repeat(62)],
    ['¿?', null],
    ['', null],
  ])('turns the project name %j into the identifier %j', (name, id) => {
    expect(toProjectId(name)).toBe(id);
    if (id) expect(id).toMatch(/^[a-z0-9][a-z0-9-]{0,62}$/);
  });

  it.each([
    [undefined, 1],
    ['3', 3],
    ['0', 1],
    ['-1', 1],
    ['1e9', 1],
    ['99999999999', 1],
    [['2', '3'], 1],
  ])('reads the page %j as %i', (value, page) => {
    expect(parsePage(value)).toBe(page);
  });

  it.each([
    ['acme/shop', 'acme/shop'],
    [' https://github.com/acme/shop.js/ ', 'acme/shop.js'],
    ['https://github.com/acme/shop.git', 'acme/shop'],
    ['acme', null],
    ['acme/shop/tree', null],
    ['acme/..', null],
    ['https://evil.example/acme/shop', null],
    ['acme/shop?x=1', null],
  ])('reads the repository %j as %j', (text, repository) => {
    expect(parseRepository(text)).toBe(repository);
  });

  it('falls back to the active groups', () => {
    expect(parseView('resolved')).toBe('resolved');
    expect(parseView('ignored')).toBe('ignored');
    expect([undefined, 'toString', ['resolved']].map(parseView)).toEqual(Array(3).fill('active'));
  });
});

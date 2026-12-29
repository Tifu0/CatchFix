import { describe, expect, it } from 'vitest';
import { verifyServer } from '../src/postgres/connection.ts';

describe('connection string', () => {
  it.each([
    [
      'postgres://u:p@db.example/x?sslmode=require',
      'postgres://u:p@db.example/x?sslmode=verify-full',
    ],
    [
      'postgres://u:p@db.example/x?a=1&sslmode=prefer&channel_binding=require',
      'postgres://u:p@db.example/x?a=1&sslmode=verify-full&channel_binding=require',
    ],
    ['postgres://u:p@db.example/x?sslmode=disable', 'postgres://u:p@db.example/x?sslmode=disable'],
    ['postgres://u:p@localhost/x', 'postgres://u:p@localhost/x'],
  ])('%s', (given, expected) => {
    expect(verifyServer(given)).toBe(expected);
  });
});

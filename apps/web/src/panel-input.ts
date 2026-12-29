import type { GroupView } from '@catchfix/domain';

const MAX_ID = 63;
const MAX_PAGE = 10_000;
const VIEWS: readonly GroupView[] = ['active', 'resolved', 'ignored'];

/** Gives `null` if the name has nothing that an identifier can use. */
export function toProjectId(name: string): string | null {
  const plain = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const id = plain
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join('-');
  return id.slice(0, MAX_ID).replace(/-$/, '') || null;
}

/** Reads `owner/name` or the address of the repository. */
export function parseRepository(text: string): string | null {
  const name = text
    .trim()
    .replace(/^https:\/\/github\.com\//, '')
    .replace(/\/$/, '')
    .replace(/\.git$/, '');
  return /^[A-Za-z0-9-]{1,39}\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/.test(name) ? name : null;
}

export function parsePage(value: unknown): number {
  const page = typeof value === 'string' && /^[0-9]{1,5}$/.test(value) ? Number(value) : 1;
  return Math.min(Math.max(page, 1), MAX_PAGE);
}

export const parseView = (value: unknown): GroupView =>
  VIEWS.find((view) => view === value) ?? 'active';

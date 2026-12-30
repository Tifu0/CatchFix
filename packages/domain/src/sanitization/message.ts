import { TEMPLATES, WORDS } from './vocabulary.ts';

const MAX_INPUT_CODE_POINTS = 4096;
const MAX_OUTPUT = 1000;
const MAX_IDENTIFIER = 64;
const MAX_IDENTIFIER_DIGITS = 3;

const CUTS = ['[SQL:', '[parameters:', 'DETAIL:', '(Background on this error'];
const SPACES = /[ \t\n\r\f\v]+/;
const UUID = /[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}/g;
const IPV4 = /(?<![A-Za-z0-9_])[0-9]{1,3}(?:\.[0-9]{1,3}){3}(?![A-Za-z0-9_])/g;
const NUMBER = /(?<![A-Za-z0-9_])[0-9]+(?:[.,:][0-9]+)*/g;
const TOKEN = /<(?:text|number|url|email|uuid|ip)>|[A-Za-z0-9_\u0080-\uffff]+|[()[\]{}'":,;.=]|./gs;
const OUTPUT_TOKEN = /<[a-z]+>|[A-Za-z0-9_$]+|./gs;
const MARKER = /^<[a-z]+>$/;
const ASCII_WORD = /^[A-Za-z0-9_]+$/;
const WORD = /^[A-Za-z0-9_\u0080-\uffff]/;
const KEPT_PUNCTUATION = /^[()[\]{}'":,;.=]$/;

/** The rest of the message can hold values, in the query of an address. */
const REACT_ERROR = /^Minified React error #[0-9]{1,4}(?![A-Za-z0-9_])/;

const IDENTIFIER = '(<text>|[A-Za-z_$][A-Za-z0-9_$]*(?:\\.[A-Za-z_$][A-Za-z0-9_$]*)*)';
const TEMPLATE_PATTERNS = TEMPLATES.map((template) => {
  const literals = template
    .split('{id}')
    .map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'));
  return new RegExp(`^${literals.join(IDENTIFIER)}$`);
});

export function sanitizeMessage(raw: string): string {
  const text = trim(cut(firstCodePoints(raw, MAX_INPUT_CODE_POINTS)));
  return matchTemplate(text) ?? REACT_ERROR.exec(text)?.[0] ?? mask(text);
}

function firstCodePoints(text: string, count: number): string {
  // A code point is at most two units, so the slice bounds the work before counting.
  return Array.from(text.slice(0, count * 2))
    .slice(0, count)
    .join('');
}

function cut(text: string): string {
  const positions = CUTS.map((marker) => text.indexOf(marker)).filter((index) => index >= 0);
  return text.slice(0, Math.min(text.length, ...positions));
}

function trim(text: string): string {
  // The lookbehind keeps the second pattern from retrying at every space of a long run.
  return text.replace(/^[ \t\n\r\f\v]+/, '').replace(/(?<![ \t\n\r\f\v])[ \t\n\r\f\v]+$/, '');
}

function matchTemplate(text: string): string | null {
  for (const [index, pattern] of TEMPLATE_PATTERNS.entries()) {
    const match = pattern.exec(text);
    if (!match) continue;
    const identifiers = match.slice(1).map((name) => (isSafeIdentifier(name) ? name : '<text>'));
    const literals = (TEMPLATES[index] ?? '').split('{id}');
    return literals.map((literal, i) => literal + (identifiers[i] ?? '')).join('');
  }
  return null;
}

function isSafeIdentifier(name: string): boolean {
  const digits = name.replace(/[^0-9]/g, '').length;
  return name.length <= MAX_IDENTIFIER && digits <= MAX_IDENTIFIER_DIGITS;
}

function mask(text: string): string {
  const masked = text
    .split(SPACES)
    .map((chunk) => {
      if (chunk.includes('://')) return '<url>';
      const at = chunk.indexOf('@', 1);
      return at > 0 && at < chunk.length - 1 ? '<email>' : chunk;
    })
    .join(' ')
    .replace(UUID, '<uuid>')
    .replace(IPV4, '<ip>')
    .replace(NUMBER, '<number>')
    .replace(TOKEN, maskToken)
    .replace(/ +/g, ' ')
    .replace(/<text>(?: <text>)+/g, '<text>');
  return truncate(trim(masked));
}

function maskToken(token: string): string {
  if (MARKER.test(token) || KEPT_PUNCTUATION.test(token)) return token;
  if (!WORD.test(token)) return ' ';
  // Only ASCII words are looked up: lowercasing maps some other characters onto ASCII letters.
  return ASCII_WORD.test(token) && WORDS.has(token.toLowerCase()) ? token : '<text>';
}

function truncate(text: string): string {
  if (text.length <= MAX_OUTPUT) return text;
  let result = '';
  for (const [token] of text.matchAll(OUTPUT_TOKEN)) {
    if (result.length + token.length > MAX_OUTPUT) break;
    result += token;
  }
  return trim(result);
}

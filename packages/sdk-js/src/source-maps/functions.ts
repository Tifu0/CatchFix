import { type ParserPlugin, parse } from '@babel/parser';
import type { SourceMapFile } from '@catchfix/contracts';
import { sanitizeFunction } from '@catchfix/domain/sanitization';

export type Scope = SourceMapFile['sources'][number]['scopes'][number];

/** The part of a syntax tree node that is read here, whatever its type. */
interface Node {
  readonly type: string;
  readonly loc?: { readonly start: Position; readonly end: Position } | null;
  readonly [field: string]: unknown;
}
interface Position {
  readonly line: number;
  readonly column: number;
}

const FUNCTIONS = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ObjectMethod',
  'ClassMethod',
  'ClassPrivateMethod',
]);
const CLASSES = new Set(['ClassDeclaration', 'ClassExpression']);

/** Named functions with their qualified name, outer ones first. Other text gives an empty list. */
export function findFunctions(code: string, file: string): Scope[] {
  const plugins: ParserPlugin[] = ['typescript', 'decorators'];
  if (!/\.[cm]?ts$/.test(file)) plugins.push('jsx');
  let program: unknown;
  try {
    program = parse(code, { sourceType: 'unambiguous', errorRecovery: true, plugins }).program;
  } catch {
    return [];
  }
  const scopes: Scope[] = [];
  visit(program, null, [], scopes);
  return scopes;
}

/** `suggested` is the name that the surrounding code gives to this node. */
function visit(node: unknown, suggested: string | null, outer: string[], scopes: Scope[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => {
      visit(item, index === 0 ? suggested : null, outer, scopes);
    });
    return;
  }
  if (!isNode(node)) return;

  let path = outer;
  const isFunction = FUNCTIONS.has(node.type);
  if (isFunction || CLASSES.has(node.type)) {
    const name = readName(node['id']) ?? readName(node['key']) ?? suggested;
    if (name !== null) path = [...outer, name];
    const qualified = sanitizeFunction(path.join('.'));
    if (isFunction && name !== null && qualified !== null && node.loc) {
      const { start, end } = node.loc;
      scopes.push([qualified, start.line, start.column, end.line, end.column]);
    }
  }
  for (const [field, value] of Object.entries(node)) {
    if (field !== 'loc') visit(value, suggestName(node, field, suggested), path, scopes);
  }
}

function suggestName(node: Node, field: string, suggested: string | null): string | null {
  switch (node.type) {
    case 'VariableDeclarator':
      return field === 'init' ? readName(node['id']) : null;
    case 'AssignmentExpression':
      return field === 'right' ? readName(node['left']) : null;
    case 'ObjectProperty':
    case 'ClassProperty':
    case 'ClassPrivateProperty':
      return field === 'value' ? readName(node['key']) : null;
    case 'JSXAttribute':
      return field === 'value' ? readName(node['name']) : null;
    case 'ExportDefaultDeclaration':
      return field === 'declaration' ? 'default' : null;
    // The name goes through what wraps a value: `const Page = memo(() => ...)`.
    case 'CallExpression':
      return field === 'arguments' ? suggested : null;
    case 'JSXExpressionContainer':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'ParenthesizedExpression':
      return field === 'expression' ? suggested : null;
    default:
      return null;
  }
}

function readName(node: unknown): string | null {
  if (!isNode(node)) return null;
  switch (node.type) {
    case 'Identifier':
    case 'JSXIdentifier':
      return String(node['name']);
    case 'StringLiteral':
      return String(node['value']);
    case 'PrivateName':
      return readName(node['id']);
    case 'MemberExpression':
      return node['computed'] ? null : readName(node['property']);
    default:
      return null;
  }
}

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && 'type' in value;

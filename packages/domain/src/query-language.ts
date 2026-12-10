/**
 * Advanced query language for saved Views (Section 4.2 / 5 Phase 3).
 *
 * Grammar (case-insensitive keywords):
 *   expr       := orExpr
 *   orExpr     := andExpr ( "OR" andExpr )*
 *   andExpr    := unary ( "AND" unary )*
 *   unary      := "NOT" unary | primary
 *   primary    := "(" expr ")" | comparison
 *   comparison := field ("=" | "!=" | "<" | "<=" | ">" | ">=" | "~") value
 *              | field "IN" "(" value ("," value)* ")"
 *   field      := identifier ("." identifier)*      e.g. status, attr.asil
 *   value      := "quoted string" | number | true | false
 *
 * Examples:
 *   status = "Approved" AND attr.asil in ("C", "D")
 *   itemType = "SystemReq" AND NOT (status = "Deprecated") AND suspect = false
 *   text ~ "brake"
 */

export type QueryValue = string | number | boolean;

export type QueryNode =
  | { kind: 'and'; items: QueryNode[] }
  | { kind: 'or'; items: QueryNode[] }
  | { kind: 'not'; node: QueryNode }
  | { kind: 'cmp'; field: string; op: '=' | '!=' | '<' | '<=' | '>' | '>=' | '~'; value: QueryValue }
  | { kind: 'in'; field: string; values: QueryValue[] };

export class QuerySyntaxError extends Error {}

interface Token {
  type: 'ident' | 'string' | 'number' | 'bool' | 'op' | 'lparen' | 'rparen' | 'comma' | 'eof';
  value: string;
}

const KEYWORDS = new Set(['and', 'or', 'not', 'in', 'true', 'false']);

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '(') {
      tokens.push({ type: 'lparen', value: '(' });
      i++;
      continue;
    }
    if (c === ')') {
      tokens.push({ type: 'rparen', value: ')' });
      i++;
      continue;
    }
    if (c === ',') {
      tokens.push({ type: 'comma', value: ',' });
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c;
      let j = i + 1;
      let out = '';
      while (j < n && text[j] !== quote) {
        if (text[j] === '\\' && j + 1 < n) {
          out += text[j + 1];
          j += 2;
        } else {
          out += text[j];
          j++;
        }
      }
      if (j >= n) throw new QuerySyntaxError(`unterminated string starting at position ${i}`);
      tokens.push({ type: 'string', value: out });
      i = j + 1;
      continue;
    }
    if (c === '!' && text[i + 1] === '=') {
      tokens.push({ type: 'op', value: '!=' });
      i += 2;
      continue;
    }
    if (c === '<' || c === '>') {
      if (text[i + 1] === '=') {
        tokens.push({ type: 'op', value: c + '=' });
        i += 2;
      } else {
        tokens.push({ type: 'op', value: c });
        i++;
      }
      continue;
    }
    if (c === '=' || c === '~') {
      tokens.push({ type: 'op', value: c });
      i++;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '-' && /[0-9]/.test(text[i + 1] ?? ''))) {
      let j = i + 1;
      while (j < n && /[0-9.]/.test(text[j]!)) j++;
      tokens.push({ type: 'number', value: text.slice(i, j) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_.]/.test(text[j]!)) j++;
      const word = text.slice(i, j);
      const lower = word.toLowerCase();
      if (lower === 'true' || lower === 'false') tokens.push({ type: 'bool', value: lower });
      else if (KEYWORDS.has(lower)) tokens.push({ type: 'ident', value: lower });
      else tokens.push({ type: 'ident', value: word });
      i = j;
      continue;
    }
    throw new QuerySyntaxError(`unexpected character "${c}" at position ${i}`);
  }
  tokens.push({ type: 'eof', value: '' });
  return tokens;
}

class Parser {
  private pos = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.pos]!;
  }
  private next(): Token {
    return this.tokens[this.pos++]!;
  }
  private isKeyword(t: Token, word: string): boolean {
    return t.type === 'ident' && t.value.toLowerCase() === word;
  }

  parse(): QueryNode {
    const node = this.orExpr();
    if (this.peek().type !== 'eof') throw new QuerySyntaxError(`unexpected token "${this.peek().value}"`);
    return node;
  }

  private orExpr(): QueryNode {
    const items = [this.andExpr()];
    while (this.isKeyword(this.peek(), 'or')) {
      this.next();
      items.push(this.andExpr());
    }
    return items.length === 1 ? items[0]! : { kind: 'or', items };
  }

  private andExpr(): QueryNode {
    const items = [this.unary()];
    while (this.isKeyword(this.peek(), 'and')) {
      this.next();
      items.push(this.unary());
    }
    return items.length === 1 ? items[0]! : { kind: 'and', items };
  }

  private unary(): QueryNode {
    if (this.isKeyword(this.peek(), 'not')) {
      this.next();
      return { kind: 'not', node: this.unary() };
    }
    return this.primary();
  }

  private primary(): QueryNode {
    if (this.peek().type === 'lparen') {
      this.next();
      const node = this.orExpr();
      if (this.peek().type !== 'rparen') throw new QuerySyntaxError('expected ")"');
      this.next();
      return node;
    }
    return this.comparison();
  }

  private comparison(): QueryNode {
    const fieldTok = this.next();
    if (fieldTok.type !== 'ident' || KEYWORDS.has(fieldTok.value.toLowerCase())) {
      throw new QuerySyntaxError(`expected a field name, got "${fieldTok.value}"`);
    }
    const field = fieldTok.value;
    if (this.isKeyword(this.peek(), 'in')) {
      this.next();
      if (this.peek().type !== 'lparen') throw new QuerySyntaxError('expected "(" after IN');
      this.next();
      const values: QueryValue[] = [this.value()];
      while (this.peek().type === 'comma') {
        this.next();
        values.push(this.value());
      }
      if (this.peek().type !== 'rparen') throw new QuerySyntaxError('expected ")" to close IN list');
      this.next();
      return { kind: 'in', field, values };
    }
    const opTok = this.next();
    if (opTok.type !== 'op') throw new QuerySyntaxError(`expected an operator after "${field}", got "${opTok.value}"`);
    const value = this.value();
    return { kind: 'cmp', field, op: opTok.value as '=' | '!=' | '<' | '<=' | '>' | '>=' | '~', value };
  }

  private value(): QueryValue {
    const t = this.next();
    if (t.type === 'string') return t.value;
    if (t.type === 'number') return Number(t.value);
    if (t.type === 'bool') return t.value === 'true';
    throw new QuerySyntaxError(`expected a value, got "${t.value}"`);
  }
}

export function parseQuery(text: string): QueryNode {
  const trimmed = text.trim();
  if (!trimmed) throw new QuerySyntaxError('query is empty');
  return new Parser(tokenize(trimmed)).parse();
}

export interface QueryValidation {
  ok: boolean;
  error?: string;
}

export function validateQuery(text: string): QueryValidation {
  try {
    parseQuery(text);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** A flattened, queryable view of one artifact (built by the server from ArtifactView + link counts). */
export interface QueryRecord {
  key: string;
  itemType: string;
  title: string;
  text: string;
  status: string;
  priority: string | null;
  locked: boolean;
  suspect: boolean;
  deleted: boolean;
  attributes: Record<string, unknown>;
}

function fieldValue(record: QueryRecord, field: string): unknown {
  if (field.startsWith('attr.')) return record.attributes[field.slice(5)];
  switch (field) {
    case 'key':
      return record.key;
    case 'itemType':
      return record.itemType;
    case 'title':
      return record.title;
    case 'text':
      return record.text;
    case 'status':
      return record.status;
    case 'priority':
      return record.priority;
    case 'locked':
      return record.locked;
    case 'suspect':
      return record.suspect;
    case 'deleted':
      return record.deleted;
    default:
      return undefined;
  }
}

function compare(actual: unknown, op: string, value: QueryValue): boolean {
  if (op === '~') return typeof actual === 'string' && actual.toLowerCase().includes(String(value).toLowerCase());
  if (actual === undefined || actual === null) return op === '!=' ? value !== null : false;
  if (typeof actual === 'boolean' || typeof value === 'boolean') {
    const a = Boolean(actual);
    const b = Boolean(value);
    return op === '=' ? a === b : op === '!=' ? a !== b : false;
  }
  if (typeof actual === 'number' || typeof value === 'number') {
    const a = Number(actual);
    const b = Number(value);
    switch (op) {
      case '=':
        return a === b;
      case '!=':
        return a !== b;
      case '<':
        return a < b;
      case '<=':
        return a <= b;
      case '>':
        return a > b;
      case '>=':
        return a >= b;
    }
  }
  const a = String(actual).toLowerCase();
  const b = String(value).toLowerCase();
  switch (op) {
    case '=':
      return a === b;
    case '!=':
      return a !== b;
    case '<':
      return a < b;
    case '<=':
      return a <= b;
    case '>':
      return a > b;
    case '>=':
      return a >= b;
    default:
      return false;
  }
}

export function evaluateQuery(node: QueryNode, record: QueryRecord): boolean {
  switch (node.kind) {
    case 'and':
      return node.items.every((n) => evaluateQuery(n, record));
    case 'or':
      return node.items.some((n) => evaluateQuery(n, record));
    case 'not':
      return !evaluateQuery(node.node, record);
    case 'cmp':
      return compare(fieldValue(record, node.field), node.op, node.value);
    case 'in':
      return node.values.some((v) => compare(fieldValue(record, node.field), '=', v));
  }
}

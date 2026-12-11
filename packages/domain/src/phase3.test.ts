import { describe, expect, it } from 'vitest';
import { checkTransition, DEFAULT_ITEM_TYPES, ItemTypeDefinitionSchema } from './item-types';
import { evaluateQuery, parseQuery, validateQuery, type QueryRecord } from './query-language';

const sysReq = ItemTypeDefinitionSchema.parse(DEFAULT_ITEM_TYPES.find((t) => t.key === 'SystemReq')!.definition);

describe('workflow transitions', () => {
  it('allows configured edges and rejects others', () => {
    expect(checkTransition(sysReq, 'Draft', 'In Review')).toBeNull();
    expect(checkTransition(sysReq, 'In Review', 'Approved')).toBeNull();
    expect(checkTransition(sysReq, 'Draft', 'Verified')).not.toBeNull();
    expect(checkTransition(sysReq, 'Draft', 'Draft')).toBeNull(); // no-op is always fine
  });
  it('item types with no configured edges allow any move (Phase 1/2 compatibility)', () => {
    const risk = ItemTypeDefinitionSchema.parse(DEFAULT_ITEM_TYPES.find((t) => t.key === 'Risk')!.definition);
    expect(checkTransition(risk, 'Identified', 'Closed')).toBeNull();
  });
  it('Approved and Verified carry the expected guards', () => {
    expect(sysReq.entryRules.Approved).toMatchObject({ requireMandatoryAttributes: true, requireNoSuspectLinks: true, requireSignature: 'Approved' });
    expect(sysReq.entryRules.Verified).toMatchObject({ requireSignature: 'Verified' });
  });
});

const record = (over: Partial<QueryRecord> = {}): QueryRecord => ({
  key: 'SYS-0001',
  itemType: 'SystemReq',
  title: 'The brake system shall stop the vehicle',
  text: 'the brake system shall stop the vehicle within 50 meters',
  status: 'Approved',
  priority: 'high',
  locked: true,
  suspect: false,
  deleted: false,
  attributes: { asil: 'C', safety_relevant: true },
  ...over,
});

describe('saved view query language', () => {
  it('parses and evaluates comparisons, IN, AND/OR/NOT and parentheses', () => {
    expect(evaluateQuery(parseQuery('status = "Approved"'), record())).toBe(true);
    expect(evaluateQuery(parseQuery('status = "Draft"'), record())).toBe(false);
    expect(evaluateQuery(parseQuery('attr.asil in ("C", "D")'), record())).toBe(true);
    expect(evaluateQuery(parseQuery('attr.asil in ("A", "B")'), record())).toBe(false);
    expect(evaluateQuery(parseQuery('status = "Approved" AND attr.asil in ("C","D")'), record())).toBe(true);
    expect(evaluateQuery(parseQuery('status = "Draft" OR suspect = false'), record())).toBe(true);
    expect(evaluateQuery(parseQuery('NOT (status = "Approved")'), record())).toBe(false);
    expect(evaluateQuery(parseQuery('text ~ "brake"'), record())).toBe(true);
    expect(evaluateQuery(parseQuery('text ~ "wheel"'), record())).toBe(false);
    expect(evaluateQuery(parseQuery('itemType = "SystemReq" AND NOT (status = "Deprecated") AND suspect = false'), record())).toBe(true);
    expect(evaluateQuery(parseQuery('locked = true'), record())).toBe(true);
  });
  it('rejects malformed queries with a readable error', () => {
    expect(validateQuery('status = ').ok).toBe(false);
    expect(validateQuery('status "Approved"').ok).toBe(false);
    expect(validateQuery('(status = "Approved"').ok).toBe(false);
    expect(validateQuery('status = "Approved" AND').ok).toBe(false);
  });
  it('accepts a well-formed query', () => {
    expect(validateQuery('status = "Approved" AND attr.asil in ("C", "D")')).toEqual({ ok: true });
  });
});

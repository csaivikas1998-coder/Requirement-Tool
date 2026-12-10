import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  checkItemTypeEvolution,
  compareRank,
  DEFAULT_ITEM_TYPES,
  ItemTypeDefinitionSchema,
  rankBetween,
  richTextToPlain,
  plainToRichText,
  roleAllows,
  validateAttributes,
  isValidRank,
} from './index';

describe('canonicalJson', () => {
  it('is independent of key order and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: undefined } })).toBe(
      canonicalJson({ a: { d: [1, { x: 1, y: 2 }] }, b: 1 }),
    );
    expect(canonicalJson({ b: 1, a: 'x' })).toBe('{"a":"x","b":1}');
  });
  it('rejects non-finite numbers', () => {
    expect(() => canonicalJson({ a: Number.NaN })).toThrow();
  });
});

describe('rankBetween', () => {
  it('orders inserts at start, middle and end', () => {
    const a = rankBetween(null, null);
    const b = rankBetween(a, null);
    const c = rankBetween(a, b);
    const z = rankBetween(null, a);
    expect([b, c, a, z].sort(compareRank)).toEqual([z, a, c, b]);
    for (const r of [a, b, c, z]) expect(isValidRank(r)).toBe(true);
  });
  it('stays ordered after many inserts at the same spot', () => {
    let lo: string | null = null;
    const hi = rankBetween(null, null);
    const ranks: string[] = [hi];
    for (let i = 0; i < 200; i++) {
      const r: string = rankBetween(lo, hi);
      ranks.push(r);
      lo = r;
    }
    const sorted = [...ranks].sort(compareRank);
    expect(new Set(ranks).size).toBe(ranks.length);
    expect(sorted[sorted.length - 1]).toBe(hi);
    let before: string | null = null;
    for (let i = 0; i < 200; i++) {
      const r: string = rankBetween(null, before ?? hi);
      expect(compareRank(r, before ?? hi)).toBe(-1);
      before = r;
    }
  });
  it('rejects inverted bounds', () => {
    expect(() => rankBetween('b', 'a')).toThrow();
  });
});

describe('rbac', () => {
  it('follows the role matrix', () => {
    expect(roleAllows('admin', 'artifact.edit_locked')).toBe(true);
    expect(roleAllows('author', 'artifact.edit')).toBe(true);
    expect(roleAllows('author', 'artifact.edit_locked')).toBe(false);
    expect(roleAllows('author', 'project.manage')).toBe(false);
    expect(roleAllows('reviewer', 'artifact.edit')).toBe(false);
    expect(roleAllows('viewer', 'project.read')).toBe(true);
    expect(roleAllows(null, 'project.read')).toBe(false);
  });
});

describe('item types', () => {
  const sys = ItemTypeDefinitionSchema.parse(DEFAULT_ITEM_TYPES.find((t) => t.key === 'SystemReq')!.definition);

  it('default item types are valid', () => {
    for (const t of DEFAULT_ITEM_TYPES) expect(() => ItemTypeDefinitionSchema.parse(t.definition)).not.toThrow();
  });

  it('validates attribute values and rejects unknown keys', () => {
    expect(validateAttributes(sys, { verification_method: 'Test', safety_relevant: true }).ok).toBe(true);
    const bad = validateAttributes(sys, { verification_method: 'Guess', colour: 'red' });
    expect(bad.ok).toBe(false);
    expect(bad.errors.join()).toMatch(/unknown attribute "colour"/);
    expect(bad.errors.join()).toMatch(/verification_method/);
  });

  it('enforces required attributes', () => {
    const def = ItemTypeDefinitionSchema.parse({
      ...sys,
      attributes: [...sys.attributes, { key: 'owner', label: 'Owner', type: 'string', required: true }],
    });
    expect(validateAttributes(def, {}).errors).toContain('attribute "owner" is required');
  });

  it('only lets schemas grow', () => {
    const grown = ItemTypeDefinitionSchema.parse({
      ...sys,
      attributes: [
        { ...sys.attributes[0]!, options: [...(sys.attributes[0]!.options ?? []), 'Simulation'] },
        { ...sys.attributes[1]!, retired: true },
        { key: 'notes', label: 'Notes', type: 'text' },
      ],
    });
    expect(checkItemTypeEvolution(sys, grown)).toEqual([]);
    const shrunk = ItemTypeDefinitionSchema.parse({
      ...sys,
      statuses: sys.statuses.filter((s) => s !== 'Verified'),
      transitions: sys.transitions.filter((t) => t.from !== 'Verified' && t.to !== 'Verified'),
      entryRules: Object.fromEntries(Object.entries(sys.entryRules).filter(([s]) => s !== 'Verified')),
      attributes: [{ ...sys.attributes[0]!, type: 'string', options: undefined }],
    });
    const problems = checkItemTypeEvolution(sys, shrunk);
    expect(problems.join('\n')).toMatch(/verification_method cannot change type/);
    expect(problems.join('\n')).toMatch(/safety_relevant cannot be removed/);
    expect(problems.join('\n')).toMatch(/status Verified cannot be removed/);
  });

  it('retired attributes keep but cannot change their value', () => {
    const def = ItemTypeDefinitionSchema.parse({ ...sys, attributes: sys.attributes.map((a) => ({ ...a, retired: true })) });
    expect(validateAttributes(def, { safety_relevant: true }, { safety_relevant: true }).ok).toBe(true);
    expect(validateAttributes(def, { safety_relevant: false }, { safety_relevant: true }).ok).toBe(false);
  });
});

describe('rich text', () => {
  it('round-trips plain text', () => {
    expect(richTextToPlain(plainToRichText('The system shall\nbrake.'))).toBe('The system shall\nbrake.');
  });
});

import { describe, expect, it } from 'vitest';
import { applies, checkSelection, completeSelection, featuresIn, keysInText, parseApplicability, rollupResults, type FeatureNode } from './index';

describe('applicability rules', () => {
  it('parses AND/OR/NOT with the usual precedence, symbols and parentheses', () => {
    const on = (rule: string, ...f: string[]) => applies(rule, new Set(f));
    expect(on('ACC AND Radar OR Camera', 'Camera')).toBe(true);
    expect(on('ACC AND (Radar OR Camera)', 'Camera')).toBe(false);
    expect(on('ACC & !Trailer', 'ACC')).toBe(true);
    expect(on('ACC && NOT Trailer', 'ACC', 'Trailer')).toBe(false);
    expect(on('acc', 'ACC')).toBe(false); // feature keys are case-sensitive
    expect(on('', 'x')).toBe(true);
    expect(applies(null, new Set())).toBe(true);
  });

  it('rejects malformed rules and lists the features a rule names', () => {
    for (const bad of ['ACC AND', '(ACC', 'AND ACC', 'ACC )', 'ACC Radar', 'A-B']) expect(() => parseApplicability(bad)).toThrow();
    expect([...featuresIn(parseApplicability('A AND (B OR NOT C)'))].sort()).toEqual(['A', 'B', 'C']);
  });
});

describe('feature selections', () => {
  const model: FeatureNode[] = [
    { key: 'Car', parentKey: null, kind: 'mandatory', retired: false },
    { key: 'Engine', parentKey: 'Car', kind: 'mandatory', retired: false },
    { key: 'Petrol', parentKey: 'Engine', kind: 'alternative', retired: false },
    { key: 'Electric', parentKey: 'Engine', kind: 'alternative', retired: false },
    { key: 'Extras', parentKey: 'Car', kind: 'optional', retired: false },
    { key: 'Roof', parentKey: 'Extras', kind: 'or', retired: false },
    { key: 'Hitch', parentKey: 'Extras', kind: 'or', retired: false },
  ];

  it('adds ancestors and mandatory features', () => {
    expect(completeSelection(model, ['Electric']).sort()).toEqual(['Car', 'Electric', 'Engine']);
    expect(completeSelection(model, ['Hitch'])).toEqual(expect.arrayContaining(['Extras', 'Car']));
  });

  it('enforces exactly one alternative and at least one of an or-group', () => {
    expect(checkSelection(model, new Set(completeSelection(model, ['Electric'])))).toEqual([]);
    expect(checkSelection(model, new Set(completeSelection(model, ['Electric', 'Petrol'])))).not.toEqual([]);
    expect(checkSelection(model, new Set(completeSelection(model, [])))).not.toEqual([]);
    expect(checkSelection(model, new Set(completeSelection(model, ['Petrol', 'Extras'])))).not.toEqual([]);
    expect(checkSelection(model, new Set(['Car', 'Engine', 'Petrol', 'Ghost']))).not.toEqual([]);
  });
});

describe('verification helpers', () => {
  it('finds requirement IDs in commit messages', () => {
    expect(keysInText('Fix SYS-0012 and sw-0003; refs TC-0101, ABC-12')).toEqual(['SYS-0012', 'TC-0101']);
  });
  it('rolls results up: any Fail fails, all Pass passes', () => {
    expect(rollupResults(['Pass', 'Pass'])).toBe('Pass');
    expect(rollupResults(['Pass', 'Fail'])).toBe('Fail');
    expect(rollupResults(['Pass', 'Not Run'])).toBe('Not Run');
  });
});

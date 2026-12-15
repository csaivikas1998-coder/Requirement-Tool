import { XMLParser } from 'fast-xml-parser';
import { keysInText, type TestResult } from '@rm/domain';

export interface JUnitCase {
  name: string;
  classname: string | null;
  result: TestResult;
  message: string | null;
  durationMs: number | null;
  /** Item IDs mentioned in the name, classname, or an rm.key / requirement property. */
  keys: string[];
}

const KEY_PROPERTIES = new Set(['rm.key', 'rm_key', 'requirement', 'requirements', 'test_key', 'testcase', 'id']);

const asArray = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

type Node = Record<string, unknown>;

/**
 * Reads JUnit / xUnit XML: a <testsuites> or <testsuite> root, nested suites,
 * <testcase> with optional <failure>, <error>, <skipped> and <properties>.
 */
export function parseJUnit(xml: string): JUnitCase[] {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text', parseAttributeValue: false, processEntities: true });
  const doc = parser.parse(xml) as Node;
  const roots = [...asArray(doc.testsuites as Node | Node[]), ...asArray(doc.testsuite as Node | Node[])];
  if (roots.length === 0) throw new Error('expected a <testsuites> or <testsuite> root element');
  const out: JUnitCase[] = [];
  const visitSuite = (suite: Node, inherited: string[]): void => {
    const suiteKeys = [...inherited, ...propertyKeys(suite)];
    for (const tc of asArray(suite.testcase as Node | Node[])) out.push(toCase(tc, suiteKeys));
    for (const child of asArray(suite.testsuite as Node | Node[])) visitSuite(child, suiteKeys);
  };
  for (const r of roots) visitSuite(r, []);
  return out;
}

function propertyKeys(node: Node): string[] {
  const keys: string[] = [];
  for (const props of asArray(node.properties as Node | Node[])) {
    for (const p of asArray(props.property as Node | Node[])) {
      const name = String(p['@_name'] ?? '').toLowerCase();
      const value = String(p['@_value'] ?? p['#text'] ?? '');
      if (KEY_PROPERTIES.has(name)) keys.push(...keysInText(value));
    }
  }
  return keys;
}

function text(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'string') return v;
  const n = v as Node;
  return (n['@_message'] as string | undefined) ?? (n['#text'] as string | undefined) ?? null;
}

function toCase(tc: Node, suiteKeys: string[]): JUnitCase {
  const name = String(tc['@_name'] ?? '');
  const classname = tc['@_classname'] !== undefined ? String(tc['@_classname']) : null;
  let result: TestResult = 'Pass';
  let message: string | null = null;
  if (tc.failure !== undefined || tc.error !== undefined) {
    result = 'Fail';
    message = text(asArray(tc.failure as Node | Node[])[0] ?? asArray(tc.error as Node | Node[])[0]);
  } else if (tc.skipped !== undefined) {
    result = 'Not Run';
    message = text(asArray(tc.skipped as Node | Node[])[0]);
  }
  const time = Number(tc['@_time']);
  const own = [...keysInText(name), ...keysInText(classname), ...propertyKeys(tc)];
  return {
    name,
    classname,
    result,
    message: message ? message.slice(0, 2000) : null,
    durationMs: Number.isFinite(time) ? Math.round(time * 1000) : null,
    keys: [...new Set(own.length ? own : suiteKeys)],
  };
}

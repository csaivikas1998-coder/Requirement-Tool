import { createHash } from 'node:crypto';
import { canonicalJson } from '@rm/domain';

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Content hash over an artifact's semantic fields only: title, body and the
 * attributes the item type marks as semantic. Status, priority and non-semantic
 * attributes do not change it, so Phase 2 suspect links fire only on real
 * content changes.
 */
export function artifactContentHash(input: {
  title: string;
  content: unknown;
  attributes: Record<string, unknown>;
  semanticKeys: string[];
}): string {
  const semantic: Record<string, unknown> = {};
  for (const k of input.semanticKeys) if (input.attributes[k] !== undefined) semantic[k] = input.attributes[k];
  return sha256(canonicalJson({ title: input.title, content: input.content, attributes: semantic }));
}

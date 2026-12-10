import { z } from 'zod';

/**
 * Rich text body, stored as ProseMirror / TipTap JSON.
 * The schema is structural only: node and mark names are validated loosely so
 * future editor extensions (tables, images, math) do not need a migration.
 */
export interface RichTextNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: RichTextNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

const MarkSchema = z.object({ type: z.string().min(1).max(64), attrs: z.record(z.unknown()).optional() }).strict();

export const RichTextNodeSchema: z.ZodType<RichTextNode> = z.lazy(() =>
  z
    .object({
      type: z.string().min(1).max(64),
      attrs: z.record(z.unknown()).optional(),
      content: z.array(RichTextNodeSchema).optional(),
      text: z.string().optional(),
      marks: z.array(MarkSchema).optional(),
    })
    .strict(),
);

export const RichTextDocSchema = z
  .object({
    type: z.literal('doc'),
    content: z.array(RichTextNodeSchema).optional(),
  })
  .strict();
export type RichTextDoc = z.infer<typeof RichTextDocSchema>;

export const EMPTY_DOC: RichTextDoc = { type: 'doc', content: [] };

/** Plain text for search, grid cells and diffs. Blocks are separated by newlines. */
export function richTextToPlain(doc: RichTextNode | null | undefined): string {
  if (!doc) return '';
  const blocks: string[] = [];
  const walk = (node: RichTextNode, out: string[]): void => {
    if (node.type === 'text') {
      out.push(node.text ?? '');
      return;
    }
    if (node.type === 'hardBreak') {
      out.push('\n');
      return;
    }
    for (const child of node.content ?? []) walk(child, out);
  };
  for (const block of doc.type === 'doc' ? doc.content ?? [] : [doc]) {
    const out: string[] = [];
    walk(block, out);
    blocks.push(out.join(''));
  }
  return blocks.join('\n').trim();
}

/** A doc with one paragraph per line of `text`. */
export function plainToRichText(text: string): RichTextDoc {
  const lines = text.split('\n');
  return {
    type: 'doc',
    content: lines.map((line) =>
      line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' },
    ),
  };
}

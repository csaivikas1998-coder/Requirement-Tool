import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import type { RichTextDoc, RichTextNode } from '@rm/domain';
import type { ReactNode } from 'react';

/** TipTap editor bound to ProseMirror JSON (the stored artifact body format). */
export function RichTextEditor({ value, onChange, autoFocus }: { value: RichTextDoc; onChange: (doc: RichTextDoc) => void; autoFocus?: boolean }) {
  const editor = useEditor({
    extensions: [StarterKit],
    content: value,
    autofocus: autoFocus ? 'end' : false,
    onUpdate: ({ editor: e }) => onChange(e.getJSON() as RichTextDoc),
  });
  if (!editor) return null;
  const btn = (label: string, active: boolean, run: () => void) => (
    <button type="button" className={active ? 'tb active' : 'tb'} onMouseDown={(e) => e.preventDefault()} onClick={run}>
      {label}
    </button>
  );
  return (
    <div className="rte">
      <div className="rte-toolbar">
        {btn('B', editor.isActive('bold'), () => editor.chain().focus().toggleBold().run())}
        {btn('I', editor.isActive('italic'), () => editor.chain().focus().toggleItalic().run())}
        {btn('Code', editor.isActive('code'), () => editor.chain().focus().toggleCode().run())}
        {btn('• List', editor.isActive('bulletList'), () => editor.chain().focus().toggleBulletList().run())}
        {btn('1. List', editor.isActive('orderedList'), () => editor.chain().focus().toggleOrderedList().run())}
        {btn('Quote', editor.isActive('blockquote'), () => editor.chain().focus().toggleBlockquote().run())}
      </div>
      <EditorContent editor={editor} className="rte-content" />
    </div>
  );
}

/**
 * Read-only rendering of stored ProseMirror JSON, without an editor instance per
 * row (documents can be long) and without innerHTML.
 */
export function RichTextView({ doc }: { doc: RichTextDoc | null | undefined }) {
  if (!doc?.content?.length) return null;
  return <div className="rich">{doc.content.map((n, i) => renderNode(n, i))}</div>;
}

function renderNode(n: RichTextNode, key: number): ReactNode {
  const kids = () => n.content?.map((c, i) => renderNode(c, i));
  switch (n.type) {
    case 'text':
      return renderMarks(n, key);
    case 'paragraph':
      return <p key={key}>{kids()}</p>;
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(n.attrs?.level ?? 3)));
      const Tag = `h${level}` as 'h3';
      return <Tag key={key}>{kids()}</Tag>;
    }
    case 'bulletList':
      return <ul key={key}>{kids()}</ul>;
    case 'orderedList':
      return <ol key={key}>{kids()}</ol>;
    case 'listItem':
      return <li key={key}>{kids()}</li>;
    case 'blockquote':
      return <blockquote key={key}>{kids()}</blockquote>;
    case 'codeBlock':
      return (
        <pre key={key}>
          <code>{kids()}</code>
        </pre>
      );
    case 'hardBreak':
      return <br key={key} />;
    case 'horizontalRule':
      return <hr key={key} />;
    default:
      // Unknown node types (future extensions) still show their text.
      return <span key={key}>{kids()}</span>;
  }
}

function renderMarks(n: RichTextNode, key: number): ReactNode {
  let el: ReactNode = n.text ?? '';
  for (const m of n.marks ?? []) {
    if (m.type === 'bold') el = <strong>{el}</strong>;
    else if (m.type === 'italic') el = <em>{el}</em>;
    else if (m.type === 'code') el = <code>{el}</code>;
    else if (m.type === 'strike') el = <s>{el}</s>;
  }
  return <span key={key}>{el}</span>;
}

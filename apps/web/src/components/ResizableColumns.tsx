import { useRef, useState } from 'react';

function loadWidths(key: string): Record<string, number> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    return v && typeof v === 'object' ? (v as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/**
 * Per-column widths for a plain (non-grid) table, persisted in localStorage.
 * Give every table its own `storageKey` (e.g. `rm.audit.widths`) so one
 * table's sizes never leak into another's. Pairs with `<Th>` below.
 *
 * This is the lighter cousin of the grid view's own resizing (GridView.tsx),
 * which also has frozen columns and inline cell editing to account for.
 * Everything else — the audit log, members, baselines, item types,
 * traceability coverage, the suspect-links queue, "All artifacts" — uses
 * this instead. **A new table listing rows of data should too**: wrap its
 * `<table>` in `className="grid"` (for the existing look) and swap each
 * `<th>` for `<Th id="..." cols={cols}>`.
 */
export function useColumnWidths(storageKey: string) {
  const [widths, setWidths] = useState<Record<string, number>>(() => loadWidths(storageKey));
  const resizing = useRef<{ id: string; x: number; w: number } | null>(null);
  const headRefs = useRef(new Map<string, HTMLTableCellElement>());

  const registerHead = (id: string) => (el: HTMLTableCellElement | null) => {
    if (el) headRefs.current.set(id, el);
    else headRefs.current.delete(id);
  };

  const startResize = (e: React.MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    const th = headRefs.current.get(id);
    resizing.current = { id, x: e.clientX, w: th ? th.getBoundingClientRect().width : 120 };
    document.body.classList.add('col-resizing');
    const move = (ev: MouseEvent) => {
      const r = resizing.current;
      if (r) setWidths((cur) => ({ ...cur, [r.id]: Math.max(40, Math.round(r.w + ev.clientX - r.x)) }));
    };
    const up = () => {
      resizing.current = null;
      document.body.classList.remove('col-resizing');
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setWidths((cur) => {
        localStorage.setItem(storageKey, JSON.stringify(cur));
        return cur;
      });
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const resetWidth = (id: string) =>
    setWidths((cur) => {
      if (!(id in cur)) return cur;
      const next = { ...cur };
      delete next[id];
      localStorage.setItem(storageKey, JSON.stringify(next));
      return next;
    });

  const widthStyle = (id: string, defaultWidth?: number): React.CSSProperties => {
    const w = widths[id];
    return w ? { width: w, minWidth: w, maxWidth: w } : defaultWidth ? { minWidth: defaultWidth } : {};
  };

  return { registerHead, startResize, resetWidth, widthStyle };
}

/**
 * A `<th>` with a drag handle on its right edge (resize) and a double-click
 * to reset to the default width. `id` must be unique and stable within the
 * table (it is the key the width is saved under).
 */
export function Th({
  id,
  width,
  cols,
  className,
  children,
}: {
  id: string;
  /** The column's width before anyone drags it. Omit for "size to content". */
  width?: number;
  cols: ReturnType<typeof useColumnWidths>;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <th ref={cols.registerHead(id)} className={className} style={cols.widthStyle(id, width)}>
      {children}
      <span
        className="col-resize"
        title="Drag to change the column width (double-click to reset)"
        onMouseDown={(e) => cols.startResize(e, id)}
        onDoubleClick={() => cols.resetWidth(id)}
      />
    </th>
  );
}

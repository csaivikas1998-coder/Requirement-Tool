import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PRIORITIES, type AttributeDefinition, type BatchUpdateArtifactsInput, type DocumentRowView, type Priority, type UpdateArtifactInput } from '@rm/domain';
import type { DocumentState } from '../useDocument';
import { ApiError } from '../api';
import { toast } from './Toast';
import { PriorityBadge, PriorityBadgeButton, priorityLabel, priorityRank } from './Priority';
import { attrEditor, describeSkipped, display, fillValue, parseClipboard, planWrites, sortRows, type CellEditor, type CellWrite, type Column } from './gridCells';

type BatchPatch = BatchUpdateArtifactsInput['items'][number]['patch'];

const DEFAULT_VISIBLE = ['outline', 'key', 'title', 'type', 'status', 'priority', 'links', 'suspect', 'text', '__p2'];

/** Selected cells: one column, rows from `anchor` to `focus` (node ids, so a refresh keeps them). */
interface Selection {
  col: string;
  anchor: string;
  focus: string;
}

function loadList(key: string): string[] | null {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;
  } catch {
    return null;
  }
}

/** DOORS-style module grid: hierarchical rows, configurable and freezable columns, filters, inline editing, fill and paste. */
export function GridView({ state, docId }: { state: DocumentState; docId: string }) {
  const [, setParams] = useSearchParams();
  const storageKey = `rm.grid.columns.${docId}`;
  const pinKey = `rm.grid.pinned.${docId}`;
  const [visible, setVisible] = useState<string[]>(() => {
    const saved = loadList(storageKey);
    if (!saved) return DEFAULT_VISIBLE;
    // Column choices saved before Phase 2 get the new Links and Suspect columns once.
    return saved.includes('__p2') ? saved : [...saved, 'links', 'suspect', '__p2'];
  });
  const [pinned, setPinned] = useState<string[]>(() => loadList(pinKey) ?? []);
  const widthKey = `rm.grid.widths.${docId}`;
  const [widths, setWidths] = useState<Record<string, number>>(() => {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(widthKey) ?? 'null');
      return v && typeof v === 'object' ? (v as Record<string, number>) : {};
    } catch {
      return {};
    }
  });
  /** Column being resized: where the drag started and the width then. */
  const resizing = useRef<{ id: string; x: number; w: number } | null>(null);
  const [filters, setFilters] = useState<Record<string, string>>({});
  /** Click a column heading to sort by it; a third click goes back to outline order. */
  const [sort, setSort] = useState<{ col: string; dir: 'asc' | 'desc' } | null>(null);
  const [editing, setEditing] = useState<{ nodeId: string; col: string } | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  const [sel, setSel] = useState<Selection | null>(null);
  /** Row index the fill handle is being dragged to, while dragging. */
  const [fillTo, setFillTo] = useState<number | null>(null);
  const selecting = useRef(false);
  const sinkRef = useRef<HTMLTextAreaElement>(null);
  const headRefs = useRef(new Map<string, HTMLTableCellElement>());
  const [lefts, setLefts] = useState<Record<string, number>>({});
  const [, setTick] = useState(0);

  const isHeading = (r: DocumentRowView) => state.typesByKey.get(r.artifact.itemType)?.definition.presentation === 'heading';

  const columns = useMemo<Column[]>(() => {
    const types = state.itemTypes.data ?? [];
    const typeOf = (r: DocumentRowView) => state.typesByKey.get(r.artifact.itemType);
    const base: Column[] = [
      { id: 'outline', label: '#', width: 70, value: (r) => r.outline, onHeadings: true },
      { id: 'key', label: 'ID', width: 100, value: (r) => r.artifact.key, onHeadings: true },
      {
        id: 'title',
        label: 'Title',
        width: 320,
        value: (r) => r.artifact.title,
        editor: () => ({ kind: 'text', toPatch: (v) => ({ title: v }) }),
        onHeadings: true,
      },
      { id: 'type', label: 'Type', width: 140, value: (r) => typeOf(r)?.definition.name ?? r.artifact.itemType, onHeadings: true },
      {
        id: 'status',
        label: 'Status',
        width: 120,
        value: (r) => r.artifact.status,
        editor: (r) => {
          const t = typeOf(r);
          if (!t || t.definition.statuses.length < 2) return null;
          const opts = t.definition.statuses.filter((s) => state.can.editLocked || !t.definition.lockedStatuses.includes(s) || s === r.artifact.status);
          return { kind: 'select', options: opts, allowEmpty: false, toPatch: (v) => ({ status: v ?? r.artifact.status }) };
        },
      },
      {
        id: 'priority',
        label: 'Priority',
        width: 100,
        value: (r) => r.artifact.priority,
        // Pasted or filled text matches the labels without regard to case ("High" -> high).
        editor: () => ({ kind: 'select', options: [...PRIORITIES], allowEmpty: true, optionLabel: (o) => priorityLabel(o as Priority), toPatch: (v) => ({ priority: (v as UpdateArtifactInput['priority']) ?? null }) }),
        // Highest first when ascending; None counts as blank, so it is always last.
        sortValue: (r) => (r.artifact.priority ? priorityRank(r.artifact.priority) : null),
        filterOptions: [...(['critical', 'high', 'medium', 'low'] as Priority[]).map((p) => ({ value: p, label: priorityLabel(p) })), { value: '__none', label: 'None' }],
        filterValue: (r) => r.artifact.priority ?? '__none',
      },
      { id: 'links', label: 'Links', width: 70, value: (r) => r.links.outgoing + r.links.incoming || '', onHeadings: true },
      { id: 'suspect', label: 'Suspect', width: 80, value: (r) => (r.links.suspect ? `⚠ ${r.links.suspect}` : ''), onHeadings: true },
      { id: 'text', label: 'Text', width: 360, value: (r) => r.artifact.contentText, onHeadings: true },
      { id: 'version', label: 'Ver.', width: 60, value: (r) => r.artifact.versionNumber, onHeadings: true },
      { id: 'updated', label: 'Updated', width: 160, value: (r) => new Date(r.artifact.createdAt).toLocaleString(), onHeadings: true },
      { id: 'updatedBy', label: 'Updated by', width: 120, value: (r) => r.artifact.createdBy.username, onHeadings: true },
    ];
    // One column per attribute key across all item types; a cell is blank where the row's type lacks it.
    const attrs = new Map<string, AttributeDefinition>();
    for (const t of types) for (const a of t.definition.attributes) if (!attrs.has(a.key)) attrs.set(a.key, a);
    for (const [key, def] of attrs) {
      base.push({
        id: `attr:${key}`,
        label: def.label,
        width: 140,
        value: (r) => r.artifact.attributes[key],
        editor: (r) => {
          const own = typeOf(r)?.definition.attributes.find((a) => a.key === key);
          return own && !own.retired ? attrEditor(own) : null;
        },
      });
    }
    return base;
  }, [state.itemTypes.data, state.typesByKey, state.can.editLocked]);

  /** The editor for one cell, or null where it is read-only (permissions, locked, headings). */
  const editorFor = (c: Column, r: DocumentRowView): CellEditor | null => {
    if (!state.canEditRow(r) || (isHeading(r) && !c.onHeadings)) return null;
    return c.editor?.(r) ?? null;
  };

  // Frozen columns come first, in their usual order, then the rest.
  const visibleCols = columns.filter((c) => visible.includes(c.id));
  const shown = [...visibleCols.filter((c) => pinned.includes(c.id)), ...visibleCols.filter((c) => !pinned.includes(c.id))];
  const pinnedShown = shown.filter((c) => pinned.includes(c.id));
  const lastPinned = pinnedShown[pinnedShown.length - 1]?.id;

  const activeFilters = Object.entries(filters).filter(([, v]) => v.trim());
  const filtered = state.rows.filter((r) =>
    activeFilters.every(([id, f]) => {
      const col = columns.find((c) => c.id === id);
      if (!col) return true;
      if (col.filterValue) return col.filterValue(r) === f;
      return display(col.value(r)).toLowerCase().includes(f.trim().toLowerCase());
    }),
  );
  const sortCol = sort ? columns.find((c) => c.id === sort.col) : undefined;
  const rows = sortCol && sort ? sortRows(filtered, sortCol, sort.dir, isHeading) : filtered;
  const cycleSort = (id: string) =>
    setSort((cur) => (cur?.col !== id ? { col: id, dir: 'asc' } : cur.dir === 'asc' ? { col: id, dir: 'desc' } : null));

  // Frozen columns stick at the measured widths of the frozen columns before them.
  useLayoutEffect(() => {
    let acc = 0;
    const next: Record<string, number> = {};
    for (const c of pinnedShown) {
      next[c.id] = Math.floor(acc);
      const el = headRefs.current.get(c.id);
      // Fractional widths: rounding would leave a sliver where scrolled cells show through.
      acc += el ? el.getBoundingClientRect().width : (c.width ?? 100);
    }
    if (JSON.stringify(next) !== JSON.stringify(lefts)) setLefts(next);
  });
  // Any header cell changing size (window resize, column shown or hidden) re-measures.
  const resizeObs = useRef<ResizeObserver | null>(null);
  if (!resizeObs.current && typeof ResizeObserver !== 'undefined') resizeObs.current = new ResizeObserver(() => setTick((n) => n + 1));
  useEffect(() => () => resizeObs.current?.disconnect(), []);

  const toggleColumn = (id: string) => {
    const next = [...(visible.includes(id) ? visible.filter((v) => v !== id) : columns.map((c) => c.id).filter((c) => c === id || visible.includes(c))).filter((v) => v !== '__p2'), '__p2'];
    setVisible(next);
    localStorage.setItem(storageKey, JSON.stringify(next));
  };
  const savePinned = (next: string[]) => {
    setPinned(next);
    localStorage.setItem(pinKey, JSON.stringify(next));
  };
  // Drag a heading's right edge to resize the column; double-click it to reset.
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
        localStorage.setItem(widthKey, JSON.stringify(cur));
        return cur;
      });
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const resetWidth = (id: string) =>
    setWidths((cur) => {
      const next = { ...cur };
      delete next[id];
      localStorage.setItem(widthKey, JSON.stringify(next));
      return next;
    });
  const widthStyle = (c: Column): React.CSSProperties => {
    const w = widths[c.id];
    return w ? { width: w, minWidth: w, maxWidth: w } : { minWidth: c.width };
  };
  const togglePin = (id: string) => savePinned(pinned.includes(id) ? pinned.filter((p) => p !== id) : [...pinned, id]);

  const commit = (row: DocumentRowView, patch: UpdateArtifactInput) => {
    setEditing(null);
    void state.updateArtifactWithUndo(row, patch, `Edit ${row.artifact.key}`).catch(() => undefined);
    focusSink();
  };

  // ------------------------------------------------------------ selection

  const indexOf = (nodeId: string) => rows.findIndex((r) => r.nodeId === nodeId);
  const selCol = sel ? shown.find((c) => c.id === sel.col) : undefined;
  const range = (() => {
    if (!sel || !selCol) return null;
    const a = indexOf(sel.anchor);
    const f = indexOf(sel.focus);
    if (a < 0 || f < 0) return null;
    return { top: Math.min(a, f), bottom: Math.max(a, f), focus: f };
  })();
  const inRange = (i: number, colId: string) => !!range && sel?.col === colId && i >= range.top && i <= range.bottom;
  const inFill = (i: number, colId: string) => {
    if (!range || fillTo === null || sel?.col !== colId) return false;
    return (fillTo > range.bottom && i > range.bottom && i <= fillTo) || (fillTo < range.top && i >= fillTo && i < range.top);
  };

  /** Keyboard focus goes to a hidden box so copy, paste and arrow keys work, unless a cell editor has it. */
  function focusSink(now = false) {
    const go = () => {
      const a = document.activeElement;
      if (a && a !== sinkRef.current && a.closest('table.grid') && a.matches('input, select, textarea')) return;
      sinkRef.current?.focus({ preventScroll: true });
    };
    if (now) go();
    else requestAnimationFrame(go);
  }

  const describeError = (e: Error) =>
    e instanceof ApiError && e.isVersionConflict
      ? 'Someone changed one of these items while you were working, so nothing was changed. The grid now shows the latest; please try again.'
      : `Nothing was changed: ${e.message}`;

  /** Fill and paste: plan the writes, then send every changed row in one all-or-nothing request. */
  const applyWrites = (writes: CellWrite[], what: 'Fill' | 'Paste') => {
    const plan = planWrites(writes, { isHeading, canEditRow: state.canEditRow });
    const skipped = describeSkipped(plan.skipped);
    if (!plan.items.length) {
      toast(`${what}: nothing to change. ${skipped}`.trim());
      return;
    }
    state.batchUpdate.mutate(
      {
        reason: what === 'Fill' ? 'Filled in the grid' : 'Pasted in the grid',
        items: plan.items.map((i) => ({ key: i.row.artifact.key, version: i.row.artifact.versionNumber, patch: i.patch as BatchPatch })),
      },
      {
        onSuccess: (r) => toast(`${what}: updated ${r.updated.length} item${r.updated.length === 1 ? '' : 's'}, each as a new version. ${skipped}`.trim()),
        onError: (e) => toast(describeError(e as Error)),
      },
    );
  };

  const finishFill = () => {
    if (!sel || !selCol || !range || fillTo === null) return;
    const source = rows.slice(range.top, range.bottom + 1).filter((r) => !isHeading(r) || selCol.onHeadings);
    const sourceValues = source.map((r) => selCol.value(r));
    let from = range.top;
    let to = range.bottom;
    const writes: CellWrite[] = [];
    if (sourceValues.length && fillTo > range.bottom) {
      for (let i = range.bottom + 1; i <= fillTo; i++) writes.push({ row: rows[i]!, col: selCol, raw: fillValue(sourceValues, i - range.top) });
      to = fillTo;
    } else if (sourceValues.length && fillTo < range.top) {
      for (let i = fillTo; i < range.top; i++) writes.push({ row: rows[i]!, col: selCol, raw: fillValue(sourceValues, i - range.top) });
      from = fillTo;
    }
    if (writes.length) {
      setSel({ col: sel.col, anchor: rows[from]!.nodeId, focus: rows[to]!.nodeId });
      applyWrites(writes, 'Fill');
    }
  };

  // Mouse up anywhere ends a drag-select or a fill drag.
  useEffect(() => {
    const up = () => {
      selecting.current = false;
      if (fillTo !== null) {
        finishFill();
        setFillTo(null);
      }
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  });

  /** Fill down (Ctrl/Cmd+D): the first selected value goes into the rest of the selection. */
  const fillDown = () => {
    if (!range || !selCol || range.bottom === range.top) return;
    const src = rows[range.top]!;
    const v = selCol.value(src);
    applyWrites(
      rows.slice(range.top + 1, range.bottom + 1).map((row) => ({ row, col: selCol, raw: v })),
      'Fill',
    );
  };

  const copyText = () => {
    if (!range || !selCol) return '';
    return rows
      .slice(range.top, range.bottom + 1)
      .map((r) => (isHeading(r) && !selCol.onHeadings ? '' : display(selCol.value(r))))
      .join('\n');
  };

  const paste = (text: string) => {
    if (!range || !sel) return;
    const grid = parseClipboard(text);
    const startCol = shown.findIndex((c) => c.id === sel.col);
    const writes: CellWrite[] = [];
    if (grid.length === 1 && grid[0]!.length === 1 && range.bottom > range.top) {
      // One value onto a selection: every selected cell gets it.
      for (let i = range.top; i <= range.bottom; i++) writes.push({ row: rows[i]!, col: shown[startCol]!, raw: grid[0]![0] });
    } else {
      // Several values: one per row from the first selected row down, skipping heading rows.
      let i = range.top;
      for (const line of grid) {
        while (i < rows.length && isHeading(rows[i]!)) i++;
        if (i >= rows.length) break;
        line.forEach((raw, j) => {
          const col = shown[startCol + j];
          if (col) writes.push({ row: rows[i]!, col, raw });
        });
        i++;
      }
    }
    applyWrites(writes, 'Paste');
  };

  const move = (dRow: number, dCol: number, extend: boolean) => {
    if (!sel || !range) return;
    if (dCol) {
      const ci = shown.findIndex((c) => c.id === sel.col);
      const next = shown[Math.max(0, Math.min(shown.length - 1, ci + dCol))]!;
      const row = rows[range.focus]!;
      setSel({ col: next.id, anchor: row.nodeId, focus: row.nodeId });
      return;
    }
    const f = Math.max(0, Math.min(rows.length - 1, range.focus + dRow));
    const node = rows[f]!.nodeId;
    setSel(extend ? { ...sel, focus: node } : { col: sel.col, anchor: node, focus: node });
    document.querySelector(`[data-cell="${node}|${sel.col}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  const onSinkKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!sel || !range || !selCol) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'c') {
      // Put the text in the hidden box and select it; the browser's own copy then takes it.
      const t = e.currentTarget;
      t.value = copyText();
      t.select();
      return;
    }
    if (mod && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      fillDown();
      return;
    }
    if (mod) return; // let Cmd/Ctrl+V reach the paste event
    const keys: Record<string, () => void> = {
      ArrowUp: () => move(-1, 0, e.shiftKey),
      ArrowDown: () => move(1, 0, e.shiftKey),
      ArrowLeft: () => move(0, -1, false),
      ArrowRight: () => move(0, 1, false),
      Tab: () => move(0, e.shiftKey ? -1 : 1, false),
      Escape: () => setSel(null),
      Enter: () => startEdit(rows[range.focus]!, selCol),
      F2: () => startEdit(rows[range.focus]!, selCol),
    };
    const fn = keys[e.key];
    if (fn) {
      e.preventDefault();
      fn();
    }
  };

  const startEdit = (r: DocumentRowView, c: Column) => {
    if (editorFor(c, r)) setEditing({ nodeId: r.nodeId, col: c.id });
  };

  const pinStyle = (c: Column): React.CSSProperties | undefined => (pinned.includes(c.id) ? { position: 'sticky', left: lefts[c.id] ?? 0 } : undefined);
  const pinClass = (c: Column) => (pinned.includes(c.id) ? `pinned ${c.id === lastPinned ? 'pinned-last' : ''}` : '');
  const canFillCol = !!selCol?.editor;

  return (
    <div className="grid-wrap">
      <div className="grid-toolbar">
        <button onClick={() => setShowPicker((s) => !s)}>Columns ({shown.length})</button>
        {pinnedShown.length > 0 && (
          <span className="muted small">
            📌 {pinnedShown.length} frozen{' '}
            <button className="link" onClick={() => savePinned([])}>
              Unfreeze all
            </button>
          </span>
        )}
        {sortCol && sort && (
          <span className="muted small">
            Sorted by {sortCol.label}{' '}
            {sortCol.id === 'priority' ? (sort.dir === 'asc' ? '(highest first)' : '(lowest first)') : sort.dir === 'asc' ? '▲' : '▼'}; section headings are hidden while
            sorted.{' '}
            <button className="link" onClick={() => setSort(null)}>
              Back to outline order
            </button>
          </span>
        )}
        {activeFilters.length > 0 && (
          <>
            <span className="muted small">
              {rows.length} of {state.rows.length} rows match the filters
            </span>
            <button className="link" onClick={() => setFilters({})}>
              Clear filters
            </button>
          </>
        )}
        <span className="muted small grid-help">
          Click a cell to select it, double-click to edit. Drag a heading's right edge to resize, 📌 to freeze. Drag the small square to copy a value up or down. ⌘C / ⌘V (Ctrl on Windows) copy and paste. Each change saves as a new version.
        </span>
      </div>
      {showPicker && (
        <div className="column-picker card">
          {columns.map((c) => (
            <label key={c.id}>
              <input type="checkbox" checked={visible.includes(c.id)} onChange={() => toggleColumn(c.id)} /> {c.label}
            </label>
          ))}
        </div>
      )}
      <textarea
        ref={sinkRef}
        className="grid-sink"
        aria-hidden
        tabIndex={-1}
        onKeyDown={onSinkKey}
        onCopy={(e) => {
          e.clipboardData.setData('text/plain', copyText());
          e.preventDefault();
        }}
        onPaste={(e) => {
          e.preventDefault();
          paste(e.clipboardData.getData('text/plain'));
        }}
        onBlur={() => {
          if (sinkRef.current) sinkRef.current.value = '';
        }}
      />
      <div className={`grid-scroll ${fillTo !== null ? 'filling' : ''}`}>
        <table className="grid">
          <thead>
            <tr>
              {shown.map((c) => (
                <th
                  key={c.id}
                  ref={(el) => {
                    const prev = headRefs.current.get(c.id);
                    if (prev && prev !== el) resizeObs.current?.unobserve(prev);
                    if (el) {
                      headRefs.current.set(c.id, el);
                      resizeObs.current?.observe(el);
                    } else headRefs.current.delete(c.id);
                  }}
                  style={{ ...widthStyle(c), ...pinStyle(c) }}
                  className={pinClass(c)}
                >
                  <button
                    className="th-label th-sort"
                    title={sort?.col === c.id ? (sort.dir === 'asc' ? 'Sorted ascending; click to sort descending' : 'Sorted descending; click for outline order') : `Sort by ${c.label}`}
                    onClick={() => cycleSort(c.id)}
                  >
                    {c.label}
                    {sort?.col === c.id && <span className="sort-arrow">{sort.dir === 'asc' ? '▲' : '▼'}</span>}
                  </button>
                  <button
                    className={`pin ${pinned.includes(c.id) ? 'on' : ''}`}
                    title={pinned.includes(c.id) ? 'Unfreeze this column' : 'Freeze this column: keep it visible while scrolling right'}
                    aria-label={pinned.includes(c.id) ? `Unfreeze ${c.label}` : `Freeze ${c.label}`}
                    onClick={() => togglePin(c.id)}
                  >
                    📌
                  </button>
                  <span
                    className="col-resize"
                    title="Drag to change the column width (double-click to reset)"
                    onMouseDown={(e) => startResize(e, c.id)}
                    onDoubleClick={() => resetWidth(c.id)}
                  />
                </th>
              ))}
            </tr>
            <tr className="filters">
              {shown.map((c) => (
                <th key={c.id} style={pinStyle(c)} className={pinClass(c)}>
                  {c.filterOptions ? (
                    <select aria-label={`Filter ${c.label}`} value={filters[c.id] ?? ''} onChange={(e) => setFilters({ ...filters, [c.id]: e.target.value })}>
                      <option value="">All</option>
                      {c.filterOptions.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input placeholder="Filter" value={filters[c.id] ?? ''} onChange={(e) => setFilters({ ...filters, [c.id]: e.target.value })} />
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const heading = isHeading(r);
              return (
                <tr key={r.nodeId} className={`${heading ? 'heading-row' : ''} ${r.artifact.locked ? 'locked' : ''}`}>
                  {shown.map((c) => {
                    const ed = editorFor(c, r);
                    const isEditing = editing?.nodeId === r.nodeId && editing.col === c.id;
                    const blank = heading && !c.onHeadings;
                    const selected = inRange(i, c.id);
                    const isFocus = selected && range?.focus === i;
                    const showHandle = selected && i === range?.bottom && canFillCol && fillTo === null && !editing && state.can.edit;
                    return (
                      <td
                        key={c.id}
                        data-cell={`${r.nodeId}|${c.id}`}
                        className={[
                          ed ? 'editable' : 'readonly',
                          blank ? 'na' : '',
                          `col-${c.id.replace(':', '-')}`,
                          c.id === 'suspect' && r.links.suspect ? 'suspect-cell' : '',
                          selected ? 'in-sel' : '',
                          isFocus ? 'sel-focus' : '',
                          inFill(i, c.id) ? 'fill-preview' : '',
                          pinClass(c),
                        ].join(' ')}
                        style={{ ...(widths[c.id] ? { maxWidth: widths[c.id] } : {}), ...(c.id === 'title' && !sortCol ? { paddingLeft: 8 + r.depth * 18 } : {}), ...pinStyle(c) }}
                        onMouseDown={(e) => {
                          if (e.button !== 0 || isEditing) return;
                          const t = e.target as HTMLElement;
                          if (t.closest('input, select, textarea')) return;
                          if (!t.closest('button')) e.preventDefault(); // no text selection while dragging
                          if (e.shiftKey && sel && sel.col === c.id) setSel({ ...sel, focus: r.nodeId });
                          else setSel({ col: c.id, anchor: r.nodeId, focus: r.nodeId });
                          if (editing) {
                            // Leaving an open editor saves it, as clicking away always has.
                            (document.activeElement as HTMLElement | null)?.blur();
                            setEditing(null);
                          }
                          selecting.current = true;
                          focusSink(true);
                        }}
                        onMouseEnter={() => {
                          if (fillTo !== null) setFillTo(i);
                          else if (selecting.current && sel && sel.col === c.id) setSel({ ...sel, focus: r.nodeId });
                        }}
                        onDoubleClick={() =>
                          ed
                            ? setEditing({ nodeId: r.nodeId, col: c.id })
                            : c.id === 'text'
                              ? setParams({ view: 'grid', artifact: r.artifact.key })
                              : c.id === 'links' || c.id === 'suspect'
                                ? setParams({ view: 'grid', artifact: r.artifact.key, tab: 'links' })
                                : undefined
                        }
                      >
                        {isEditing && ed ? (
                          <CellInput
                            editor={ed}
                            value={c.value(r)}
                            onCommit={(p) => commit(r, p)}
                            onCancel={() => {
                              setEditing(null);
                              focusSink();
                            }}
                          />
                        ) : blank ? null : c.id === 'priority' ? (
                          ed ? (
                            <PriorityBadgeButton value={r.artifact.priority} onChange={(p) => commit(r, { priority: p })} />
                          ) : (
                            <PriorityBadge value={r.artifact.priority} />
                          )
                        ) : c.id === 'key' ? (
                          <button className="key link" onClick={() => setParams({ view: 'grid', artifact: r.artifact.key })}>
                            {r.artifact.key}
                          </button>
                        ) : (
                          <span className={c.id === 'text' ? 'clamp' : ''}>{display(c.value(r))}</span>
                        )}
                        {showHandle && (
                          <span
                            className="fill-handle"
                            title="Drag up or down to copy this value into the neighbouring rows"
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              e.preventDefault();
                              setFillTo(i);
                            }}
                          />
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CellInput({ editor, value, onCommit, onCancel }: { editor: CellEditor; value: unknown; onCommit: (p: UpdateArtifactInput) => void; onCancel: () => void }) {
  const [cur, setV] = useState<string>(Array.isArray(value) ? value.join(', ') : value === null || value === undefined ? '' : String(value));
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onCancel();
  };
  const done = (override?: string) => {
    const v = override ?? cur;
    switch (editor.kind) {
      case 'text':
        if (v.trim() !== String(value ?? '')) onCommit(editor.toPatch(v.trim()));
        else onCancel();
        return;
      case 'number': {
        const n = v.trim() === '' ? null : Number(v);
        if (n !== null && (Number.isNaN(n) || (editor.integer && !Number.isInteger(n)))) return onCancel();
        return n === value ? onCancel() : onCommit(editor.toPatch(n));
      }
      case 'date':
        return v === (value ?? '') ? onCancel() : onCommit(editor.toPatch(v || null));
      case 'select':
        return v === (value ?? '') ? onCancel() : onCommit(editor.toPatch(v || null));
      case 'boolean':
        return onCommit(editor.toPatch(v === '' ? null : v === 'true'));
      case 'multi': {
        const parts = v.split(',').map((s) => s.trim()).filter(Boolean);
        return onCommit(editor.toPatch(parts.length ? parts : null));
      }
    }
  };
  if (editor.kind === 'select' || editor.kind === 'boolean') {
    const opts = editor.kind === 'boolean' ? ['true', 'false'] : editor.options;
    return (
      <select autoFocus value={cur} onChange={(e) => done(e.target.value)} onBlur={() => onCancel()} onKeyDown={keys}>
        {(editor.kind === 'boolean' || editor.allowEmpty) && <option value="">{editor.kind === 'select' && editor.optionLabel ? 'None' : '—'}</option>}
        {opts.map((o) => (
          <option key={o} value={o}>
            {editor.kind === 'boolean' ? (o === 'true' ? 'Yes' : 'No') : (editor.optionLabel?.(o) ?? o)}
          </option>
        ))}
      </select>
    );
  }
  return (
    <input
      autoFocus
      type={editor.kind === 'number' ? 'number' : editor.kind === 'date' ? 'date' : 'text'}
      placeholder={editor.kind === 'multi' ? editor.options.join(', ') : undefined}
      value={cur}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => done()}
      onKeyDown={(e) => (e.key === 'Enter' ? done() : keys(e))}
    />
  );
}

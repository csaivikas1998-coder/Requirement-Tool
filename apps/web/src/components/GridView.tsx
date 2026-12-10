import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PRIORITIES, type AttributeDefinition, type DocumentRowView, type UpdateArtifactInput } from '@rm/domain';
import type { DocumentState } from '../useDocument';

/** A grid column: a built-in field or a custom attribute. */
interface Column {
  id: string;
  label: string;
  width?: number;
  value: (r: DocumentRowView) => unknown;
  /** Present when the cell can be edited inline for this row. */
  editor?: (r: DocumentRowView) => CellEditor | null;
}

type CellEditor =
  | { kind: 'text'; toPatch: (v: string) => UpdateArtifactInput }
  | { kind: 'number'; integer: boolean; toPatch: (v: number | null) => UpdateArtifactInput }
  | { kind: 'date'; toPatch: (v: string | null) => UpdateArtifactInput }
  | { kind: 'select'; options: string[]; allowEmpty: boolean; toPatch: (v: string | null) => UpdateArtifactInput }
  | { kind: 'boolean'; toPatch: (v: boolean | null) => UpdateArtifactInput }
  | { kind: 'multi'; options: string[]; toPatch: (v: string[] | null) => UpdateArtifactInput };

const DEFAULT_VISIBLE = ['outline', 'key', 'title', 'type', 'status', 'priority', 'links', 'suspect', 'text', '__p2'];

function display(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}

function attrEditor(def: AttributeDefinition): CellEditor {
  const patch = (v: unknown): UpdateArtifactInput => ({ attributes: { [def.key]: v } });
  switch (def.type) {
    case 'integer':
    case 'number':
      return { kind: 'number', integer: def.type === 'integer', toPatch: patch };
    case 'boolean':
      return { kind: 'boolean', toPatch: patch };
    case 'date':
      return { kind: 'date', toPatch: patch };
    case 'enum':
      return { kind: 'select', options: def.options ?? [], allowEmpty: !def.required, toPatch: patch };
    case 'multi_enum':
      return { kind: 'multi', options: def.options ?? [], toPatch: patch };
    default:
      return { kind: 'text', toPatch: (v) => patch(v === '' ? null : v) };
  }
}

/** DOORS-style module grid: hierarchical rows, configurable columns, filters, inline editing. */
export function GridView({ state, docId }: { state: DocumentState; docId: string }) {
  const [, setParams] = useSearchParams();
  const storageKey = `rm.grid.columns.${docId}`;
  const [visible, setVisible] = useState<string[]>(() => {
    try {
      const saved: string[] | null = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      if (!saved) return DEFAULT_VISIBLE;
      // Column choices saved before Phase 2 get the new Links and Suspect columns once.
      return saved.includes('__p2') ? saved : [...saved, 'links', 'suspect', '__p2'];
    } catch {
      return DEFAULT_VISIBLE;
    }
  });
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{ nodeId: string; col: string } | null>(null);
  const [showPicker, setShowPicker] = useState(false);

  const columns = useMemo<Column[]>(() => {
    const types = state.itemTypes.data ?? [];
    const typeOf = (r: DocumentRowView) => state.typesByKey.get(r.artifact.itemType);
    const base: Column[] = [
      { id: 'outline', label: '#', width: 70, value: (r) => r.outline },
      { id: 'key', label: 'ID', width: 100, value: (r) => r.artifact.key },
      {
        id: 'title',
        label: 'Title',
        width: 320,
        value: (r) => r.artifact.title,
        editor: () => ({ kind: 'text', toPatch: (v) => ({ title: v }) }),
      },
      { id: 'type', label: 'Type', width: 140, value: (r) => typeOf(r)?.definition.name ?? r.artifact.itemType },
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
        editor: () => ({ kind: 'select', options: [...PRIORITIES], allowEmpty: true, toPatch: (v) => ({ priority: (v as UpdateArtifactInput['priority']) ?? null }) }),
      },
      { id: 'links', label: 'Links', width: 70, value: (r) => r.links.outgoing + r.links.incoming || '' },
      { id: 'suspect', label: 'Suspect', width: 80, value: (r) => (r.links.suspect ? `⚠ ${r.links.suspect}` : '') },
      { id: 'text', label: 'Text', width: 360, value: (r) => r.artifact.contentText },
      { id: 'version', label: 'Ver.', width: 60, value: (r) => r.artifact.versionNumber },
      { id: 'updated', label: 'Updated', width: 160, value: (r) => new Date(r.artifact.createdAt).toLocaleString() },
      { id: 'updatedBy', label: 'Updated by', width: 120, value: (r) => r.artifact.createdBy.username },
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

  const shown = columns.filter((c) => visible.includes(c.id));
  const activeFilters = Object.entries(filters).filter(([, v]) => v.trim());
  const rows = state.rows.filter((r) =>
    activeFilters.every(([id, f]) => {
      const col = columns.find((c) => c.id === id);
      return col ? display(col.value(r)).toLowerCase().includes(f.trim().toLowerCase()) : true;
    }),
  );

  const toggleColumn = (id: string) => {
    const next = [...(visible.includes(id) ? visible.filter((v) => v !== id) : columns.map((c) => c.id).filter((c) => c === id || visible.includes(c))).filter((v) => v !== '__p2'), '__p2'];
    setVisible(next);
    localStorage.setItem(storageKey, JSON.stringify(next));
  };

  const commit = (row: DocumentRowView, patch: UpdateArtifactInput) => {
    setEditing(null);
    state.updateArtifact.mutate({ row, patch });
  };

  return (
    <div className="grid-wrap">
      <div className="grid-toolbar">
        <button onClick={() => setShowPicker((s) => !s)}>Columns ({shown.length})</button>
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
        <span className="muted small">Double-click a cell to edit. Changes save as a new version.</span>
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
      <div className="grid-scroll">
        <table className="grid">
          <thead>
            <tr>
              {shown.map((c) => (
                <th key={c.id} style={{ minWidth: c.width }}>
                  {c.label}
                </th>
              ))}
            </tr>
            <tr className="filters">
              {shown.map((c) => (
                <th key={c.id}>
                  <input placeholder="Filter" value={filters[c.id] ?? ''} onChange={(e) => setFilters({ ...filters, [c.id]: e.target.value })} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const presentation = state.typesByKey.get(r.artifact.itemType)?.definition.presentation;
              return (
                <tr key={r.nodeId} className={`${presentation === 'heading' ? 'heading-row' : ''} ${r.artifact.locked ? 'locked' : ''}`}>
                  {shown.map((c) => {
                    const ed = state.canEditRow(r) ? c.editor?.(r) ?? null : null;
                    const isEditing = editing?.nodeId === r.nodeId && editing.col === c.id;
                    return (
                      <td
                        key={c.id}
                        className={`${ed ? 'editable' : ''} col-${c.id.replace(':', '-')} ${c.id === 'suspect' && r.links.suspect ? 'suspect-cell' : ''}`}
                        style={c.id === 'title' ? { paddingLeft: 8 + r.depth * 18 } : undefined}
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
                          <CellInput editor={ed} value={c.value(r)} onCommit={(p) => commit(r, p)} onCancel={() => setEditing(null)} />
                        ) : c.id === 'key' ? (
                          <button className="key link" onClick={() => setParams({ view: 'grid', artifact: r.artifact.key })}>
                            {r.artifact.key}
                          </button>
                        ) : (
                          <span className={c.id === 'text' ? 'clamp' : ''}>{display(c.value(r))}</span>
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
        {(editor.kind === 'boolean' || editor.allowEmpty) && <option value="">—</option>}
        {opts.map((o) => (
          <option key={o} value={o}>
            {editor.kind === 'boolean' ? (o === 'true' ? 'Yes' : 'No') : o}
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

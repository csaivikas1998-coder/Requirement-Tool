import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ArtifactView, ProjectView } from '@rm/domain';
import { api } from '../api';

/** Case-insensitive match on ID or every word of the search in the title. */
export function matchesSearch(a: { key: string; title: string }, q: string): boolean {
  const t = q.trim().toLowerCase();
  if (!t) return true;
  if (a.key.toLowerCase().includes(t)) return true;
  const title = a.title.toLowerCase();
  return t.split(/\s+/).every((w) => title.includes(w) || a.key.toLowerCase().includes(w));
}

const MAX_SHOWN = 100;

/**
 * Searchable drop-down of the project's items (ID and title), grouped by item
 * type, with an optional type filter. Opens on focus, so nothing has to be typed.
 */
export function ArtifactPicker({
  project,
  value,
  onChange,
  exclude,
  disabled,
  placeholder,
  autoOpenKey,
}: {
  project: ProjectView;
  value: ArtifactView | null;
  onChange: (a: ArtifactView | null) => void;
  exclude?: Set<string>;
  disabled?: boolean;
  placeholder?: string;
  /** When this changes (and is set), the item-type drop-down takes focus. */
  autoOpenKey?: string;
}) {
  const P = project.key;
  const all = useQuery({ queryKey: ['artifacts', P, 'picker'], queryFn: () => api.artifacts(P, { limit: 1000 }), enabled: !disabled });
  const itemTypes = useQuery({ queryKey: ['itemTypes', P], queryFn: () => api.itemTypes(P) });
  const [q, setQ] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const typeRef = useRef<HTMLSelectElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const types = itemTypes.data ?? [];
  const headingTypes = new Set(types.filter((t) => t.definition.presentation === 'heading').map((t) => t.key));
  const typeName = (k: string) => types.find((t) => t.key === k)?.definition.name ?? k;
  // Types in the project's order, headings left out: a heading is never a link end.
  const typeOrder = types.map((t) => t.key).filter((k) => !headingTypes.has(k));

  const options = useMemo(() => {
    const items = (all.data?.items ?? []).filter((a) => !a.deletedAt && !headingTypes.has(a.itemType) && !exclude?.has(a.key) && (!typeFilter || a.itemType === typeFilter) && matchesSearch(a, q));
    items.sort((a, b) => typeOrder.indexOf(a.itemType) - typeOrder.indexOf(b.itemType) || a.key.localeCompare(b.key, undefined, { numeric: true }));
    return items;
  }, [all.data, q, typeFilter, exclude, itemTypes.data]);
  const shown = options.slice(0, MAX_SHOWN);

  useEffect(() => {
    if (autoOpenKey && !disabled) requestAnimationFrame(() => typeRef.current?.focus());
  }, [autoOpenKey, disabled]);
  useEffect(() => setActive(0), [q, typeFilter]);
  useEffect(() => {
    listRef.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, []);

  const pick = (a: ArtifactView) => {
    onChange(a);
    setQ('');
    setOpen(false);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((i) => Math.min(shown.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && open && shown[active]) {
      e.preventDefault();
      pick(shown[active]!);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  let lastType = '';
  return (
    <div className="picker grow" ref={boxRef}>
      <div className="picker-inputs">
        <select
          ref={typeRef}
          value={typeFilter}
          onChange={(e) => {
            setTypeFilter(e.target.value);
            // Pick the type first, then the list shows only IDs of that type.
            if (value && e.target.value && value.itemType !== e.target.value) onChange(null);
            setOpen(true);
            requestAnimationFrame(() => inputRef.current?.focus());
          }}
          disabled={disabled}
          title="Item type of the other item"
          aria-label="Item type"
        >
          <option value="">All item types</option>
          {typeOrder.map((k) => (
            <option key={k} value={k}>
              {typeName(k)}
            </option>
          ))}
        </select>
        {value && !open ? (
          <button
            type="button"
            className="picker-value"
            disabled={disabled}
            onClick={() => {
              setOpen(true);
              requestAnimationFrame(() => inputRef.current?.focus());
            }}
            title="Choose another item"
          >
            <span className="key">{value.key}</span> {value.title} <span className="muted small">· {typeName(value.itemType)}</span>
            <span className="caret">▾</span>
          </button>
        ) : (
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded={open}
            aria-controls="artifact-picker-list"
            disabled={disabled}
            value={q}
            placeholder={placeholder}
            onFocus={() => setOpen(true)}
            onClick={() => setOpen(true)}
            onChange={(e) => {
              setQ(e.target.value);
              setOpen(true);
            }}
            onKeyDown={onKey}
          />
        )}
      </div>
      {open && !disabled && (
        <ul className="picker-list card" id="artifact-picker-list" role="listbox" ref={listRef}>
          {all.isLoading && <li className="muted small">Loading items…</li>}
          {!all.isLoading && shown.length === 0 && <li className="muted small">No items match{q ? ` “${q}”` : ''}.</li>}
          {shown.map((a, i) => {
            const header = a.itemType !== lastType ? typeName(a.itemType) : null;
            lastType = a.itemType;
            return (
              <li key={a.key} className="picker-li">
                {header && <div className="picker-group">{header}</div>}
                <div
                  role="option"
                  aria-selected={i === active}
                  className={`picker-option ${i === active ? 'active' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(a);
                  }}
                >
                  <span className="key">{a.key}</span> <span className="picker-title">{a.title}</span>
                  <span className="badge status">{a.status}</span>
                </div>
              </li>
            );
          })}
          {options.length > MAX_SHOWN && <li className="muted small picker-more">{options.length - MAX_SHOWN} more: type part of an ID or title to narrow the list.</li>}
        </ul>
      )}
    </div>
  );
}

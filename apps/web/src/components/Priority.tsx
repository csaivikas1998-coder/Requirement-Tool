import { useEffect, useRef, useState } from 'react';
import type { Priority } from '@rm/domain';

/**
 * Requirement priority, shown as a colored badge.
 *
 * Priority is a built-in, non-semantic field: changing it is recorded in the
 * item's history like a status change, but it does not change the content hash,
 * so it never makes links suspect.
 *
 * The pickers offer High / Medium / Low / None. "Critical" stays a valid stored
 * value (older items, ReqIF / Word imports) and is still shown and offered on an
 * item that already has it, so no existing value is ever lost.
 */
export const PRIORITY_CHOICES: Priority[] = ['high', 'medium', 'low'];

const LABELS: Record<Priority, string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };

export const priorityLabel = (p: Priority | null | undefined) => (p ? LABELS[p] : 'None');

/** Highest first, None last. */
export const priorityRank = (p: Priority | null | undefined) => (p ? ['critical', 'high', 'medium', 'low'].indexOf(p) : 4);

/** Values a picker offers for an item whose current priority is `current` (null = None). */
export function priorityChoices(current: Priority | null | undefined): (Priority | null)[] {
  return [...(current === 'critical' ? (['critical'] as Priority[]) : []), ...PRIORITY_CHOICES, null];
}

export function PriorityBadge({ value, showNone = false }: { value: Priority | null | undefined; showNone?: boolean }) {
  if (!value && !showNone) return null;
  return <span className={`badge prio prio-${value ?? 'none'}`}>{priorityLabel(value)}</span>;
}

/** Badge that opens a small menu to change the priority with one click. */
export function PriorityBadgeButton({ value, onChange }: { value: Priority | null | undefined; onChange: (p: Priority | null) => void }) {
  // The menu is fixed to the viewport so a scrolling grid cannot clip it (e.g. on the last row).
  const [open, setOpen] = useState<{ top: number; left: number } | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(null);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    const close = () => setOpen(null);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);
  return (
    <span className="prio-picker" ref={ref}>
      <button
        type="button"
        className={`badge prio prio-${value ?? 'none'}`}
        title="Click to change the priority"
        aria-haspopup="menu"
        aria-expanded={!!open}
        onClick={(e) => {
          if (open) return setOpen(null);
          const r = e.currentTarget.getBoundingClientRect();
          // Open upwards when there is no room below.
          const below = window.innerHeight - r.bottom > 150;
          setOpen({ top: below ? r.bottom + 4 : Math.max(4, r.top - 150), left: r.left });
        }}
      >
        {priorityLabel(value)} ▾
      </button>
      {open && (
        <span className="prio-menu" role="menu" style={{ top: open.top, left: open.left }}>
          {priorityChoices(value).map((p) => (
            <button
              key={p ?? 'none'}
              type="button"
              role="menuitemradio"
              aria-checked={(value ?? null) === p}
              className={(value ?? null) === p ? 'current' : ''}
              onClick={() => {
                setOpen(null);
                if ((value ?? null) !== p) onChange(p);
              }}
            >
              <span className={`badge prio prio-${p ?? 'none'}`}>{priorityLabel(p)}</span>
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

/** Plain select for the add and edit forms. */
export function PrioritySelect({ value, onChange }: { value: Priority | null; onChange: (p: Priority | null) => void }) {
  return (
    <label className="prio-select" title="Priority">
      <span className="muted small">Priority</span>
      <select value={value ?? ''} onChange={(e) => onChange((e.target.value || null) as Priority | null)}>
        {priorityChoices(value).map((p) => (
          <option key={p ?? 'none'} value={p ?? ''}>
            {priorityLabel(p)}
          </option>
        ))}
      </select>
    </label>
  );
}

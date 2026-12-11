# Working conventions for this repo

## Resizable table columns

Every plain, row-listing `<table className="grid">` in the web app should let the
user drag column widths and double-click a header to reset, the same way the
Grid document view already does.

- For a new table like this, use `useColumnWidths` and `Th` from
  `apps/web/src/components/ResizableColumns.tsx` instead of plain `<th>` elements.
  Give each table its own `storageKey` (e.g. `rm.audit.widths.${projectKey}`) so
  widths persist separately per table (and per project/document where relevant).
- If the table's header cells live inside a component that renders more than
  once with a varying number/shape of columns (e.g. one row per "level"), put
  `useColumnWidths` inside its own small component per instance, not inside a
  `.map()` in the parent — calling a hook from inside `.map()` breaks the rules
  of hooks. See `CoverageLevel` in `apps/web/src/pages/TraceabilityPage.tsx` for
  the pattern.
- The CSS this needs (`table.grid th .col-resize`, `body.col-resizing`, etc.) is
  already in `apps/web/src/styles.css` and shared by every table with
  `className="grid"` — no new CSS is normally needed.
- The Grid document view (`apps/web/src/components/GridView.tsx`) has its own,
  more complex resizing implementation (frozen/pinned columns, cell-level
  widths) and is intentionally not using the shared helper above — don't merge
  them without a good reason, since GridView's behavior is already tested.
- Tables that are not a simple list of rows — e.g. the baselines side-by-side
  diff table, or the traceability cross-reference matrix (`<table className="matrix">`)
  — don't currently get this treatment, since a per-column drag handle fits a
  simple list of rows much better than those layouts.

import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { EMPTY_DOC, richTextToPlain, type DocumentRowView, type Placement, type Priority, type RichTextDoc } from '@rm/domain';
import type { DocumentState } from '../useDocument';
import { RichTextEditor, RichTextView } from './RichText';
import { PriorityBadge, PrioritySelect } from './Priority';

/** LiveDoc-style continuous view: headings, prose and requirement blocks in outline order. */
export function DocumentView({ state }: { state: DocumentState }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ placement: Placement; key: string } | null>(null);

  if (state.rows.length === 0) {
    return (
      <div className="livedoc empty">
        <p className="muted">This document is empty.</p>
        {state.can.create && (
          <AddItem state={state} placement={{ parentNodeId: null, afterNodeId: null }} onDone={() => undefined} defaultType="Heading" alwaysOpen />
        )}
      </div>
    );
  }

  return (
    <div className="livedoc">
      {state.rows.map((row) => (
        <div key={row.nodeId}>
          {editing === row.nodeId ? (
            <EditBlock state={state} row={row} onClose={() => setEditing(null)} />
          ) : (
            <Block state={state} row={row} onEdit={() => setEditing(row.nodeId)} onAdd={(placement) => setAdding({ placement, key: row.nodeId })} />
          )}
          {adding?.key === row.nodeId && (
            <AddItem state={state} placement={adding.placement} onDone={() => setAdding(null)} defaultType={row.artifact.itemType === 'Heading' ? 'SystemReq' : row.artifact.itemType} alwaysOpen />
          )}
        </div>
      ))}
    </div>
  );
}

function Block({ state, row, onEdit, onAdd }: { state: DocumentState; row: DocumentRowView; onEdit: () => void; onAdd: (p: Placement) => void }) {
  const [, setParams] = useSearchParams();
  const a = row.artifact;
  const presentation = state.typesByKey.get(a.itemType)?.definition.presentation ?? 'requirement';
  const canEdit = state.canEditRow(row);
  const open = (tab?: string) => setParams((p) => {
    const n = new URLSearchParams(p);
    n.set('artifact', a.key);
    if (tab) n.set('tab', tab);
    else n.delete('tab');
    return n;
  });
  let body: React.ReactNode;
  if (presentation === 'heading') {
    const Tag = `h${Math.min(row.depth + 2, 5)}` as 'h2';
    body = (
      <Tag className="ld-heading">
        <span className="outline">{row.outline}</span> {a.title}
      </Tag>
    );
  } else if (presentation === 'text') {
    body = <div className="ld-text">{a.content?.content?.length ? <RichTextView doc={a.content} /> : <p>{a.title}</p>}</div>;
  } else {
    body = (
      <div className={`ld-req ${a.locked ? 'locked' : ''}`}>
        <div className="ld-req-head">
          <button className="key link" onClick={() => open()} title="Open details and history">
            {a.key}
          </button>
          <strong>{a.title}</strong>
          <span className="spacer" />
          {row.links.suspect > 0 && (
            <button className="badge suspect-badge" onClick={() => open('links')} title="Linked items changed since these links were last reviewed">
              ⚠ {row.links.suspect} suspect
            </button>
          )}
          {row.links.outgoing + row.links.incoming > 0 && (
            <button className="badge" onClick={() => open('links')} title={`${row.links.outgoing} upstream, ${row.links.incoming} downstream links`}>
              🔗 {row.links.outgoing + row.links.incoming}
            </button>
          )}
          {row.usageCount > 1 && <span className="badge" title="This artifact is reused in other documents">reused ×{row.usageCount}</span>}
          <PriorityBadge value={a.priority} />
          <span className="badge status">{a.status}</span>
          {a.locked && <span className="badge" title="Locked status: only admins can edit">🔒</span>}
        </div>
        <RichTextView doc={a.content} />
      </div>
    );
  }

  const move = (p: Placement | null, label: string) => p && void state.moveNodeWithUndo(row, p, label).catch(() => undefined);
  return (
    <div className={`ld-block depth-${Math.min(row.depth, 6)}`}>
      <div className="ld-body" onDoubleClick={canEdit ? onEdit : undefined}>
        {body}
      </div>
      <div className="ld-actions">
        {canEdit && <button onClick={onEdit}>Edit</button>}
        {state.can.create && (
          <>
            <button title="Add an item after this one (and after its children)" onClick={() => onAdd({ parentNodeId: row.parentNodeId, afterNodeId: row.nodeId })}>
              + After
            </button>
            {presentation === 'heading' && (
              <button
                title="Add a child at the end of this section"
                onClick={() => {
                  const kids = state.childrenOf(row.nodeId);
                  onAdd({ parentNodeId: row.nodeId, afterNodeId: kids.length ? kids[kids.length - 1]!.nodeId : null });
                }}
              >
                + Child
              </button>
            )}
          </>
        )}
        {state.can.edit && (
          <>
            <button title="Move up, within this same heading" disabled={!state.moves.up(row)} onClick={() => move(state.moves.up(row), `Move ${a.key} up`)}>
              ↑
            </button>
            <button title="Move down, within this same heading" disabled={!state.moves.down(row)} onClick={() => move(state.moves.down(row), `Move ${a.key} down`)}>
              ↓
            </button>
            <button
              title="Indent: make it a child of the item just above it"
              disabled={!state.moves.indent(row)}
              onClick={() => move(state.moves.indent(row), `Indent ${a.key}`)}
            >
              →
            </button>
            <button
              title="Outdent: move it out of its heading, placing it right after that heading"
              disabled={!state.moves.outdent(row)}
              onClick={() => move(state.moves.outdent(row), `Outdent ${a.key}`)}
            >
              ←
            </button>
            <RemoveButton state={state} row={row} />
          </>
        )}
        <button onClick={() => open()}>Details</button>
        <span className="muted small" title="Artifact version">
          v{a.versionNumber}
        </span>
      </div>
    </div>
  );
}

function RemoveButton({ state, row }: { state: DocumentState; row: DocumentRowView }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [del, setDel] = useState(false);
  const kids = state.childrenOf(row.nodeId).length;
  if (!open) return <button onClick={() => setOpen(true)}>Remove</button>;
  return (
    <form
      className="popover"
      onSubmit={(e) => {
        e.preventDefault();
        state.removeNode.mutate({ row, reason, deleteArtifacts: del });
        setOpen(false);
      }}
    >
      <p className="small">
        Remove {row.artifact.key} {kids ? `and the items under it ` : ''}from this document.
      </p>
      <p className="muted small">
        No other item is renumbered.{' '}
        {state.project.publishedAt
          ? `If you also delete ${row.artifact.key}, its ID is retired for good.`
          : "Until the project's first baseline, a deleted item does not keep its ID: the number is free again."}
      </p>
      <input autoFocus placeholder="Reason (required, goes to the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} />
      {state.can.deleteArtifacts && (
        <label className="small">
          <input type="checkbox" checked={del} onChange={(e) => setDel(e.target.checked)} /> Also delete artifacts not used in any other document
        </label>
      )}
      <div className="row">
        <button className="danger" disabled={!reason.trim()}>
          Remove
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function EditBlock({ state, row, onClose }: { state: DocumentState; row: DocumentRowView; onClose: () => void }) {
  const a = row.artifact;
  const type = state.typesByKey.get(a.itemType);
  const [title, setTitle] = useState(a.title);
  const [content, setContent] = useState<RichTextDoc>(a.content);
  const [status, setStatus] = useState(a.status);
  const [priority, setPriority] = useState<Priority | null>(a.priority ?? null);
  const [reason, setReason] = useState('');
  const isHeading = type?.definition.presentation === 'heading';
  const save = () => {
    void state
      .updateArtifactWithUndo(row, { title, content, status, ...(isHeading ? {} : { priority }), reason: reason.trim() || undefined }, `Edit ${a.key}`)
      .then(onClose)
      .catch(() => undefined);
  };
  return (
    <div className="ld-edit card">
      <div className="row">
        <span className="key">{a.key}</span>
        <input className="grow title-input" value={title} onChange={(e) => setTitle(e.target.value)} />
        {type && type.definition.statuses.length > 1 && (
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            {type.definition.statuses.map((s) => (
              <option key={s} value={s} disabled={type.definition.lockedStatuses.includes(s) && !state.can.editLocked && s !== a.status}>
                {s}
              </option>
            ))}
          </select>
        )}
        {!isHeading && <PrioritySelect value={priority} onChange={setPriority} />}
      </div>
      {!isHeading && <RichTextEditor value={content} onChange={setContent} autoFocus />}
      <div className="row">
        <input className="grow" placeholder="Change reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
        <button className="primary" onClick={save} disabled={!title.trim() || state.updateArtifact.isPending}>
          Save as v{a.versionNumber + 1}
        </button>
        <button onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}

function AddItem({
  state,
  placement,
  onDone,
  defaultType,
  alwaysOpen,
}: {
  state: DocumentState;
  placement: Placement;
  onDone: () => void;
  defaultType: string;
  alwaysOpen?: boolean;
}) {
  const types = state.itemTypes.data ?? [];
  const [mode, setMode] = useState<'new' | 'reuse'>('new');
  const [itemType, setItemType] = useState(types.some((t) => t.key === defaultType) ? defaultType : types[0]?.key ?? 'Heading');
  const [title, setTitle] = useState('');
  const [reuseKey, setReuseKey] = useState('');
  const [content, setContent] = useState<RichTextDoc>(EMPTY_DOC);
  const [priority, setPriority] = useState<Priority | null>(null);
  // Headings are just a title; every other type gets its statement written in the same step.
  const wantsText = state.typesByKey.get(itemType)?.definition.presentation !== 'heading';
  const nextKey = state.typesByKey.get(itemType)?.nextKey;
  const published = !!state.project.publishedAt;
  const typeName = (state.typesByKey.get(itemType)?.definition.name ?? 'item').toLowerCase();
  if (!alwaysOpen) return null;
  return (
    <form
      className="ld-add card"
      onSubmit={(e) => {
        e.preventDefault();
        state.addNode.mutate(
          mode === 'new'
            ? { placement, itemType, title: title.trim(), content: wantsText && richTextToPlain(content) ? content : undefined, priority: wantsText ? priority : null }
            : { placement, artifactKey: reuseKey.trim().toUpperCase() },
          { onSuccess: onDone },
        );
      }}
    >
      <div className="row">
        <select value={mode} onChange={(e) => setMode(e.target.value as 'new' | 'reuse')}>
          <option value="new">New item</option>
          <option value="reuse">Reuse existing artifact</option>
        </select>
        {mode === 'new' ? (
          <>
            <select value={itemType} onChange={(e) => setItemType(e.target.value)}>
              {types.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.definition.name} ({t.prefix})
                </option>
              ))}
            </select>
            <input autoFocus className="grow" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
            {wantsText && <PrioritySelect value={priority} onChange={setPriority} />}
          </>
        ) : (
          <input autoFocus className="grow" placeholder="Artifact key, e.g. SYS-0042" value={reuseKey} onChange={(e) => setReuseKey(e.target.value)} />
        )}
        {!(mode === 'new' && wantsText) && (
          <>
            <button className="primary" disabled={mode === 'new' ? !title.trim() : !reuseKey.trim()}>
              Add
            </button>
            <button type="button" onClick={onDone}>
              Cancel
            </button>
          </>
        )}
      </div>
      {mode === 'new' && nextKey && (
        <p className="muted small add-next-id">
          This {typeName} will get the ID <b>{nextKey}</b>. IDs are given by the tool and numbered per project.{' '}
          {published
            ? 'The project is published, so IDs are frozen and a deleted ID is never given out again.'
            : "Until the project's first baseline, an admin can still change IDs (item panel → Change ID)."}
        </p>
      )}
      {mode === 'new' && wantsText && (
        <>
          <RichTextEditor value={content} onChange={setContent} />
          <div className="row">
            <span className="muted small grow">Write the requirement statement, e.g. “The system shall …”. You can also leave it empty and add it later.</span>
            <button className="primary" disabled={!title.trim()}>
              Add
            </button>
            <button type="button" onClick={onDone}>
              Cancel
            </button>
          </div>
        </>
      )}
    </form>
  );
}

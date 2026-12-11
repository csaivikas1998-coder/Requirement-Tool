import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { BaselineVerifyView, DiffEntry, FieldChange, ProjectView, WordSegment } from '@rm/domain';
import { api } from '../api';
import { RichTextView } from '../components/RichText';
import { toast } from '../components/Toast';
import { Th, useColumnWidths } from '../components/ResizableColumns';

/** List, create, verify and compare the baselines of one document. */
export function BaselinesPage({ project }: { project: ProjectView }) {
  const { docId = '' } = useParams();
  const P = project.key;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const doc = useQuery({ queryKey: ['tree', P, docId], queryFn: () => api.tree(P, docId) });
  const list = useQuery({ queryKey: ['baselines', P, docId], queryFn: () => api.baselines(P, docId) });
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [verified, setVerified] = useState<Record<string, BaselineVerifyView>>({});
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('live');
  const create = useMutation({
    mutationFn: () => api.createBaseline(P, docId, { name: name.trim(), description: description.trim() || undefined }),
    onSuccess: () => {
      setName('');
      setDescription('');
      void qc.invalidateQueries({ queryKey: ['baselines', P, docId] });
      // The first baseline publishes the project and freezes IDs.
      void qc.invalidateQueries({ queryKey: ['project', P] });
      void qc.invalidateQueries({ queryKey: ['itemTypes', P] });
    },
    onError: (e: Error) => toast(e.message),
  });
  const verify = useMutation({
    mutationFn: (id: string) => api.verifyBaseline(P, id),
    onSuccess: (v, id) => setVerified((m) => ({ ...m, [id]: v })),
  });
  const items = list.data ?? [];
  const fromId = from || items[0]?.id || '';
  const cols = useColumnWidths(`rm.baselines.widths.${docId}`);

  return (
    <div className="page">
      <div className="crumbs">
        <Link to={`/p/${P}/d/${docId}`}>← {doc.data?.document.title ?? 'Document'}</Link>
      </div>
      <h1>Baselines</h1>
      <p className="muted small">
        A baseline is a frozen, read-only snapshot of this document: the exact version of every item, the order, and the links. It never changes,
        even when the document is edited or deleted, and its fingerprint (SHA-256) lets anyone check that.
      </p>
      {project.myPermissions.includes('baseline.create') && (
        <form
          className="card form-row wide"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <strong>Create a baseline of the current document</strong>
          {!project.publishedAt && (
            <p className="warn small">
              This is the project's first baseline, so it also <b>publishes</b> the project. From then on item IDs are frozen: an admin can no longer
              change them, new items continue the numbering, and the ID of any item deleted later is retired for good.
            </p>
          )}
          <div className="row">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. v1.0 or Design review 1" />
            <input className="grow" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Description (optional)" />
            <button className="primary" disabled={!name.trim() || create.isPending}>
              Create baseline
            </button>
          </div>
        </form>
      )}
      {items.length > 0 && (
        <div className="card row">
          <strong>Compare</strong>
          <select value={fromId} onChange={(e) => setFrom(e.target.value)}>
            {items.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <span className="muted">with</span>
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="live">Current document</option>
            {items.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <button className="primary" disabled={!fromId || fromId === to} onClick={() => navigate(`/p/${P}/d/${docId}/compare?from=${fromId}&to=${to}`)}>
            Show differences
          </button>
        </div>
      )}
      {items.length === 0 && list.isSuccess && <p className="muted">No baselines yet.</p>}
      {items.length > 0 && (
        <table className="grid">
          <thead>
            <tr>
              <Th id="name" cols={cols}>Name</Th>
              <Th id="created" cols={cols} width={170}>Created</Th>
              <Th id="by" cols={cols} width={120}>By</Th>
              <Th id="items" cols={cols} width={70}>Items</Th>
              <Th id="links" cols={cols} width={70}>Links</Th>
              <Th id="fingerprint" cols={cols} width={200}>Fingerprint</Th>
              <th />
            </tr>
          </thead>
          <tbody>
            {items.map((b) => (
              <tr key={b.id}>
                <td>
                  <Link to={`/p/${P}/b/${b.id}`}>
                    <strong>{b.name}</strong>
                  </Link>
                  {b.description && <div className="muted small">{b.description}</div>}
                </td>
                <td>{new Date(b.createdAt).toLocaleString()}</td>
                <td>{b.createdBy}</td>
                <td>{b.nodeCount}</td>
                <td>{b.linkCount}</td>
                <td className="mono small" title={b.snapshotHash}>
                  {b.snapshotHash.slice(0, 12)}…{' '}
                  {verified[b.id] && (verified[b.id]!.ok ? <span className="ok">✓ intact</span> : <span className="error">✗ does not match</span>)}
                </td>
                <td className="nowrap">
                  <Link to={`/p/${P}/b/${b.id}`}>View</Link> ·{' '}
                  <button className="link" onClick={() => verify.mutate(b.id)}>
                    Verify
                  </button>{' '}
                  · <Link to={`/p/${P}/d/${docId}/compare?from=${b.id}&to=live`}>Compare with current</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Read-only rendering of a baseline, exactly as it was frozen. */
export function BaselineViewPage({ project }: { project: ProjectView }) {
  const { baselineId = '' } = useParams();
  const P = project.key;
  const tree = useQuery({ queryKey: ['baselineTree', P, baselineId], queryFn: () => api.baselineTree(P, baselineId) });
  const types = useQuery({ queryKey: ['itemTypes', P], queryFn: () => api.itemTypes(P) });
  const verify = useMutation({ mutationFn: () => api.verifyBaseline(P, baselineId) });
  const pres = new Map((types.data ?? []).map((t) => [t.key, t.definition.presentation]));
  if (tree.error) return <p className="error page">{(tree.error as Error).message}</p>;
  if (!tree.data) return <p className="muted page">Loading…</p>;
  const b = tree.data.baseline;
  return (
    <div className="document-page">
      <div className="crumbs">
        <Link to={`/p/${P}/d/${b.documentId}/baselines`}>← Baselines of {b.documentTitle}</Link>
      </div>
      <div className="baseline-banner">
        <div>
          <strong>Baseline “{b.name}”</strong> of {b.documentTitle} · {new Date(b.createdAt).toLocaleString()} by {b.createdBy} · read-only
          {b.description && <div className="small">{b.description}</div>}
        </div>
        <div className="row">
          <span className="mono small" title={b.snapshotHash}>
            SHA-256 {b.snapshotHash.slice(0, 16)}…
          </span>
          <button onClick={() => verify.mutate()}>Verify</button>
          {verify.data && (verify.data.ok ? <span className="ok">✓ intact</span> : <span className="error">✗ does not match the stored fingerprint</span>)}
          <Link to={`/p/${P}/d/${b.documentId}/compare?from=${b.id}&to=live`}>Compare with current</Link>
        </div>
      </div>
      <div className="livedoc frozen">
        {tree.data.rows.map((r) => {
          const a = r.artifact;
          const p = pres.get(a.itemType) ?? 'requirement';
          if (p === 'heading') {
            const Tag = `h${Math.min(r.depth + 2, 5)}` as 'h2';
            return (
              <Tag key={r.nodeId} className="ld-heading">
                <span className="outline">{r.outline}</span> {a.title}
              </Tag>
            );
          }
          if (p === 'text') return <div key={r.nodeId} className="ld-text">{a.content?.content?.length ? <RichTextView doc={a.content} /> : <p>{a.title}</p>}</div>;
          return (
            <div key={r.nodeId} className="ld-req">
              <div className="ld-req-head">
                <span className="key">{a.key}</span>
                <strong>{a.title}</strong>
                <span className="spacer" />
                <span className="badge" title="The exact version frozen in this baseline">
                  v{a.versionNumber}
                </span>
                <span className="badge status">{a.status}</span>
              </div>
              <RichTextView doc={a.content} />
            </div>
          );
        })}
        {tree.data.rows.length === 0 && <p className="muted">The document was empty when this baseline was taken.</p>}
      </div>
    </div>
  );
}

function Words({ segs, side }: { segs: WordSegment[]; side: 'from' | 'to' }) {
  return (
    <>
      {segs.map((s, i) =>
        s.op === 'equal' ? (
          <span key={i}>{s.text}</span>
        ) : s.op === 'delete' && side === 'from' ? (
          <del key={i}>{s.text}</del>
        ) : s.op === 'insert' && side === 'to' ? (
          <ins key={i}>{s.text}</ins>
        ) : null,
      )}
    </>
  );
}

const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : Array.isArray(v) ? v.join(', ') : String(v));

function Side({ e, side }: { e: DiffEntry; side: 'from' | 'to' }) {
  const r = side === 'from' ? e.from : e.to;
  if (!r) return <td className="diff-cell empty" />;
  const title = e.changes.find((c) => c.field === 'title');
  const body = e.changes.find((c) => c.field === 'body');
  const other = e.changes.filter((c) => c.field !== 'title' && c.field !== 'body');
  const val = (c: FieldChange) => (side === 'from' ? c.from : c.to);
  return (
    <td className="diff-cell">
      <div className="diff-head">
        <span className="outline">{r.outline}</span> <span className="key">{r.key}</span> <span className="muted small">v{r.versionNumber}</span>
      </div>
      <div className="diff-title">{title?.words ? <Words segs={title.words} side={side} /> : r.title}</div>
      {(r.contentText || body) && (
        <div className="diff-body">
          {body?.words ? <Words segs={body.words} side={side} /> : r.contentText}
          {body?.formattingOnly && side === 'to' && <div className="muted small">(formatting changed)</div>}
        </div>
      )}
      {other.length > 0 && (
        <ul className="field-changes">
          {other.map((c) => (
            <li key={c.field}>
              {c.label}: <span className={side === 'from' ? 'was' : 'now'}>{show(val(c))}</span>
            </li>
          ))}
        </ul>
      )}
    </td>
  );
}

const KIND_LABEL: Record<string, string> = {
  added: 'Added',
  removed: 'Removed',
  modified: 'Changed',
  moved: 'Moved',
  'moved+modified': 'Moved and changed',
  unchanged: 'Unchanged',
};

/** Side-by-side comparison of two baselines, or a baseline and the current document. */
export function ComparePage({ project }: { project: ProjectView }) {
  const { docId = '' } = useParams();
  const [params] = useSearchParams();
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? 'live';
  const P = project.key;
  const diff = useQuery({ queryKey: ['diff', P, docId, from, to], queryFn: () => api.diff(P, docId, from, to), enabled: !!from });
  const [showUnchanged, setShowUnchanged] = useState(false);
  if (diff.error) return <p className="error page">{(diff.error as Error).message}</p>;
  if (!diff.data) return <p className="muted page">Loading…</p>;
  const d = diff.data;
  const entries = showUnchanged ? d.entries : d.entries.filter((e) => e.kind !== 'unchanged');
  const linkChanges = d.links.added.length + d.links.removed.length + d.links.changed.length;
  return (
    <div className="page">
      <div className="crumbs">
        <Link to={`/p/${P}/d/${docId}/baselines`}>← Baselines</Link>
      </div>
      <h1>
        Compare “{d.from.name}” with “{d.to.name}”
      </h1>
      <div className="row">
        <span className="pill added">{d.summary.added} added</span>
        <span className="pill removed">{d.summary.removed} removed</span>
        <span className="pill modified">{d.summary.modified} changed</span>
        <span className="pill moved">{d.summary.moved} moved</span>
        <span className="pill none">{d.summary.unchanged} unchanged</span>
        <span className="pill none">{linkChanges} link changes</span>
        <span className="spacer" />
        <label className="inline">
          <input type="checkbox" checked={showUnchanged} onChange={(e) => setShowUnchanged(e.target.checked)} /> Show unchanged items
        </label>
      </div>
      {entries.length === 0 ? (
        <p className="ok">No differences in the document’s items.</p>
      ) : (
        <table className="diff-table">
          <thead>
            <tr>
              <th>{d.from.name}</th>
              <th className="kind-col" />
              <th>{d.to.name}</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <Fragment key={e.artifactId}>
                <tr className={`diff-row k-${e.kind.replace('+', '-')}`}>
                  <Side e={e} side="from" />
                  <td className="kind-col">
                    <span className="kind">{KIND_LABEL[e.kind]}</span>
                    {e.modified && !e.semanticChange && <div className="muted small">no text change</div>}
                  </td>
                  <Side e={e} side="to" />
                </tr>
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
      {linkChanges > 0 && (
        <>
          <h3>Links</h3>
          <ul className="link-diff">
            {d.links.added.map((l) => (
              <li key={`a${l.linkId}`} className="now">
                + {l.sourceKey} {l.linkType} {l.targetKey}
              </li>
            ))}
            {d.links.removed.map((l) => (
              <li key={`r${l.linkId}`} className="was">
                − {l.sourceKey} {l.linkType} {l.targetKey}
              </li>
            ))}
            {d.links.changed.map((c) => (
              <li key={`c${c.to.linkId}`}>
                ~ {c.to.sourceKey} {c.to.linkType} {c.to.targetKey}: {c.from.isSuspect !== c.to.isSuspect ? (c.to.isSuspect ? 'became suspect' : 'reviewed, no longer suspect') : 'linked item versions changed'}{' '}
                <span className="muted small">
                  (v{c.from.sourceVersionNumber}→v{c.to.sourceVersionNumber}, v{c.from.targetVersionNumber}→v{c.to.targetVersionNumber})
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

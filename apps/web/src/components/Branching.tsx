import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { BranchState, ProjectView } from '@rm/domain';
import { api } from '../api';
import { Modal } from './Modal';
import { Th, useColumnWidths } from './ResizableColumns';

const STATE_LABEL: Record<BranchState, string> = {
  same: 'Same as origin',
  branch_changed: 'Changed here',
  origin_changed: 'Origin changed',
  both_changed: 'Changed on both sides',
  origin_deleted: 'Origin deleted',
};

/** The document as one variant sees it: read-only, renumbered, excluded items left out. */
export function VariantPreview({ project, docId, variantId }: { project: ProjectView; docId: string; variantId: string }) {
  const P = project.key;
  const t = useQuery({ queryKey: ['variantTree', P, docId, variantId], queryFn: () => api.variantTree(P, docId, variantId) });
  if (t.error) return <p className="error">{(t.error as Error).message}</p>;
  if (!t.data) return <p className="muted">Loading…</p>;
  return (
    <div className="livedoc">
      <p className="muted small">
        Read-only view of variant <strong>{t.data.variant.name}</strong> ({t.data.variant.features.join(', ')}). {t.data.excluded} item(s) left out. Switch back to "All items" to edit.
      </p>
      {t.data.variant.problems.length > 0 && <p className="warn small">This variant no longer fits the feature model: {t.data.variant.problems.join('; ')}</p>}
      {t.data.rows.map((r) => (
        <div key={r.nodeId} style={{ paddingLeft: r.depth * 18 }} className="ld-block">
          <span className="outline muted">{r.outline}</span>{' '}
          <Link to={`?artifact=${r.artifact.key}`} className="key">
            {r.artifact.key}
          </Link>{' '}
          <strong>{r.artifact.title}</strong> {r.artifact.applicability && <span className="applic">{r.artifact.applicability}</span>}
        </div>
      ))}
    </div>
  );
}

/** Copy a document (all of it, or one variant) into a new branch document. */
export function BranchDialog({ project, docId, docTitle, onClose }: { project: ProjectView; docId: string; docTitle: string; onClose: () => void }) {
  const P = project.key;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [title, setTitle] = useState(`${docTitle} (branch)`);
  const [variantId, setVariantId] = useState('');
  const [reason, setReason] = useState('');
  const variants = useQuery({ queryKey: ['variants', P], queryFn: () => api.variants(P) });
  const run = useMutation({
    mutationFn: () => api.branchDocument(P, docId, { title, variantId: variantId || undefined, reason: reason.trim() || undefined }),
    onSuccess: (d) => {
      void qc.invalidateQueries({ queryKey: ['documents', P] });
      onClose();
      navigate(`/p/${P}/d/${d.id}`);
    },
  });
  return (
    <Modal title="Branch this document" onClose={onClose}>
      <p className="muted small">
        Makes a new document with copies of these items (new IDs, links copied, status back to the first workflow step). Each copy remembers the exact version it came from,
        so later you can see what changed on either side and pull changes from the original.
      </p>
      <label className="field">
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="field">
        Copy
        <select value={variantId} onChange={(e) => setVariantId(e.target.value)}>
          <option value="">Every item</option>
          {variants.data?.map((v) => (
            <option key={v.id} value={v.id}>
              Only what variant "{v.name}" includes
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Reason (optional)
        <input value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <div className="row">
        <span className="spacer" />
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={!title.trim() || run.isPending} onClick={() => run.mutate()}>
          Create branch
        </button>
      </div>
      {run.isError && <p className="error small">{(run.error as Error).message}</p>}
    </Modal>
  );
}

/** For a branch document: per-item comparison with the origin, and pulling origin changes in. */
export function BranchStatusPanel({ project, docId }: { project: ProjectView; docId: string }) {
  const P = project.key;
  const qc = useQueryClient();
  const st = useQuery({ queryKey: ['branchStatus', P, docId], queryFn: () => api.branchStatus(P, docId) });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState(false);
  const cols = useColumnWidths(`rm.branch.widths.${P}`);
  const sync = useMutation({
    mutationFn: () => api.syncBranch(P, docId, [...picked]),
    onSuccess: () => {
      setPicked(new Set());
      void qc.invalidateQueries();
    },
  });
  if (!st.data?.origin) return null;
  const s = st.data;
  const pullable = s.items.filter((i) => i.state === 'origin_changed');
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="row">
        <span className="small">
          Branched from <Link to={`/p/${P}/d/${s.origin!.id}`}>{s.origin!.title}</Link>
          {s.branchedAt && ` on ${new Date(s.branchedAt).toLocaleDateString()}`}.{' '}
          {(Object.keys(STATE_LABEL) as BranchState[])
            .filter((k) => s.totals[k])
            .map((k) => `${s.totals[k]} ${STATE_LABEL[k].toLowerCase()}`)
            .join(', ')}
        </span>
        <span className="spacer" />
        <button onClick={() => setOpen(!open)}>{open ? 'Hide comparison' : 'Compare with origin'}</button>
      </div>
      {open && (
        <>
          <table className="grid">
            <thead>
              <tr>
                <Th id="pick" cols={cols} width={30}> </Th>
                <Th id="key" cols={cols} width={100}>Item</Th>
                <Th id="title" cols={cols}>Title</Th>
                <Th id="origin" cols={cols} width={100}>Origin</Th>
                <Th id="ver" cols={cols} width={110}>Copied from → now</Th>
                <Th id="state" cols={cols} width={170}>State</Th>
              </tr>
            </thead>
            <tbody>
              {s.items.map((i) => (
                <tr key={i.key}>
                  <td>
                    {i.state === 'origin_changed' && (
                      <input
                        type="checkbox"
                        checked={picked.has(i.key)}
                        onChange={(e) => {
                          const n = new Set(picked);
                          if (e.target.checked) n.add(i.key);
                          else n.delete(i.key);
                          setPicked(n);
                        }}
                      />
                    )}
                  </td>
                  <td>
                    <Link className="key" to={`?artifact=${i.key}`}>
                      {i.key}
                    </Link>
                  </td>
                  <td>{i.title}</td>
                  <td>
                    <Link className="key" to={`?artifact=${i.originKey}`}>
                      {i.originKey}
                    </Link>
                  </td>
                  <td className="small">
                    v{i.baseVersion} → v{i.originVersion}
                  </td>
                  <td className={`state-${i.state}`}>{STATE_LABEL[i.state]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {project.myPermissions.includes('document.branch') && pullable.length > 0 && (
            <div className="row">
              <button onClick={() => setPicked(new Set(pullable.map((i) => i.key)))}>Select all "origin changed"</button>
              <button className="primary" disabled={!picked.size || sync.isPending} onClick={() => sync.mutate()}>
                Pull {picked.size || ''} change{picked.size === 1 ? '' : 's'} from origin
              </button>
              <span className="muted small">Items changed on both sides are never overwritten: merge those by hand.</span>
            </div>
          )}
          {sync.data && <p className="ok small">Updated {sync.data.updated.join(', ') || 'nothing'}.</p>}
          {sync.isError && <p className="error small">{(sync.error as Error).message}</p>}
        </>
      )}
    </div>
  );
}

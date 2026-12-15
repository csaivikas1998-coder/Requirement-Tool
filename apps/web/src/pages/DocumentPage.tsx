import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { ProjectView } from '@rm/domain';
import { api } from '../api';
import { ExportDialog, ImportDialog } from '../components/Interchange';
import { BranchDialog, BranchStatusPanel, VariantPreview } from '../components/Branching';
import { useDocument } from '../useDocument';
import { DocumentView } from '../components/DocumentView';
import { GridView } from '../components/GridView';

export function DocumentPage({ project }: { project: ProjectView }) {
  const { docId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const mode = params.get('view') === 'grid' ? 'grid' : 'doc';
  const state = useDocument(project, docId);
  const variantId = params.get('variant') ?? '';
  const [dialog, setDialog] = useState<'export' | 'import' | 'branch' | null>(null);
  const variants = useQuery({ queryKey: ['variants', project.key], queryFn: () => api.variants(project.key) });
  const setVariant = (v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set('variant', v);
    else next.delete('variant');
    setParams(next);
  };
  const can = (perm: string) => project.myPermissions.includes(perm as never);
  const setMode = (m: 'doc' | 'grid') => {
    const next = new URLSearchParams(params);
    if (m === 'grid') next.set('view', 'grid');
    else next.delete('view');
    setParams(next);
  };

  if (state.tree.error) return <p className="error">{(state.tree.error as Error).message}</p>;
  if (!state.tree.data) return <p className="muted">Loading…</p>;
  const d = state.tree.data.document;
  return (
    <div className="document-page">
      <div className="doc-header">
        <div>
          <h1>{d.title}</h1>
          <span className="muted small">
            {state.rows.length} items · structure version {d.versionNumber}
          </span>
        </div>
        <div className="row">
        {state.can.edit && (
          <span className="row" role="group" aria-label="Undo and redo">
            <button
              onClick={() => void state.undo()}
              disabled={!state.canUndo}
              title={state.undoLabel ? `Undo: ${state.undoLabel} (Ctrl+Z)` : 'Nothing to undo yet (Ctrl+Z)'}
            >
              ↩ Undo
            </button>
            <button
              onClick={() => void state.redo()}
              disabled={!state.canRedo}
              title={state.redoLabel ? `Redo: ${state.redoLabel} (Ctrl+Y)` : 'Nothing to redo (Ctrl+Y)'}
            >
              ↪ Redo
            </button>
          </span>
        )}
        <button onClick={() => setDialog('export')} title="Download as ReqIF, Word or Excel">
          Export
        </button>
        {can('interchange.import') && (
          <button onClick={() => setDialog('import')} title="Update this document from a ReqIF, Word or Excel file">
            Import
          </button>
        )}
        {can('document.branch') && (
          <button onClick={() => setDialog('branch')} title="Copy this document (or one variant of it) for reuse">
            Branch
          </button>
        )}
        <Link className="button-link" to={`/p/${project.key}/d/${docId}/baselines`} title="Freeze, view and compare snapshots of this document">
          Baselines
        </Link>
        <div className="segmented" role="tablist">
          <button role="tab" aria-selected={mode === 'doc'} className={mode === 'doc' ? 'active' : ''} onClick={() => setMode('doc')}>
            Document
          </button>
          <button role="tab" aria-selected={mode === 'grid'} className={mode === 'grid' ? 'active' : ''} onClick={() => setMode('grid')}>
            Grid
          </button>
        </div>
        </div>
      </div>
      <BranchStatusPanel project={project} docId={docId} />
      {!!variants.data?.length && (
        <div className="variant-bar">
          <span className="muted">Variant</span>
          <select value={variantId} onChange={(e) => setVariant(e.target.value)}>
            <option value="">All items (edit)</option>
            {variants.data.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
          <Link className="small" to={`/p/${project.key}/variants`}>
            Manage features and variants
          </Link>
        </div>
      )}
      {variantId ? <VariantPreview project={project} docId={docId} variantId={variantId} /> : mode === 'doc' ? <DocumentView state={state} /> : <GridView state={state} docId={docId} />}
      {dialog === 'export' && <ExportDialog project={project} docId={docId} onClose={() => setDialog(null)} />}
      {dialog === 'import' && <ImportDialog project={project} docId={docId} onClose={() => setDialog(null)} />}
      {dialog === 'branch' && <BranchDialog project={project} docId={docId} docTitle={d.title} onClose={() => setDialog(null)} />}
    </div>
  );
}

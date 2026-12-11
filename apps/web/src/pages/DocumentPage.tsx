import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { ProjectView } from '@rm/domain';
import { useDocument } from '../useDocument';
import { DocumentView } from '../components/DocumentView';
import { GridView } from '../components/GridView';

export function DocumentPage({ project }: { project: ProjectView }) {
  const { docId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const mode = params.get('view') === 'grid' ? 'grid' : 'doc';
  const state = useDocument(project, docId);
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
      {mode === 'doc' ? <DocumentView state={state} /> : <GridView state={state} docId={docId} />}
    </div>
  );
}

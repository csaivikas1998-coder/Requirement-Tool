import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { EvidenceEntityType, ProjectView } from '@rm/domain';
import { api } from '../api';

/**
 * Supporting evidence links (design descriptions, ICDs, test reports, procedures):
 * a URL only, never the file itself. If the project has a Drive/SharePoint folder
 * configured, a link inside it is flagged so reviewers can trust where it lives.
 */
export function EvidencePanel({ project, entityType, entityId }: { project: ProjectView; entityType: EvidenceEntityType; entityId: string }) {
  const P = project.key;
  const qc = useQueryClient();
  const key = ['evidence', P, entityType, entityId];
  const list = useQuery({ queryKey: key, queryFn: () => api.evidence(P, entityType, entityId) });
  const connector = useQuery({ queryKey: ['evidenceConnector', P], queryFn: () => api.evidenceConnector(P) });
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [docType, setDocType] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api.createEvidence(P, { entityType, entityId, url: url.trim(), label: label.trim() || undefined, docType: docType.trim() || undefined }),
    onSuccess: () => {
      setUrl('');
      setLabel('');
      setDocType('');
      setError(null);
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (e: Error) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteEvidence(P, id, 'removed'),
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
  });
  const canCreate = project.myPermissions.includes('evidence.create');
  const canDelete = project.myPermissions.includes('evidence.delete');

  return (
    <div>
      {connector.data && (
        <p className="muted small">
          Configured evidence folder ({connector.data.provider === 'google_drive' ? 'Google Drive' : 'SharePoint'}): {connector.data.displayName || connector.data.folderUrl}
        </p>
      )}
      <ul className="history">
        {list.data?.map((e) => (
          <li key={e.id}>
            <a href={e.url} target="_blank" rel="noreferrer">
              {e.label || e.url}
            </a>
            {e.docType && <span className="badge small"> {e.docType}</span>}
            {connector.data && (e.inConfiguredFolder ? <span className="badge small"> in folder</span> : <span className="warn small"> outside configured folder</span>)}
            <div className="small muted">
              added by {e.createdBy.username}, {new Date(e.createdAt).toLocaleDateString()}
            </div>
            {canDelete && (
              <button className="link small" onClick={() => remove.mutate(e.id)}>
                Remove
              </button>
            )}
          </li>
        ))}
        {list.data?.length === 0 && <li className="muted small">No supporting evidence linked yet.</li>}
      </ul>
      {canCreate && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            if (url.trim()) create.mutate();
          }}
        >
          <div className="row">
            <input className="grow" placeholder="https://… link to the design doc, ICD, test report or procedure" value={url} onChange={(e) => setUrl(e.target.value)} />
          </div>
          <div className="row">
            <input placeholder="Label (optional)" value={label} onChange={(e) => setLabel(e.target.value)} />
            <input placeholder="Type, e.g. Test Report (optional)" value={docType} onChange={(e) => setDocType(e.target.value)} />
            <button className="primary" disabled={!url.trim()}>
              Add evidence link
            </button>
          </div>
          {error && <p className="error small">{error}</p>}
        </form>
      )}
    </div>
  );
}

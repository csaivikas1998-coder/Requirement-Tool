import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { EvidenceProvider, ProjectView } from '@rm/domain';
import { api } from '../api';

export function SettingsPage({ project }: { project: ProjectView }) {
  const P = project.key;
  const qc = useQueryClient();
  const manage = project.myPermissions.includes('project.manage');
  const connector = useQuery({ queryKey: ['evidenceConnector', P], queryFn: () => api.evidenceConnector(P) });
  const [provider, setProvider] = useState<EvidenceProvider>('google_drive');
  const [folderUrl, setFolderUrl] = useState('');
  const [displayName, setDisplayName] = useState('');
  const save = useMutation({
    mutationFn: () => api.setEvidenceConnector(P, { provider, folderUrl, displayName: displayName || undefined }),
    onSuccess: (c) => {
      qc.setQueryData(['evidenceConnector', P], c);
      setFolderUrl('');
      setDisplayName('');
    },
  });

  if (!manage) return <p className="error">Only project admins can view settings.</p>;

  return (
    <div className="page narrow">
      <h1>Project settings</h1>
      <h3>Evidence folder</h3>
      <p className="muted small">
        Connect a Google Drive or SharePoint folder where supporting evidence documents (design descriptions, ICDs, test
        reports, procedures) live. Requirements and baselines can then link to a document in that folder (the link URL is
        stored, never the file itself), and the app shows whether a given link falls inside the configured folder.
      </p>
      {connector.data ? (
        <p className="small">
          Currently: <strong>{connector.data.displayName ?? connector.data.provider}</strong> (
          {connector.data.provider === 'google_drive' ? 'Google Drive' : 'SharePoint'}) —{' '}
          <a href={connector.data.folderUrl} target="_blank" rel="noreferrer">
            {connector.data.folderUrl}
          </a>
        </p>
      ) : (
        <p className="muted small">No evidence folder configured yet.</p>
      )}
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          if (folderUrl.trim()) save.mutate();
        }}
      >
        <div className="row">
          <select value={provider} onChange={(e) => setProvider(e.target.value as EvidenceProvider)}>
            <option value="google_drive">Google Drive</option>
            <option value="sharepoint">SharePoint</option>
          </select>
          <input className="grow" placeholder="Folder URL" value={folderUrl} onChange={(e) => setFolderUrl(e.target.value)} />
          <input placeholder="Display name (optional)" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          <button className="primary" disabled={!folderUrl.trim() || save.isPending}>
            Save
          </button>
        </div>
        {save.isError && <p className="error small">{(save.error as Error).message}</p>}
      </form>
    </div>
  );
}

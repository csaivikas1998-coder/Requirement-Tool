import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { EMPTY_DOC, richTextToPlain, type ProjectView, type RichTextDoc } from '@rm/domain';
import { RichTextEditor } from '../components/RichText';
import { api } from '../api';

export function ArtifactsPage({ project }: { project: ProjectView }) {
  const P = project.key;
  const [, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [itemType, setItemType] = useState('');
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const types = useQuery({ queryKey: ['itemTypes', P], queryFn: () => api.itemTypes(P) });
  const list = useQuery({ queryKey: ['artifacts', P, q, itemType, includeDeleted], queryFn: () => api.artifacts(P, { q, itemType, includeDeleted }) });
  const qc = useQueryClient();
  const retired = useQuery({ queryKey: ['retired', P, includeDeleted], queryFn: () => api.retiredKeys(P), enabled: !!project.publishedAt });
  const [newType, setNewType] = useState('SystemReq');
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState<RichTextDoc>(EMPTY_DOC);
  const [editorKey, setEditorKey] = useState(0);
  const create = useMutation({
    mutationFn: () => api.createArtifact(P, { itemType: newType, title: newTitle, content: richTextToPlain(newContent) ? newContent : undefined }),
    onSuccess: (a) => {
      setNewTitle('');
      setNewContent(EMPTY_DOC);
      setEditorKey((k) => k + 1);
      void qc.invalidateQueries({ queryKey: ['artifacts', P] });
      void qc.invalidateQueries({ queryKey: ['itemTypes', P] });
      setParams({ artifact: a.key });
    },
  });

  return (
    <div className="page">
      <h1>All artifacts</h1>
      <p className="muted small">
        {project.publishedAt
          ? `Published ${new Date(project.publishedAt).toLocaleDateString()} (first baseline): IDs are frozen. Retired IDs, never given out again: ${retired.data?.keys.length ? retired.data.keys.join(', ') : 'none yet'}.`
          : "Not published yet: until the project's first baseline, an admin can change IDs (item panel → Change ID), and a deleted item's ID is free again."}
      </p>
      <div className="row">
        <input className="grow" placeholder="Search by ID or text" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={itemType} onChange={(e) => setItemType(e.target.value)}>
          <option value="">All types</option>
          {types.data?.map((t) => (
            <option key={t.key} value={t.key}>
              {t.definition.name}
            </option>
          ))}
        </select>
        <label className="small">
          <input type="checkbox" checked={includeDeleted} onChange={(e) => setIncludeDeleted(e.target.checked)} /> Include deleted
        </label>
      </div>
      <table className="grid">
        <thead>
          <tr>
            <th>ID</th>
            <th>Title</th>
            <th>Type</th>
            <th>Status</th>
            <th>Ver.</th>
          </tr>
        </thead>
        <tbody>
          {list.data?.items.map((a) => (
            <tr key={a.id} className={a.deletedAt ? 'deleted' : ''}>
              <td>
                <button className="key link" onClick={() => setParams({ artifact: a.key })}>
                  {a.key}
                </button>
              </td>
              <td>{a.title}</td>
              <td>{a.itemType}</td>
              <td>{a.deletedAt ? 'deleted' : a.status}</td>
              <td>{a.versionNumber}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.data && <p className="muted small">{list.data.total} artifacts</p>}
      {project.myPermissions.includes('artifact.create') && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <div className="row">
          <strong>New artifact</strong>
          <select value={newType} onChange={(e) => setNewType(e.target.value)}>
            {types.data?.map((t) => (
              <option key={t.key} value={t.key}>
                {t.definition.name}
              </option>
            ))}
          </select>
          <input className="grow" placeholder="Title" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
          <button className="primary" disabled={!newTitle.trim()}>
            Create
          </button>
          </div>
          <RichTextEditor key={editorKey} value={newContent} onChange={setNewContent} />
        </form>
      )}
    </div>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { EMPTY_DOC, richTextToPlain, type ArtifactView, type Priority, type ProjectView, type RichTextDoc } from '@rm/domain';
import { RichTextEditor } from '../components/RichText';
import { api } from '../api';
import { Th, useColumnWidths } from '../components/ResizableColumns';
import { PriorityBadge, PrioritySelect } from '../components/Priority';

export function ArtifactsPage({ project }: { project: ProjectView }) {
  const P = project.key;
  const cols = useColumnWidths(`rm.artifacts.widths.${P}`);
  const [, setParams] = useSearchParams();
  const [viewResults, setViewResults] = useState<ArtifactView[] | null>(null);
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
  const [newPriority, setNewPriority] = useState<Priority | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const create = useMutation({
    mutationFn: () => api.createArtifact(P, { itemType: newType, title: newTitle, content: richTextToPlain(newContent) ? newContent : undefined, priority: newPriority ?? undefined }),
    onSuccess: (a) => {
      setNewTitle('');
      setNewContent(EMPTY_DOC);
      setNewPriority(null);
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
      <SavedViewsBar project={project} onResults={setViewResults} onClear={() => setViewResults(null)} />
      {viewResults && (
        <p className="muted small">
          Showing {viewResults.length} result(s) from the selected saved view.{' '}
          <button className="link" onClick={() => setViewResults(null)}>
            Clear
          </button>
        </p>
      )}
      <table className="grid">
        <thead>
          <tr>
            <Th id="id" cols={cols} width={110}>ID</Th>
            <Th id="title" cols={cols}>Title</Th>
            <Th id="type" cols={cols} width={150}>Type</Th>
            <Th id="status" cols={cols} width={110}>Status</Th>
            <Th id="priority" cols={cols} width={90}>Priority</Th>
            <Th id="ver" cols={cols} width={70}>Ver.</Th>
          </tr>
        </thead>
        <tbody>
          {(viewResults ?? list.data?.items ?? []).map((a) => (
            <tr key={a.id} className={a.deletedAt ? 'deleted' : ''}>
              <td>
                <button className="key link" onClick={() => setParams({ artifact: a.key })}>
                  {a.key}
                </button>
              </td>
              <td>{a.title}</td>
              <td>{a.itemType}</td>
              <td>{a.deletedAt ? 'deleted' : a.status}</td>
              <td>
                <PriorityBadge value={a.priority} />
              </td>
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
          <PrioritySelect value={newPriority} onChange={setNewPriority} />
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

/** Lets a user pick a saved view (project-wide only here) and apply its query client-side, and create new ones. */
function SavedViewsBar({
  project,
  onResults,
  onClear,
}: {
  project: ProjectView;
  onResults: (items: ArtifactView[]) => void;
  onClear: () => void;
}) {
  const P = project.key;
  const qc = useQueryClient();
  const views = useQuery({ queryKey: ['savedViews', P, 'project'], queryFn: () => api.savedViews(P, null) });
  const [selected, setSelected] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [visibility, setVisibility] = useState<'private' | 'project'>('private');
  const [queryError, setQueryError] = useState<string | null>(null);

  const apply = useMutation({
    mutationFn: (id: string) => api.viewResults(P, id),
    onSuccess: onResults,
  });
  const create = useMutation({
    mutationFn: async () => {
      const v = await api.validateQuery(P, query);
      if (!v.ok) throw new Error(v.error ?? 'invalid query');
      return api.createSavedView(P, { name, query, visibility });
    },
    onSuccess: () => {
      setShowCreate(false);
      setName('');
      setQuery('');
      setQueryError(null);
      void qc.invalidateQueries({ queryKey: ['savedViews', P] });
    },
    onError: (e) => setQueryError((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteSavedView(P, id),
    onSuccess: () => {
      setSelected('');
      onClear();
      void qc.invalidateQueries({ queryKey: ['savedViews', P] });
    },
  });

  return (
    <div className="row">
      <label className="small">
        Saved view:{' '}
        <select
          value={selected}
          onChange={(e) => {
            const id = e.target.value;
            setSelected(id);
            if (id) apply.mutate(id);
            else onClear();
          }}
        >
          <option value="">(none)</option>
          {views.data?.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
              {v.visibility === 'project' ? ' (shared)' : ''}
            </option>
          ))}
        </select>
      </label>
      {selected && (
        <button className="link" onClick={() => remove.mutate(selected)}>
          Delete view
        </button>
      )}
      <button className="link" onClick={() => setShowCreate((s) => !s)}>
        {showCreate ? 'Cancel' : '+ New saved view'}
      </button>
      {showCreate && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && query.trim()) create.mutate();
          }}
        >
          <div className="row">
            <input placeholder="View name" value={name} onChange={(e) => setName(e.target.value)} />
            <input
              className="grow"
              placeholder='Query, e.g. status = "Draft" AND priority = "High"'
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {project.myPermissions.includes('view.manage_project') && (
              <select value={visibility} onChange={(e) => setVisibility(e.target.value as 'private' | 'project')}>
                <option value="private">Just me</option>
                <option value="project">Whole project</option>
              </select>
            )}
            <button className="primary" disabled={!name.trim() || !query.trim() || create.isPending}>
              Save view
            </button>
          </div>
          <p className="muted small">
            Fields: key, itemType, title, text, status, priority, locked, suspect, deleted, attr.&lt;key&gt;. Operators: =, !=,
            &lt;, &lt;=, &gt;, &gt;=, ~ (contains), IN (...), AND, OR, NOT, parentheses.
          </p>
          {queryError && <p className="error small">{queryError}</p>}
        </form>
      )}
    </div>
  );
}

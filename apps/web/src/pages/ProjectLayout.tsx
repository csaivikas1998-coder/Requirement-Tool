import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { NavLink, Route, Routes, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { ProjectView } from '@rm/domain';
import { api } from '../api';
import { ArtifactPanel } from '../components/ArtifactPanel';
import { DocumentPage } from './DocumentPage';
import { ArtifactsPage } from './ArtifactsPage';
import { MembersPage } from './MembersPage';
import { ItemTypesPage } from './ItemTypesPage';
import { AuditPage } from './AuditPage';
import { TraceabilityPage } from './TraceabilityPage';
import { BaselinesPage, BaselineViewPage, ComparePage } from './BaselinesPage';

export function ProjectLayout() {
  const { projectKey = '' } = useParams();
  const project = useQuery({ queryKey: ['project', projectKey], queryFn: () => api.project(projectKey) });
  const [params] = useSearchParams();
  const selected = params.get('artifact');

  if (project.error) return <p className="error">{(project.error as Error).message}</p>;
  if (!project.data) return <p className="muted">Loading…</p>;
  return (
    <div className="project">
      <Sidebar project={project.data} />
      <section className="project-main">
        <Routes>
          <Route index element={<ArtifactsPage project={project.data} />} />
          <Route path="d/:docId" element={<DocumentPage project={project.data} />} />
          <Route path="d/:docId/baselines" element={<BaselinesPage project={project.data} />} />
          <Route path="d/:docId/compare" element={<ComparePage project={project.data} />} />
          <Route path="b/:baselineId" element={<BaselineViewPage project={project.data} />} />
          <Route path="traceability" element={<TraceabilityPage project={project.data} />} />
          <Route path="members" element={<MembersPage project={project.data} />} />
          <Route path="types" element={<ItemTypesPage project={project.data} />} />
          <Route path="audit" element={<AuditPage project={project.data} />} />
        </Routes>
      </section>
      {selected && <ArtifactPanel project={project.data} artifactKey={selected} />}
    </div>
  );
}

function Sidebar({ project }: { project: ProjectView }) {
  const docs = useQuery({ queryKey: ['documents', project.key], queryFn: () => api.documents(project.key) });
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const canCreate = project.myPermissions.includes('document.create');
  const create = useMutation({
    mutationFn: () => api.createDocument(project.key, { title }),
    onSuccess: (d) => {
      setTitle('');
      void qc.invalidateQueries({ queryKey: ['documents', project.key] });
      navigate(`/p/${project.key}/d/${d.id}`);
    },
  });
  const base = `/p/${project.key}`;
  return (
    <nav className="sidebar">
      <div className="project-name">
        <span className="key">{project.key}</span>
        <div>{project.name}</div>
        <span className="badge">{project.myRole}</span>
      </div>
      <h3>Documents</h3>
      <ul className="nav">
        {docs.data?.map((d) => (
          <li key={d.id}>
            <NavLink to={`${base}/d/${d.id}`}>{d.title}</NavLink>
          </li>
        ))}
        {docs.data?.length === 0 && <li className="muted small">No documents yet</li>}
      </ul>
      {canCreate && (
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) create.mutate();
          }}
        >
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New document title" />
          <button disabled={!title.trim()}>Add</button>
        </form>
      )}
      <h3>Project</h3>
      <ul className="nav">
        <li>
          <NavLink end to={base}>
            All artifacts
          </NavLink>
        </li>
        <li>
          <NavLink to={`${base}/traceability`}>Traceability</NavLink>
        </li>
        <li>
          <NavLink to={`${base}/types`}>Item types</NavLink>
        </li>
        <li>
          <NavLink to={`${base}/members`}>Members</NavLink>
        </li>
        <li>
          <NavLink to={`${base}/audit`}>Audit log</NavLink>
        </li>
      </ul>
    </nav>
  );
}

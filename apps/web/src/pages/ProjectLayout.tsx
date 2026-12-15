import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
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
import { CompliancePage } from './CompliancePage';
import { SettingsPage } from './SettingsPage';
import { TestRunPage, TestRunsPage } from './TestRunsPage';
import { VariantsPage } from './VariantsPage';
import { IntegrationsPage } from './IntegrationsPage';
import { ImportDialog } from '../components/Interchange';

export function ProjectLayout() {
  const { projectKey = '' } = useParams();
  const project = useQuery({ queryKey: ['project', projectKey], queryFn: () => api.project(projectKey) });
  const [params] = useSearchParams();
  const selected = params.get('artifact');

  if (project.error) return <p className="error">{(project.error as Error).message}</p>;
  if (!project.data) return <p className="muted">Loading…</p>;
  return (
    <div className="project">
      <ResizableSidebar>
        <Sidebar project={project.data} />
      </ResizableSidebar>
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
          <Route path="compliance" element={<CompliancePage project={project.data} />} />
          <Route path="settings" element={<SettingsPage project={project.data} />} />
          <Route path="test-runs" element={<TestRunsPage project={project.data} />} />
          <Route path="test-runs/:runId" element={<TestRunPage project={project.data} />} />
          <Route path="variants" element={<VariantsPage project={project.data} />} />
          <Route path="integrations" element={<IntegrationsPage project={project.data} />} />
        </Routes>
      </section>
      {selected && <ArtifactPanel project={project.data} artifactKey={selected} />}
    </div>
  );
}

const SIDEBAR_KEY = 'rm.sidebar.width';
const SIDEBAR_DEFAULT = 240;
const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 560;
const clampWidth = (w: number) => Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w)));

/** Wraps the project sidebar with a drag handle on its right edge. The width is kept in localStorage. */
function ResizableSidebar({ children }: { children: React.ReactNode }) {
  const [width, setWidth] = useState(() => {
    const v = Number(localStorage.getItem(SIDEBAR_KEY));
    return v ? clampWidth(v) : SIDEBAR_DEFAULT;
  });
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; w: number } | null>(null);

  const save = useCallback((w: number) => {
    setWidth(w);
    if (w === SIDEBAR_DEFAULT) localStorage.removeItem(SIDEBAR_KEY);
    else localStorage.setItem(SIDEBAR_KEY, String(w));
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => {
      if (start.current) setWidth(clampWidth(start.current.w + e.clientX - start.current.x));
    };
    const up = (e: PointerEvent) => {
      if (start.current) save(clampWidth(start.current.w + e.clientX - start.current.x));
      start.current = null;
      setDragging(false);
    };
    document.body.classList.add('resizing-sidebar');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      document.body.classList.remove('resizing-sidebar');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, [dragging, save]);

  return (
    <div className="sidebar-wrap" style={{ width }}>
      {children}
      <div
        className={`sidebar-resizer${dragging ? ' active' : ''}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        aria-valuenow={width}
        tabIndex={0}
        title="Drag to resize. Double-click to reset."
        onPointerDown={(e) => {
          e.preventDefault();
          start.current = { x: e.clientX, w: width };
          setDragging(true);
        }}
        onDoubleClick={() => save(SIDEBAR_DEFAULT)}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 40 : 10;
          if (e.key === 'ArrowLeft') save(clampWidth(width - step));
          else if (e.key === 'ArrowRight') save(clampWidth(width + step));
          else return;
          e.preventDefault();
        }}
      />
    </div>
  );
}

function Sidebar({ project }: { project: ProjectView }) {
  const docs = useQuery({ queryKey: ['documents', project.key], queryFn: () => api.documents(project.key) });
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [importing, setImporting] = useState(false);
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
      {project.myPermissions.includes('interchange.import') && (
        <button className="link small" onClick={() => setImporting(true)} title="Make a document from a ReqIF, Word or Excel file">
          Import from ReqIF, Word or Excel…
        </button>
      )}
      {importing && <ImportDialog project={project} onClose={() => setImporting(false)} />}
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
          <NavLink to={`${base}/test-runs`}>Test runs</NavLink>
        </li>
        <li>
          <NavLink to={`${base}/variants`}>Features &amp; variants</NavLink>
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
        <li>
          <NavLink to={`${base}/compliance`}>Reviews &amp; baseline sets</NavLink>
        </li>
        {project.myPermissions.includes('project.manage') && (
          <li>
            <NavLink to={`${base}/settings`}>Settings</NavLink>
          </li>
        )}
        {project.myPermissions.includes('integration.manage') && (
          <li>
            <NavLink to={`${base}/integrations`}>Integrations</NavLink>
          </li>
        )}
      </ul>
    </nav>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { ProjectView } from '@rm/domain';
import { api } from '../api';

export function ProjectsPage() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState('');
  const list = (projects.data ?? []).filter((p) => `${p.key} ${p.name} ${p.description ?? ''}`.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <div className="page home">
      <div className="page-head">
        <div>
          <h1>Projects</h1>
          {projects.data && <p className="muted small">{projects.data.length} project{projects.data.length === 1 ? '' : 's'} you are a member of</p>}
        </div>
        <span className="spacer" />
        {projects.data && projects.data.length > 3 && (
          <input className="search" placeholder="Filter projects" value={filter} onChange={(e) => setFilter(e.target.value)} />
        )}
        <button className="primary" onClick={() => setCreating(true)}>
          + New project
        </button>
      </div>
      {projects.isLoading && <p className="muted">Loading…</p>}
      {projects.data?.length === 0 && (
        <p className="muted">You are not a member of any project yet. Create one, or ask a project admin to add you.</p>
      )}
      <div className="project-grid">
        {list.map((p) => (
          <ProjectCard key={p.id} p={p} />
        ))}
        <button className="project-card add" onClick={() => setCreating(true)}>
          <span className="plus">+</span>
          New project
        </button>
      </div>
      {creating && (
        <Modal title="New project" onClose={() => setCreating(false)}>
          <NewProjectForm onCancel={() => setCreating(false)} />
        </Modal>
      )}
    </div>
  );
}

function Status({ p }: { p: ProjectView }) {
  return p.publishedAt ? (
    <span className="badge status published" title={`First baseline ${fmtDate(p.publishedAt)}; IDs are frozen`}>
      Published
    </span>
  ) : (
    <span className="badge" title="No baseline yet; an admin can still change IDs">
      Draft
    </span>
  );
}

function ProjectCard({ p }: { p: ProjectView }) {
  return (
    <Link to={`/p/${p.key}`} className="project-card">
      <div className="row tight">
        <span className="key">{p.key}</span>
        <span className="spacer" />
        <Status p={p} />
      </div>
      <div className="title">{p.name}</div>
      <div className="desc muted small">{p.description || 'No description'}</div>
      <div className="row tight foot muted small">
        <span>Created {fmtDate(p.createdAt)}</span>
        <span className="spacer" />
        <span className="badge">{p.myRole}</span>
      </div>
    </Link>
  );
}

function NewProjectForm({ onCancel }: { onCancel: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState({ key: '', name: '', description: '' });
  const create = useMutation({
    mutationFn: () => api.createProject({ key: form.key, name: form.name, description: form.description.trim() || undefined }),
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['projects'] });
      navigate(`/p/${p.key}`);
    },
  });
  return (
    <form
      className="form-row new-project"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <label>
        Key
        <input autoFocus value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value.toUpperCase() })} placeholder="BRAKE" maxLength={16} />
      </label>
      <label>
        Name
        <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Brake controller" />
      </label>
      <label>
        Description (optional)
        <textarea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
      </label>
      {create.error && <p className="error small">{(create.error as Error).message}</p>}
      <div className="row">
        <button className="primary" disabled={!form.key || !form.name || create.isPending}>
          Create
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <p className="muted small">
        The key is permanent. New projects start with standard item types (Heading, Information, Stakeholder/System/Software requirement, Test case, Risk, Change
        request).
      </p>
    </form>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title}>
        <div className="row">
          <h2>{title}</h2>
          <span className="spacer" />
          <button className="link" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

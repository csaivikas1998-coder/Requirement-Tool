import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';

export function ProjectsPage() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState({ key: '', name: '' });
  const create = useMutation({
    mutationFn: () => api.createProject({ key: form.key, name: form.name }),
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['projects'] });
      navigate(`/p/${p.key}`);
    },
  });

  return (
    <div className="page narrow">
      <h1>Projects</h1>
      {projects.isLoading && <p className="muted">Loading…</p>}
      {projects.data?.length === 0 && <p className="muted">You are not a member of any project yet. Create one below, or ask a project admin to add you.</p>}
      <ul className="list">
        {projects.data?.map((p) => (
          <li key={p.id}>
            <Link to={`/p/${p.key}`}>
              <span className="key">{p.key}</span> {p.name}
            </Link>
            <span className="badge">{p.myRole}</span>
          </li>
        ))}
      </ul>
      <form
        className="card form-row"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <h2>New project</h2>
        <label>
          Key
          <input value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value.toUpperCase() })} placeholder="BRAKE" maxLength={16} />
        </label>
        <label>
          Name
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Brake controller" />
        </label>
        <button className="primary" disabled={!form.key || !form.name || create.isPending}>
          Create
        </button>
        <p className="muted small">The key is permanent. New projects start with standard item types (Heading, Information, Stakeholder/System/Software requirement, Test case, Risk, Change request).</p>
      </form>
    </div>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ItemTypeView, ProjectView } from '@rm/domain';
import { api } from '../api';
import { getToken } from '../auth';

async function send(method: string, path: string, body: unknown, ifMatch?: number) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${await getToken()}` };
  if (ifMatch !== undefined) headers['If-Match'] = `"${ifMatch}"`;
  const r = await fetch(path, { method, headers, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(`${data.error?.message ?? r.statusText}${Array.isArray(data.error?.details) ? `: ${data.error.details.map((d: unknown) => (typeof d === 'string' ? d : JSON.stringify(d))).join('; ')}` : ''}`);
  return data;
}

/**
 * Custom schemas. Phase 1 edits the definition as JSON; the server enforces the
 * "only grow" rule so existing data always stays valid.
 */
export function ItemTypesPage({ project }: { project: ProjectView }) {
  const P = project.key;
  const types = useQuery({ queryKey: ['itemTypes', P], queryFn: () => api.itemTypes(P) });
  const manage = project.myPermissions.includes('project.manage');
  const [creating, setCreating] = useState(false);
  return (
    <div className="page">
      <h1>Item types</h1>
      <p className="muted small">
        Each type has a fixed ID prefix. Schemas can only grow: you can add attributes, statuses and enum options, or retire an attribute, but never remove or retype one,
        so every historical version stays valid. Semantic attributes count towards the content hash used for change detection.
      </p>
      {types.data?.map((t) => <TypeCard key={t.id} project={project} type={t} manage={manage} />)}
      {manage && (creating ? <NewType project={project} onDone={() => setCreating(false)} /> : <button onClick={() => setCreating(true)}>New item type</button>)}
    </div>
  );
}

function TypeCard({ project, type, manage }: { project: ProjectView; type: ItemTypeView; manage: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async () => send('PATCH', `/api/v1/projects/${project.key}/item-types/${type.key}`, { definition: JSON.parse(text) }, type.schemaVersion),
    onSuccess: () => {
      setEditing(false);
      void qc.invalidateQueries({ queryKey: ['itemTypes', project.key] });
    },
    onError: (e: Error) => setError(e.message),
  });
  const d = type.definition;
  return (
    <div className="card">
      <div className="row">
        <span className="key">{type.prefix}</span>
        <strong>{d.name}</strong>
        <span className="muted small">
          {type.key} · {d.presentation} · schema v{type.schemaVersion}
        </span>
        <span className="spacer" />
        {manage && !editing && (
          <button
            onClick={() => {
              setText(JSON.stringify(d, null, 2));
              setError(null);
              setEditing(true);
            }}
          >
            Edit schema
          </button>
        )}
      </div>
      <div className="small">
        Statuses: {d.statuses.map((s) => (d.lockedStatuses.includes(s) ? `${s} 🔒` : s)).join(' → ')}
      </div>
      {d.attributes.length > 0 && (
        <table className="grid small">
          <tbody>
            {d.attributes.map((a) => (
              <tr key={a.key} className={a.retired ? 'deleted' : ''}>
                <td className="mono">{a.key}</td>
                <td>{a.label}</td>
                <td>
                  {a.type}
                  {a.options ? ` (${a.options.join(', ')})` : ''}
                </td>
                <td>{a.required ? 'required' : ''}</td>
                <td>{a.semantic ? 'semantic' : 'non-semantic'}</td>
                <td>{a.retired ? 'retired' : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing && (
        <div>
          <textarea className="json" rows={18} value={text} onChange={(e) => setText(e.target.value)} />
          {error && <p className="error">{error}</p>}
          <div className="row">
            <button
              className="primary"
              onClick={() => {
                try {
                  JSON.parse(text);
                  save.mutate();
                } catch {
                  setError('Not valid JSON');
                }
              }}
            >
              Save as schema v{type.schemaVersion + 1}
            </button>
            <button onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

const TEMPLATE = {
  key: 'Hazard',
  prefix: 'HAZ',
  definition: {
    name: 'Hazard',
    presentation: 'requirement',
    statuses: ['Open', 'Analysed', 'Closed'],
    initialStatus: 'Open',
    lockedStatuses: ['Closed'],
    attributes: [{ key: 'severity', label: 'Severity', type: 'enum', options: ['S0', 'S1', 'S2', 'S3'], required: false, semantic: true }],
  },
};

function NewType({ project, onDone }: { project: ProjectView; onDone: () => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState(JSON.stringify(TEMPLATE, null, 2));
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: async () => send('POST', `/api/v1/projects/${project.key}/item-types`, JSON.parse(text)),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['itemTypes', project.key] });
      onDone();
    },
    onError: (e: Error) => setError(e.message),
  });
  return (
    <div className="card">
      <h3>New item type</h3>
      <textarea className="json" rows={18} value={text} onChange={(e) => setText(e.target.value)} />
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button className="primary" onClick={() => create.mutate()}>
          Create
        </button>
        <button onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

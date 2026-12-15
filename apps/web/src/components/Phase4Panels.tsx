import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { EXTERNAL_REF_KINDS, parseApplicability, featuresIn, type ArtifactView, type ExternalRefKind, type ProjectView } from '@rm/domain';
import { api } from '../api';

const resultClass = (r: string) => `result-${r.replace(/ /g, '-')}`;

/** Which variants include this item: an applicability rule over feature keys. */
export function ApplicabilityField({ project, artifact }: { project: ProjectView; artifact: ArtifactView }) {
  const P = project.key;
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [rule, setRule] = useState(artifact.applicability ?? '');
  const features = useQuery({ queryKey: ['features', P], queryFn: () => api.features(P), enabled: editing });
  let problem: string | null = null;
  if (editing && rule.trim()) {
    try {
      const known = new Set((features.data ?? []).map((f) => f.key));
      const unknown = [...featuresIn(parseApplicability(rule))].filter((k) => features.data && !known.has(k));
      if (unknown.length) problem = `unknown feature${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`;
    } catch (e) {
      problem = (e as Error).message;
    }
  }
  const save = useMutation({
    mutationFn: () => api.updateArtifact(P, artifact.key, artifact.versionNumber, { applicability: rule.trim() || null }),
    onSuccess: (a) => {
      qc.setQueryData(['artifact', P, artifact.key], a);
      void qc.invalidateQueries({ queryKey: ['tree', P] });
      void qc.invalidateQueries({ queryKey: ['variantTree', P] });
      setEditing(false);
    },
  });
  const canEdit = project.myPermissions.includes('artifact.edit') && !artifact.deletedAt;
  if (!editing)
    return (
      <span>
        {artifact.applicability ? <span className="applic">{artifact.applicability}</span> : <span className="muted">all variants</span>}{' '}
        {canEdit && (
          <button
            className="link small"
            onClick={() => {
              setRule(artifact.applicability ?? '');
              setEditing(true);
            }}
          >
            edit
          </button>
        )}
      </span>
    );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem) save.mutate();
      }}
    >
      <input className="mono" autoFocus style={{ width: '100%' }} placeholder="e.g. ACC AND NOT Trailer (empty = all variants)" value={rule} onChange={(e) => setRule(e.target.value)} />
      {features.data && <div className="muted small">Features: {features.data.filter((f) => !f.retired).map((f) => f.key).join(', ') || 'none yet'}</div>}
      {problem && <div className="error small">{problem}</div>}
      <div className="row">
        <button type="button" onClick={() => setEditing(false)}>
          Cancel
        </button>
        <button className="primary" disabled={!!problem || save.isPending}>
          Save
        </button>
      </div>
      {save.isError && <div className="error small">{(save.error as Error).message}</div>}
    </form>
  );
}

/** V&V: test results recorded for this item, or for the tests linked to it. */
export function VerificationTab({ project, artifactKey }: { project: ProjectView; artifactKey: string }) {
  const P = project.key;
  const v = useQuery({ queryKey: ['verification', P, artifactKey], queryFn: () => api.verification(P, artifactKey) });
  if (v.error) return <p className="error">{(v.error as Error).message}</p>;
  if (!v.data) return <p className="muted">Loading…</p>;
  const d = v.data;
  return (
    <div>
      <p>
        Overall: <strong className={resultClass(d.rollup)}>{d.rollup}</strong>
      </p>
      {d.results.length > 0 && (
        <>
          <h3>Results of this test</h3>
          <ul className="small">
            {d.results.map((e) => (
              <li key={e.result.id}>
                <span className={resultClass(e.result.result)}>{e.result.result}</span> in{' '}
                <Link to={`/p/${P}/test-runs/${e.run.number}`}>
                  run #{e.run.number} {e.run.name}
                </Link>{' '}
                on v{e.result.testedVersionNumber}, {new Date(e.result.recordedAt).toLocaleString()}
                {e.stale && <span className="suspect-flag"> ⚠ test changed since</span>}
                {e.result.notes && <div className="muted">{e.result.notes}</div>}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>Linked tests</h3>
      {d.linkedTests.length ? (
        <ul className="small">
          {d.linkedTests.map((t) => (
            <li key={t.testCase.key}>
              <Link className="key" to={`?artifact=${t.testCase.key}&tab=verification`}>
                {t.testCase.key}
              </Link>{' '}
              {t.testCase.title} <span className="muted">({t.linkType})</span>:{' '}
              {t.latest ? (
                <>
                  <span className={resultClass(t.latest.result.result)}>{t.latest.result.result}</span>{' '}
                  <Link to={`/p/${P}/test-runs/${t.latest.run.number}`}>run #{t.latest.run.number}</Link>
                  {t.latest.stale && <span className="suspect-flag"> ⚠ out of date</span>}
                </>
              ) : (
                <span className="muted">not run</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">No test cases are linked to this item.</p>
      )}
    </div>
  );
}

/** Commits, pull requests, builds and issues that mention this item. */
export function CodeTab({ project, artifactKey }: { project: ProjectView; artifactKey: string }) {
  const P = project.key;
  const qc = useQueryClient();
  const refs = useQuery({ queryKey: ['externalRefs', P, artifactKey], queryFn: () => api.externalRefs(P, artifactKey) });
  const [kind, setKind] = useState<ExternalRefKind>('commit');
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const refresh = () => void qc.invalidateQueries({ queryKey: ['externalRefs', P, artifactKey] });
  const add = useMutation({
    mutationFn: () => api.createExternalRef(P, { artifactKey, kind, url, title: title || undefined }),
    onSuccess: () => {
      setUrl('');
      setTitle('');
      refresh();
    },
  });
  const del = useMutation({ mutationFn: (id: string) => api.deleteExternalRef(P, id, 'Removed in the side panel'), onSuccess: refresh });
  return (
    <div>
      <p className="muted small">Filled in automatically from Git commits and pull requests that mention {artifactKey}, once a project admin sets up the Git integration.</p>
      {refs.data?.length ? (
        <ul className="small">
          {refs.data.map((r) => (
            <li key={r.id}>
              <span className="badge">{r.kind.replace('_', ' ')}</span>{' '}
              <a href={r.url} target="_blank" rel="noreferrer">
                {r.title ?? r.ref ?? r.url}
              </a>{' '}
              {r.ref && r.title && <span className="mono muted">{r.ref.slice(0, 10)}</span>}{' '}
              <span className="muted">
                via {r.source}, {new Date(r.createdAt).toLocaleDateString()}
              </span>{' '}
              {project.myPermissions.includes('external_ref.delete') && (
                <button className="link small" onClick={() => del.mutate(r.id)}>
                  remove
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">Nothing yet.</p>
      )}
      {project.myPermissions.includes('external_ref.create') && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (url.trim()) add.mutate();
          }}
        >
          <div className="row">
            <select value={kind} onChange={(e) => setKind(e.target.value as ExternalRefKind)}>
              {EXTERNAL_REF_KINDS.map((k) => (
                <option key={k} value={k}>
                  {k.replace('_', ' ')}
                </option>
              ))}
            </select>
            <input className="grow" placeholder="URL" value={url} onChange={(e) => setUrl(e.target.value)} />
          </div>
          <div className="row">
            <input className="grow" placeholder="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} />
            <button className="primary" disabled={!url.trim() || add.isPending}>
              Add
            </button>
          </div>
          {add.isError && <p className="error small">{(add.error as Error).message}</p>}
        </form>
      )}
    </div>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { ProjectView } from '@rm/domain';
import { api } from '../api';
import { RichTextView } from './RichText';
import { ImpactTab, LinksTab, useTraceRefresh } from './Traceability';

/** Side panel: one artifact's current state, attributes, where it is used, full version history and audit trail. */
export function ArtifactPanel({ project, artifactKey }: { project: ProjectView; artifactKey: string }) {
  const P = project.key;
  const [params, setParams] = useSearchParams();
  const urlTab = params.get('tab');
  const qc = useQueryClient();
  const refreshTrace = useTraceRefresh(P);
  const artifact = useQuery({ queryKey: ['artifact', P, artifactKey], queryFn: () => api.artifact(P, artifactKey) });
  const versions = useQuery({ queryKey: ['versions', P, artifactKey, artifact.data?.versionNumber], queryFn: () => api.versions(P, artifactKey), enabled: !!artifact.data });
  const audit = useQuery({ queryKey: ['audit', P, 'artifact', artifactKey, artifact.data?.versionNumber], queryFn: () => api.audit(P, { entityType: 'artifact', entityId: artifactKey }), enabled: !!artifact.data });
  const [tab, setTab] = useState<'details' | 'links' | 'impact' | 'history' | 'audit'>('details');
  useEffect(() => {
    if (urlTab === 'links' || urlTab === 'impact' || urlTab === 'history' || urlTab === 'audit' || urlTab === 'details') setTab(urlTab);
  }, [urlTab, artifactKey]);
  const linkInfo = useQuery({ queryKey: ['artifactLinks', P, artifactKey], queryFn: () => api.artifactLinks(P, artifactKey), enabled: !!artifact.data });
  const linkCount = (linkInfo.data?.outgoing.length ?? 0) + (linkInfo.data?.incoming.length ?? 0);
  const suspectCount = [...(linkInfo.data?.outgoing ?? []), ...(linkInfo.data?.incoming ?? [])].filter((l) => l.isSuspect).length;
  const [expanded, setExpanded] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const del = useMutation({
    mutationFn: () => api.deleteArtifact(P, artifactKey, reason),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['artifact', P, artifactKey] });
      void qc.invalidateQueries({ queryKey: ['artifacts', P] });
      refreshTrace();
    },
  });
  const close = () =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      n.delete('artifact');
      n.delete('tab');
      return n;
    });

  const a = artifact.data;
  return (
    <aside className="panel">
      <div className="panel-head">
        <span className="key">{artifactKey}</span>
        <span className="spacer" />
        <button className="link" onClick={close} aria-label="Close">
          ✕
        </button>
      </div>
      {artifact.error && <p className="error">{(artifact.error as Error).message}</p>}
      {a && (
        <>
          <h2>{a.title}</h2>
          {a.deletedAt && <p className="warn">Deleted {new Date(a.deletedAt).toLocaleString()}. The ID stays reserved and its history is kept. IDs are never reused, and other items are not renumbered.</p>}
          <div className="tabs">
            {(['details', 'links', 'impact', 'history', 'audit'] as const).map((t) => (
              <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
                {t === 'details' ? (
                  'Details'
                ) : t === 'links' ? (
                  <>
                    Links ({linkCount}){suspectCount > 0 && <span className="suspect-flag"> ⚠{suspectCount}</span>}
                  </>
                ) : t === 'impact' ? (
                  'Impact'
                ) : t === 'history' ? (
                  `History (${a.versionNumber})`
                ) : (
                  'Audit'
                )}
              </button>
            ))}
          </div>
          {tab === 'details' && (
            <div>
              <dl className="props">
                <dt>Type</dt>
                <dd>{a.itemType}</dd>
                <dt>Status</dt>
                <dd>
                  {a.status} {a.locked && '🔒'}
                </dd>
                <dt>Priority</dt>
                <dd>{a.priority ?? '—'}</dd>
                <dt>Version</dt>
                <dd>
                  v{a.versionNumber} by {a.createdBy.username}, {new Date(a.createdAt).toLocaleString()}
                </dd>
                <dt>Content hash</dt>
                <dd className="mono small" title="SHA-256 of title, body and semantic attributes">
                  {a.contentHash.slice(0, 16)}…
                </dd>
                <dt>URI</dt>
                <dd className="mono small">{a.uri}</dd>
                {Object.entries(a.attributes).map(([k, v]) => (
                  <span key={k} style={{ display: 'contents' }}>
                    <dt>{k}</dt>
                    <dd>{Array.isArray(v) ? v.join(', ') : String(v)}</dd>
                  </span>
                ))}
              </dl>
              <h3>Text</h3>
              <RichTextView doc={a.content} />
              <h3>Used in</h3>
              {a.documents?.length ? (
                <ul>
                  {a.documents.map((d) => (
                    <li key={d.id}>
                      <Link to={`/p/${P}/d/${d.id}?artifact=${a.key}`}>{d.title}</Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted small">Not placed in any document.</p>
              )}
              {!a.deletedAt && project.myPermissions.includes('artifact.delete') && !a.documents?.length && (
                <form
                  className="danger-zone"
                  onSubmit={(e) => {
                    e.preventDefault();
                    del.mutate();
                  }}
                >
                  <p className="muted small">The ID {a.key} stays reserved after deletion: it is never given to another item, and no other item is renumbered.</p>
                  <input placeholder="Reason for deletion" value={reason} onChange={(e) => setReason(e.target.value)} />
                  <button className="danger" disabled={!reason.trim()}>
                    Delete artifact
                  </button>
                </form>
              )}
            </div>
          )}
          {tab === 'links' && <LinksTab project={project} artifactKey={artifactKey} />}
          {tab === 'impact' && <ImpactTab project={project} artifactKey={artifactKey} />}
          {tab === 'history' && (
            <ol className="history">
              {versions.data?.map((v) => (
                <li key={v.id}>
                  <button className="link" onClick={() => setExpanded(expanded === v.versionNumber ? null : v.versionNumber)}>
                    v{v.versionNumber}
                  </button>{' '}
                  {new Date(v.createdAt).toLocaleString()} · {v.createdBy.username} · {v.status}
                  {v.changeReason && <div className="small muted">“{v.changeReason}”</div>}
                  {expanded === v.versionNumber && (
                    <div className="card small">
                      <strong>{v.title}</strong>
                      <RichTextView doc={v.content} />
                      <div className="mono small">hash {v.contentHash.slice(0, 16)}… · schema v{v.itemTypeSchemaVersion}</div>
                      {Object.keys(v.attributes).length > 0 && <pre className="small">{JSON.stringify(v.attributes, null, 2)}</pre>}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
          {tab === 'audit' && (
            <ul className="history">
              {audit.data?.items.map((e) => (
                <li key={e.id}>
                  <strong>{e.action}</strong> · {e.actor.username} · {new Date(e.occurredAt).toLocaleString()}
                  {e.reason && <div className="small muted">“{e.reason}”</div>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </aside>
  );
}

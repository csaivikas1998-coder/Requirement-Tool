import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { ItemTypeDefinition, ProjectView, SignatureMeaning } from '@rm/domain';
import { api, ApiError } from '../api';
import { RichTextView } from './RichText';
import { PriorityBadge } from './Priority';
import { ImpactTab, LinksTab, useTraceRefresh } from './Traceability';
import { CommentsPanel } from './Comments';
import { EvidencePanel } from './Evidence';
import { SignButton, SignatureList } from './Sign';
import { ApplicabilityField, CodeTab, VerificationTab } from './Phase4Panels';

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
  const TABS = ['details', 'links', 'impact', 'verification', 'code', 'history', 'audit', 'comments', 'evidence'] as const;
  const [tab, setTab] = useState<(typeof TABS)[number]>('details');
  useEffect(() => {
    if ((TABS as readonly string[]).includes(urlTab ?? '')) setTab(urlTab as (typeof TABS)[number]);
  }, [urlTab, artifactKey]);
  const linkInfo = useQuery({ queryKey: ['artifactLinks', P, artifactKey], queryFn: () => api.artifactLinks(P, artifactKey), enabled: !!artifact.data });
  const linkCount = (linkInfo.data?.outgoing.length ?? 0) + (linkInfo.data?.incoming.length ?? 0);
  const suspectCount = [...(linkInfo.data?.outgoing ?? []), ...(linkInfo.data?.incoming ?? [])].filter((l) => l.isSuspect).length;
  const [expanded, setExpanded] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const itemTypes = useQuery({ queryKey: ['itemTypes', P], queryFn: () => api.itemTypes(P) });
  const itemType = itemTypes.data?.find((t) => t.key === artifact.data?.itemType);
  const signatures = useQuery({
    queryKey: ['signatures', P, 'artifact_version', artifact.data?.versionNumber],
    queryFn: () => api.versions(P, artifactKey).then((vs) => api.signatures(P, 'artifact_version', vs.find((v) => v.versionNumber === artifact.data!.versionNumber)!.id)),
    enabled: !!artifact.data,
  });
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
          {a.deletedAt && (
            <p className="warn">
              Deleted {new Date(a.deletedAt).toLocaleString()}. Its history is kept, and other items were not renumbered.{' '}
              {project.publishedAt ? 'The project is published, so this ID is retired and will never be given to another item.' : 'The project is not published yet, so this item no longer holds its ID: the number is free again.'}
            </p>
          )}
          <div className="tabs">
            {TABS.map((t) => (
              <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
                {t === 'details' ? (
                  'Details'
                ) : t === 'links' ? (
                  <>
                    Links ({linkCount}){suspectCount > 0 && <span className="suspect-flag"> ⚠{suspectCount}</span>}
                  </>
                ) : t === 'impact' ? (
                  'Impact'
                ) : t === 'verification' ? (
                  'Tests'
                ) : t === 'code' ? (
                  'Code & CI'
                ) : t === 'history' ? (
                  `History (${a.versionNumber})`
                ) : t === 'audit' ? (
                  'Audit'
                ) : t === 'comments' ? (
                  'Comments'
                ) : (
                  'Evidence'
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
                <dd>
                  <PriorityBadge value={a.priority} showNone />
                </dd>
                <dt title="Which product variants include this item">Variants</dt>
                <dd>
                  <ApplicabilityField key={`${a.key}-${a.versionNumber}`} project={project} artifact={a} />
                </dd>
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
              {itemType && !a.deletedAt && (
                <WorkflowControl project={project} artifactKey={a.key} status={a.status} versionNumber={a.versionNumber} itemType={itemType.definition} />
              )}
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
              {!a.deletedAt && <RenumberForm key={a.key} project={project} artifactKey={a.key} />}
              {!a.deletedAt && project.myPermissions.includes('artifact.delete') && !a.documents?.length && (
                <form
                  className="danger-zone"
                  onSubmit={(e) => {
                    e.preventDefault();
                    del.mutate();
                  }}
                >
                  <p className="muted small">
                    No other item is renumbered.{' '}
                    {project.publishedAt
                      ? `The project is published, so ${a.key} is retired after deletion and never given to another item.`
                      : `Until the project's first baseline, a deleted item does not keep its ID: the number is free again.`}
                  </p>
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
          {tab === 'verification' && <VerificationTab project={project} artifactKey={artifactKey} />}
          {tab === 'code' && <CodeTab project={project} artifactKey={artifactKey} />}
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
          {tab === 'comments' && <CommentsPanel project={project} entityType="artifact" entityId={a.artifactId} />}
          {tab === 'evidence' && (
            <div>
              <EvidencePanel project={project} entityType="artifact" entityId={a.artifactId} />
              <h3>Signatures</h3>
              <SignatureList signatures={signatures.data} />
            </div>
          )}
        </>
      )}
    </aside>
  );
}

/** Section 4.3: move an artifact along its (optionally configured) workflow, signing when required. */
function WorkflowControl({
  project,
  artifactKey,
  status,
  versionNumber,
  itemType,
}: {
  project: ProjectView;
  artifactKey: string;
  status: string;
  versionNumber: number;
  itemType: ItemTypeDefinition;
}) {
  const P = project.key;
  const qc = useQueryClient();
  const [next, setNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const options = itemType.transitions.length
    ? itemType.transitions.filter((t) => t.from === status).map((t) => t.to)
    : itemType.statuses.filter((s) => s !== status);
  const entryRule = next ? itemType.entryRules[next] : undefined;
  const refresh = () => {
    for (const k of ['artifact', 'artifacts', 'tree', 'signatures', 'audit']) void qc.invalidateQueries({ queryKey: [k, P] });
    setNext('');
    setError(null);
  };
  const move = useMutation({
    mutationFn: (signature?: { reauthToken: string; meaning: SignatureMeaning; comment?: string }) =>
      api.updateArtifact(P, artifactKey, versionNumber, { status: next, signature }),
    onSuccess: refresh,
    onError: (e: Error) => setError(e.message),
  });
  if (options.length === 0) return null;
  return (
    <div className="card small">
      <strong>Workflow</strong>
      <div className="row">
        <select value={next} onChange={(e) => setNext(e.target.value)}>
          <option value="">Move to…</option>
          {options.map((s) => (
            <option key={s} value={s}>
              {s}
              {itemType.entryRules[s]?.requireSignature ? ` (needs ${itemType.entryRules[s]!.requireSignature} signature)` : ''}
            </option>
          ))}
        </select>
        {next && !entryRule?.requireSignature && (
          <button className="primary" disabled={move.isPending} onClick={() => move.mutate(undefined)}>
            Move to {next}
          </button>
        )}
      </div>
      {next && entryRule?.requireSignature && (
        <SignButton
          meaning={entryRule.requireSignature}
          label={`Move to ${next} & sign`}
          onSign={async (reauthToken, comment) => {
            await move.mutateAsync({ reauthToken, meaning: entryRule.requireSignature!, comment });
          }}
        />
      )}
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

/** Change an item's ID: admins only, until the project's first baseline. */
function RenumberForm({ project, artifactKey }: { project: ProjectView; artifactKey: string }) {
  const P = project.key;
  const qc = useQueryClient();
  const [, setParams] = useSearchParams();
  const [open, setOpen] = useState(false);
  const [newKey, setNewKey] = useState(artifactKey);
  const [reason, setReason] = useState('');
  const go = useMutation({
    mutationFn: () => api.renumberArtifact(P, artifactKey, newKey.trim().toUpperCase(), reason.trim()),
    onSuccess: (a) => {
      setOpen(false);
      for (const k of ['tree', 'artifacts', 'itemTypes', 'artifact', 'links', 'artifactLinks', 'coverage', 'matrix', 'audit']) void qc.invalidateQueries({ queryKey: [k, P] });
      setParams((p) => {
        const n = new URLSearchParams(p);
        n.set('artifact', a.key);
        return n;
      });
    },
  });
  if (project.publishedAt) {
    return <p className="muted small">IDs are frozen: the project was published with its first baseline on {new Date(project.publishedAt).toLocaleDateString()}.</p>;
  }
  if (!project.myPermissions.includes('artifact.renumber')) {
    return <p className="muted small">Until the project's first baseline, a project admin can change this ID.</p>;
  }
  if (!open) {
    return (
      <p className="small">
        <button onClick={() => setOpen(true)}>Change ID</button> <span className="muted">Possible until the project's first baseline.</span>
      </p>
    );
  }
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        go.mutate();
      }}
    >
      <p className="small">
        Give {artifactKey} a new number. The prefix stays the same, and no other item may already have the new ID. The item keeps its history, links
        and places in documents. The change is recorded in the audit log.
      </p>
      <div className="row">
        <input value={newKey} onChange={(e) => setNewKey(e.target.value)} placeholder="e.g. SYS-0001" />
        <input className="grow" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (required, goes to the audit log)" />
      </div>
      {go.error && <RenumberError project={project} error={go.error} />}
      <div className="row">
        <button className="primary" disabled={!reason.trim() || !newKey.trim() || newKey.trim().toUpperCase() === artifactKey || go.isPending}>
          Change ID
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

interface Holder {
  key: string;
  title: string;
  status: string;
  documents: { id: string; title: string }[];
}

/** A failed Change ID. When the ID is taken, link straight to the item that has it. */
function RenumberError({ project, error }: { project: ProjectView; error: Error }) {
  const holder = error instanceof ApiError ? (error.details as { holder?: Holder } | undefined)?.holder : undefined;
  if (!holder) return <p className="error small">{error.message}</p>;
  const P = project.key;
  return (
    <div className="error small">
      <p>
        {holder.key} is already used by <b>{holder.title}</b> ({holder.status}).{' '}
        {holder.documents.length ? 'It is in ' : 'It is not placed in any document: it was probably removed from a document but not deleted.'}
        {holder.documents.map((d, i) => (
          <span key={d.id}>
            {i > 0 && ', '}
            <Link to={`/p/${P}/d/${d.id}?artifact=${holder.key}`}>{d.title}</Link>
          </span>
        ))}
      </p>
      <p>
        <Link to={`/p/${P}?artifact=${holder.key}`}>Open {holder.key}</Link> to delete it (before the first baseline a deleted item frees its ID) or give it
        another ID, then try again.
      </p>
    </div>
  );
}

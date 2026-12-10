import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ProjectView } from '@rm/domain';
import { api } from '../api';
import { SignButton, SignatureList } from '../components/Sign';
import { CommentsPanel } from '../components/Comments';

/** Section 3.6 (Baseline Sets) and Section 4.3 (Review Packages): configuration management & reviews. */
export function CompliancePage({ project }: { project: ProjectView }) {
  return (
    <div className="page">
      <h1>Reviews & baseline sets</h1>
      <BaselineSetsSection project={project} />
      <ReviewPackagesSection project={project} />
    </div>
  );
}

function BaselineSetsSection({ project }: { project: ProjectView }) {
  const P = project.key;
  const qc = useQueryClient();
  const sets = useQuery({ queryKey: ['baselineSets', P], queryFn: () => api.baselineSets(P) });
  const docs = useQuery({ queryKey: ['documents', P], queryFn: () => api.documents(P) });
  const [docId, setDocId] = useState('');
  const baselines = useQuery({ queryKey: ['baselines', P, docId], queryFn: () => api.baselines(P, docId), enabled: !!docId });
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<Record<string, string>>({}); // documentId -> baselineId
  const [expanded, setExpanded] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api.createBaselineSet(P, { name, baselineIds: Object.values(picked) }),
    onSuccess: () => {
      setName('');
      setPicked({});
      void qc.invalidateQueries({ queryKey: ['baselineSets', P] });
    },
  });

  return (
    <section>
      <h2>Baseline sets</h2>
      <p className="muted small">Group one baseline per document into a frozen configuration (e.g. System Spec v2.0 + Software Spec v1.4 + Test Plan v1.2).</p>
      {sets.data?.map((s) => (
        <div className="card" key={s.id}>
          <div className="row">
            <strong>{s.name}</strong>
            <span className="muted small">
              {s.members.length} baseline(s) · created by {s.createdBy.username}, {new Date(s.createdAt).toLocaleDateString()}
            </span>
            <span className="spacer" />
            <button onClick={() => setExpanded(expanded === s.id ? null : s.id)}>{expanded === s.id ? 'Hide' : 'Details'}</button>
          </div>
          {expanded === s.id && (
            <div>
              <ul>
                {s.members.map((m) => (
                  <li key={m.baselineId}>
                    {m.documentTitle} → {m.baselineName} (hash {m.snapshotHash.slice(0, 12)}…)
                  </li>
                ))}
              </ul>
              {project.myPermissions.includes('signature.create') && (
                <SignBaselineSet projectKey={P} id={s.id} onSigned={() => void qc.invalidateQueries({ queryKey: ['signatures', P] })} />
              )}
              <SignatureListFor projectKey={P} entityId={s.id} />
              <h4>Comments</h4>
              <CommentsPanel project={project} entityType="baseline" entityId={s.id} />
            </div>
          )}
        </div>
      ))}
      {project.myPermissions.includes('baseline_set.create') && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && Object.keys(picked).length) create.mutate();
          }}
        >
          <h3>New baseline set</h3>
          <div className="row">
            <input className="grow" placeholder="Name, e.g. Release config 1.0" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="row">
            <select value={docId} onChange={(e) => setDocId(e.target.value)}>
              <option value="">Pick a document…</option>
              {docs.data?.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
            {docId && (
              <select value={picked[docId] ?? ''} onChange={(e) => setPicked((p) => ({ ...p, [docId]: e.target.value }))}>
                <option value="">Pick a baseline…</option>
                {baselines.data?.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          {Object.keys(picked).length > 0 && (
            <p className="small muted">
              Chosen: {Object.entries(picked).map(([d, b]) => `${docs.data?.find((x) => x.id === d)?.title} → ${baselines.data?.find((x) => x.id === b)?.name ?? b}`).join(', ')}
            </p>
          )}
          <button className="primary" disabled={!name.trim() || Object.keys(picked).length === 0}>
            Create baseline set
          </button>
        </form>
      )}
    </section>
  );
}

function SignBaselineSet({ projectKey, id, onSigned }: { projectKey: string; id: string; onSigned: () => void }) {
  const sign = useMutation({
    mutationFn: (args: { reauthToken: string; meaning: 'Reviewed' | 'Approved' | 'Verified'; comment?: string }) => api.signBaselineSet(projectKey, id, args),
    onSuccess: onSigned,
  });
  return <SignButton meaning="Approved" label="Sign this configuration (Approved)" onSign={async (reauthToken, comment) => { await sign.mutateAsync({ reauthToken, meaning: 'Approved', comment }); }} />;
}

function SignatureListFor({ projectKey, entityId }: { projectKey: string; entityId: string }) {
  const sigs = useQuery({ queryKey: ['signatures', projectKey, 'baseline_set', entityId], queryFn: () => api.signatures(projectKey, 'baseline_set', entityId) });
  return (
    <>
      <h4>Signatures</h4>
      <SignatureList signatures={sigs.data} />
    </>
  );
}

function ReviewPackagesSection({ project }: { project: ProjectView }) {
  const P = project.key;
  const qc = useQueryClient();
  const packages = useQuery({ queryKey: ['reviewPackages', P], queryFn: () => api.reviewPackages(P) });
  const docs = useQuery({ queryKey: ['documents', P], queryFn: () => api.documents(P) });
  const members = useQuery({ queryKey: ['members', P], queryFn: () => api.members(P) });
  const [name, setName] = useState('');
  const [docIds, setDocIds] = useState<string[]>([]);
  const [reviewers, setReviewers] = useState<string[]>([]);
  const create = useMutation({
    mutationFn: () => api.createReviewPackage(P, { name, documentIds: docIds, reviewerUsernames: reviewers }),
    onSuccess: () => {
      setName('');
      setDocIds([]);
      setReviewers([]);
      void qc.invalidateQueries({ queryKey: ['reviewPackages', P] });
    },
  });
  const [expanded, setExpanded] = useState<string | null>(null);
  const [comment, setComment] = useState('');

  return (
    <section>
      <h2>Review packages</h2>
      <p className="muted small">Bundle documents for review; each reviewer approves (signed, "Reviewed") or requests changes. Closes once everyone has responded.</p>
      {packages.data?.map((pkg) => (
        <div className="card" key={pkg.id}>
          <div className="row">
            <strong>{pkg.name}</strong>
            <span className="badge small">{pkg.status}</span>
            <span className="spacer" />
            <button onClick={() => setExpanded(expanded === pkg.id ? null : pkg.id)}>{expanded === pkg.id ? 'Hide' : 'Details'}</button>
          </div>
          {expanded === pkg.id && (
            <div>
              <p className="small">Documents: {pkg.documents.map((d) => d.title).join(', ') || '—'}</p>
              <ul>
                {pkg.reviewers.map((r) => (
                  <li key={r.user.id}>
                    {r.user.username}: <strong>{r.status}</strong>
                    {r.comment && <span className="muted small"> “{r.comment}”</span>}
                  </li>
                ))}
              </ul>
              {pkg.status === 'open' && project.myPermissions.includes('review.respond') && pkg.reviewers.some((r) => r.status === 'pending' && r.user.username) && (
                <RespondForm projectKey={P} id={pkg.id} comment={comment} setComment={setComment} onDone={() => void qc.invalidateQueries({ queryKey: ['reviewPackages', P] })} />
              )}
              {pkg.status === 'open' && project.myPermissions.includes('review.close') && (
                <button
                  onClick={async () => {
                    await api.closeReviewPackage(P, pkg.id);
                    void qc.invalidateQueries({ queryKey: ['reviewPackages', P] });
                  }}
                >
                  Close package
                </button>
              )}
            </div>
          )}
        </div>
      ))}
      {project.myPermissions.includes('review.create') && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && reviewers.length) create.mutate();
          }}
        >
          <h3>New review package</h3>
          <input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
          <div>
            <label className="small">Documents:</label>
            {docs.data?.map((d) => (
              <label key={d.id} className="small" style={{ display: 'block' }}>
                <input
                  type="checkbox"
                  checked={docIds.includes(d.id)}
                  onChange={(e) => setDocIds((xs) => (e.target.checked ? [...xs, d.id] : xs.filter((x) => x !== d.id)))}
                />{' '}
                {d.title}
              </label>
            ))}
          </div>
          <div>
            <label className="small">Reviewers:</label>
            {members.data?.map((m) => (
              <label key={m.user.id} className="small" style={{ display: 'block' }}>
                <input
                  type="checkbox"
                  checked={reviewers.includes(m.user.username)}
                  onChange={(e) => setReviewers((xs) => (e.target.checked ? [...xs, m.user.username] : xs.filter((x) => x !== m.user.username)))}
                />{' '}
                {m.user.username} ({m.role})
              </label>
            ))}
          </div>
          <button className="primary" disabled={!name.trim() || reviewers.length === 0}>
            Create review package
          </button>
        </form>
      )}
    </section>
  );
}

function RespondForm({ projectKey, id, comment, setComment, onDone }: { projectKey: string; id: string; comment: string; setComment: (v: string) => void; onDone: () => void }) {
  const changes = useMutation({
    mutationFn: () => api.respondReview(projectKey, id, { decision: 'changes_requested', comment: comment || undefined }),
    onSuccess: onDone,
  });
  const approve = useMutation({
    mutationFn: (args: { reauthToken: string; comment?: string }) => api.respondReview(projectKey, id, { decision: 'approved', reauthToken: args.reauthToken, comment: args.comment }),
    onSuccess: onDone,
  });
  return (
    <div className="row">
      <input placeholder="Comment (optional)" value={comment} onChange={(e) => setComment(e.target.value)} />
      <button onClick={() => changes.mutate()}>Request changes</button>
      <SignButton meaning="Reviewed" label="Approve & sign" onSign={async (reauthToken) => { await approve.mutateAsync({ reauthToken, comment: comment || undefined }); }} />
    </div>
  );
}

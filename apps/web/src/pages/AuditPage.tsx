import { useMutation, useQuery } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import type { ProjectView } from '@rm/domain';
import { api } from '../api';
import { Th, useColumnWidths } from '../components/ResizableColumns';

export function AuditPage({ project }: { project: ProjectView }) {
  const P = project.key;
  const log = useQuery({ queryKey: ['audit', P], queryFn: () => api.audit(P) });
  const verify = useMutation({ mutationFn: () => api.verifyAudit(P) });
  const [open, setOpen] = useState<string | null>(null);
  const cols = useColumnWidths(`rm.audit.widths.${P}`);
  return (
    <div className="page">
      <h1>Audit log</h1>
      <p className="muted small">Append-only and hash-chained: each entry includes the SHA-256 of the previous one, so any edit or removal breaks verification.</p>
      {project.myPermissions.includes('audit.verify') && (
        <div className="row">
          <button onClick={() => verify.mutate()}>Verify chain</button>
          {verify.data &&
            (verify.data.ok ? (
              <span className="ok">Intact: {verify.data.checked} entries verified.</span>
            ) : (
              <span className="error">Broken at entry #{verify.data.firstBrokenSeq}. The log has been tampered with.</span>
            ))}
        </div>
      )}
      <table className="grid">
        <thead>
          <tr>
            <Th id="seq" cols={cols} width={50}>#</Th>
            <Th id="when" cols={cols} width={170}>When (local)</Th>
            <Th id="who" cols={cols} width={120}>Who</Th>
            <Th id="action" cols={cols} width={120}>Action</Th>
            <Th id="entity" cols={cols} width={180}>Entity</Th>
            <Th id="reason" cols={cols}>Reason</Th>
          </tr>
        </thead>
        <tbody>
          {log.data?.items.map((e) => (
            <Fragment key={e.id}>
              <tr onClick={() => setOpen(open === e.id ? null : e.id)} className="clickable">
                <td>{e.seq}</td>
                <td>{new Date(e.occurredAt).toLocaleString()}</td>
                <td>{e.actor.username}</td>
                <td>{e.action}</td>
                <td className="mono small">
                  {e.entityType}:{e.entityId.length > 20 ? `${e.entityId.slice(0, 8)}…` : e.entityId}
                </td>
                <td>{e.reason}</td>
              </tr>
              {open === e.id && (
                <tr>
                  <td colSpan={6}>
                    <div className="diff">
                      <pre>{JSON.stringify(e.before, null, 2)}</pre>
                      <pre>{JSON.stringify(e.after, null, 2)}</pre>
                    </div>
                    <div className="mono small">hash {e.hash}</div>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { CommentEntityType, CommentView, ProjectView } from '@rm/domain';
import { api } from '../api';

/** Threaded comments on one artifact, document, baseline or review package (Section 4.3). */
export function CommentsPanel({ project, entityType, entityId }: { project: ProjectView; entityType: CommentEntityType; entityId: string }) {
  const P = project.key;
  const qc = useQueryClient();
  const key = ['comments', P, entityType, entityId];
  const list = useQuery({ queryKey: key, queryFn: () => api.comments(P, entityType, entityId) });
  const [body, setBody] = useState('');
  const create = useMutation({
    mutationFn: (parentCommentId?: string) => api.createComment(P, { entityType, entityId, parentCommentId, body }),
    onSuccess: () => {
      setBody('');
      void qc.invalidateQueries({ queryKey: key });
    },
  });
  const resolve = useMutation({
    mutationFn: ({ id, resolved }: { id: string; resolved: boolean }) => (resolved ? api.resolveComment(P, id) : api.reopenComment(P, id)),
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteComment(P, id, 'removed from the thread'),
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
  });

  const roots = (list.data ?? []).filter((c) => !c.parentCommentId && !c.deletedAt);
  const repliesOf = (id: string) => (list.data ?? []).filter((c) => c.parentCommentId === id && !c.deletedAt);
  const canCreate = project.myPermissions.includes('comment.create');
  const canResolve = project.myPermissions.includes('comment.resolve');

  const Thread = ({ c }: { c: CommentView }) => (
    <li className={c.resolvedAt ? 'resolved' : ''}>
      <div>
        <strong>{c.createdBy.username}</strong> · {new Date(c.createdAt).toLocaleString()}
        {c.resolvedAt && <span className="badge small"> resolved</span>}
      </div>
      <p>{c.body}</p>
      <div className="row small">
        {canResolve && <button onClick={() => resolve.mutate({ id: c.id, resolved: !c.resolvedAt })}>{c.resolvedAt ? 'Reopen' : 'Resolve'}</button>}
        <button onClick={() => remove.mutate(c.id)}>Delete</button>
      </div>
      {repliesOf(c.id).length > 0 && (
        <ul className="comment-replies">
          {repliesOf(c.id).map((r) => (
            <li key={r.id}>
              <strong>{r.createdBy.username}</strong> · {new Date(r.createdAt).toLocaleString()}
              <p>{r.body}</p>
            </li>
          ))}
        </ul>
      )}
    </li>
  );

  return (
    <div>
      {list.error && <p className="error small">{(list.error as Error).message}</p>}
      <ul className="history comment-threads">
        {roots.map((c) => (
          <Thread key={c.id} c={c} />
        ))}
        {roots.length === 0 && <li className="muted small">No comments yet.</li>}
      </ul>
      {canCreate && (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (body.trim()) create.mutate(undefined);
          }}
        >
          <input className="grow" placeholder="Add a comment" value={body} onChange={(e) => setBody(e.target.value)} />
          <button className="primary" disabled={!body.trim()}>
            Post
          </button>
        </form>
      )}
    </div>
  );
}

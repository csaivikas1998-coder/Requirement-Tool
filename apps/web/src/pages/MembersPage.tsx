import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ROLES, type ProjectView, type Role } from '@rm/domain';
import { api } from '../api';
import { Th, useColumnWidths } from '../components/ResizableColumns';

export function MembersPage({ project }: { project: ProjectView }) {
  const P = project.key;
  const qc = useQueryClient();
  const cols = useColumnWidths(`rm.members.widths.${P}`);
  const members = useQuery({ queryKey: ['members', P], queryFn: () => api.members(P) });
  const manage = project.myPermissions.includes('project.manage');
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<Role>('author');
  const set = useMutation({
    mutationFn: (v: { username: string; role: Role }) => api.setMember(P, v.username, v.role),
    onSuccess: (data) => qc.setQueryData(['members', P], data),
  });
  const remove = useMutation({ mutationFn: (u: string) => api.removeMember(P, u), onSuccess: (data) => qc.setQueryData(['members', P], data) });

  return (
    <div className="page narrow">
      <h1>Members</h1>
      <p className="muted small">
        Admin: everything, including approved (locked) items, schemas and members. Author: create and edit unlocked items and documents. Reviewer and Viewer: read only
        (reviewers gain review and sign-off in Phase 3).
      </p>
      <table className="grid">
        <thead>
          <tr>
            <Th id="user" cols={cols}>User</Th>
            <Th id="role" cols={cols} width={140}>Role</Th>
            <th />
          </tr>
        </thead>
        <tbody>
          {members.data?.map((m) => (
            <tr key={m.user.id}>
              <td>
                {m.user.displayName ?? m.user.username} <span className="muted small">@{m.user.username}</span>
              </td>
              <td>
                {manage ? (
                  <select value={m.role} onChange={(e) => set.mutate({ username: m.user.username, role: e.target.value as Role })}>
                    {ROLES.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                ) : (
                  m.role
                )}
              </td>
              <td>{manage && <button onClick={() => remove.mutate(m.user.username)}>Remove</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {manage && (
        <form
          className="card row"
          onSubmit={(e) => {
            e.preventDefault();
            set.mutate({ username: username.trim(), role }, { onSuccess: () => setUsername('') });
          }}
        >
          <input className="grow" placeholder="Username (they must have signed in once)" value={username} onChange={(e) => setUsername(e.target.value)} />
          <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLES.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
          <button className="primary" disabled={!username.trim()}>
            Add
          </button>
        </form>
      )}
    </div>
  );
}

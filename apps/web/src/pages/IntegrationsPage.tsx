import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { API_TOKEN_ROLES, type ProjectView } from '@rm/domain';
import { api } from '../api';
import { Th, useColumnWidths } from '../components/ResizableColumns';

/** Admin: API tokens for CI and scripts, outgoing webhooks, Git commit linking, OSLC endpoints. */
export function IntegrationsPage({ project }: { project: ProjectView }) {
  if (!project.myPermissions.includes('integration.manage')) return <p className="error">Only project admins can manage integrations.</p>;
  return (
    <div className="page">
      <h1>Integrations</h1>
      <ApiTokens project={project} />
      <Webhooks project={project} />
      <GitIntegration project={project} />
      <Oslc project={project} />
    </div>
  );
}

function ApiTokens({ project }: { project: ProjectView }) {
  const P = project.key;
  const qc = useQueryClient();
  const tokens = useQuery({ queryKey: ['apiTokens', P], queryFn: () => api.apiTokens(P) });
  const cols = useColumnWidths(`rm.tokens.widths.${P}`);
  const [name, setName] = useState('');
  const [role, setRole] = useState<(typeof API_TOKEN_ROLES)[number]>('author');
  const create = useMutation({
    mutationFn: () => api.createApiToken(P, { name, role }),
    onSuccess: () => {
      setName('');
      void qc.invalidateQueries({ queryKey: ['apiTokens', P] });
    },
  });
  const revoke = useMutation({ mutationFn: (id: string) => api.revokeApiToken(P, id), onSuccess: () => void qc.invalidateQueries({ queryKey: ['apiTokens', P] }) });
  return (
    <section>
      <h3>API tokens</h3>
      <p className="muted small">
        For CI pipelines and scripts: send <span className="mono">Authorization: Bearer rmpat_…</span>. A token acts as its own project member with the role you pick, so its changes
        show in the audit log under its name. The secret is shown once.
      </p>
      {create.data && (
        <p>
          New token <strong>{create.data.name}</strong>, copy it now: <span className="secret">{create.data.token}</span>
        </p>
      )}
      <table className="grid">
        <thead>
          <tr>
            <Th id="name" cols={cols}>Name</Th>
            <Th id="role" cols={cols} width={80}>Role</Th>
            <Th id="prefix" cols={cols} width={120}>Starts with</Th>
            <Th id="used" cols={cols} width={170}>Last used</Th>
            <Th id="state" cols={cols} width={120}> </Th>
          </tr>
        </thead>
        <tbody>
          {tokens.data?.map((t) => (
            <tr key={t.id}>
              <td>{t.name}</td>
              <td>{t.role}</td>
              <td className="mono small">{t.tokenPrefix}…</td>
              <td>{t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : 'never'}</td>
              <td>
                {t.revokedAt ? (
                  <span className="muted small">revoked</span>
                ) : (
                  <button className="link small" onClick={() => revoke.mutate(t.id)}>
                    revoke
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate();
        }}
      >
        <input className="grow" placeholder="Token name, e.g. GitHub Actions" value={name} onChange={(e) => setName(e.target.value)} />
        <select value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
          {API_TOKEN_ROLES.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        <button className="primary" disabled={!name.trim() || create.isPending}>
          Create token
        </button>
      </form>
      {create.isError && <p className="error small">{(create.error as Error).message}</p>}
    </section>
  );
}

function Webhooks({ project }: { project: ProjectView }) {
  const P = project.key;
  const qc = useQueryClient();
  const hooks = useQuery({ queryKey: ['webhooks', P], queryFn: () => api.webhooks(P) });
  const cols = useColumnWidths(`rm.webhooks.widths.${P}`);
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState('*');
  const refresh = () => void qc.invalidateQueries({ queryKey: ['webhooks', P] });
  const create = useMutation({
    mutationFn: () => api.createWebhook(P, { url, events: events.split(/[\s,]+/).filter(Boolean) }),
    onSuccess: () => {
      setUrl('');
      refresh();
    },
  });
  const ping = useMutation({ mutationFn: (id: string) => api.pingWebhook(P, id), onSuccess: refresh });
  const toggle = useMutation({ mutationFn: (h: { id: string; versionNumber: number; active: boolean }) => api.updateWebhook(P, h.id, h.versionNumber, { active: !h.active }), onSuccess: refresh });
  const del = useMutation({ mutationFn: (id: string) => api.deleteWebhook(P, id, 'Removed in Integrations'), onSuccess: refresh });
  return (
    <section>
      <h3>Webhooks</h3>
      <p className="muted small">
        Every audited change (e.g. <span className="mono">artifact.updated</span>, <span className="mono">baseline.created</span>, <span className="mono">test_run.*</span>) is
        POSTed as JSON, in order, signed with an HMAC-SHA256 of the body in the <span className="mono">X-RM-Signature-256</span> header. Failed deliveries are retried.
      </p>
      {create.data && (
        <p>
          Signing secret, copy it now: <span className="secret">{create.data.secret}</span>
        </p>
      )}
      <table className="grid">
        <thead>
          <tr>
            <Th id="url" cols={cols}>URL</Th>
            <Th id="events" cols={cols} width={160}>Events</Th>
            <Th id="last" cols={cols} width={200}>Last delivery</Th>
            <Th id="actions" cols={cols} width={180}> </Th>
          </tr>
        </thead>
        <tbody>
          {hooks.data?.map((h) => (
            <tr key={h.id}>
              <td className="small" style={h.active ? undefined : { opacity: 0.5 }}>
                {h.url}
              </td>
              <td className="mono small">{h.events.join(', ')}</td>
              <td className="small">
                {h.lastDelivery ? (
                  <span className={h.lastDelivery.ok ? 'ok' : 'error'} title={h.lastDelivery.error ?? undefined}>
                    {h.lastDelivery.ok ? 'delivered' : 'failed'} {h.lastDelivery.statusCode ?? ''} · {h.lastDelivery.event}
                  </span>
                ) : (
                  <span className="muted">none yet</span>
                )}
              </td>
              <td>
                <span className="row">
                  <button className="link small" onClick={() => ping.mutate(h.id)}>
                    ping
                  </button>
                  <button className="link small" onClick={() => toggle.mutate(h)}>
                    {h.active ? 'pause' : 'resume'}
                  </button>
                  <button className="link small" onClick={() => del.mutate(h.id)}>
                    delete
                  </button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (url.trim()) create.mutate();
        }}
      >
        <input className="grow" placeholder="https://example.com/hooks/rm" value={url} onChange={(e) => setUrl(e.target.value)} />
        <input className="mono" style={{ width: 200 }} title="Comma separated: an action, area.* or *" value={events} onChange={(e) => setEvents(e.target.value)} />
        <button className="primary" disabled={!url.trim() || create.isPending}>
          Add webhook
        </button>
      </form>
      {[create, ping, toggle, del].map((m, i) => m.isError && <p key={i} className="error small">{(m.error as Error).message}</p>)}
    </section>
  );
}

function GitIntegration({ project }: { project: ProjectView }) {
  const P = project.key;
  const qc = useQueryClient();
  const git = useQuery({ queryKey: ['git', P], queryFn: () => api.gitIntegration(P) });
  const [repoUrl, setRepoUrl] = useState('');
  const save = useMutation({
    mutationFn: (regenerateSecret: boolean) => api.setGitIntegration(P, { repoUrl: repoUrl.trim() || git.data?.repoUrl || undefined, regenerateSecret }),
    onSuccess: (g) => qc.setQueryData(['git', P], g),
  });
  const hookUrl = git.data ? `${window.location.origin}${git.data.hookPath}` : '';
  return (
    <section>
      <h3>Git (GitHub / GitLab)</h3>
      <p className="muted small">
        Commits and pull/merge requests whose message or title mentions an item ID (e.g. "Fix brake timing, SYS-0042") are linked to that item, under "Code &amp; CI" in its side
        panel.
      </p>
      {git.data ? (
        <div className="card small">
          <div>
            Repository: <strong>{git.data.repoUrl ?? '(any)'}</strong>
          </div>
          <div>
            Webhook URL (content type <span className="mono">application/json</span>, push and pull request events): <span className="secret">{hookUrl}</span>
          </div>
          <div>
            Secret (GitHub "Secret" / GitLab "Secret token"): <span className="secret">{git.data.secret}</span>
          </div>
        </div>
      ) : (
        <p className="muted small">Not set up yet.</p>
      )}
      <div className="row">
        <input className="grow" placeholder={git.data?.repoUrl ?? 'https://github.com/acme/brake-controller'} value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} />
        <button className="primary" disabled={save.isPending} onClick={() => save.mutate(false)}>
          {git.data ? 'Save' : 'Set up'}
        </button>
        {git.data && (
          <button disabled={save.isPending} onClick={() => save.mutate(true)}>
            New secret
          </button>
        )}
      </div>
      {save.isError && <p className="error small">{(save.error as Error).message}</p>}
    </section>
  );
}

function Oslc({ project }: { project: ProjectView }) {
  const origin = window.location.origin;
  return (
    <section>
      <h3>OSLC</h3>
      <p className="muted small">
        OSLC RM 2.0 tools can discover this server's requirements from <span className="mono">{origin}/oslc/rootservices</span>. This project's service provider is{' '}
        <span className="mono">
          {origin}/oslc/projects/{project.key}/provider
        </span>{' '}
        (authenticate with an API token).
      </p>
    </section>
  );
}

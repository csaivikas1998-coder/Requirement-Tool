import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { ArtifactRef, ArtifactView, ImpactDirection, LinkView, ProjectView } from '@rm/domain';
import { api } from '../api';
import { toast } from './Toast';
import { ArtifactPicker } from './ArtifactPicker';

/** Open another artifact in the side panel. */
export function useOpenArtifact() {
  const [, setParams] = useSearchParams();
  return (key: string) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      n.set('artifact', key);
      return n;
    });
}

export function ArtifactChip({ a }: { a: ArtifactRef }) {
  const open = useOpenArtifact();
  return (
    <span className="chip">
      <button className="key link" onClick={() => open(a.key)} title={`${a.itemType} · ${a.status}`}>
        {a.key}
      </button>{' '}
      <span className={a.deleted ? 'muted strike' : ''}>{a.title}</span>
    </span>
  );
}

/** Invalidate everything that shows links or suspect state. */
export function useTraceRefresh(P: string) {
  const qc = useQueryClient();
  return () => {
    for (const k of ['artifactLinks', 'links', 'tree', 'impact', 'coverage', 'matrix', 'audit']) void qc.invalidateQueries({ queryKey: [k, P] });
  };
}

function SuspectNote({ l, self }: { l: LinkView; self: string }) {
  const parts: string[] = [];
  if (l.sourceChanged) parts.push(`${l.source.key} changed (v${l.sourceTrackedVersion} → v${l.source.versionNumber})`);
  if (l.targetChanged) parts.push(`${l.target.key} changed (v${l.targetTrackedVersion} → v${l.target.versionNumber})`);
  if (!parts.length) parts.push('changed since the link was last reviewed');
  return (
    <div className="suspect-note">
      ⚠ Suspect: {parts.join('; ')}
      {l.source.key !== self && l.target.key !== self ? '' : ''}
    </div>
  );
}

function LinkRow({ project, l, self, label, other }: { project: ProjectView; l: LinkView; self: string; label: string; other: ArtifactRef }) {
  const P = project.key;
  const refresh = useTraceRefresh(P);
  const [mode, setMode] = useState<'none' | 'clear' | 'delete'>('none');
  const [text, setText] = useState('');
  const done = () => {
    setMode('none');
    setText('');
    refresh();
  };
  const clear = useMutation({ mutationFn: () => api.clearSuspect(P, l.id, l.versionNumber, text), onSuccess: done, onError: (e: Error) => toast(e.message) });
  const del = useMutation({ mutationFn: () => api.deleteLink(P, l.id, l.versionNumber, text), onSuccess: done, onError: (e: Error) => toast(e.message) });
  const canClear = project.myPermissions.includes('link.clear_suspect');
  const canDelete = project.myPermissions.includes('link.delete');
  return (
    <li className={`link-row ${l.isSuspect ? 'suspect' : ''}`}>
      <div className="link-line">
        <span className="link-type">{label}</span> <ArtifactChip a={other} />
        <span className="spacer" />
        <span className="badge status">{other.status}</span>
        {l.isSuspect && canClear && mode === 'none' && (
          <button className="small-btn" onClick={() => setMode('clear')}>
            Review
          </button>
        )}
        {canDelete && mode === 'none' && (
          <button className="small-btn" title="Remove this link" onClick={() => setMode('delete')}>
            ✕
          </button>
        )}
      </div>
      {l.isSuspect && <SuspectNote l={l} self={self} />}
      {mode !== 'none' && (
        <form
          className="inline-review"
          onSubmit={(e) => {
            e.preventDefault();
            if (mode === 'clear') clear.mutate();
            else del.mutate();
          }}
        >
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={mode === 'clear' ? 'Why is the link still valid? (required)' : 'Reason for removing the link (required)'}
          />
          <button className={mode === 'clear' ? 'primary' : 'danger'} disabled={!text.trim()}>
            {mode === 'clear' ? 'Clear suspect' : 'Remove link'}
          </button>
          <button type="button" className="link" onClick={() => setMode('none')}>
            Cancel
          </button>
        </form>
      )}
    </li>
  );
}

/** Links tab of the artifact panel: upstream and downstream links, suspect review, add and remove. */
export function LinksTab({ project, artifactKey }: { project: ProjectView; artifactKey: string }) {
  const P = project.key;
  const links = useQuery({ queryKey: ['artifactLinks', P, artifactKey], queryFn: () => api.artifactLinks(P, artifactKey) });
  const types = useQuery({ queryKey: ['linkTypes', P], queryFn: () => api.linkTypes(P) });
  const refresh = useTraceRefresh(P);
  const [choice, setChoice] = useState('');
  const [other, setOther] = useState<ArtifactView | null>(null);
  const add = useMutation({
    mutationFn: () => {
      const [dir, type] = choice.split(':') as ['out' | 'in', string];
      const o = other!.key;
      return api.createLink(P, { linkType: type, sourceKey: dir === 'out' ? artifactKey : o, targetKey: dir === 'out' ? o : artifactKey });
    },
    onSuccess: () => {
      setOther(null);
      refresh();
    },
    onError: (e: Error) => toast(e.message),
  });
  const live = (types.data ?? []).filter((t) => !t.retired);
  const canCreate = project.myPermissions.includes('link.create');
  const out = links.data?.outgoing ?? [];
  const inc = links.data?.incoming ?? [];
  const suspect = [...out, ...inc].filter((l) => l.isSuspect).length;
  // The item itself, and items already linked this way, are not offered again.
  const [dir, chosenType] = choice.split(':');
  const excluded = new Set([artifactKey, ...(dir === 'out' ? out.filter((l) => l.linkType === chosenType).map((l) => l.target.key) : inc.filter((l) => l.linkType === chosenType).map((l) => l.source.key))]);

  return (
    <div>
      {suspect > 0 && (
        <p className="warn">
          {suspect} suspect link{suspect > 1 ? 's' : ''}: something on the other end (or this item) changed since the link was last reviewed. Check each one and clear it with a short rationale.
        </p>
      )}
      <h3>Upstream (this item {out.length ? '→' : ''})</h3>
      {out.length === 0 && <p className="muted small">This item does not link to anything yet.</p>}
      <ul className="links">
        {out.map((l) => (
          <LinkRow key={l.id} project={project} l={l} self={artifactKey} label={l.name} other={l.target} />
        ))}
      </ul>
      <h3>Downstream (→ this item)</h3>
      {inc.length === 0 && <p className="muted small">Nothing links to this item yet.</p>}
      <ul className="links">
        {inc.map((l) => (
          <LinkRow key={l.id} project={project} l={l} self={artifactKey} label={l.reverseName} other={l.source} />
        ))}
      </ul>
      {canCreate && (
        <form
          className="add-link card"
          onSubmit={(e) => {
            e.preventDefault();
            if (choice && other) add.mutate();
          }}
        >
          <strong className="small">Add a link</strong>
          <div className="row">
            <span className="key">{artifactKey}</span>
            <select value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="">choose a link type…</option>
              <optgroup label="This item is the lower level (link to upstream)">
                {live.map((t) => (
                  <option key={`out:${t.key}`} value={`out:${t.key}`}>
                    {t.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="This item is the higher level (link from downstream)">
                {live.map((t) => (
                  <option key={`in:${t.key}`} value={`in:${t.key}`}>
                    {t.reverseName}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
          <div className="row">
            <ArtifactPicker
              project={project}
              value={other}
              onChange={setOther}
              disabled={!choice}
              autoOpenKey={choice}
              exclude={excluded}
              placeholder={choice ? 'Pick an item, or type to search ID or title' : 'Choose a link type first'}
            />
            <button className="primary" disabled={!choice || !other || add.isPending}>
              Link
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Impact tab: everything reachable upstream or downstream, N hops deep, with cycles called out. */
export function ImpactTab({ project, artifactKey }: { project: ProjectView; artifactKey: string }) {
  const P = project.key;
  const [direction, setDirection] = useState<ImpactDirection>('downstream');
  const [depth, setDepth] = useState(5);
  const impact = useQuery({ queryKey: ['impact', P, artifactKey, direction, depth], queryFn: () => api.impact(P, artifactKey, direction, depth) });
  const d = impact.data;
  const groups = (['downstream', 'upstream'] as const).filter((g) => direction === 'both' || g === direction);
  return (
    <div>
      <div className="row">
        <select value={direction} onChange={(e) => setDirection(e.target.value as ImpactDirection)}>
          <option value="downstream">Downstream: what depends on this item</option>
          <option value="upstream">Upstream: what this item depends on</option>
          <option value="both">Both directions</option>
        </select>
        <label className="inline">
          Hops
          <select value={depth} onChange={(e) => setDepth(Number(e.target.value))}>
            {[1, 2, 3, 5, 10, 20].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      {impact.error && <p className="error">{(impact.error as Error).message}</p>}
      {d && (
        <>
          {d.truncated && <p className="warn">The graph is very large, so only the first 5,000 paths were followed.</p>}
          {d.cycles.length > 0 && (
            <div className="warn">
              <strong>Circular traces found</strong> (each is shown once and not followed further):
              <ul>
                {d.cycles.map((c, i) => (
                  <li key={i} className="mono small">
                    {c.path.join(' → ')}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {groups.map((g) => {
            const nodes = d.nodes.filter((n) => n.direction === g);
            return (
              <div key={g}>
                <h3>
                  {g === 'downstream' ? 'Affected downstream' : 'Depends on upstream'} ({nodes.length})
                </h3>
                {nodes.length === 0 && <p className="muted small">Nothing within {depth} hop{depth > 1 ? 's' : ''}.</p>}
                <ul className="impact">
                  {nodes.map((n) => (
                    <li key={n.artifact.id} style={{ paddingLeft: (n.depth - 1) * 14 }}>
                      <span className="hop">{n.depth}</span> <ArtifactChip a={n.artifact} />{' '}
                      <span className="muted small">
                        via {n.via.linkType}
                        {n.via.isSuspect && <span className="suspect-flag"> ⚠ suspect</span>}
                      </span>
                      <div className="muted small path">{n.path.join(' → ')}</div>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}

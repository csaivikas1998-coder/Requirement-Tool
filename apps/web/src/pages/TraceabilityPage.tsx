import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DEFAULT_TRACE_CHAIN, RESULT_ATTRIBUTE, AttributeDefinitionSchema, type CoverageItem, type CoverageTrace, type ProjectView, type RollupResult } from '@rm/domain';
import { api } from '../api';
import { ArtifactChip, useOpenArtifact } from '../components/Traceability';
import { toast } from '../components/Toast';
import { Th, useColumnWidths } from '../components/ResizableColumns';

type Tab = 'coverage' | 'matrix' | 'suspect';

export function TraceabilityPage({ project }: { project: ProjectView }) {
  const [params, setParams] = useSearchParams();
  const v = params.get('view');
  const tab: Tab = v === 'matrix' || v === 'suspect' ? v : 'coverage';
  const setTab = (t: Tab) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      n.set('view', t);
      return n;
    });
  return (
    <div className="page">
      <h1>Traceability</h1>
      <p className="muted small">
        Links read “lower level → higher level”, for example SW-0001 <em>satisfies</em> SYS-0001, or TC-0001 <em>verifies</em> SW-0001. A link turns
        suspect (⚠) when either end’s text changes, until someone reviews it.
      </p>
      <div className="tabs">
        <button className={tab === 'coverage' ? 'active' : ''} onClick={() => setTab('coverage')}>
          Coverage
        </button>
        <button className={tab === 'matrix' ? 'active' : ''} onClick={() => setTab('matrix')}>
          Matrix
        </button>
        <button className={tab === 'suspect' ? 'active' : ''} onClick={() => setTab('suspect')}>
          Suspect links
        </button>
      </div>
      {tab === 'coverage' && <Coverage project={project} />}
      {tab === 'matrix' && <Matrix project={project} />}
      {tab === 'suspect' && <SuspectQueue project={project} />}
    </div>
  );
}

function TraceList({ traces }: { traces: CoverageTrace[] }) {
  const open = useOpenArtifact();
  if (!traces.length) return <span className="muted">—</span>;
  return (
    <span className="trace-list">
      {traces.map((t) => (
        <button key={t.linkId} className={`key link ${t.isSuspect ? 'suspect-key' : ''}`} title={`${t.linkType}${t.isSuspect ? ' (suspect)' : ''}`} onClick={() => open(t.key)}>
          {t.key}
          {t.isSuspect ? ' ⚠' : ''}
        </button>
      ))}
    </span>
  );
}

function ResultPill({ r }: { r: RollupResult }) {
  const cls = r === 'Pass' ? 'pill pass' : r === 'Fail' ? 'pill fail' : r === 'Not Run' ? 'pill notrun' : 'pill none';
  return <span className={cls}>{r}</span>;
}

function Coverage({ project }: { project: ProjectView }) {
  const P = project.key;
  const qc = useQueryClient();
  const types = useQuery({ queryKey: ['itemTypes', P], queryFn: () => api.itemTypes(P) });
  const [chain, setChain] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(`rm.chain.${P}`) ?? 'null') ?? DEFAULT_TRACE_CHAIN;
    } catch {
      return DEFAULT_TRACE_CHAIN;
    }
  });
  const [gapsOnly, setGapsOnly] = useState(false);
  const cov = useQuery({ queryKey: ['coverage', P, chain.join(',')], queryFn: () => api.coverage(P, chain) });
  const save = (c: string[]) => {
    setChain(c);
    localStorage.setItem(`rm.chain.${P}`, JSON.stringify(c));
  };
  const reqTypes = (types.data ?? []).filter((t) => t.definition.presentation === 'requirement');
  const last = (types.data ?? []).find((t) => t.key === chain[chain.length - 1]);
  const addResult = useMutation({
    mutationFn: () => {
      const def = last!.definition;
      return api.updateItemType(P, last!.key, last!.schemaVersion, { ...def, attributes: [...def.attributes, AttributeDefinitionSchema.parse(RESULT_ATTRIBUTE)] }, 'Add Result for traceability roll-up');
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['itemTypes', P] });
      void qc.invalidateQueries({ queryKey: ['coverage', P] });
    },
    onError: (e: Error) => toast(e.message),
  });
  const gap = (i: CoverageItem) => i.covered === false || i.orphan === true || [...i.upstream, ...i.downstream].some((t) => t.isSuspect);

  return (
    <div>
      <div className="row chain">
        <span className="muted small">Chain:</span>
        {chain.map((k, i) => (
          <span key={i} className="chain-step">
            {i > 0 && <span className="muted">→</span>}
            <select value={k} onChange={(e) => save(chain.map((c, j) => (j === i ? e.target.value : c)))}>
              {reqTypes.map((t) => (
                <option key={t.key} value={t.key} disabled={t.key !== k && chain.includes(t.key)}>
                  {t.definition.name}
                </option>
              ))}
            </select>
            {chain.length > 2 && (
              <button className="link small" title="Remove this level" onClick={() => save(chain.filter((_, j) => j !== i))}>
                ✕
              </button>
            )}
          </span>
        ))}
        {chain.length < 8 && reqTypes.some((t) => !chain.includes(t.key)) && (
          <button className="small-btn" onClick={() => save([...chain, reqTypes.find((t) => !chain.includes(t.key))!.key])}>
            + level
          </button>
        )}
        <button className="link small" onClick={() => save(DEFAULT_TRACE_CHAIN)}>
          Reset
        </button>
        <span className="spacer" />
        <label className="inline">
          <input type="checkbox" checked={gapsOnly} onChange={(e) => setGapsOnly(e.target.checked)} /> Only show gaps and suspect items
        </label>
      </div>
      {cov.error && <p className="error">{(cov.error as Error).message}</p>}
      {cov.data && !cov.data.resultAttributeDefined && last && (
        <p className="warn">
          {last.definition.name} has no <strong>Result</strong> attribute yet, so every test counts as “Not Run”.
          {project.myPermissions.includes('project.manage') ? (
            <>
              {' '}
              <button onClick={() => addResult.mutate()} disabled={addResult.isPending}>
                Add a Result attribute (Pass / Fail / Not Run)
              </button>
            </>
          ) : (
            ' Ask a project admin to add it.'
          )}
        </p>
      )}
      {cov.data && (
        <div className="cov-summary">
          {cov.data.levels.map((l, i) => (
            <div key={l.itemType} className="cov-card">
              <div className="cov-title">{l.name}</div>
              <div className="cov-big">{l.totals.items}</div>
              <div className="small">
                {i < cov.data.levels.length - 1 && (
                  <div>
                    Covered {l.totals.covered}/{l.totals.items}
                    {l.totals.items ? ` (${Math.round((100 * l.totals.covered) / l.totals.items)}%)` : ''}
                  </div>
                )}
                {i > 0 && <div className={l.totals.orphans ? 'error' : ''}>Orphans {l.totals.orphans}</div>}
                <div className={l.totals.suspectLinks ? 'suspect-flag' : ''}>Suspect links {l.totals.suspectLinks}</div>
                <div>
                  <span className="pass-t">{l.totals.pass} pass</span> · <span className="fail-t">{l.totals.fail} fail</span> · {l.totals.notRun} not run
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {cov.data?.levels.map((l, i) => (
        <CoverageLevel key={l.itemType} project={project} level={l} i={i} isLast={i === cov.data.levels.length - 1} gapsOnly={gapsOnly} gap={gap} />
      ))}
    </div>
  );
}

function CoverageLevel({
  project,
  level: l,
  i,
  isLast,
  gapsOnly,
  gap,
}: {
  project: ProjectView;
  level: { itemType: string; name: string; items: CoverageItem[] };
  i: number;
  isLast: boolean;
  gapsOnly: boolean;
  gap: (it: CoverageItem) => boolean;
}) {
  const cols = useColumnWidths(`rm.coverage.widths.${project.key}.${l.itemType}`);
  const items = gapsOnly ? l.items.filter(gap) : l.items;
  return (
    <div>
      <h3>
        {l.name} ({items.length})
      </h3>
      {items.length === 0 ? (
        <p className="muted small">{gapsOnly ? 'No gaps.' : 'No items of this type.'}</p>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <Th id="item" cols={cols} width={260}>Item</Th>
              <Th id="status" cols={cols} width={110}>Status</Th>
              {i > 0 && (
                <Th id="up" cols={cols}>
                  Traces up to
                </Th>
              )}
              {!isLast && (
                <Th id="down" cols={cols}>
                  Covered by
                </Th>
              )}
              <Th id="coverage" cols={cols} width={120}>Coverage</Th>
              <Th id="verification" cols={cols} width={120}>Verification</Th>
            </tr>
          </thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.artifact.id} className={gap(it) ? 'gap-row' : ''}>
                <td>
                  <ArtifactChip a={it.artifact} />
                </td>
                <td>{it.artifact.status}</td>
                {i > 0 && (
                  <td>
                    <TraceList traces={it.upstream} />
                  </td>
                )}
                {!isLast && (
                  <td>
                    <TraceList traces={it.downstream} />
                  </td>
                )}
                <td>
                  {it.covered === false && <span className="pill fail">Not covered</span>}
                  {it.covered === true && <span className="pill pass">Covered</span>}
                  {it.orphan === true && <span className="pill notrun">Orphan</span>}
                </td>
                <td>
                  <ResultPill r={it.verification} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Matrix({ project }: { project: ProjectView }) {
  const P = project.key;
  const types = useQuery({ queryKey: ['itemTypes', P], queryFn: () => api.itemTypes(P) });
  const [rows, setRows] = useState('SystemReq');
  const [cols, setCols] = useState('SoftwareReq');
  const m = useQuery({ queryKey: ['matrix', P, rows, cols], queryFn: () => api.matrix(P, rows, cols) });
  const open = useOpenArtifact();
  const reqTypes = (types.data ?? []).filter((t) => t.definition.presentation === 'requirement');
  const cell = new Map((m.data?.cells ?? []).map((c) => [`${c.rowKey}|${c.colKey}`, c]));
  const rowHas = new Set((m.data?.cells ?? []).map((c) => c.rowKey));
  const colHas = new Set((m.data?.cells ?? []).map((c) => c.colKey));
  return (
    <div>
      <div className="row">
        <label className="inline">
          Rows
          <select value={rows} onChange={(e) => setRows(e.target.value)}>
            {reqTypes.map((t) => (
              <option key={t.key} value={t.key}>
                {t.definition.name}
              </option>
            ))}
          </select>
        </label>
        <label className="inline">
          Columns
          <select value={cols} onChange={(e) => setCols(e.target.value)}>
            {reqTypes.map((t) => (
              <option key={t.key} value={t.key}>
                {t.definition.name}
              </option>
            ))}
          </select>
        </label>
        {m.data && (
          <span className="muted small">
            {m.data.totals.rowsCovered}/{m.data.rows.length} rows and {m.data.totals.colsCovered}/{m.data.cols.length} columns have a link ·{' '}
            {m.data.totals.suspect} suspect
          </span>
        )}
      </div>
      {m.error && <p className="error">{(m.error as Error).message}</p>}
      {m.data && (m.data.rows.length === 0 || m.data.cols.length === 0) && <p className="muted">No items of one of these types yet.</p>}
      {m.data && m.data.rows.length > 0 && m.data.cols.length > 0 && (
        <div className="matrix-scroll">
          <table className="matrix">
            <thead>
              <tr>
                <th className="corner" />
                {m.data.cols.map((c) => (
                  <th key={c.id} className={`col-head ${colHas.has(c.key) ? '' : 'empty'}`} title={c.title}>
                    <button className="link" onClick={() => open(c.key)}>
                      <span>{c.key}</span>
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {m.data.rows.map((r) => (
                <tr key={r.id}>
                  <th className={`row-head ${rowHas.has(r.key) ? '' : 'empty'}`}>
                    <button className="key link" onClick={() => open(r.key)}>
                      {r.key}
                    </button>{' '}
                    <span className="small">{r.title}</span>
                  </th>
                  {m.data.cols.map((c) => {
                    const x = cell.get(`${r.key}|${c.key}`);
                    const suspect = x?.links.some((l) => l.isSuspect);
                    return (
                      <td key={c.id} className={x ? (suspect ? 'hit suspect' : 'hit') : ''} title={x ? x.links.map((l) => `${l.linkType}${l.isSuspect ? ' (suspect)' : ''}`).join(', ') : ''}>
                        {x ? (suspect ? '⚠' : '●') : ''}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">● linked · ⚠ linked but suspect · shaded headers have no link at all.</p>
        </div>
      )}
    </div>
  );
}

function SuspectQueue({ project }: { project: ProjectView }) {
  const P = project.key;
  const q = useQuery({ queryKey: ['links', P, 'suspect'], queryFn: () => api.links(P, { suspect: true }) });
  const [, setParams] = useSearchParams();
  const cols = useColumnWidths(`rm.suspect.widths.${P}`);
  const review = (key: string) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      n.set('artifact', key);
      n.set('tab', 'links');
      return n;
    });
  if (q.data?.length === 0) return <p className="ok">No suspect links. Everything has been reviewed since the last change.</p>;
  return (
    <table className="grid">
      <thead>
        <tr>
          <Th id="lower" cols={cols}>Lower level</Th>
          <Th id="link" cols={cols} width={140}>Link</Th>
          <Th id="higher" cols={cols}>Higher level</Th>
          <Th id="changed" cols={cols} width={220}>What changed</Th>
          <Th id="since" cols={cols} width={160}>Suspect since</Th>
          <th />
        </tr>
      </thead>
      <tbody>
        {q.data?.map((l) => (
          <tr key={l.id}>
            <td>
              <ArtifactChip a={l.source} />
            </td>
            <td>{l.name}</td>
            <td>
              <ArtifactChip a={l.target} />
            </td>
            <td className="small">
              {[
                l.sourceChanged && `${l.source.key} v${l.sourceTrackedVersion} → v${l.source.versionNumber}`,
                l.targetChanged && `${l.target.key} v${l.targetTrackedVersion} → v${l.target.versionNumber}`,
              ]
                .filter(Boolean)
                .join('; ') || 'changed and changed back'}
            </td>
            <td className="small">{l.suspectSince ? new Date(l.suspectSince).toLocaleString() : ''}</td>
            <td>
              <button onClick={() => review(l.targetChanged ? l.source.key : l.target.key)}>Review</button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

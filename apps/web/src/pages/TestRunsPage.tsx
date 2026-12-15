import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { TEST_RESULTS, type ProjectView, type TestResult, type TestRunDetailView, type TestTotals } from '@rm/domain';
import { api } from '../api';
import { Modal } from '../components/Modal';
import { Th, useColumnWidths } from '../components/ResizableColumns';

const resultClass = (r: string) => `result-${r.replace(/ /g, '-')}`;

function Totals({ t }: { t: TestTotals }) {
  return (
    <span className="totals">
      <span className="result-Pass">{t.pass} pass</span>
      <span className="result-Fail">{t.fail} fail</span>
      <span className="result-Blocked">{t.blocked} blocked</span>
      <span className="result-Not-Run">{t.notRun} not run</span>
    </span>
  );
}

/** Test execution (V&V): runs, their results, and JUnit uploads from CI. */
export function TestRunsPage({ project }: { project: ProjectView }) {
  const P = project.key;
  const runs = useQuery({ queryKey: ['testRuns', P], queryFn: () => api.testRuns(P) });
  const [dialog, setDialog] = useState<'new' | 'junit' | null>(null);
  const cols = useColumnWidths(`rm.testruns.widths.${P}`);
  const navigate = useNavigate();
  const can = (perm: string) => project.myPermissions.includes(perm as never);
  return (
    <div className="page">
      <div className="row">
        <h1>Test runs</h1>
        <span className="spacer" />
        {can('test_run.create') && <button onClick={() => setDialog('junit')}>Upload JUnit results</button>}
        {can('test_run.create') && (
          <button className="primary" onClick={() => setDialog('new')}>
            + New test run
          </button>
        )}
      </div>
      <p className="muted small">
        Each result is pinned to the exact version of the test case that was run, so a later edit to the test shows the result as out of date. Results are never edited or deleted: a
        re-run adds a newer result. Coverage in Traceability uses the latest result.
      </p>
      <table className="grid">
        <thead>
          <tr>
            <Th id="n" cols={cols} width={50}>#</Th>
            <Th id="name" cols={cols}>Name</Th>
            <Th id="src" cols={cols} width={90}>Source</Th>
            <Th id="status" cols={cols} width={80}>Status</Th>
            <Th id="totals" cols={cols} width={300}>Results</Th>
            <Th id="when" cols={cols} width={170}>Started</Th>
          </tr>
        </thead>
        <tbody>
          {runs.data?.map((r) => (
            <tr key={r.id} className="clickable" onClick={() => navigate(`/p/${P}/test-runs/${r.number}`)}>
              <td>{r.number}</td>
              <td>{r.name}</td>
              <td>
                {r.source === 'ci' ? (
                  r.ci?.buildUrl ? (
                    <a href={r.ci.buildUrl} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
                      CI {r.ci.buildId ?? ''}
                    </a>
                  ) : (
                    'CI'
                  )
                ) : (
                  'manual'
                )}
              </td>
              <td>{r.status}</td>
              <td>
                <Totals t={r.totals} />
              </td>
              <td>
                {new Date(r.createdAt).toLocaleString()} by {r.createdBy.username}
              </td>
            </tr>
          ))}
          {runs.data?.length === 0 && (
            <tr>
              <td colSpan={6} className="muted">
                No test runs yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {dialog === 'new' && <NewRunDialog project={project} onClose={() => setDialog(null)} />}
      {dialog === 'junit' && <JUnitDialog project={project} onClose={() => setDialog(null)} />}
    </div>
  );
}

function NewRunDialog({ project, onClose }: { project: ProjectView; onClose: () => void }) {
  const P = project.key;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [documentId, setDocumentId] = useState('');
  const [keys, setKeys] = useState('');
  const [variantId, setVariantId] = useState('');
  const docs = useQuery({ queryKey: ['documents', P], queryFn: () => api.documents(P) });
  const variants = useQuery({ queryKey: ['variants', P], queryFn: () => api.variants(P) });
  const create = useMutation({
    mutationFn: () =>
      api.createTestRun(P, {
        name,
        documentId: documentId || undefined,
        testCases: keys.trim() ? keys.split(/[\s,;]+/).filter(Boolean) : undefined,
        variantId: variantId || undefined,
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['testRuns', P] });
      onClose();
      navigate(`/p/${P}/test-runs/${r.number}`);
    },
  });
  return (
    <Modal title="New test run" onClose={onClose}>
      <label className="field">
        Name
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Release 2.1 system test" />
      </label>
      <label className="field">
        Plan: every test case in a document
        <select value={documentId} onChange={(e) => setDocumentId(e.target.value)}>
          <option value="">(none)</option>
          {docs.data?.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        and/or these test cases (IDs)
        <input value={keys} onChange={(e) => setKeys(e.target.value)} placeholder="TC-0001, TC-0002" />
      </label>
      {!!variants.data?.length && (
        <label className="field">
          Product variant under test (optional)
          <select value={variantId} onChange={(e) => setVariantId(e.target.value)}>
            <option value="">(none)</option>
            {variants.data.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="row">
        <span className="spacer" />
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={!name.trim() || create.isPending} onClick={() => create.mutate()}>
          Create
        </button>
      </div>
      {create.isError && <p className="error small">{(create.error as Error).message}</p>}
    </Modal>
  );
}

function JUnitDialog({ project, onClose }: { project: ProjectView; onClose: () => void }) {
  const P = project.key;
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const run = useMutation({
    mutationFn: () => api.importJUnit(P, file!, { name: name || undefined, close: true }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['testRuns', P] }),
  });
  return (
    <Modal title="Upload JUnit results" onClose={onClose}>
      <p className="muted small">
        A JUnit XML report from any test runner. Each test is matched to a test case by an ID in its name or class name (e.g. <span className="mono">test_TC_0012</span> or{' '}
        <span className="mono">TC-0012 brake latency</span>) or by a <span className="mono">rm.key</span> property. CI can post the same file to{' '}
        <span className="mono">/api/v1/projects/{P}/test-runs/import/junit</span> with a project API token.
      </p>
      <label className="field">
        Report (.xml)
        <input type="file" accept=".xml" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
      <label className="field">
        Run name (optional)
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="row">
        <span className="spacer" />
        <button onClick={onClose}>Close</button>
        <button className="primary" disabled={!file || run.isPending || !!run.data} onClick={() => run.mutate()}>
          Upload
        </button>
      </div>
      {run.isError && <p className="error small">{(run.error as Error).message}</p>}
      {run.data && (
        <div className="small">
          <p className="ok">
            Run #{run.data.run.number}: {run.data.recorded.length} result(s) recorded.{' '}
            <Link to={`/p/${P}/test-runs/${run.data.run.number}`} onClick={onClose}>
              Open it
            </Link>
          </p>
          {run.data.unmatched.length > 0 && (
            <p className="warn">
              {run.data.unmatched.length} test(s) matched no test case: {run.data.unmatched.slice(0, 8).map((u) => u.name).join(', ')}
              {run.data.unmatched.length > 8 ? '…' : ''}
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}

/** One run: its planned and executed test cases, with recording for open runs. */
export function TestRunPage({ project }: { project: ProjectView }) {
  const P = project.key;
  const { runId = '' } = useParams();
  const qc = useQueryClient();
  const run = useQuery({ queryKey: ['testRun', P, runId], queryFn: () => api.testRun(P, runId) });
  const cols = useColumnWidths(`rm.testrun.widths.${P}`);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);
  const refresh = (r: TestRunDetailView) => {
    qc.setQueryData(['testRun', P, runId], r);
    void qc.invalidateQueries({ queryKey: ['testRuns', P] });
    void qc.invalidateQueries({ queryKey: ['coverage', P] });
  };
  const record = useMutation({
    mutationFn: (v: { testCase: string; result: TestResult }) => api.recordResults(P, runId, { results: [{ ...v, notes: notes[v.testCase]?.trim() || undefined }] }),
    onSuccess: (r, v) => {
      refresh(r);
      setNotes((n) => ({ ...n, [v.testCase]: '' }));
    },
  });
  const close = useMutation({ mutationFn: () => api.closeTestRun(P, runId), onSuccess: refresh });
  if (run.error) return <p className="error">{(run.error as Error).message}</p>;
  if (!run.data) return <p className="muted">Loading…</p>;
  const r = run.data;
  const canRecord = r.status === 'open' && project.myPermissions.includes('test_run.record');
  return (
    <div className="page">
      <p className="small">
        <Link to={`/p/${P}/test-runs`}>← Test runs</Link>
      </p>
      <div className="row">
        <h1>
          #{r.number} {r.name}
        </h1>
        <span className="badge">{r.status}</span>
        <span className="spacer" />
        {r.status === 'open' && project.myPermissions.includes('test_run.close') && (
          <button onClick={() => close.mutate()} title="A closed run is frozen: no more results can be added">
            Close run
          </button>
        )}
      </div>
      <p className="small">
        <Totals t={r.totals} />
        {r.ci && (
          <span className="muted">
            {' '}
            · CI {r.ci.provider ?? ''} {r.ci.branch && `branch ${r.ci.branch}`} {r.ci.commitSha && `commit ${r.ci.commitSha.slice(0, 8)}`}{' '}
            {r.ci.buildUrl && (
              <a href={r.ci.buildUrl} target="_blank" rel="noreferrer">
                build
              </a>
            )}
          </span>
        )}
      </p>
      {r.description && <p>{r.description}</p>}
      <table className="grid">
        <thead>
          <tr>
            <Th id="key" cols={cols} width={100}>Test case</Th>
            <Th id="title" cols={cols}>Title</Th>
            <Th id="result" cols={cols} width={110}>Result</Th>
            <Th id="ver" cols={cols} width={80}>Version</Th>
            <Th id="notes" cols={cols} width={220}>Notes</Th>
            {canRecord && <Th id="rec" cols={cols} width={260}>Record</Th>}
          </tr>
        </thead>
        <tbody>
          {r.cases.map((c) => (
            <Fragment key={c.testCase.key}>
              <tr className="clickable" onClick={() => setOpen(open === c.testCase.key ? null : c.testCase.key)}>
                <td>
                  <Link className="key" to={`?artifact=${c.testCase.key}`} onClick={(e) => e.stopPropagation()}>
                    {c.testCase.key}
                  </Link>
                </td>
                <td>{c.testCase.title}</td>
                <td className={resultClass(c.latest?.result ?? 'Not Run')}>
                  {c.latest?.result ?? 'Not Run'}
                  {c.stale && (
                    <span className="suspect-flag" title="The test case changed after this result was recorded">
                      {' '}
                      ⚠ out of date
                    </span>
                  )}
                </td>
                <td>{c.latest ? `v${c.latest.testedVersionNumber}` : ''}</td>
                <td className="small">{c.latest?.notes}</td>
                {canRecord && (
                  <td onClick={(e) => e.stopPropagation()}>
                    <div className="row">
                      <input className="grow" placeholder="Notes" value={notes[c.testCase.key] ?? ''} onChange={(e) => setNotes((n) => ({ ...n, [c.testCase.key]: e.target.value }))} />
                      {TEST_RESULTS.map((res) => (
                        <button
                          key={res}
                          className={resultClass(res)}
                          disabled={record.isPending}
                          title={`Record ${res}`}
                          onClick={() => record.mutate({ testCase: c.testCase.key, result: res })}
                        >
                          {res === 'Not Run' ? '–' : res[0]}
                        </button>
                      ))}
                    </div>
                  </td>
                )}
              </tr>
              {open === c.testCase.key && c.history.length > 0 && (
                <tr>
                  <td colSpan={canRecord ? 6 : 5}>
                    <ul className="small">
                      {c.history.map((h) => (
                        <li key={h.id}>
                          <span className={resultClass(h.result)}>{h.result}</span> on v{h.testedVersionNumber}, {new Date(h.recordedAt).toLocaleString()} by {h.recordedBy.username}
                          {h.notes && `: ${h.notes}`}
                        </li>
                      ))}
                    </ul>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      {record.isError && <p className="error small">{(record.error as Error).message}</p>}
      {close.isError && <p className="error small">{(close.error as Error).message}</p>}
    </div>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ImportReportView, InterchangeFormat, ProjectView } from '@rm/domain';
import { api } from '../api';
import { Modal } from './Modal';
import { Th, useColumnWidths } from './ResizableColumns';

const FORMATS: { value: InterchangeFormat; label: string; hint: string }[] = [
  { value: 'reqif', label: 'ReqIF 1.2 (.reqif)', hint: 'For DOORS, Polarion, Jama, Codebeamer and other ReqIF tools.' },
  { value: 'reqifz', label: 'ReqIF archive (.reqifz)', hint: 'ReqIF plus embedded files (images, objects).' },
  { value: 'docx', label: 'Word (.docx)', hint: 'Headings and "[ID] Title" paragraphs. Edit in Word and import it back.' },
  { value: 'xlsx', label: 'Excel (.xlsx)', hint: 'One row per item with an ID column. Edit in Excel and import it back.' },
];

/** Export a document (optionally one variant, optionally into a Word template). */
export function ExportDialog({ project, docId, onClose }: { project: ProjectView; docId: string; onClose: () => void }) {
  const P = project.key;
  const [format, setFormat] = useState<InterchangeFormat>('reqif');
  const [variantId, setVariantId] = useState('');
  const [template, setTemplate] = useState<File | null>(null);
  const variants = useQuery({ queryKey: ['variants', P], queryFn: () => api.variants(P) });
  const run = useMutation({ mutationFn: () => api.exportDocument(P, docId, format, variantId || undefined, format === 'docx' && template ? template : undefined) });
  return (
    <Modal title="Export document" onClose={onClose}>
      <label className="field">
        Format
        <select value={format} onChange={(e) => setFormat(e.target.value as InterchangeFormat)}>
          {FORMATS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      <p className="muted small">{FORMATS.find((f) => f.value === format)!.hint}</p>
      {!!variants.data?.length && (
        <label className="field">
          Variant
          <select value={variantId} onChange={(e) => setVariantId(e.target.value)}>
            <option value="">All items (no variant filter)</option>
            {variants.data.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {format === 'docx' && (
        <label className="field">
          Word template (optional): its styles, headers, footers and page setup are kept
          <input type="file" accept=".docx,.dotx" onChange={(e) => setTemplate(e.target.files?.[0] ?? null)} />
        </label>
      )}
      <div className="row">
        <span className="spacer" />
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={run.isPending} onClick={() => run.mutate()}>
          {run.isPending ? 'Exporting…' : 'Download'}
        </button>
      </div>
      {run.isError && <p className="error small">{(run.error as Error).message}</p>}
    </Modal>
  );
}

/**
 * Import a ReqIF / Word / Excel file. A dry run comes first and shows what would
 * change; applying does it all in one go (or nothing, if anything fails).
 */
export function ImportDialog({ project, docId, onClose }: { project: ProjectView; docId?: string; onClose: () => void }) {
  const P = project.key;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [file, setFile] = useState<File | null>(null);
  const [target, setTarget] = useState<'this' | 'new'>(docId ? 'this' : 'new');
  const [title, setTitle] = useState('');
  const [defaultItemType, setDefaultItemType] = useState('SystemReq');
  const [typeMap, setTypeMap] = useState('');
  const [report, setReport] = useState<ImportReportView | null>(null);
  const itemTypes = useQuery({ queryKey: ['itemTypes', P], queryFn: () => api.itemTypes(P) });
  const query = (dryRun: boolean) => ({
    documentId: target === 'this' ? docId : undefined,
    title: target === 'new' && title.trim() ? title.trim() : undefined,
    defaultItemType,
    typeMap: typeMap.trim() || undefined,
    dryRun: dryRun ? 'true' : undefined,
  });
  const run = useMutation({
    mutationFn: (dryRun: boolean) => api.importFile(P, file!, query(dryRun)),
    onSuccess: (r) => {
      setReport(r);
      if (!r.dryRun && !r.errors.length) {
        void qc.invalidateQueries({ queryKey: ['documents', P] });
        void qc.invalidateQueries({ queryKey: ['tree', P] });
        void qc.invalidateQueries({ queryKey: ['artifacts', P] });
        void qc.invalidateQueries();
        if (r.document && r.document.id !== docId) navigate(`/p/${P}/d/${r.document.id}`);
      }
    },
  });
  const applied = report && !report.dryRun && !report.errors.length;
  return (
    <Modal title="Import ReqIF, Word or Excel" onClose={onClose} wide>
      <label className="field">
        File (.reqif, .reqifz, .docx or .xlsx)
        <input
          type="file"
          accept=".reqif,.reqifz,.xml,.docx,.xlsx"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setReport(null);
          }}
        />
      </label>
      {docId && (
        <div className="row small">
          <label>
            <input type="radio" checked={target === 'this'} onChange={() => setTarget('this')} /> Merge into this document
          </label>
          <label>
            <input type="radio" checked={target === 'new'} onChange={() => setTarget('new')} /> Match by the file's own IDs, or make a new document
          </label>
        </div>
      )}
      {target === 'new' && <input className="grow" placeholder="Title for a new document (default: from the file)" value={title} onChange={(e) => setTitle(e.target.value)} />}
      <details>
        <summary className="small">Options</summary>
        <label className="field">
          Item type for untyped content (Word paragraphs, unknown ReqIF types)
          <select value={defaultItemType} onChange={(e) => setDefaultItemType(e.target.value)}>
            {itemTypes.data?.map((t) => (
              <option key={t.key} value={t.key}>
                {t.definition.name} ({t.key})
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Type map, JSON: the file's type names to this project's item types
          <input className="mono" placeholder='{"Requirement": "SystemReq", "Test": "TestCase"}' value={typeMap} onChange={(e) => setTypeMap(e.target.value)} />
        </label>
      </details>
      <p className="muted small">
        Items are matched by ID, never duplicated. Items missing from the file are kept, and an existing item's status is never changed by an import. Values with no field
        here are kept and written back out on the next export.
      </p>
      <div className="row">
        <span className="spacer" />
        <button onClick={onClose}>{applied ? 'Close' : 'Cancel'}</button>
        <button disabled={!file || run.isPending} onClick={() => run.mutate(true)}>
          Preview changes
        </button>
        <button className="primary" disabled={!file || run.isPending || !!applied} onClick={() => run.mutate(false)}>
          Import
        </button>
      </div>
      {run.isError && <p className="error small">{(run.error as Error).message}</p>}
      {report && <ImportReport report={report} projectKey={P} />}
    </Modal>
  );
}

function ImportReport({ report, projectKey }: { report: ImportReportView; projectKey: string }) {
  const cols = useColumnWidths(`rm.import.widths.${projectKey}`);
  const t = report.totals;
  const changed = report.items.filter((i) => i.action !== 'unchanged' || (i.placement && i.placement !== 'kept'));
  return (
    <div>
      <h3>
        {report.dryRun ? 'Preview: nothing has changed yet' : report.errors.length ? 'Not imported: nothing has changed' : 'Imported'}
      </h3>
      <p className="small">
        {t.created} new, {t.updated} updated, {t.unchanged} unchanged{t.errors ? `, ${t.errors} errors` : ''}. Links: {report.links.created} new, {report.links.existing} already there
        {report.links.skipped.length ? `, ${report.links.skipped.length} skipped` : ''}.
        {report.document && ` Document: ${report.document.title}${report.document.created ? ' (new)' : ''}.`}
      </p>
      {report.errors.map((e, i) => (
        <p key={i} className="error small">
          {e}
        </p>
      ))}
      {report.warnings.map((w, i) => (
        <p key={i} className="warn small">
          {w}
        </p>
      ))}
      {changed.length > 0 && (
        <table className="grid">
          <thead>
            <tr>
              <Th id="key" cols={cols} width={100}>ID</Th>
              <Th id="title" cols={cols}>Title</Th>
              <Th id="action" cols={cols} width={90}>Change</Th>
              <Th id="what" cols={cols} width={160}>What</Th>
              <Th id="src" cols={cols} width={120}>From</Th>
            </tr>
          </thead>
          <tbody>
            {changed.map((i, n) => (
              <tr key={n}>
                <td className="key">{i.key ?? 'new'}</td>
                <td>{i.title}</td>
                <td className={i.action === 'error' ? 'error' : ''}>{i.action}</td>
                <td className="small">
                  {[...(i.changed ?? []), ...(i.placement && i.placement !== 'kept' ? [i.placement === 'added' ? 'placed' : 'moved'] : []), ...(i.extension?.length ? [`kept: ${i.extension.join(', ')}`] : [])].join(', ')}
                  {i.message && <span className="error"> {i.message}</span>}
                </td>
                <td className="muted small">{i.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {report.notInFile.length > 0 && (
        <p className="muted small">
          Not in the file (kept): {report.notInFile.map((x) => x.key).join(', ')}
        </p>
      )}
    </div>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { FEATURE_KINDS, type FeatureKind, type FeatureView, type ProjectView, type VariantView } from '@rm/domain';
import { api } from '../api';
import { Th, useColumnWidths } from '../components/ResizableColumns';

const KIND_HELP: Record<FeatureKind, string> = {
  mandatory: 'always included when its parent is',
  optional: 'may be included',
  alternative: 'exactly one of its alternative siblings',
  or: 'at least one of its "or" siblings',
};

/**
 * Variant management: the feature model (a tree of features) and variants (named,
 * valid feature selections). Items opt into variants with an applicability rule.
 */
export function VariantsPage({ project }: { project: ProjectView }) {
  const P = project.key;
  const qc = useQueryClient();
  const can = project.myPermissions.includes('variant.manage');
  const features = useQuery({ queryKey: ['features', P], queryFn: () => api.features(P) });
  const variants = useQuery({ queryKey: ['variants', P], queryFn: () => api.variants(P) });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['features', P] });
    void qc.invalidateQueries({ queryKey: ['variants', P] });
  };
  const all = features.data ?? [];
  return (
    <div className="page">
      <h1>Features &amp; variants</h1>
      <p className="muted small">
        Give an item an applicability rule (in its side panel, Details tab), e.g. <span className="applic">ACC AND (Radar OR Camera) AND NOT Trailer</span>. An item with no rule
        is in every variant. A document can then be viewed, exported, baselined or branched for one variant; leaving out a heading leaves out its whole section.
      </p>
      <div className="row" style={{ alignItems: 'flex-start', gap: 24 }}>
        <section className="grow">
          <h3>Feature model</h3>
          {all.length === 0 && <p className="muted small">No features yet.</p>}
          <FeatureTree all={all} parent={null} project={project} onChange={refresh} />
          {can && <NewFeatureForm project={project} all={all} onDone={refresh} />}
        </section>
        <section className="grow">
          <h3>Variants</h3>
          <VariantsTable project={project} variants={variants.data ?? []} features={all} onChange={refresh} />
          {can && all.length > 0 && <VariantForm project={project} features={all} onDone={refresh} />}
        </section>
      </div>
    </div>
  );
}

function FeatureTree({ all, parent, project, onChange }: { all: FeatureView[]; parent: string | null; project: ProjectView; onChange: () => void }) {
  const kids = all.filter((f) => f.parentKey === parent);
  if (!kids.length) return null;
  return (
    <ul className="feature-tree">
      {kids.map((f) => (
        <li key={f.key}>
          <FeatureRow f={f} project={project} onChange={onChange} />
          <FeatureTree all={all} parent={f.key} project={project} onChange={onChange} />
        </li>
      ))}
    </ul>
  );
}

function FeatureRow({ f, project, onChange }: { f: FeatureView; project: ProjectView; onChange: () => void }) {
  const P = project.key;
  const retire = useMutation({ mutationFn: () => api.updateFeature(P, f.key, f.versionNumber, { retired: !f.retired }), onSuccess: onChange });
  return (
    <span className="row small" style={{ display: 'inline-flex' }}>
      <span className="applic">{f.key}</span>
      <span style={f.retired ? { textDecoration: 'line-through' } : undefined}>{f.name}</span>
      <span className="muted" title={KIND_HELP[f.kind]}>
        {f.kind}
      </span>
      {project.myPermissions.includes('variant.manage') && (
        <button className="link small" onClick={() => retire.mutate()} title={f.retired ? 'Use this feature again' : 'Retire: keeps history, but new variants cannot select it'}>
          {f.retired ? 'restore' : 'retire'}
        </button>
      )}
      {retire.isError && <span className="error">{(retire.error as Error).message}</span>}
    </span>
  );
}

function NewFeatureForm({ project, all, onDone }: { project: ProjectView; all: FeatureView[]; onDone: () => void }) {
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [parentKey, setParentKey] = useState('');
  const [kind, setKind] = useState<FeatureKind>('optional');
  const create = useMutation({
    mutationFn: () => api.createFeature(project.key, { key, name: name || key, parentKey: parentKey || null, kind }),
    onSuccess: () => {
      setKey('');
      setName('');
      onDone();
    },
  });
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        if (key.trim()) create.mutate();
      }}
    >
      <div className="row">
        <input placeholder="Key, e.g. ACC" value={key} onChange={(e) => setKey(e.target.value)} style={{ width: 110 }} />
        <input className="grow" placeholder="Name, e.g. Adaptive cruise control" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="row">
        <select value={parentKey} onChange={(e) => setParentKey(e.target.value)}>
          <option value="">(top level)</option>
          {all.map((f) => (
            <option key={f.key} value={f.key}>
              under {f.key}
            </option>
          ))}
        </select>
        <select value={kind} onChange={(e) => setKind(e.target.value as FeatureKind)} title={KIND_HELP[kind]}>
          {FEATURE_KINDS.map((k) => (
            <option key={k} value={k}>
              {k}: {KIND_HELP[k]}
            </option>
          ))}
        </select>
        <button className="primary" disabled={!key.trim() || create.isPending}>
          Add feature
        </button>
      </div>
      {create.isError && <p className="error small">{(create.error as Error).message}</p>}
    </form>
  );
}

function VariantsTable({ project, variants, features, onChange }: { project: ProjectView; variants: VariantView[]; features: FeatureView[]; onChange: () => void }) {
  const P = project.key;
  const cols = useColumnWidths(`rm.variants.widths.${P}`);
  const [editing, setEditing] = useState<string | null>(null);
  const del = useMutation({ mutationFn: (id: string) => api.deleteVariant(P, id, 'Removed in the Variants page'), onSuccess: onChange });
  if (!variants.length) return <p className="muted small">No variants yet.</p>;
  return (
    <table className="grid">
      <thead>
        <tr>
          <Th id="name" cols={cols} width={140}>Name</Th>
          <Th id="features" cols={cols}>Features</Th>
          <Th id="actions" cols={cols} width={120}> </Th>
        </tr>
      </thead>
      <tbody>
        {variants.map((v) =>
          editing === v.id ? (
            <tr key={v.id}>
              <td colSpan={3}>
                <VariantForm
                  project={project}
                  features={features}
                  variant={v}
                  onDone={() => {
                    setEditing(null);
                    onChange();
                  }}
                />
              </td>
            </tr>
          ) : (
            <tr key={v.id}>
              <td>
                <strong>{v.name}</strong>
                {v.description && <div className="muted small">{v.description}</div>}
              </td>
              <td className="small">
                {v.features.join(', ')}
                {v.problems.length > 0 && <div className="error">{v.problems.join('; ')}</div>}
              </td>
              <td>
                {project.myPermissions.includes('variant.manage') && (
                  <span className="row">
                    <button className="link small" onClick={() => setEditing(v.id)}>
                      edit
                    </button>
                    <button className="link small" onClick={() => del.mutate(v.id)}>
                      delete
                    </button>
                  </span>
                )}
              </td>
            </tr>
          ),
        )}
      </tbody>
    </table>
  );
}

/** Pick features for a new or existing variant. Mandatory features and ancestors are added by the server. */
function VariantForm({ project, features, variant, onDone }: { project: ProjectView; features: FeatureView[]; variant?: VariantView; onDone: () => void }) {
  const P = project.key;
  const [name, setName] = useState(variant?.name ?? '');
  const [picked, setPicked] = useState<Set<string>>(new Set(variant?.features ?? []));
  const save = useMutation({
    mutationFn: () => (variant ? api.updateVariant(P, variant.id, variant.versionNumber, { name, features: [...picked] }) : api.createVariant(P, { name, features: [...picked] })),
    onSuccess: () => {
      if (!variant) {
        setName('');
        setPicked(new Set());
      }
      onDone();
    },
  });
  const selectable = features.filter((f) => !f.retired);
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) save.mutate();
      }}
    >
      <input placeholder="Variant name, e.g. Premium EU" value={name} onChange={(e) => setName(e.target.value)} />
      <div className="row small" style={{ flexWrap: 'wrap' }}>
        {selectable.map((f) => (
          <label key={f.key} title={`${f.name} (${f.kind})`}>
            <input
              type="checkbox"
              checked={picked.has(f.key)}
              onChange={(e) => {
                const n = new Set(picked);
                if (e.target.checked) n.add(f.key);
                else n.delete(f.key);
                setPicked(n);
              }}
            />{' '}
            {f.key}
          </label>
        ))}
      </div>
      <div className="row">
        <span className="muted small">Mandatory features and parents are added for you.</span>
        <span className="spacer" />
        {variant && (
          <button type="button" onClick={onDone}>
            Cancel
          </button>
        )}
        <button className="primary" disabled={!name.trim() || save.isPending}>
          {variant ? 'Save' : 'Add variant'}
        </button>
      </div>
      {save.isError && <p className="error small">{(save.error as Error).message}</p>}
    </form>
  );
}

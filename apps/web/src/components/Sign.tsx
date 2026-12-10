import { useState } from 'react';
import type { SignatureMeaning, SignatureView } from '@rm/domain';
import { api } from '../api';

/**
 * Section 4.3: a re-usable "sign" button. Clicking it re-authenticates (the
 * user's own bearer token is re-checked fresh by the server — the signed token
 * challenge) and then calls `onSign` with the resulting one-time token.
 */
export function SignButton({
  meaning,
  label,
  onSign,
  disabled,
}: {
  meaning: SignatureMeaning;
  label: string;
  onSign: (reauthToken: string, comment: string | undefined) => Promise<void>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <button className="primary" disabled={disabled} onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  }
  return (
    <div className="card sign-dialog">
      <p className="small">
        Signing as <strong>{meaning}</strong>. You will be asked to re-authenticate (your current session is re-checked), then this binds your signature to
        the exact item you are signing.
      </p>
      <textarea placeholder="Optional comment" value={comment} onChange={(e) => setComment(e.target.value)} rows={2} />
      {error && <p className="error small">{error}</p>}
      <div className="row">
        <button
          className="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              const { token } = await api.reauth();
              await onSign(token, comment.trim() || undefined);
              setOpen(false);
              setComment('');
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Signing…' : `Re-authenticate & sign (${meaning})`}
        </button>
        <button type="button" onClick={() => setOpen(false)} disabled={busy}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export function SignatureList({ signatures }: { signatures: SignatureView[] | undefined }) {
  if (!signatures?.length) return <p className="muted small">No signatures yet.</p>;
  return (
    <ul className="history">
      {signatures.map((s) => (
        <li key={s.id}>
          <strong>{s.meaning}</strong> by {s.signer.username} · {new Date(s.signedAt).toLocaleString()} (UTC: {s.signedAt})
          {s.comment && <div className="small muted">“{s.comment}”</div>}
          <div className="mono small">hash {s.entityHash.slice(0, 16)}…</div>
        </li>
      ))}
    </ul>
  );
}

import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, Route, Routes, useNavigate } from 'react-router-dom';
import { api } from './api';
import { completeOidcLogin, devLogin, getToken, loadAuthConfig, logout, oidcLogin, type AuthConfig } from './auth';
import { Toasts } from './components/Toast';
import { ProjectsPage } from './pages/ProjectsPage';
import { ProjectLayout } from './pages/ProjectLayout';

export function App() {
  const [cfg, setCfg] = useState<AuthConfig | null>(null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    void (async () => {
      const c = await loadAuthConfig();
      setCfg(c);
      if (window.location.pathname === '/callback') {
        navigate(await completeOidcLogin(), { replace: true });
      }
      setSignedIn(!!(await getToken()));
    })();
  }, [navigate]);

  if (!cfg || signedIn === null) return <div className="centered muted">Loading…</div>;
  if (!signedIn) return <Login cfg={cfg} onDone={() => setSignedIn(true)} />;
  return (
    <>
      <Shell>
        <Routes>
          <Route path="/" element={<ProjectsPage />} />
          <Route path="/p/:projectKey/*" element={<ProjectLayout />} />
          <Route path="*" element={<p>Page not found.</p>} />
        </Routes>
      </Shell>
      <Toasts />
    </>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  return (
    <div className="app">
      <header className="topbar">
        <Link to="/" className="brand">
          Requirements
        </Link>
        <span className="spacer" />
        {me.data && <span className="muted">{me.data.displayName ?? me.data.username}</span>}
        <button className="link" onClick={() => void logout()}>
          Sign out
        </button>
      </header>
      <main className="content">{children}</main>
    </div>
  );
}

function Login({ cfg, onDone }: { cfg: AuthConfig; onDone: () => void }) {
  const [username, setUsername] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="centered">
      <div className="card login">
        <h1>Requirements</h1>
        {cfg.mode === 'oidc' ? (
          <button className="primary" onClick={() => void oidcLogin()}>
            Sign in with Keycloak
          </button>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              devLogin(username.trim().toLowerCase())
                .then(onDone)
                .catch((err: Error) => setError(err.message));
            }}
          >
            <p className="warn">Development sign-in: no password. Never use this mode in production.</p>
            <label>
              Username
              <input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} placeholder="e.g. alice" />
            </label>
            <button className="primary" type="submit" disabled={username.trim().length < 2}>
              Sign in
            </button>
            {error && <p className="error">{error}</p>}
          </form>
        )}
      </div>
    </div>
  );
}

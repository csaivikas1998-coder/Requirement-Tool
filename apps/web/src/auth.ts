import { UserManager, WebStorageStateStore } from 'oidc-client-ts';

/**
 * Sign-in. In production the app uses Keycloak (OIDC authorization code + PKCE).
 * When the API runs with AUTH_MODE=dev, a username-only login is offered instead.
 */
export interface AuthConfig {
  mode: 'oidc' | 'dev';
  issuer: string | null;
  clientId: string;
}

const DEV_TOKEN = 'rm.devToken';
let manager: UserManager | null = null;
let config: AuthConfig | null = null;

export async function loadAuthConfig(): Promise<AuthConfig> {
  if (config) return config;
  const r = await fetch('/api/v1/auth/config');
  config = (await r.json()) as AuthConfig;
  if (config.mode === 'oidc' && config.issuer) {
    manager = new UserManager({
      authority: config.issuer,
      client_id: config.clientId,
      redirect_uri: `${window.location.origin}/callback`,
      post_logout_redirect_uri: window.location.origin,
      response_type: 'code',
      scope: 'openid profile email',
      userStore: new WebStorageStateStore({ store: window.sessionStorage }),
      automaticSilentRenew: true,
    });
  }
  return config;
}

export async function getToken(): Promise<string | null> {
  if (config?.mode === 'dev') return sessionStorage.getItem(DEV_TOKEN);
  const user = await manager?.getUser();
  return user && !user.expired ? user.access_token : null;
}

export async function devLogin(username: string): Promise<void> {
  const r = await fetch('/api/v1/dev/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username }) });
  if (!r.ok) throw new Error('dev login failed');
  sessionStorage.setItem(DEV_TOKEN, ((await r.json()) as { token: string }).token);
}

export async function oidcLogin(): Promise<void> {
  await manager?.signinRedirect({ state: window.location.pathname });
}

export async function completeOidcLogin(): Promise<string> {
  const user = await manager!.signinRedirectCallback();
  return typeof user.state === 'string' ? user.state : '/';
}

export async function logout(): Promise<void> {
  sessionStorage.removeItem(DEV_TOKEN);
  if (config?.mode === 'oidc') await manager?.signoutRedirect();
  else window.location.assign('/');
}

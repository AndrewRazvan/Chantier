export type Role = 'homeowner' | 'contractor';

export interface Session {
  accessToken: string;
  refreshToken: string;
  email: string;
  userId: string;
  role: Role;
  contractor: ContractorProfile | null;
}

export interface ContractorProfile {
  companyName: string;
  trade: string;
  regions: string[];
  /** Added in API 0.3.0, so optional. */
  languages?: string[];
  /** Added in API 0.4.0, so optional. Every trade offered, main `trade` first. */
  trades?: string[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const SESSION_KEY = 'chantier.session';
const SESSION_EVENT = 'chantier-session';

export function getSession(): Session | null {
  const stored = sessionStorage.getItem(SESSION_KEY);
  return stored ? (JSON.parse(stored) as Session) : null;
}

function saveSession(session: Session | null): void {
  if (session) {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } else {
    sessionStorage.removeItem(SESSION_KEY);
  }
  window.dispatchEvent(new Event(SESSION_EVENT));
}

export function subscribeSession(listener: () => void): () => void {
  window.addEventListener(SESSION_EVENT, listener);
  return () => window.removeEventListener(SESSION_EVENT, listener);
}

export const signOut = () => saveSession(null);

/** Keeps the signed-in contractor's profile current after they change it. */
export function rememberContractorProfile(contractor: ContractorProfile): void {
  const session = getSession();
  if (session) saveSession({ ...session, contractor });
}

async function send<T>(path: string, init: RequestInit, token?: string): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      // Kept, so a caller can add Idempotency-Key.
      ...(init.headers as Record<string, string> | undefined),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(
      response.status,
      body?.code ?? 'unknown_error',
      body?.detail ?? body?.title ?? 'Something went wrong. Try again.',
    );
  }
  return body as T;
}

const post = <T>(path: string, data: unknown) =>
  send<T>(path, { method: 'POST', body: JSON.stringify(data) });

interface Tokens {
  accessToken: string;
  refreshToken: string;
}

export async function signIn(email: string, password: string): Promise<Session> {
  const tokens = await post<Tokens>('/v1/auth/login', { email, password });
  const me = await send<{ id: string; role: Role; contractor: ContractorProfile | null }>(
    '/v1/me',
    { method: 'GET' },
    tokens.accessToken,
  );
  const session = {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    email,
    userId: me.id,
    role: me.role,
    contractor: me.contractor,
  };
  saveSession(session);
  return session;
}

export async function signUp(
  email: string,
  password: string,
  role: Role,
  contractor?: ContractorProfile,
): Promise<Session> {
  await post('/v1/auth/register', { email, password, role, contractor });
  return signIn(email, password);
}

// Refresh tokens are single use and replaying one ends the session,
// so simultaneous 401s must share one refresh call.
let refreshing: Promise<Session> | null = null;

function refreshSession(current: Session): Promise<Session> {
  refreshing ??= post<Tokens>('/v1/auth/refresh', { refreshToken: current.refreshToken })
    .then((tokens) => {
      const session = { ...current, ...tokens };
      saveSession(session);
      return session;
    })
    .catch((error: unknown) => {
      saveSession(null);
      throw error;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

/** For protected endpoints. Renews an expired access token once, then retries. */
export async function authedFetch<T>(path: string, init: RequestInit = { method: 'GET' }) {
  const session = getSession();
  if (!session) {
    throw new ApiError(401, 'invalid_token', 'Please sign in again.');
  }
  try {
    return await send<T>(path, init, session.accessToken);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'invalid_token') {
      const renewed = await refreshSession(session);
      return send<T>(path, init, renewed.accessToken);
    }
    throw error;
  }
}

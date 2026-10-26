import { ANON_TOKEN_HEADER, CSRF_COOKIE, CSRF_HEADER, type StaffUserDTO } from '@askbox/shared';
import { deviceToken } from './storage';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
  /** Network failures, timeouts, 5xx and rate limits are worth retrying. */
  get retryable() {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

// ---------- Staff session (access token in memory, refresh token in httpOnly cookie) ----------

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
const authListeners = new Set<(user: StaffUserDTO | null) => void>();

export function getAccessToken() {
  return accessToken;
}

export function setSession(token: string | null, user: StaffUserDTO | null) {
  accessToken = token;
  for (const l of authListeners) l(user);
}

export function onAuthChange(l: (user: StaffUserDTO | null) => void) {
  authListeners.add(l);
  return () => {
    authListeners.delete(l);
  };
}

function readCookie(name: string): string | null {
  const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]!) : null;
}

/** Uses the refresh cookie to get a new access token. Shared by concurrent callers. */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    const csrf = readCookie(CSRF_COOKIE);
    if (!csrf) return false;
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { [CSRF_HEADER]: csrf },
      });
      if (!res.ok) {
        setSession(null, null);
        return false;
      }
      const data = (await res.json()) as { accessToken: string; user: StaffUserDTO };
      setSession(data.accessToken, data.user);
      return true;
    } catch {
      return false;
    }
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

// ---------- Fetch wrapper ----------

export interface RequestOptions {
  method?: string;
  body?: unknown;
  /** 'staff' adds the bearer token and retries once after refreshing. 'device' adds the anon token. */
  auth?: 'staff' | 'device' | 'none';
  headers?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

async function rawRequest(path: string, opts: RequestOptions): Promise<Response> {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.auth === 'staff' && accessToken) headers.authorization = `Bearer ${accessToken}`;
  if (opts.auth === 'device') headers[ANON_TOKEN_HEADER] = deviceToken();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 15_000);
  opts.signal?.addEventListener('abort', () => ctrl.abort());
  try {
    return await fetch(path, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
      signal: ctrl.signal,
    });
  } catch {
    throw new ApiError(0, 'network', 'No connection. We will keep trying.');
  } finally {
    clearTimeout(timer);
  }
}

async function toError(res: Response): Promise<ApiError> {
  let code = 'error';
  let message = `Request failed (${res.status})`;
  try {
    const body = (await res.json()) as { error?: string; message?: string };
    code = body.error ?? code;
    message = body.message ?? message;
  } catch {
    /* not JSON */
  }
  const ra = Number(res.headers.get('retry-after'));
  return new ApiError(res.status, code, message, Number.isFinite(ra) ? ra : undefined);
}

export async function request(path: string, opts: RequestOptions = {}): Promise<Response> {
  let res = await rawRequest(path, opts);
  if (res.status === 401 && opts.auth === 'staff' && (await refreshSession())) {
    res = await rawRequest(path, opts);
  }
  if (!res.ok) throw await toError(res);
  return res;
}

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const res = await request(path, opts);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const staffApi = <T>(path: string, opts: Omit<RequestOptions, 'auth'> = {}) =>
  api<T>(path, { ...opts, auth: 'staff' });

/** Downloads a protected file (QR, PDF, CSV) via fetch so the bearer token is sent. */
export async function download(path: string) {
  const res = await request(path, { auth: 'staff', timeoutMs: 60_000 });
  const blob = await res.blob();
  const name =
    /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'download';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

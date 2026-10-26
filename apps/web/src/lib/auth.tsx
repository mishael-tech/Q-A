import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { CSRF_COOKIE, CSRF_HEADER, type StaffUserDTO } from '@askbox/shared';
import { api, onAuthChange, refreshSession, setSession } from './api';
import { reconnectSocket } from './socket';

interface AuthState {
  status: 'loading' | 'anon' | 'authed';
  user: StaffUserDTO | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  setUser: (u: StaffUserDTO) => void;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUserState] = useState<StaffUserDTO | null>(null);
  const [status, setStatus] = useState<AuthState['status']>('loading');

  useEffect(() => {
    const off = onAuthChange((u) => {
      setUserState(u);
      setStatus(u ? 'authed' : 'anon');
    });
    // Restore the session from the refresh cookie on page load.
    void refreshSession().then((ok) => {
      if (ok) reconnectSocket();
      else setStatus('anon');
    });
    // Keep the 15-minute access token fresh while the console is open.
    const t = setInterval(() => void refreshSession(), 12 * 60 * 1000);
    return () => {
      off();
      clearInterval(t);
    };
  }, []);

  const value: AuthState = {
    status,
    user,
    async login(email, password) {
      const r = await api<{ accessToken: string; user: StaffUserDTO }>('/api/auth/login', {
        body: { email, password },
      });
      setSession(r.accessToken, r.user);
      reconnectSocket();
    },
    async logout() {
      const csrf = document.cookie.match(new RegExp(`(?:^|; )${CSRF_COOKIE}=([^;]*)`))?.[1];
      await api('/api/auth/logout', {
        method: 'POST',
        headers: csrf ? { [CSRF_HEADER]: decodeURIComponent(csrf) } : {},
      }).catch(() => undefined);
      setSession(null, null);
      reconnectSocket();
    },
    setUser: (u) => setUserState(u),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}

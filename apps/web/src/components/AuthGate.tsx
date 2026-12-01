import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, LogOut, UserPlus, X } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, api, type AuthStatus } from '../api';
import { useT } from '../i18n';
import { Brand, LanguageSwitch, useToast } from './ui';

/**
 * Shows first-run setup or the sign-in screen until there is a session; renders the app after.
 * With login disabled on the server (ZETTRA_AUTH=off) it renders the app directly.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const t = useT();
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['auth'], queryFn: api.authStatus, staleTime: 60_000, retry: false });

  useEffect(() => {
    const onUnauthorized = () => void qc.invalidateQueries({ queryKey: ['auth'] });
    window.addEventListener('zettra:unauthorized', onUnauthorized);
    return () => window.removeEventListener('zettra:unauthorized', onUnauthorized);
  }, [qc]);

  if (status.isPending) return <div className="auth-splash">{t('auth.checking')}</div>;
  const s = status.data;
  if (!s || !s.authEnabled || s.user) return <>{children}</>;
  // A new identity: drop everything cached for the previous one and load afresh.
  const done = () => void qc.resetQueries();
  return s.setupRequired ? <SetupScreen onDone={done} /> : <LoginScreen onDone={done} />;
}

function AuthCard({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <div className="onboarding-backdrop auth-backdrop">
      <div className="onboarding glass auth-card" role="dialog" aria-modal="true" aria-labelledby="auth-title">
        <div className="ob-top">
          <Brand />
          <LanguageSwitch />
        </div>
        <h2 id="auth-title">{title}</h2>
        <p className="ob-sub">{lead}</p>
        {children}
      </div>
    </div>
  );
}

/** Known server refusals in the UI language; anything else is shown as the server sent it. */
function useAuthError() {
  const t = useT();
  return (err: unknown, kind: 'login' | 'setup' | 'password' | 'user'): string => {
    const status = err instanceof ApiError ? err.status : 0;
    if (status === 429) return t('auth.throttled');
    if (kind === 'login' && status === 401) return t('auth.wrongLogin');
    if (kind === 'setup' && status === 403) return t('auth.wrongCode');
    if (kind === 'password' && status === 403) return t('auth.wrongPassword');
    if (kind === 'user' && status === 400 && /in use/.test((err as Error).message)) return t('auth.emailTaken');
    return (err as Error).message;
  };
}

function useSubmit(run: () => Promise<unknown>, onDone: () => void, kind: 'login' | 'setup' | 'password' | 'user') {
  const describe = useAuthError();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await run();
      onDone();
    } catch (err) {
      setError(describe(err, kind));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

function SetupScreen({ onDone }: { onDone: () => void }) {
  const t = useT();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, submit } = useSubmit(() => api.setup({ code, email, password, ...(name ? { displayName: name } : {}) }), onDone, 'setup');
  return (
    <AuthCard title={t('auth.setupTitle')} lead={t('auth.setupLead')}>
      <form className="form-grid auth-form" onSubmit={submit}>
        <label>
          {t('auth.code')}
          <input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" spellCheck={false} required autoFocus />
        </label>
        <label>
          {t('auth.name')}
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
        </label>
        <label>
          {t('auth.email')}
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
        </label>
        <label>
          {t('auth.password')}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={10} required />
          <span className="faint">{t('auth.passwordHint')}</span>
        </label>
        {error && <div className="auth-error" role="alert">{error}</div>}
        <button className="btn primary" type="submit" disabled={busy}>
          {t('auth.create')}
        </button>
      </form>
    </AuthCard>
  );
}

function LoginScreen({ onDone }: { onDone: () => void }) {
  const t = useT();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, submit } = useSubmit(() => api.login(email, password), onDone, 'login');
  return (
    <AuthCard title={t('auth.loginTitle')} lead={t('auth.loginLead')}>
      <form className="form-grid auth-form" onSubmit={submit}>
        <label>
          {t('auth.email')}
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required autoFocus />
        </label>
        <label>
          {t('auth.password')}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </label>
        {error && <div className="auth-error" role="alert">{error}</div>}
        <button className="btn primary" type="submit" disabled={busy}>
          {t('auth.login')}
        </button>
      </form>
    </AuthCard>
  );
}

/** Sidebar account row: who is signed in, account dialog, sign out. Hidden when login is off. */
export function AccountRow() {
  const t = useT();
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['auth'], queryFn: api.authStatus, staleTime: 60_000, retry: false });
  const [open, setOpen] = useState(false);
  const user = (status.data as AuthStatus | undefined)?.user;
  if (!user) return null;
  const signOut = async () => {
    await api.logout().catch(() => undefined);
    await qc.resetQueries();
  };
  return (
    <div className="sb-account">
      <button type="button" className="sb-account-name" onClick={() => setOpen(true)} title={t('auth.account')}>
        <span className="avatar" aria-hidden="true">{(user.displayName || user.email).slice(0, 1).toUpperCase()}</span>
        <span className="label">{user.displayName || user.email}</span>
      </button>
      <button type="button" className="icon-btn" aria-label={t('auth.logout')} title={t('auth.logout')} onClick={() => void signOut()}>
        <LogOut />
      </button>
      {open && <AccountDialog isOwner={user.role === 'owner'} onClose={() => setOpen(false)} />}
    </div>
  );
}

function AccountDialog({ isOwner, onClose }: { isOwner: boolean; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const pw = useSubmit(() => api.changePassword(current, next), () => {
    toast(t('auth.saved'));
    setCurrent('');
    setNext('');
  }, 'password');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'owner' | 'member'>('member');
  const add = useSubmit(() => api.addUser({ email, password, role, ...(name ? { displayName: name } : {}) }), () => {
    toast(t('auth.userAdded', { email }));
    setEmail('');
    setName('');
    setPassword('');
  }, 'user');
  return (
    <div className="onboarding-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="onboarding glass auth-card" role="dialog" aria-modal="true" aria-labelledby="acct-title">
        <div className="ob-top">
          <h2 id="acct-title">{t('auth.account')}</h2>
          <button type="button" className="icon-btn" aria-label={t('auth.close')} onClick={onClose}>
            <X />
          </button>
        </div>
        <form className="form-grid auth-form" onSubmit={pw.submit}>
          <div className="ob-group">
            <KeyRound size={13} /> {t('auth.changePassword')}
          </div>
          <label>
            {t('auth.currentPassword')}
            <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
          </label>
          <label>
            {t('auth.newPassword')}
            <input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={10} required />
            <span className="faint">{t('auth.passwordHint')}</span>
          </label>
          {pw.error && <div className="auth-error" role="alert">{pw.error}</div>}
          <button className="btn" type="submit" disabled={pw.busy}>
            {t('auth.save')}
          </button>
        </form>
        {isOwner && (
          <form className="form-grid auth-form" onSubmit={add.submit}>
            <div className="ob-group">
              <UserPlus size={13} /> {t('auth.addUser')}
            </div>
            <p className="ob-sub">{t('auth.addUserLead')}</p>
            <label>
              {t('auth.name')}
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              {t('auth.email')}
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </label>
            <label>
              {t('auth.password')}
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={10} required />
            </label>
            <label>
              {t('auth.role')}
              <select className="field" value={role} onChange={(e) => setRole(e.target.value as 'owner' | 'member')}>
                <option value="member">{t('auth.roles.member')}</option>
                <option value="owner">{t('auth.roles.owner')}</option>
              </select>
            </label>
            {add.error && <div className="auth-error" role="alert">{add.error}</div>}
            <button className="btn" type="submit" disabled={add.busy}>
              {t('auth.addUser')}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

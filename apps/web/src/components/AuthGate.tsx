import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, LogOut, UserPlus, X } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ApiError, api, type AuthStatus } from '../api';
import { formatDate } from '../lib/format';
import { useT } from '../i18n';
import { Ambient, Brand, LanguageSwitch, useToast } from './ui';

/**
 * Shows first-run setup or the sign-in screen until there is a session; renders the app after.
 * With login disabled on the server (ZETTRA_AUTH=off) it renders the app directly.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const t = useT();
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['auth'], queryFn: api.authStatus, staleTime: 60_000, retry: false });
  const navigate = useNavigate();
  useLocation(); // re-evaluate the /accept check on navigation

  useEffect(() => {
    const onUnauthorized = () => void qc.invalidateQueries({ queryKey: ['auth'] });
    window.addEventListener('zettra:unauthorized', onUnauthorized);
    return () => window.removeEventListener('zettra:unauthorized', onUnauthorized);
  }, [qc]);

  // One-time links (/accept#token=…) are handled before anything else, signed in or not.
  const acceptToken = typeof window !== 'undefined' && window.location.pathname === '/accept' ? new URLSearchParams(window.location.hash.slice(1)).get('token') : null;
  if (acceptToken)
    return (
      <AcceptScreen
        token={acceptToken}
        onDone={() => {
          navigate('/', { replace: true });
          void qc.resetQueries();
        }}
      />
    );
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
      <Ambient />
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

function AcceptScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const t = useT();
  const info = useQuery({ queryKey: ['link', token], queryFn: () => api.linkInfo(token), retry: false });
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, submit } = useSubmit(() => api.acceptLink(token, password, name || undefined), onDone, 'login');
  if (info.isPending) return <div className="auth-splash">{t('auth.checking')}</div>;
  if (!info.data)
    return (
      <AuthCard title={t('auth.loginTitle')} lead={t('auth.linkInvalid')}>
        <button className="btn primary" type="button" onClick={() => { window.history.replaceState(null, '', '/'); window.location.reload(); }}>
          {t('auth.toLogin')}
        </button>
      </AuthCard>
    );
  const invite = info.data.purpose === 'invite';
  return (
    <AuthCard
      title={invite ? t('auth.acceptInviteTitle') : t('auth.acceptResetTitle')}
      lead={invite ? t('auth.acceptInviteLead', { tenant: info.data.tenantName, email: info.data.email }) : t('auth.acceptResetLead', { email: info.data.email })}
    >
      <form className="form-grid auth-form" onSubmit={submit}>
        {invite && (
          <label>
            {t('auth.name')}
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={info.data.displayName ?? ''} autoComplete="name" />
          </label>
        )}
        <input type="email" value={info.data.email} autoComplete="username" readOnly hidden />
        <label>
          {t('auth.newPassword')}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={10} required autoFocus />
          <span className="faint">{t('auth.passwordHint')}</span>
        </label>
        {error && <div className="auth-error" role="alert">{error}</div>}
        <button className="btn primary" type="submit" disabled={busy}>
          {t('auth.accept')}
        </button>
      </form>
    </AuthCard>
  );
}

/** A one-time link with a copy button. */
function LinkBox({ email, link, expiresAt }: { email: string; link: string; expiresAt: string }) {
  const t = useT();
  const toast = useToast();
  return (
    <div className="link-box">
      <span className="faint">{t('auth.linkReady', { email, date: formatDate(expiresAt) })}</span>
      <div className="link-row">
        <input className="field" readOnly value={link} onFocus={(e) => e.target.select()} />
        <button
          type="button"
          className="btn"
          onClick={() => void navigator.clipboard?.writeText(link).then(() => toast(t('auth.copied')), () => undefined)}
        >
          {t('auth.copy')}
        </button>
      </div>
    </div>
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

/** Owner view: people, open invitations, new invitations and reset links. */
function People() {
  const t = useT();
  const people = useQuery({ queryKey: ['people'], queryFn: api.people });
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<'owner' | 'member'>('member');
  const [link, setLink] = useState<{ email: string; link: string; expiresAt: string } | null>(null);
  const invite = useSubmit(async () => {
    const r = await api.invite({ email, role, ...(name ? { displayName: name } : {}) });
    setLink({ email, ...r });
    setEmail('');
    setName('');
    void people.refetch();
  }, () => undefined, 'user');
  const reset = async (id: string, who: string) => setLink({ email: who, ...(await api.resetLink(id)) });
  return (
    <div className="auth-form people">
      <div className="ob-group">
        <UserPlus size={13} /> {t('auth.people')}
      </div>
      <ul className="people-list">
        {people.data?.users.map((u) => (
          <li key={u.id}>
            <span className="avatar" aria-hidden="true">{(u.displayName || u.email || '?').slice(0, 1).toUpperCase()}</span>
            <span className="people-name">
              {u.displayName || u.email} {u.isYou && <span className="faint">({t('auth.you')})</span>}
              <span className="faint">
                {u.email} · {t(`auth.roles.${u.role === 'owner' ? 'owner' : 'member'}`)} · {u.lastLoginAt ? t('auth.lastLogin', { time: formatDate(u.lastLoginAt) }) : t('auth.neverLoggedIn')}
              </span>
            </span>
            {!u.isYou && u.email && (
              <button type="button" className="btn sm" onClick={() => void reset(u.id, u.email!)}>
                {t('auth.resetLink')}
              </button>
            )}
          </li>
        ))}
        {people.data?.invites.map((i) => (
          <li key={i.email} className="pending">
            <span className="avatar" aria-hidden="true">✉</span>
            <span className="people-name">
              {i.email}
              <span className="faint">{t('auth.invitePending', { date: formatDate(i.expiresAt) })}</span>
            </span>
          </li>
        ))}
      </ul>
      {link && <LinkBox {...link} />}
      <form className="form-grid auth-form" onSubmit={invite.submit}>
        <p className="ob-sub">{t('auth.inviteLead')}</p>
        <label>
          {t('auth.email')}
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label>
          {t('auth.personName')}
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          {t('auth.role')}
          <select className="field" value={role} onChange={(e) => setRole(e.target.value as 'owner' | 'member')}>
            <option value="member">{t('auth.roles.member')}</option>
            <option value="owner">{t('auth.roles.owner')}</option>
          </select>
        </label>
        {invite.error && <div className="auth-error" role="alert">{invite.error}</div>}
        <button className="btn" type="submit" disabled={invite.busy}>
          {t('auth.invite')}
        </button>
      </form>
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
        {isOwner && <People />}
      </div>
    </div>
  );
}

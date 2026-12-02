import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Bot, HardDrive, KeyRound, LogOut, Sparkles, UserPlus, UserRound, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ApiError, api, type AuthStatus, type ReminderPrefs } from '../api';
import { formatDate, formatNumber } from '../lib/format';
import { formatBytes, usageShare } from '../lib/quota';
import type { QuotaLevel } from '../api';
import { useMe } from './useMe';
import { browserLocale, intlLocale, useI18n, useT } from '../i18n';
import { openSetupAssistant } from './onboarding/SetupAssistant';
import { reopenMode } from './onboarding/steps';
import { ReminderFields } from './ReminderFields';
import { TimeZoneField } from './TimeZoneField';
import { browserZone } from '../lib/timezone';
import { Portal, ThemeSwitch, Track, useDialog, useToast } from './ui';
import { AuthShell, Field, FormMessage, PasswordField, SubmitButton } from './AuthShell';
import { MIN_PASSWORD } from '../lib/password';
import { currentTheme, setTheme, type Theme } from '../lib/theme';

/** Switches the theme and saves it with the account (without login the server says 404: ignored). */
export function chooseTheme(theme: Theme) {
  setTheme(theme);
  void api.updateProfile({ theme }).catch(() => undefined);
}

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

  // The user's saved language wins once signed in; null means "follow the browser".
  const { locale, setLocale } = useI18n();
  const saved = status.data?.user?.locale;
  useEffect(() => {
    if (saved && saved !== locale) setLocale(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);

  // This browser's theme paints first; the account's saved one takes over once signed in.
  const savedTheme = status.data?.user?.theme;
  useEffect(() => {
    if (savedTheme && savedTheme !== currentTheme()) setTheme(savedTheme);
  }, [savedTheme]);

  // "bis Freitag" counts in the person's zone: tell the server once where the browser is.
  const signedIn = !!status.data?.user;
  // "Automatisch": follow the browser wherever it is; a zone the person fixed stays.
  const zone = status.data?.user?.timezone;
  const autoZone = status.data?.user?.timezoneAuto !== false;
  useEffect(() => {
    const tz = browserZone();
    if (signedIn && autoZone && tz && tz !== zone) void api.updateProfile({ timezone: tz }).catch(() => undefined);
  }, [signedIn, zone, autoZone]);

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
  const [status, setStatus] = useState(0);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await run();
      onDone();
    } catch (err) {
      setStatus(err instanceof ApiError ? err.status : 0);
      setError(describe(err, kind));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, status, submit, tone: status === 429 ? ('wait' as const) : ('error' as const) };
}

function SetupScreen({ onDone }: { onDone: () => void }) {
  const t = useT();
  const [step, setStep] = useState<0 | 1>(0);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, status, tone, submit } = useSubmit(() => api.setup({ code, email, password, ...(name ? { displayName: name } : {}) }), onDone, 'setup');
  // A wrong code is only known at the end: go back to the code with the message.
  useEffect(() => {
    if (status === 403) setStep(0);
  }, [status, error]);
  const steps = [t('auth.stepCode'), t('auth.stepAccount')];
  return (
    <AuthShell title={t('auth.setupTitle')} lead={step === 0 ? t('auth.setupLead') : t('auth.setupAccountLead')}>
      <ol className="auth-steps" aria-label={t('auth.setupStep', { n: step + 1, total: 2 })}>
        {steps.map((label, i) => (
          <li key={label} className={i === step ? 'on' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined}>
            <span className="auth-step-n">{i + 1}</span>
            {label}
          </li>
        ))}
      </ol>
      {step === 0 ? (
        <form
          key="code"
          className="auth-form auth-setup"
          onSubmit={(e) => {
            e.preventDefault();
            if (code.trim()) setStep(1);
          }}
        >
          <Field label={t('auth.code')} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" spellCheck={false} autoCapitalize="none" required autoFocus aria-invalid={status === 403 || undefined} />
          <FormMessage error={status === 403 ? error : null} />
          <div className="auth-actions single">
            <SubmitButton busy={false}>{t('auth.next')}</SubmitButton>
          </div>
        </form>
      ) : (
        <form key="account" className="auth-form auth-setup" onSubmit={submit}>
          <Field label={t('auth.name')} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" autoFocus />
          <Field label={t('auth.email')} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
          <PasswordField label={t('auth.password')} value={password} onChange={setPassword} autoComplete="new-password" minLength={MIN_PASSWORD} required isNew />
          <FormMessage error={status === 403 ? null : error} tone={tone} />
          <div className="auth-actions">
            <button type="button" className="btn ghost" onClick={() => setStep(0)}>
              {t('auth.back')}
            </button>
            <SubmitButton busy={busy}>{t('auth.create')}</SubmitButton>
          </div>
        </form>
      )}
    </AuthShell>
  );
}

function LoginScreen({ onDone }: { onDone: () => void }) {
  const t = useT();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, status, tone, submit } = useSubmit(() => api.login(email, password), onDone, 'login');
  const wrong = status === 401 && !!error;
  return (
    <AuthShell title={t('auth.loginTitle')} lead={t('auth.loginLead')}>
      <form className="auth-form" onSubmit={submit}>
        <Field label={t('auth.email')} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus aria-invalid={wrong || undefined} />
        <PasswordField label={t('auth.password')} value={password} onChange={setPassword} autoComplete="current-password" required aria-invalid={wrong || undefined} />
        <FormMessage error={error} tone={tone} />
        <SubmitButton busy={busy}>{t('auth.login')}</SubmitButton>
        <p className="auth-foot">{t('auth.forgot')}</p>
      </form>
    </AuthShell>
  );
}

function AcceptScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const t = useT();
  const info = useQuery({ queryKey: ['link', token], queryFn: () => api.linkInfo(token), retry: false });
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, tone, submit } = useSubmit(() => api.acceptLink(token, password, name || undefined), onDone, 'login');
  if (info.isPending) return <div className="auth-splash">{t('auth.checking')}</div>;
  if (!info.data)
    return (
      <AuthShell title={t('auth.loginTitle')} lead={t('auth.linkInvalid')}>
        <div className="auth-form">
          <button className="btn primary auth-submit" type="button" onClick={() => { window.history.replaceState(null, '', '/'); window.location.reload(); }}>
            {t('auth.toLogin')}
          </button>
        </div>
      </AuthShell>
    );
  const invite = info.data.purpose === 'invite';
  return (
    <AuthShell
      title={invite ? t('auth.acceptInviteTitle') : t('auth.acceptResetTitle')}
      lead={invite ? t('auth.acceptInviteLead', { tenant: info.data.tenantName, email: info.data.email }) : t('auth.acceptResetLead', { email: info.data.email })}
    >
      <form className="auth-form" onSubmit={submit}>
        {invite && <Field label={t('auth.name')} value={name} onChange={(e) => setName(e.target.value)} placeholder={info.data.displayName ?? ''} autoComplete="name" />}
        <input type="email" value={info.data.email} autoComplete="username" readOnly hidden />
        <PasswordField label={t('auth.newPassword')} value={password} onChange={setPassword} autoComplete="new-password" minLength={MIN_PASSWORD} required autoFocus isNew />
        <FormMessage error={error} tone={tone} />
        <SubmitButton busy={busy}>{t('auth.accept')}</SubmitButton>
      </form>
    </AuthShell>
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

let openAccountDialog: (() => void) | null = null;
/** Opens the account dialog from elsewhere (command palette); false when login is off. */
export function openAccount(): boolean {
  openAccountDialog?.();
  return !!openAccountDialog;
}

/** Sidebar account row: who is signed in, account dialog, sign out. Hidden when login is off. */
export function AccountRow() {
  const t = useT();
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['auth'], queryFn: api.authStatus, staleTime: 60_000, retry: false });
  const [open, setOpen] = useState(false);
  const signedIn = !!(status.data as AuthStatus | undefined)?.user;
  useEffect(() => {
    if (!signedIn) return;
    openAccountDialog = () => setOpen(true);
    return () => void (openAccountDialog = null);
  }, [signedIn]);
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
      {open && <AccountDialog user={user} onClose={() => setOpen(false)} />}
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
  const groups = useQuery({ queryKey: ['account-groups'], queryFn: api.groups });
  const [group, setGroup] = useState('');
  const [link, setLink] = useState<{ email: string; link: string; expiresAt: string } | null>(null);
  const invite = useSubmit(async () => {
    const r = await api.invite({ email, role, ...(name ? { displayName: name } : {}), ...(group ? { groupId: group } : {}) });
    setLink({ email, ...r });
    setEmail('');
    setName('');
    void people.refetch();
  }, () => undefined, 'user');
  const reset = async (id: string, who: string) => setLink({ email: who, ...(await api.resetLink(id)) });
  return (
    <section className="acct-section people">
      <h3 className="acct-head">
        <UserPlus /> {t('auth.people')}
      </h3>
      <ul className="people-list">
        {people.data?.users.map((u) => (
          <li key={u.id}>
            <span className="avatar" aria-hidden="true">{(u.displayName || u.email || '?').slice(0, 1).toUpperCase()}</span>
            <span className="people-name">
              <span>
                {u.displayName || u.email} {u.isYou && <span className="faint">({t('auth.you')})</span>}
              </span>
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
        {(groups.data?.groups.length ?? 0) > 1 && (
          <label>
            {t('auth.group')}
            <select className="field" value={group || groups.data?.defaultGroupId || ''} onChange={(e) => setGroup(e.target.value)}>
              {groups.data!.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {invite.error && <div className="auth-error" role="alert">{invite.error}</div>}
        <button className="btn" type="submit" disabled={invite.busy}>
          {t('auth.invite')}
        </button>
      </form>
    </section>
  );
}

/** "3,2 GB von 5 GB" with a bar; the bar turns amber from 90 % and red at the limit. */
function Meter({ label, text, share, level }: { label: string; text: string; share: number; level: QuotaLevel }) {
  return (
    <div className="acct-row">
      <span className="acct-label">{label}</span>
      <div className="acct-control quota-meter">
        <span className={`quota-bar ${level}`} aria-hidden="true">
          <span style={{ transform: `scaleX(${share})` }} />
        </span>
        <span className="quota-text tabular">{text}</span>
      </div>
    </div>
  );
}

/** Storage and documents used against the limits of the person's group. */
function UsageSection() {
  const t = useT();
  const u = useMe().data?.usage;
  const tag = intlLocale();
  const bytes = u ? (u.maxBytes === null ? t('quota.unlimitedOf', { used: formatBytes(u.usedBytes, tag) }) : t('quota.of', { used: formatBytes(u.usedBytes, tag), max: formatBytes(u.maxBytes, tag) })) : '';
  const docs = u ? (u.maxDocs === null ? t('quota.docsUnlimited', { used: formatNumber(u.usedDocs) }) : t('quota.docsOf', { used: formatNumber(u.usedDocs), max: formatNumber(u.maxDocs) })) : '';
  return (
    <section className="acct-section">
      <h3 className="acct-head">
        <HardDrive /> {t('quota.title')}
      </h3>
      <Meter label={t('quota.storage')} text={bytes} share={u ? usageShare(u.usedBytes, u.maxBytes) : 0} level={u?.levels.bytes ?? 'ok'} />
      <Meter label={t('quota.documents')} text={docs} share={u ? usageShare(u.usedDocs, u.maxDocs) : 0} level={u?.levels.docs ?? 'ok'} />
    </section>
  );
}

/** Personal MCP tokens: an agent with one acts as you (your group, limits and personal memories). */
function McpSection() {
  const t = useT();
  const me = useMe();
  const tokens = useQuery({ queryKey: ['mcp-tokens'], queryFn: api.mcpTokens, enabled: !!me.data?.features.includes('mcp') });
  const [fresh, setFresh] = useState<string | null>(null);
  const [name, setName] = useState('');
  if (!me.data?.features.includes('mcp')) return null;
  const create = async () => {
    const r = await api.createMcpToken(name.trim());
    setFresh(r.token);
    setName('');
    void tokens.refetch();
  };
  return (
    <section className="acct-section">
      <h3 className="acct-head">
        <Bot /> {t('quota.mcp.title')}
      </h3>
      <ul className="people-list">
        {tokens.data?.map((k) => (
          <li key={k.id}>
            <span className="people-name">
              <span>{k.name || t('quota.mcp.unnamed')}</span>
              <span className="faint">{k.lastUsedAt ? t('quota.mcp.lastUsed', { date: formatDate(k.lastUsedAt) }) : t('quota.mcp.neverUsed')}</span>
            </span>
            <button type="button" className="btn sm" onClick={() => void api.revokeMcpToken(k.id).then(() => tokens.refetch())}>
              {t('quota.mcp.revoke')}
            </button>
          </li>
        ))}
      </ul>
      {fresh && (
        <div className="faint">
          {t('quota.mcp.copyOnce')}
          <input className="field mono" readOnly value={fresh} onFocus={(e) => e.target.select()} style={{ width: '100%' }} aria-label={t('quota.mcp.title')} />
        </div>
      )}
      <form
        className="acct-control"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('quota.mcp.namePlaceholder')} aria-label={t('quota.mcp.namePlaceholder')} maxLength={60} />
        <button className="btn" type="submit">
          {t('quota.mcp.create')}
        </button>
      </form>
    </section>
  );
}

/**
 * "Das bin ich": which person node is this account (the board's "Nur meine" reads it). A person
 * with the account's e-mail is offered, but only the person's click links it (invariant 14).
 */
function MePerson({ onClose }: { onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me-person'], queryFn: api.myPerson });
  const [text, setText] = useState('');
  const dq = text.trim();
  const found = useQuery({ queryKey: ['suggest', dq], queryFn: () => api.suggest(dq), enabled: dq.length > 1 });
  const people = (found.data ?? []).filter((s) => s.type === 'person');
  const picked = people.find((p) => p.title === text);
  const save = async (id: string | null) => {
    try {
      qc.setQueryData(['me-person'], await api.setMyPerson(id));
      setText('');
      toast(t(id ? 'auth.meSaved' : 'auth.meCleared'));
      void qc.invalidateQueries({ queryKey: ['board'] });
    } catch (e) {
      toast(t('common.error', { message: (e as Error).message }));
    }
  };
  const person = me.data?.person;
  const suggestion = me.data?.suggestion;
  return (
    <div className="acct-row">
      {person ? (
        <span className="acct-label">{t('auth.me')}</span>
      ) : (
        <label className="acct-label" htmlFor="acct-me">
          {t('auth.me')}
        </label>
      )}
      <div className="acct-control acct-stack">
        {person ? (
          <div className="acct-control">
            <span className="acct-me-name">{person.title ?? t('common.untitled')}</span>
            <button
              type="button"
              className="btn"
              onClick={() => {
                // The dialog closes first: the page opens behind no modal.
                onClose();
                navigate(`/n/${person.id}`);
              }}
            >
              {t('auth.meOpen')}
            </button>
            <button type="button" className="btn" onClick={() => void save(null)}>
              {t('auth.meUnlink')}
            </button>
          </div>
        ) : (
          <>
            {suggestion && (
              <div className="acct-control">
                <span>{t('auth.meSuggestion', { name: suggestion.title ?? t('common.untitled') })}</span>
                <button type="button" className="btn" onClick={() => void save(suggestion.id)}>
                  {t('auth.meConfirm')}
                </button>
              </div>
            )}
            <form
              className="acct-control"
              onSubmit={(e) => {
                e.preventDefault();
                if (picked) void save(picked.id);
              }}
            >
              <input id="acct-me" className="field" list="acct-me-people" value={text} onChange={(e) => setText(e.target.value)} placeholder={t('auth.mePlaceholder')} autoComplete="off" />
              <datalist id="acct-me-people">
                {people.map((p) => (
                  <option key={p.id} value={p.title} />
                ))}
              </datalist>
              <button className="btn" type="submit" disabled={!picked}>
                {t('auth.save')}
              </button>
            </form>
          </>
        )}
        <span className="faint acct-hint">{t('auth.meHint')}</span>
      </div>
    </div>
  );
}

/** Reminder preferences, saved on every change (like the language). */
export function RemindersSection() {
  const t = useT();
  const toast = useToast();
  const qc = useQueryClient();
  const prefs = useQuery({ queryKey: ['reminders'], queryFn: api.reminders });
  const save = async (patch: Partial<ReminderPrefs>) => {
    qc.setQueryData<ReminderPrefs>(['reminders'], (old) => (old ? { ...old, ...patch } : old));
    try {
      qc.setQueryData(['reminders'], await api.setReminders(patch));
      toast(t('auth.remindersSaved'));
    } catch (e) {
      toast(t('common.error', { message: (e as Error).message }));
      void qc.invalidateQueries({ queryKey: ['reminders'] });
    }
    void qc.invalidateQueries({ queryKey: ['attention'] });
    void qc.invalidateQueries({ queryKey: ['brief'] });
  };
  return (
    <section className="acct-section">
      <h3 className="acct-head">
        <Bell /> {t('auth.reminders')}
      </h3>
      {prefs.data ? <ReminderFields value={prefs.data} onChange={(p) => void save(p)} /> : <div className="skeleton" style={{ height: 96 }} />}
    </section>
  );
}

/** The account: profile (name, language), reminders, security (password) and, for owners, the people. */
function AccountDialog({ user, onClose }: { user: NonNullable<AuthStatus['user']>; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const qc = useQueryClient();
  const { setLocale } = useI18n();
  const [name, setName] = useState(user.displayName);
  const [lang, setLang] = useState<'de' | 'en' | null>(user.locale ?? null);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const pw = useSubmit(() => api.changePassword(current, next), () => {
    toast(t('auth.saved'));
    setCurrent('');
    setNext('');
  }, 'password');
  const saveProfile = async (patch: { displayName?: string; locale?: 'de' | 'en' | null; timezone?: string; timezoneAuto?: boolean; theme?: Theme }) => {
    try {
      await api.updateProfile(patch);
      toast(t('auth.profileSaved'));
      void qc.invalidateQueries({ queryKey: ['auth'] });
    } catch (e) {
      toast(t('common.error', { message: (e as Error).message }));
    }
  };
  const pickLang = (next: 'de' | 'en' | null) => {
    setLang(next);
    setLocale(next ?? browserLocale());
    void saveProfile({ locale: next });
  };
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, onClose);
  return (
    <Portal>
      <div className="onboarding-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
        <div ref={ref} tabIndex={-1} className="onboarding glass auth-card account-dialog" role="dialog" aria-modal="true" aria-labelledby="acct-title">
          <div className="ob-top">
            <h2 id="acct-title">{t('auth.account')}</h2>
            <button type="button" className="icon-btn" aria-label={t('auth.close')} title={t('auth.close')} onClick={onClose}>
              <X />
            </button>
          </div>

          <section className="acct-section">
            <h3 className="acct-head">
              <UserRound /> {t('auth.profile')}
            </h3>
            <form
              className="acct-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim() && name.trim() !== user.displayName) void saveProfile({ displayName: name.trim() });
              }}
            >
              <label className="acct-label" htmlFor="acct-name">
                {t('auth.name')}
              </label>
              <div className="acct-control">
                <input id="acct-name" className="field" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
                <button className="btn" type="submit" disabled={!name.trim() || name.trim() === user.displayName}>
                  {t('auth.save')}
                </button>
              </div>
            </form>
            <div className="acct-row">
              <span className="acct-label">{t('common.language')}</span>
              <div className="acct-control">
                <Track className="segmented" role="group" aria-label={t('common.language')}>
                  <button type="button" className={lang === null ? 'on' : ''} aria-pressed={lang === null} onClick={() => pickLang(null)}>
                    {t('auth.languageBrowser')}
                  </button>
                  <button type="button" className={lang === 'de' ? 'on' : ''} aria-pressed={lang === 'de'} onClick={() => pickLang('de')} lang="de">
                    Deutsch
                  </button>
                  <button type="button" className={lang === 'en' ? 'on' : ''} aria-pressed={lang === 'en'} onClick={() => pickLang('en')} lang="en">
                    English
                  </button>
                </Track>
              </div>
            </div>
            <div className="acct-row">
              <span className="acct-label">{t('common.theme')}</span>
              <div className="acct-control">
                <ThemeSwitch onPick={(theme) => void saveProfile({ theme })} />
              </div>
            </div>
            <div className="acct-row">
              <label className="acct-label" htmlFor="acct-tz">
                {t('auth.timezone')}
              </label>
              <div className="acct-control acct-stack">
                <TimeZoneField
                  id="acct-tz"
                  label={t('auth.timezone')}
                  value={user.timezone ?? null}
                  auto={user.timezoneAuto !== false}
                  autoLabel={`${t('auth.timezoneAuto')}${browserZone() ? ` · ${browserZone()}` : ''}`}
                  onChange={(z) => void saveProfile(z === 'auto' ? { timezoneAuto: true, ...(browserZone() ? { timezone: browserZone()! } : {}) } : { timezone: z, timezoneAuto: false })}
                />
                <span className="faint acct-hint">{t('auth.timezoneHint')}</span>
              </div>
            </div>
            <MePerson onClose={onClose} />
            <div className="acct-row">
              <span className="acct-label">{t('auth.assistant')}</span>
              <div className="acct-control">
                <button type="button" className="btn" onClick={() => { onClose(); openSetupAssistant(); }}>
                  <Sparkles /> {reopenMode(user) === 'continue' ? t('auth.assistantContinue') : t('auth.assistantAgain')}
                </button>
              </div>
            </div>
          </section>

          <RemindersSection />
          <UsageSection />
          <McpSection />

          <section className="acct-section">
            <h3 className="acct-head">
              <KeyRound /> {t('auth.security')}
            </h3>
            <form className="form-grid auth-form" onSubmit={pw.submit}>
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
                {t('auth.changePassword')}
              </button>
            </form>
          </section>

          {user.role === 'owner' && <People />}
        </div>
      </div>
    </Portal>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Check, FolderInput, Mail, Plug, Plus, RefreshCw, Trash, X } from 'lucide-react';
import { useState } from 'react';
import { markSetupResume } from '../components/onboarding/steps';
import { api, type Account, type ConnectionTest, type DomainMode } from '../api';
import { domainStyle, useDomain } from '../components/domain';
import { PageHeader, useToast } from '../components/ui';
import { fieldsSubmitOnEnter } from '../lib/keys';
import { useT, type MessageKey } from '../i18n';
import { relativeTime } from '../lib/format';

/** Sync statistics the connectors store in `cursor.stats`, mapped to catalog keys. */
const STAT_KEYS = {
  lastImported: 'connections.account.stats.lastImported',
  lastSkipped: 'connections.account.stats.lastSkipped',
  mailsImported: 'connections.account.stats.mailsImported',
  events: 'connections.account.stats.events',
  calendars: 'connections.account.stats.calendars',
  created: 'connections.account.stats.created',
  updated: 'connections.account.stats.updated',
  removed: 'connections.account.stats.removed',
} as const;

/** The strength applies to all chosen domains; with several, "Immer" means "one of these". */
const MODES: Array<{ key: DomainMode; label: MessageKey; hint: MessageKey; hintMulti: MessageKey }> = [
  { key: 'always', label: 'connections.modes.always', hint: 'connections.modes.alwaysHint', hintMulti: 'connections.modes.alwaysHintMulti' },
  { key: 'mostly', label: 'connections.modes.mostly', hint: 'connections.modes.mostlyHint', hintMulti: 'connections.modes.mostlyHintMulti' },
  { key: 'sometimes', label: 'connections.modes.sometimes', hint: 'connections.modes.sometimesHint', hintMulti: 'connections.modes.sometimesHintMulti' },
  { key: 'none', label: 'connections.modes.none', hint: 'connections.modes.noneHint', hintMulti: 'connections.modes.noneHint' },
];

/** An account's domains, falling back to the single `domain` older servers send. */
const accountDomains = (a: Account): string[] => a.domains ?? (a.domain ? [a.domain] : []);

const KIND_LABEL = {
  imap: 'connections.kinds.imap',
  ics: 'connections.kinds.ics',
  caldav: 'connections.kinds.caldav',
  google: 'connections.kinds.google',
} as const satisfies Record<string, MessageKey>;

/** Which domains an account feeds (several allowed: a family mailbox can be Privat, Familie and Verein). */
function DomainPicker({ value, mode, onChange }: { value: string[]; mode: DomainMode; onChange: (domains: string[], mode: DomainMode) => void }) {
  const { domains } = useDomain();
  const t = useT();
  const toggle = (key: string) => onChange(value.includes(key) ? value.filter((k) => k !== key) : [...value, key], mode);
  const current = MODES.find((m) => m.key === mode);
  return (
    <div className="conn-domain">
      <div className="seg" role="group" aria-label={t('connections.domainOfAccount')}>
        <button type="button" className={value.length === 0 ? 'on strong' : ''} aria-pressed={value.length === 0} onClick={() => onChange([], mode)}>
          {t('connections.noDomain')}
        </button>
        {domains.map((d) => {
          const on = value.includes(d.key);
          return (
            <button key={d.key} type="button" className={`domain-btn ${on ? 'on' : ''}`} aria-pressed={on} style={domainStyle(d.key)} onClick={() => toggle(d.key)}>
              {on && <Check size={13} />} {d.title}
            </button>
          );
        })}
      </div>
      {value.length === 0 && <div className="faint" style={{ fontSize: 12 }}>{t('connections.domainOptional')}</div>}
      {value.length > 0 && (
        <>
          <div className="seg">
            {MODES.map((m) => (
              <button key={m.key} type="button" className={mode === m.key ? 'on strong' : ''} onClick={() => onChange(value, m.key)}>
                {t(m.label)}
              </button>
            ))}
          </div>
          <div className="faint" style={{ fontSize: 12 }}>{t(current ? (value.length > 1 ? current.hintMulti : current.hint) : 'connections.modes.noneHint')}</div>
        </>
      )}
    </div>
  );
}

function AccountCard({ a }: { a: Account }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const auth = useQuery({ queryKey: ['auth'], queryFn: api.authStatus, staleTime: 60_000, retry: false });
  const admin = !!auth.data && (!auth.data.authEnabled || auth.data.user?.role === 'owner' || !!auth.data.user?.superadmin);
  // A shared account becomes personal again only by whoever shared it, or an admin (server checks too).
  const lockedShared = !!a.shared && !a.sharedByYou && !admin;
  const update = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api.updateAccount(a.id, patch),
    onSuccess: (r) => {
      toast(r.reclassified ? t('connections.toast.savedN', { count: r.reclassified }) : t('connections.toast.saved'));
      void qc.invalidateQueries();
    },
    onError: (e) => toast((e as Error).message),
  });
  const sync = useMutation({
    mutationFn: () => api.syncAccount(a.id),
    onSuccess: (r) => {
      const n = Number(r.imported ?? r.created ?? 0);
      const g = r as { mail?: { imported: number }; calendar?: { created: number; updated: number } };
      if (a.kind === 'google') return toast(t('connections.toast.googleSync', { mails: g.mail?.imported ?? 0, events: g.calendar?.created ?? 0 }));
      toast(
        a.kind === 'imap'
          ? t('connections.toast.imapSync', { count: n })
          : t('connections.toast.calendarSync', { created: Number(r.created ?? 0), updated: Number(r.updated ?? 0), removed: Number(r.removed ?? 0) }),
      );
      void qc.invalidateQueries();
    },
    onError: (e) => toast(t('connections.toast.syncFailed', { message: (e as Error).message })),
  });
  const del = useMutation({
    mutationFn: () => api.deleteAccount(a.id),
    onSuccess: () => void qc.invalidateQueries(),
  });
  const Icon = a.kind === 'imap' || a.kind === 'google' ? Mail : CalendarDays;
  const subtitle = a.kind === 'google' ? `${a.config.email} · ${[a.config.mail ? t('connections.account.gmail') : '', a.config.calendar ? t('connections.account.calendar') : ''].filter(Boolean).join(' + ')}` : a.kind === 'imap' ? `${a.config.user} @ ${a.config.host} · ${(a.config.folders as string[] | undefined)?.join(', ')}` : a.kind === 'ics' ? String(a.config.url) : `${a.config.user} @ ${a.config.serverUrl}`;
  return (
    <div className="conn-card panel">
      <div className="conn-head">
        <span className="conn-ico">
          <Icon />
        </span>
        <div className="who" style={{ minWidth: 0 }}>
          <b>{a.name}</b> <span className="faint">· {t(KIND_LABEL[a.kind])}</span>
          <div className="faint conn-sub">{subtitle}</div>
        </div>
        <label className="toggle" title={t(lockedShared ? 'connections.account.sharedLocked' : 'connections.account.sharedTitle')}>
          <input type="checkbox" checked={!!a.shared} disabled={lockedShared} onChange={(e) => update.mutate({ shared: e.target.checked })} /> {t('connections.account.shared')}
        </label>
        <label className="toggle" title={a.enabled ? t('connections.account.active') : t('connections.account.paused')}>
          <input type="checkbox" checked={a.enabled} onChange={(e) => update.mutate({ enabled: e.target.checked })} />{' '}
          {a.enabled ? t('connections.account.activeShort') : t('connections.account.pausedShort')}
        </label>
        <button className="btn" disabled={sync.isPending} onClick={() => sync.mutate()}>
          <RefreshCw className={sync.isPending ? 'spin' : ''} /> {t('connections.account.syncNow')}
        </button>
        <button
          className="icon-btn no"
          title={t('connections.account.removeTitle')}
          aria-label={t('connections.account.removeTitle')}
          onClick={() => window.confirm(t('connections.account.removeConfirm', { name: a.name })) && del.mutate()}
        >
          <Trash />
        </button>
      </div>
      <div className="conn-status">
        {a.lastError ? (
          <span className="status failed block">{t('connections.account.error', { message: a.lastError })}</span>
        ) : a.lastSyncAt ? (
          <span className="status ready">{t('connections.account.lastSync', { time: relativeTime(a.lastSyncAt) })}</span>
        ) : (
          <span className="status ingesting">{t('connections.account.waiting')}</span>
        )}
        {(a.stats.quotaBlocked === 'bytes' || a.stats.quotaBlocked === 'docs') && (
          <span className="status block quota-warn" title={t('quota.syncBlockedTitle')}>
            {t(a.stats.quotaBlocked === 'bytes' ? 'quota.syncBlocked.bytes' : 'quota.syncBlocked.docs')}
          </span>
        )}
        {Object.keys(a.stats).length > 0 && (
          <span className="faint" style={{ fontSize: 12 }}>
            {Object.entries(a.stats)
              .filter(([k, v]) => k in STAT_KEYS && typeof v === 'number' && (v > 0 || k === 'events' || k === 'lastImported'))
              .map(([k, v]) => t(STAT_KEYS[k as keyof typeof STAT_KEYS], { count: v as number }))
              .join(' · ')}
          </span>
        )}
      </div>
      <div className="conn-label">{t('connections.domainOfAccount')}</div>
      <DomainPicker value={accountDomains(a)} mode={a.domainMode} onChange={(domains, domainMode) => update.mutate({ domains, domainMode })} />
    </div>
  );
}

export function AddAccount({ onDone }: { onDone: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const [kind, setKind] = useState<'imap' | 'ics' | 'caldav'>('imap');
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(993);
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [url, setUrl] = useState('');
  const [sinceDays, setSinceDays] = useState(90);
  const [domains, setDomains] = useState<string[]>([]);
  const [mode, setMode] = useState<DomainMode>('mostly');
  const [test, setTest] = useState<ConnectionTest | null>(null);
  const [folders, setFolders] = useState<string[]>(['INBOX']);
  const [missing, setMissing] = useState(false);

  const config = (): Record<string, unknown> =>
    kind === 'imap' ? { host, port, secure: port === 993, user, folders, sinceDays } : kind === 'ics' ? { url } : { serverUrl: url, user };

  const runTest = useMutation({
    mutationFn: () => api.testAccount({ kind, config: config(), ...(password ? { password } : {}) }),
    onSuccess: (r) => {
      setTest(r);
      if (r.folders) {
        const defaults = r.folders.filter((f) => f.path === 'INBOX' || f.specialUse === '\\Sent').map((f) => f.path);
        setFolders(defaults.length ? defaults : ['INBOX']);
      }
    },
  });
  const create = useMutation({
    mutationFn: () =>
      api.createAccount({
        kind,
        name: name || (kind === 'imap' ? user : t('connections.form.defaultCalendarName')),
        ...(domains.length ? { domains } : {}),
        domainMode: mode,
        ...(kind !== 'ics' ? { password } : {}),
        config: config(),
      }),
    onSuccess: () => {
      toast(t('connections.toast.connected'));
      void qc.invalidateQueries();
      onDone();
    },
    onError: (e) => toast((e as Error).message),
  });

  const submit = () => (kind !== 'ics' && !password ? setMissing(true) : !create.isPending && create.mutate());
  return (
    <div className="conn-card add panel" onKeyDown={fieldsSubmitOnEnter(submit)}>
      <div className="seg" style={{ marginBottom: 14 }}>
        {(['imap', 'ics', 'caldav'] as const).map((k) => (
          <button key={k} className={kind === k ? 'on strong' : ''} onClick={() => { setKind(k); setTest(null); }}>
            {t(KIND_LABEL[k])}
          </button>
        ))}
      </div>
      <div className="form-grid">
        <label>
          {t('connections.form.name')}
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'imap' ? t('connections.form.namePlaceholderMail') : t('connections.form.namePlaceholderCalendar')} />
        </label>
        {kind === 'imap' && (
          <>
            <label>
              {t('connections.form.imapServer')}
              <input value={host} onChange={(e) => setHost(e.target.value)} placeholder={t('connections.form.hostPlaceholder')} />
            </label>
            <label>
              {t('connections.form.port')}
              <input type="number" value={port} onChange={(e) => setPort(Number(e.target.value))} />
            </label>
            <label>
              {t('connections.form.user')}
              <input value={user} onChange={(e) => setUser(e.target.value)} placeholder={t('connections.form.userPlaceholder')} autoComplete="off" />
            </label>
            <label>
              {t('connections.form.appPassword')}
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" aria-describedby="pw-hint" />
              <span id="pw-hint" className="faint">{t('connections.form.appPasswordHint')}</span>
            </label>
            <label>
              {t('connections.form.sinceDays')}
              <input type="number" value={sinceDays} onChange={(e) => setSinceDays(Number(e.target.value))} />
            </label>
          </>
        )}
        {kind !== 'imap' && (
          <label style={{ gridColumn: '1 / -1' }}>
            {kind === 'ics' ? t('connections.form.icsUrl') : t('connections.form.caldavUrl')}
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={kind === 'ics' ? 'https://calendar.google.com/calendar/ical/…/basic.ics' : 'https://cloud.example.org/remote.php/dav'} />
          </label>
        )}
        {kind === 'caldav' && (
          <>
            <label>
              {t('connections.form.user')}
              <input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" />
            </label>
            <label>
              {t('connections.form.password')}
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </label>
          </>
        )}
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '14px 0', flexWrap: 'wrap' }}>
        <button className="btn" disabled={runTest.isPending} onClick={() => runTest.mutate()}>
          <Plug /> {runTest.isPending ? t('connections.form.testing') : t('connections.form.test')}
        </button>
        {test && (
          <span className={`status block ${test.ok ? 'ready' : 'failed'}`}>
            {test.ok ? <Check size={12} /> : <X size={12} />} {test.message}
          </span>
        )}
      </div>
      {test?.folders && (
        <div className="folder-pick">
          <div className="faint" style={{ fontSize: 12, marginBottom: 4, flexBasis: '100%' }}>{t('connections.form.folders')}</div>
          {test.folders.map((f) => (
            <label key={f.path}>
              <input
                type="checkbox"
                checked={folders.includes(f.path)}
                onChange={(e) => setFolders((cur) => (e.target.checked ? [...cur, f.path] : cur.filter((x) => x !== f.path)))}
              />{' '}
              {f.path} {f.specialUse && <span className="faint">({f.specialUse.replace('\\', '')})</span>}
            </label>
          ))}
        </div>
      )}
      <div className="conn-label">{t('connections.domainOfAccount')}</div>
      <DomainPicker value={domains} mode={mode} onChange={(d, m) => { setDomains(d); setMode(m); }} />
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14, flexWrap: 'wrap' }}>
        <button className="btn" onClick={onDone}>
          {t('common.cancel')}
        </button>
        {missing && kind !== 'ics' && !password && (
          <div className="auth-error" role="alert" style={{ marginRight: 'auto' }}>
            {t('connections.form.passwordMissing')}
          </div>
        )}
        {/* Enabled always: a missing password is explained inline instead of a mute grey button. */}
        <button className="btn primary" disabled={create.isPending} onClick={submit}>
          {t('connections.form.submit')}
        </button>
      </div>
      <p className="small-note">{t('connections.form.privacy')}</p>
    </div>
  );
}

/** `fromSetup`: started inside the setup assistant, which reopens at this step after Google's redirect. */
export function GoogleConnect({ fromSetup = false }: { fromSetup?: boolean }) {
  const t = useT();
  const status = useQuery({ queryKey: ['google-status'], queryFn: api.googleStatus });
  const [mail, setMail] = useState(true);
  const [calendar, setCalendar] = useState(true);
  const [domains, setDomains] = useState<string[]>([]);
  const [mode, setMode] = useState<DomainMode>('mostly');
  const toast = useToast();
  const start = useMutation({
    mutationFn: () => api.googleStart({ mail, calendar, ...(domains.length ? { domains } : {}), domainMode: mode }),
    onSuccess: (r) => {
      if (fromSetup) markSetupResume();
      window.location.assign(r.url);
    },
    onError: (e) => toast((e as Error).message),
  });
  if (!status.data?.configured) {
    return (
      <div className="conn-card panel faint" style={{ fontSize: 13 }}>
        <div className="conn-head">
          <span className="conn-ico">
            <Mail />
          </span>
          <div className="who">{t('connections.google.notConfigured')}</div>
        </div>
      </div>
    );
  }
  return (
    <div className="conn-card panel">
      <div className="conn-head">
        <span className="conn-ico">
          <Mail />
        </span>
        <div className="who">
          <b>{t('connections.google.title')}</b> <span className="faint">· {t('connections.google.subtitle')}</span>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 16, margin: '12px 0' }}>
        <label className="toggle"><input type="checkbox" checked={mail} onChange={(e) => setMail(e.target.checked)} /> {t('connections.account.gmail')}</label>
        <label className="toggle"><input type="checkbox" checked={calendar} onChange={(e) => setCalendar(e.target.checked)} /> {t('connections.account.calendar')}</label>
      </div>
      <DomainPicker value={domains} mode={mode} onChange={(d, m) => { setDomains(d); setMode(m); }} />
      <button className="btn primary" style={{ marginTop: 12 }} disabled={(!mail && !calendar) || start.isPending} onClick={() => start.mutate()}>
        {t('connections.google.signIn')}
      </button>
    </div>
  );
}

/** The watched folder inbox, shown only while files wait (quota) or fail — like a connector's warning. */
function FolderWatch() {
  const t = useT();
  const q = useQuery({ queryKey: ['folder-watch'], queryFn: api.folderWatch, refetchInterval: 30_000 });
  const s = q.data;
  if (!s?.enabled || (!s.blocked && !s.failing)) return null;
  return (
    <div className="conn-card panel" style={{ marginTop: 16 }}>
      <div className="conn-head">
        <span className="conn-ico">
          <FolderInput />
        </span>
        <div className="who" style={{ minWidth: 0 }}>
          <b>{t('connections.folder.title')}</b>
          <div className="faint conn-sub">{t('connections.folder.subtitle')}</div>
        </div>
      </div>
      <div className="conn-status">
        {s.blocked && (
          <span className="status block quota-warn" title={t('connections.folder.hint')}>
            {t(s.blocked === 'bytes' ? 'connections.folder.blocked.bytes' : 'connections.folder.blocked.docs', { count: s.waiting })}
          </span>
        )}
        {s.failing > 0 && <span className="status failed block">{t('connections.folder.failing', { count: s.failing })}</span>}
      </div>
    </div>
  );
}

export function Connections() {
  const t = useT();
  const accounts = useQuery({
    queryKey: ['accounts'],
    queryFn: api.accounts,
    // Poll quickly while a freshly added account waits for its first sync.
    refetchInterval: (q) => (q.state.data?.some((a) => a.enabled && !a.lastSyncAt && !a.lastError) ? 1_500 : 10_000),
  });
  const [adding, setAdding] = useState(false);
  const params = new URLSearchParams(window.location.search);
  const googleResult = params.get('google');
  return (
    <div className="page wide">
      <PageHeader kicker={t('nav.sectionZia')} icon={Plug} title={t('connections.title')} lead={t('connections.lead')} />
      {googleResult === 'connected' && <div className="notice" style={{ margin: '8px 0 14px' }}>{t('connections.googleConnected')}</div>}
      {googleResult === 'error' && <div className="error-box" style={{ margin: '8px 0 14px' }}>{t('connections.googleError', { message: params.get('message') ?? '' })}</div>}
      <GoogleConnect />
      <FolderWatch />
      {!adding && (
        <button className="btn primary" style={{ margin: '16px 0 20px' }} onClick={() => setAdding(true)}>
          <Plus /> {t('connections.connect')}
        </button>
      )}
      {adding && <div style={{ marginTop: 16 }}><AddAccount onDone={() => setAdding(false)} /></div>}
      <div className="conn-list">
        {(accounts.data ?? []).map((a) => (
          <AccountCard key={a.id} a={a} />
        ))}
        {accounts.data?.length === 0 && !adding && <div className="empty">{t('connections.none')}</div>}
      </div>
    </div>
  );
}

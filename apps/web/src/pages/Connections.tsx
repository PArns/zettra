import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Check, Mail, Plug, Plus, RefreshCw, Trash, X } from 'lucide-react';
import { useState } from 'react';
import { api, type Account, type ConnectionTest, type DomainMode } from '../api';
import { domainColor, useDomain } from '../components/domain';
import { useToast } from '../components/ui';
import { relativeTime } from '../lib/format';

const MODES: Array<{ key: DomainMode; label: string; hint: string }> = [
  { key: 'always', label: 'Immer', hint: 'Alles aus diesem Konto gehört zu diesem Bereich – andere Signale werden ignoriert.' },
  { key: 'mostly', label: 'Meistens', hint: 'Starker Hinweis. Eindeutige Gegensignale (z. B. Vereinsabsender) dürfen überstimmen.' },
  { key: 'sometimes', label: 'Eher', hint: 'Schwacher Hinweis, nur ein Signal unter vielen.' },
  { key: 'none', label: 'Keine Angabe', hint: 'Das Konto spielt für die Bereichs-Zuordnung keine Rolle.' },
];

const KIND_LABEL = { imap: 'E-Mail (IMAP)', ics: 'Kalender-Abo (ICS / webcal)', caldav: 'Kalender (CalDAV)', google: 'Google (Gmail + Kalender)' } as const;

function DomainPicker({ domain, mode, onChange }: { domain: string | null; mode: DomainMode; onChange: (domain: string | null, mode: DomainMode) => void }) {
  const { domains } = useDomain();
  return (
    <div className="conn-domain">
      <div className="seg">
        <button className={!domain ? 'on' : ''} onClick={() => onChange(null, mode)}>
          Kein Bereich
        </button>
        {domains.map((d) => (
          <button key={d.key} className={domain === d.key ? 'on' : ''} style={domain === d.key ? { background: domainColor(d.key), color: '#fff' } : undefined} onClick={() => onChange(d.key, mode)}>
            {d.title}
          </button>
        ))}
      </div>
      {domain && (
        <>
          <div className="seg">
            {MODES.map((m) => (
              <button key={m.key} className={mode === m.key ? 'on strong' : ''} onClick={() => onChange(domain, m.key)}>
                {m.label}
              </button>
            ))}
          </div>
          <div className="faint" style={{ fontSize: 12 }}>{MODES.find((m) => m.key === mode)?.hint}</div>
        </>
      )}
    </div>
  );
}

function AccountCard({ a }: { a: Account }) {
  const qc = useQueryClient();
  const toast = useToast();
  const update = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api.updateAccount(a.id, patch),
    onSuccess: (r) => {
      toast(r.reclassified ? `Gespeichert – ${r.reclassified} Einträge neu einsortiert` : 'Gespeichert');
      void qc.invalidateQueries();
    },
  });
  const sync = useMutation({
    mutationFn: () => api.syncAccount(a.id),
    onSuccess: (r) => {
      const n = Number(r.imported ?? r.created ?? 0);
      const g = r as { mail?: { imported: number }; calendar?: { created: number; updated: number } };
      if (a.kind === 'google') return toast(`${g.mail?.imported ?? 0} neue Mails · ${g.calendar?.created ?? 0} neue Termine`);
      toast(a.kind === 'imap' ? `${n} neue Mails` : `${r.created ?? 0} neu, ${r.updated ?? 0} geändert, ${r.removed ?? 0} entfernt`);
      void qc.invalidateQueries();
    },
    onError: (e) => toast(`Sync fehlgeschlagen: ${(e as Error).message}`),
  });
  const del = useMutation({
    mutationFn: () => api.deleteAccount(a.id),
    onSuccess: () => void qc.invalidateQueries(),
  });
  const Icon = a.kind === 'imap' || a.kind === 'google' ? Mail : CalendarDays;
  const subtitle = a.kind === 'google' ? `${a.config.email} · ${[a.config.mail ? 'Gmail' : '', a.config.calendar ? 'Kalender' : ''].filter(Boolean).join(' + ')}` : a.kind === 'imap' ? `${a.config.user} @ ${a.config.host} · ${(a.config.folders as string[] | undefined)?.join(', ')}` : a.kind === 'ics' ? String(a.config.url) : `${a.config.user} @ ${a.config.serverUrl}`;
  return (
    <div className="conn-card">
      <div className="conn-head">
        <Icon size={18} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <b>{a.name}</b> <span className="faint">· {KIND_LABEL[a.kind]}</span>
          <div className="faint conn-sub">{subtitle}</div>
        </div>
        <label className="toggle" title={a.enabled ? 'Aktiv' : 'Pausiert'}>
          <input type="checkbox" checked={a.enabled} onChange={(e) => update.mutate({ enabled: e.target.checked })} /> {a.enabled ? 'aktiv' : 'pausiert'}
        </label>
        <button className="btn" disabled={sync.isPending} onClick={() => sync.mutate()}>
          <RefreshCw className={sync.isPending ? 'spin' : ''} /> Jetzt synchronisieren
        </button>
        <button className="icon-btn no" title="Verbindung entfernen (Daten bleiben)" onClick={() => window.confirm(`„${a.name}“ trennen? Bereits importierte Mails/Termine bleiben erhalten.`) && del.mutate()}>
          <Trash />
        </button>
      </div>
      <div className="conn-status">
        {a.lastError ? (
          <span className="status failed">Fehler: {a.lastError}</span>
        ) : a.lastSyncAt ? (
          <span className="status ready">Zuletzt synchronisiert {relativeTime(a.lastSyncAt)}</span>
        ) : (
          <span className="status ingesting">Wartet auf ersten Sync</span>
        )}
        {Object.keys(a.stats).length > 0 && (
          <span className="faint" style={{ fontSize: 12 }}>
            {Object.entries(a.stats)
              .map(([k, v]) => `${k}: ${String(v)}`)
              .join(' · ')}
          </span>
        )}
      </div>
      <div className="prop-key" style={{ width: 'auto', padding: '6px 0 2px' }}>Bereich dieses Kontos</div>
      <DomainPicker domain={a.domain} mode={a.domainMode} onChange={(domain, domainMode) => update.mutate({ domain, domainMode })} />
    </div>
  );
}

function AddAccount({ onDone }: { onDone: () => void }) {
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
  const [domain, setDomain] = useState<string | null>(null);
  const [mode, setMode] = useState<DomainMode>('mostly');
  const [test, setTest] = useState<ConnectionTest | null>(null);
  const [folders, setFolders] = useState<string[]>(['INBOX']);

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
        name: name || (kind === 'imap' ? user : 'Kalender'),
        ...(domain ? { domain } : {}),
        domainMode: mode,
        ...(kind !== 'ics' ? { password } : {}),
        config: config(),
      }),
    onSuccess: () => {
      toast('Verbunden – erster Sync läuft');
      void qc.invalidateQueries();
      onDone();
    },
    onError: (e) => toast((e as Error).message),
  });

  return (
    <div className="conn-card add">
      <div className="seg" style={{ marginBottom: 12 }}>
        {(['imap', 'ics', 'caldav'] as const).map((k) => (
          <button key={k} className={kind === k ? 'on strong' : ''} onClick={() => { setKind(k); setTest(null); }}>
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>
      <div className="form-grid">
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'imap' ? 'z. B. Arbeits-Postfach' : 'z. B. Firmenkalender'} />
        </label>
        {kind === 'imap' && (
          <>
            <label>
              IMAP-Server
              <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="imap.firma.de" />
            </label>
            <label>
              Port
              <input type="number" value={port} onChange={(e) => setPort(Number(e.target.value))} />
            </label>
            <label>
              Benutzer
              <input value={user} onChange={(e) => setUser(e.target.value)} placeholder="ich@firma.de" autoComplete="off" />
            </label>
            <label>
              Passwort / App-Passwort
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </label>
            <label>
              Erster Import: Tage zurück
              <input type="number" value={sinceDays} onChange={(e) => setSinceDays(Number(e.target.value))} />
            </label>
          </>
        )}
        {kind !== 'imap' && (
          <label style={{ gridColumn: '1 / -1' }}>
            {kind === 'ics' ? 'Kalender-Adresse (iCal / webcal – z. B. „Geheime Adresse im iCal-Format“ bei Google)' : 'CalDAV-Server-URL'}
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={kind === 'ics' ? 'https://calendar.google.com/calendar/ical/…/basic.ics' : 'https://cloud.example.org/remote.php/dav'} />
          </label>
        )}
        {kind === 'caldav' && (
          <>
            <label>
              Benutzer
              <input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" />
            </label>
            <label>
              Passwort
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </label>
          </>
        )}
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '12px 0' }}>
        <button className="btn" disabled={runTest.isPending} onClick={() => runTest.mutate()}>
          <Plug /> {runTest.isPending ? 'Teste …' : 'Verbindung testen'}
        </button>
        {test && (
          <span className={`status ${test.ok ? 'ready' : 'failed'}`}>
            {test.ok ? <Check size={12} /> : <X size={12} />} {test.message}
          </span>
        )}
      </div>
      {test?.folders && (
        <div className="folder-pick">
          <div className="faint" style={{ fontSize: 12, marginBottom: 4 }}>Welche Ordner sollen synchronisiert werden?</div>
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
      <div className="prop-key" style={{ width: 'auto', padding: '6px 0 2px' }}>Bereich dieses Kontos</div>
      <DomainPicker domain={domain} mode={mode} onChange={(d, m) => { setDomain(d); setMode(m); }} />
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
        <button className="btn" onClick={onDone}>
          Abbrechen
        </button>
        <button className="btn primary" disabled={create.isPending || (kind !== 'ics' && !password)} onClick={() => create.mutate()}>
          Verbinden & synchronisieren
        </button>
      </div>
      <p className="faint" style={{ fontSize: 12 }}>
        Zugangsdaten werden verschlüsselt gespeichert und nie angezeigt. Zettra liest nur – es sendet keine Mails und ändert keine Termine.
      </p>
    </div>
  );
}

function GoogleConnect() {
  const status = useQuery({ queryKey: ['google-status'], queryFn: api.googleStatus });
  const [mail, setMail] = useState(true);
  const [calendar, setCalendar] = useState(true);
  const [domain, setDomain] = useState<string | null>(null);
  const [mode, setMode] = useState<DomainMode>('mostly');
  const toast = useToast();
  const start = useMutation({
    mutationFn: () => api.googleStart({ mail, calendar, ...(domain ? { domain } : {}), domainMode: mode }),
    onSuccess: (r) => window.location.assign(r.url),
    onError: (e) => toast((e as Error).message),
  });
  if (!status.data?.configured) {
    return <div className="conn-card faint" style={{ fontSize: 13 }}>Google (Gmail + Kalender per API): erst im Super-Admin die Google-OAuth-App hinterlegen.</div>;
  }
  return (
    <div className="conn-card">
      <div className="conn-head">
        <Mail size={18} />
        <div style={{ flex: 1 }}>
          <b>Google-Konto verbinden</b> <span className="faint">· Gmail und Google Kalender direkt per API, mehrere Konten möglich</span>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 16, margin: '10px 0' }}>
        <label className="toggle"><input type="checkbox" checked={mail} onChange={(e) => setMail(e.target.checked)} /> Gmail</label>
        <label className="toggle"><input type="checkbox" checked={calendar} onChange={(e) => setCalendar(e.target.checked)} /> Kalender</label>
      </div>
      <DomainPicker domain={domain} mode={mode} onChange={(d, m) => { setDomain(d); setMode(m); }} />
      <button className="btn primary" style={{ marginTop: 10 }} disabled={(!mail && !calendar) || start.isPending} onClick={() => start.mutate()}>
        Mit Google anmelden
      </button>
    </div>
  );
}

export function Connections() {
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: api.accounts, refetchInterval: 10_000 });
  const [adding, setAdding] = useState(false);
  const params = new URLSearchParams(window.location.search);
  const googleResult = params.get('google');
  return (
    <div className="page wide">
      <div className="page-icon">
        <Plug />
      </div>
      <h1 className="page-title">Verbindungen</h1>
      <p className="muted">Postfächer und Kalender, die Jarvis automatisch einliest. Jedes Konto kann einem Bereich zugeordnet werden.</p>
      {googleResult === 'connected' && <div className="status ready" style={{ margin: '8px 0' }}>Google-Konto verbunden – erster Sync läuft.</div>}
      {googleResult === 'error' && <div className="error-box" style={{ margin: '8px 0' }}>Google-Verbindung fehlgeschlagen: {params.get('message')}</div>}
      <GoogleConnect />
      {!adding && (
        <button className="btn primary" style={{ margin: '12px 0 20px' }} onClick={() => setAdding(true)}>
          <Plus /> Konto verbinden
        </button>
      )}
      {adding && <AddAccount onDone={() => setAdding(false)} />}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {(accounts.data ?? []).map((a) => (
          <AccountCard key={a.id} a={a} />
        ))}
        {accounts.data?.length === 0 && !adding && <div className="empty">Noch keine Konten verbunden.</div>}
      </div>
    </div>
  );
}

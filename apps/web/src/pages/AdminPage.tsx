import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plus, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError, type AdminOverview } from '../api';
import { useToast } from '../components/ui';
import { formatDate } from '../lib/format';

const TOKEN_KEY = 'zettra.adminToken';
const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 4 : 2 })}`;
const bytes = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} kB`);
const MODEL_LABEL: Record<string, string> = { 'claude-haiku-5-5': 'Claude Haiku 5.5 (günstig, schnell)', 'claude-sonnet-5-5': 'Claude Sonnet 5.5', 'claude-opus-5-5': 'Claude Opus 5.5 (am stärksten)' };

function readToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

/** Super admin: all tenants, Anthropic key, models, budgets — guarded by ZETTRA_ADMIN_TOKEN. */
export function AdminPage() {
  const [token, setToken] = useState(readToken);
  const [input, setInput] = useState('');
  const q = useQuery({ queryKey: ['admin', token], queryFn: () => api.admin.overview(token), enabled: !!token, retry: false, refetchInterval: 15_000 });

  if (!token || (q.error instanceof ApiError && q.error.status === 401)) {
    return (
      <div className="page">
        <div className="page-icon">
          <ShieldCheck />
        </div>
        <h1 className="page-title">Super-Admin</h1>
        <p className="muted">Plattformweite Einstellungen: alle Mandanten, Anthropic-Key, Modelle und Budgets. Zugang mit dem Admin-Token (<code>ZETTRA_ADMIN_TOKEN</code>).</p>
        {q.error && <div className="error-box">Token ungültig.</div>}
        <form
          style={{ display: 'flex', gap: 8, marginTop: 16 }}
          onSubmit={(e) => {
            e.preventDefault();
            try {
              sessionStorage.setItem(TOKEN_KEY, input);
            } catch {
              /* private mode */
            }
            setToken(input);
          }}
        >
          <input className="field" type="password" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Admin-Token" />
          <button className="btn primary">Anmelden</button>
        </form>
      </div>
    );
  }
  if (q.error) return <div className="page"><div className="error-box">{(q.error as Error).message}</div></div>;
  if (!q.data) return <div className="page muted">Lädt …</div>;
  return <AdminView token={token} o={q.data} />;
}

function AdminView({ token, o }: { token: string; o: AdminOverview }) {
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = () => void qc.invalidateQueries({ queryKey: ['admin'] });
  const [key, setKey] = useState('');
  const [newTenant, setNewTenant] = useState('');
  const ai = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api.admin.updateAi(token, patch),
    onSuccess: () => {
      toast('Gespeichert');
      setKey('');
      refresh();
    },
    onError: (e) => toast((e as Error).message),
  });
  const testKey = useMutation({
    mutationFn: () => api.admin.testAi(token),
    onSuccess: (r) => toast(r.ok ? `Key funktioniert: ${r.model} antwortet „${r.reply}“ (${r.latencyMs} ms, ${usd(r.costUsd ?? 0)})` : `Fehler: ${r.message}`),
    onError: (e) => toast(`Fehler: ${(e as Error).message}`),
  });
  const tenant = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) => api.admin.updateTenant(token, id, patch),
    onSuccess: () => {
      toast('Mandant aktualisiert');
      refresh();
    },
  });
  const create = useMutation({
    mutationFn: () => api.admin.createTenant(token, newTenant),
    onSuccess: () => {
      setNewTenant('');
      refresh();
    },
  });

  return (
    <div className="page wide">
      <div className="page-icon">
        <ShieldCheck />
      </div>
      <h1 className="page-title">Super-Admin</h1>
      <div className="admin-stats">
        <div><span>{o.totals.tenants}</span>Mandanten</div>
        <div><span>{usd(o.totals.costUsd)}</span>KI-Kosten diesen Monat</div>
        <div><span>{o.totals.calls}</span>Modellaufrufe</div>
        <div><span>{bytes(o.totals.storageBytes)}</span>Originale</div>
        <div><span>{bytes(o.system.dbSizeBytes)}</span>Datenbank</div>
      </div>

      <h2>
        <KeyRound size={18} style={{ verticalAlign: -3 }} /> Cloud-KI (Anthropic)
      </h2>
      <div className="admin-card">
        <div className="prop">
          <div className="prop-key">API-Key</div>
          <div className="prop-value">
            {o.ai.hasKey ? <span className="status ready">hinterlegt {o.ai.keyHint} ({o.ai.keySource === 'env' ? 'aus Umgebungsvariable' : 'verschlüsselt gespeichert'})</span> : <span className="status failed">kein Key</span>}
            <input className="field" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={o.ai.hasKey ? 'Neuen Key setzen …' : 'sk-ant-…'} style={{ flex: 1, minWidth: 220 }} autoComplete="new-password" />
            <button className="btn primary" disabled={key.length < 10} onClick={() => ai.mutate({ anthropicKey: key })}>
              Speichern
            </button>
            {o.ai.keySource === 'admin' && (
              <button className="btn danger" onClick={() => window.confirm('Key entfernen?') && ai.mutate({ anthropicKey: null })}>
                Entfernen
              </button>
            )}
            <button className="btn" disabled={!o.ai.hasKey || testKey.isPending} onClick={() => testKey.mutate()}>
              Testen
            </button>
          </div>
        </div>
        <div className="prop">
          <div className="prop-key">Cloud aktiv</div>
          <div className="prop-value">
            <label className="toggle">
              <input type="checkbox" checked={o.ai.cloudEnabled} onChange={(e) => ai.mutate({ cloudEnabled: e.target.checked })} /> {o.ai.cloudEnabled ? 'ja' : 'nein – nur lokale Modelle & Regeln'}
            </label>
          </div>
        </div>
        {(['enrich', 'ask'] as const).map((purpose) => (
          <div className="prop" key={purpose}>
            <div className="prop-key">{purpose === 'enrich' ? 'Modell: Einordnen' : 'Modell: Fragen'}</div>
            <div className="prop-value">
              <select className="field" value={o.ai.models[purpose]} onChange={(e) => ai.mutate({ models: { [purpose]: e.target.value } })}>
                {o.ai.availableModels.map((m) => (
                  <option key={m} value={m}>
                    {MODEL_LABEL[m] ?? m}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ))}
        <div className="prop">
          <div className="prop-key">Budget gesamt / Monat</div>
          <div className="prop-value">
            <BudgetInput value={o.ai.globalBudgetUsd} onSave={(v) => ai.mutate({ globalBudgetUsd: v })} />
            <span className="faint" style={{ fontSize: 12 }}>Ist ein Budget erreicht, arbeitet Jarvis lokal bzw. mit Regeln weiter.</span>
          </div>
        </div>
      </div>

      <h2>Google-OAuth-App (Gmail + Kalender)</h2>
      <GoogleSettings token={token} o={o} onSaved={refresh} />

      <h2>Mandanten</h2>
      <table className="grid">
        <thead>
          <tr>
            <th>Mandant</th>
            <th>Inhalte</th>
            <th>Konten</th>
            <th>Speicher</th>
            <th>KI diesen Monat</th>
            <th>Budget / Monat</th>
            <th>KI-Richtlinie</th>
          </tr>
        </thead>
        <tbody>
          {o.tenants.map((t) => {
            const pct = t.budgetUsd ? Math.min(1, t.usage.costUsd / t.budgetUsd) : 0;
            return (
              <tr key={t.id}>
                <td>
                  <b>{t.name}</b>
                  <div className="faint mono">{t.id.slice(-12)} · seit {formatDate(t.createdAt)}</div>
                </td>
                <td className="muted" style={{ fontSize: 12 }}>
                  {(t.counts.document ?? 0) + (t.counts.note ?? 0)} Dok. · {t.counts.email ?? 0} Mails · {t.counts.event ?? 0} Termine
                  {t.failed ? <div style={{ color: 'var(--danger)' }}>{t.failed} Fehler</div> : null}
                </td>
                <td>{t.accounts}</td>
                <td>{bytes(t.storageBytes)}</td>
                <td>
                  {usd(t.usage.costUsd)} <span className="faint">· {t.usage.calls} Aufrufe</span>
                  {t.budgetUsd ? (
                    <div className="bar" style={{ width: 120, marginTop: 4 }}>
                      <span style={{ width: `${pct * 100}%`, background: pct >= 1 ? '#ef4444' : pct > 0.8 ? '#f59e0b' : '#22c55e' }} />
                    </div>
                  ) : null}
                </td>
                <td>
                  <BudgetInput value={t.budgetUsd} onSave={(v) => tenant.mutate({ id: t.id, patch: { budgetUsd: v } })} />
                </td>
                <td>
                  <select
                    className="field"
                    value={t.policy ?? ''}
                    onChange={(e) => tenant.mutate({ id: t.id, patch: { policy: e.target.value === '' ? null : e.target.value } })}
                  >
                    <option value="">Standard ({o.ai.defaultPolicy === 'cloud_allowed' ? 'Cloud erlaubt' : 'nur lokal'})</option>
                    <option value="local_only">Nur lokal</option>
                    <option value="cloud_allowed">Cloud erlaubt</option>
                  </select>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <form
        style={{ display: 'flex', gap: 8, marginTop: 12 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (newTenant.trim()) create.mutate();
        }}
      >
        <input className="field" value={newTenant} onChange={(e) => setNewTenant(e.target.value)} placeholder="Neuer Mandant …" />
        <button className="btn">
          <Plus /> Anlegen
        </button>
      </form>

      <h2>System</h2>
      <table className="grid">
        <tbody>
          {Object.entries(o.system.models).map(([role, m]) => (
            <tr key={role}>
              <td className="muted">{role}</td>
              <td>{m.configured ? `${m.model} · ${m.url}` : 'nicht verbunden'}</td>
            </tr>
          ))}
          <tr>
            <td className="muted">Jobs</td>
            <td>{o.system.jobs.map((j) => `${j.name}/${j.state}: ${j.n}`).join(' · ') || '—'}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function BudgetInput({ value, onSave }: { value: number | null; onSave: (v: number | null) => void }) {
  const [v, setV] = useState(value === null ? '' : String(value));
  return (
    <form
      style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}
      onSubmit={(e) => {
        e.preventDefault();
        onSave(v.trim() === '' ? null : Math.max(0, Number(v.replace(',', '.'))));
      }}
    >
      $<input className="field" style={{ width: 80 }} value={v} onChange={(e) => setV(e.target.value)} placeholder="∞" inputMode="decimal" />
      <button className="btn" type="submit">
        OK
      </button>
    </form>
  );
}

function GoogleSettings({ token, o, onSaved }: { token: string; o: AdminOverview; onSaved: () => void }) {
  const [clientId, setClientId] = useState(o.google.clientId ?? '');
  const [secret, setSecret] = useState('');
  const toast = useToast();
  const save = useMutation({
    mutationFn: () => api.admin.updateGoogle(token, { clientId, ...(secret ? { clientSecret: secret } : {}) }),
    onSuccess: () => {
      setSecret('');
      toast('Google-App gespeichert');
      onSaved();
    },
    onError: (e) => toast((e as Error).message),
  });
  return (
    <div className="admin-card">
      <div className="prop">
        <div className="prop-key">Status</div>
        <div className="prop-value">{o.google.configured ? <span className="status ready">eingerichtet</span> : <span className="status failed">nicht eingerichtet</span>}</div>
      </div>
      <div className="prop">
        <div className="prop-key">Redirect-URI</div>
        <div className="prop-value mono">{o.google.redirectUri}</div>
      </div>
      <div className="prop">
        <div className="prop-key">Client-ID</div>
        <div className="prop-value">
          <input className="field" style={{ flex: 1 }} value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="…apps.googleusercontent.com" />
        </div>
      </div>
      <div className="prop">
        <div className="prop-key">Client-Secret</div>
        <div className="prop-value">
          <input className="field" type="password" style={{ flex: 1 }} value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={o.google.configured ? 'unverändert lassen …' : 'GOCSPX-…'} autoComplete="new-password" />
          <button className="btn primary" disabled={clientId.length < 10 || (!o.google.configured && !secret)} onClick={() => save.mutate()}>
            Speichern
          </button>
        </div>
      </div>
      <p className="faint" style={{ fontSize: 12, margin: '6px 8px' }}>
        In der Google Cloud Console: OAuth-Client (Webanwendung) anlegen, obige Redirect-URI eintragen und Gmail API + Google Calendar API aktivieren. Zettra fragt nur Lesezugriff an.
      </p>
    </div>
  );
}

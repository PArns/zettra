import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plus, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError, type AdminOverview } from '../api';
import { PageHeader, PageSkeleton, useToast } from '../components/ui';
import { lookup, useT } from '../i18n';
import { formatDate, formatMoney, formatNumber } from '../lib/format';

const TOKEN_KEY = 'zettra.adminToken';
const usd = (n: number) => formatMoney(n, 'USD', n < 1 ? 4 : 2);
const bytes = (n: number) =>
  n > 1e9 ? `${formatNumber(Number((n / 1e9).toFixed(1)))} GB` : n > 1e6 ? `${formatNumber(Number((n / 1e6).toFixed(1)))} MB` : `${formatNumber(Math.round(n / 1e3))} kB`;
const modelLabel = (m: string) => lookup(`admin.ai.models.${m}`) ?? m;

function readToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

/** Super admin: all tenants, Anthropic key, models, budgets — guarded by ZETTRA_ADMIN_TOKEN. */
export function AdminPage() {
  const t = useT();
  const [token, setToken] = useState(readToken);
  const [input, setInput] = useState('');
  // A super-admin session needs no token; the API accepts the session cookie.
  const me = useQuery({ queryKey: ['auth'], queryFn: api.authStatus, staleTime: 60_000, retry: false });
  const viaSession = !!me.data?.user?.superadmin;
  const q = useQuery({ queryKey: ['admin', token, viaSession], queryFn: () => api.admin.overview(viaSession ? '' : token), enabled: viaSession || !!token, retry: false, refetchInterval: 15_000 });

  if (me.isPending) return <PageSkeleton />;
  if (!viaSession && (!token || (q.error instanceof ApiError && q.error.status === 401))) {
    return (
      <div className="page">
        <PageHeader kicker={t('nav.sectionDebug')}
          icon={ShieldCheck}
          title={t('admin.title')}
          lead={t('admin.lead', { env: 'ZETTRA_ADMIN_TOKEN' })}
        />
        {q.error && <div className="error-box">{t('admin.tokenInvalid')}</div>}
        <form
          className="inline-form"
          style={{ marginTop: 16, maxWidth: 520 }}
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
          <input className="field" type="password" value={input} onChange={(e) => setInput(e.target.value)} placeholder={t('admin.tokenPlaceholder')} aria-label={t('admin.tokenPlaceholder')} />
          <button className="btn primary">{t('admin.signIn')}</button>
        </form>
      </div>
    );
  }
  if (q.error) return <div className="page"><div className="error-box">{(q.error as Error).message}</div></div>;
  if (!q.data) return <PageSkeleton />;
  return <AdminView token={viaSession ? '' : token} o={q.data} />;
}

function AdminView({ token, o }: { token: string; o: AdminOverview }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = () => void qc.invalidateQueries({ queryKey: ['admin'] });
  const [key, setKey] = useState('');
  const [newTenant, setNewTenant] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [withDemo, setWithDemo] = useState(true);
  const [createdInfo, setCreatedInfo] = useState<{ inviteLink?: string; inviteError?: string; seeded?: number } | null>(null);
  const ai = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api.admin.updateAi(token, patch),
    onSuccess: () => {
      toast(t('admin.saved'));
      setKey('');
      refresh();
    },
    onError: (e) => toast((e as Error).message),
  });
  const testKey = useMutation({
    mutationFn: () => api.admin.testAi(token),
    onSuccess: (r) =>
      toast(
        r.ok
          ? t('admin.ai.keyWorks', { model: r.model ?? '', reply: r.reply ?? '', ms: r.latencyMs ?? 0, cost: usd(r.costUsd ?? 0) })
          : t('common.error', { message: r.message ?? '' }),
      ),
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  const tenant = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) => api.admin.updateTenant(token, id, patch),
    onSuccess: () => {
      toast(t('admin.tenants.updated'));
      refresh();
    },
  });
  const create = useMutation({
    mutationFn: () => api.admin.createTenant(token, { name: newTenant.trim(), ...(ownerEmail.trim() ? { ownerEmail: ownerEmail.trim() } : {}), demo: withDemo }),
    onSuccess: (r) => {
      setNewTenant('');
      setOwnerEmail('');
      setCreatedInfo(r);
      toast(t('admin.tenants.created'));
      refresh();
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });

  return (
    <div className="page wide">
      <PageHeader kicker={t('nav.sectionDebug')} icon={ShieldCheck} title={t('admin.title')} />
      <div className="admin-stats">
        <div className="panel"><span>{formatNumber(o.totals.tenants)}</span>{t('admin.stats.tenants')}</div>
        <div className="panel"><span>{usd(o.totals.costUsd)}</span>{t('admin.stats.aiCost')}</div>
        <div className="panel"><span>{formatNumber(o.totals.calls)}</span>{t('admin.stats.calls')}</div>
        <div className="panel"><span>{bytes(o.totals.storageBytes)}</span>{t('admin.stats.originals')}</div>
        <div className="panel"><span>{bytes(o.system.dbSizeBytes)}</span>{t('admin.stats.database')}</div>
      </div>

      <h2>
        <KeyRound size={17} /> {t('admin.ai.title')}
      </h2>
      <div className="admin-card panel">
        <div className="prop">
          <div className="prop-key">{t('admin.ai.apiKey')}</div>
          <div className="prop-value">
            {o.ai.hasKey ? (
              <span className="status ready">
                {t('admin.ai.keyStored', { hint: o.ai.keyHint ?? '', source: o.ai.keySource === 'env' ? t('admin.ai.keyFromEnv') : t('admin.ai.keyEncrypted') })}
              </span>
            ) : (
              <span className="status failed">{t('admin.ai.noKey')}</span>
            )}
            <input
              className="field"
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={o.ai.hasKey ? t('admin.ai.newKey') : 'sk-ant-…'}
              aria-label={t('admin.ai.apiKey')}
              style={{ flex: 1, minWidth: 200 }}
              autoComplete="new-password"
            />
            <button className="btn primary" disabled={key.length < 10} onClick={() => ai.mutate({ anthropicKey: key })}>
              {t('common.save')}
            </button>
            {o.ai.keySource === 'admin' && (
              <button className="btn danger" onClick={() => window.confirm(t('admin.ai.removeConfirm')) && ai.mutate({ anthropicKey: null })}>
                {t('common.remove')}
              </button>
            )}
            <button className="btn" disabled={!o.ai.hasKey || testKey.isPending} onClick={() => testKey.mutate()}>
              {t('admin.ai.test')}
            </button>
          </div>
        </div>
        <div className="prop">
          <div className="prop-key">{t('admin.ai.cloudActive')}</div>
          <div className="prop-value">
            <label className="toggle">
              <input type="checkbox" checked={o.ai.cloudEnabled} onChange={(e) => ai.mutate({ cloudEnabled: e.target.checked })} />{' '}
              {o.ai.cloudEnabled ? t('admin.ai.cloudOn') : t('admin.ai.cloudOff')}
            </label>
          </div>
        </div>
        {(['enrich', 'ask'] as const).map((purpose) => (
          <div className="prop" key={purpose}>
            <div className="prop-key">{purpose === 'enrich' ? t('admin.ai.modelEnrich') : t('admin.ai.modelAsk')}</div>
            <div className="prop-value">
              <select className="field" value={o.ai.models[purpose]} onChange={(e) => ai.mutate({ models: { [purpose]: e.target.value } })}>
                {o.ai.availableModels.map((m) => (
                  <option key={m} value={m}>
                    {modelLabel(m)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ))}
        <div className="prop">
          <div className="prop-key">{t('admin.ai.budgetTotal')}</div>
          <div className="prop-value">
            <BudgetInput value={o.ai.globalBudgetUsd} onSave={(v) => ai.mutate({ globalBudgetUsd: v })} />
            <span className="faint" style={{ fontSize: 12 }}>{t('admin.ai.budgetHint')}</span>
          </div>
        </div>
      </div>

      {/* An older server sends no `google` block; the section is left out rather than crashing the page. */}
      {o.google && (
        <>
          <h2>{t('admin.google.title')}</h2>
          <GoogleSettings token={token} o={o} onSaved={refresh} />
        </>
      )}

      <h2>{t('admin.tenants.title')}</h2>
      <div className="table-wrap panel">
        <div className="table-scroll">
      <table className="grid">
        <thead>
          <tr>
            <th>{t('admin.tenants.tenant')}</th>
            <th>{t('admin.tenants.content')}</th>
            <th>{t('admin.tenants.accounts')}</th>
            <th>{t('admin.tenants.storage')}</th>
            <th>{t('admin.tenants.aiMonth')}</th>
            <th>{t('admin.tenants.budget')}</th>
            <th>{t('admin.tenants.policy')}</th>
          </tr>
        </thead>
        <tbody>
          {o.tenants.map((tn) => {
            const pct = tn.budgetUsd ? Math.min(1, tn.usage.costUsd / tn.budgetUsd) : 0;
            return (
              <tr key={tn.id}>
                <td>
                  <b>{tn.name}</b>
                  <div className="faint mono">
                    {tn.id.slice(-12)} · {t('admin.tenants.since', { date: formatDate(tn.createdAt) })}
                  </div>
                </td>
                <td className="muted" style={{ fontSize: 12 }}>
                  {t('admin.tenants.counts', { docs: (tn.counts.document ?? 0) + (tn.counts.note ?? 0), mails: tn.counts.email ?? 0, events: tn.counts.event ?? 0 })}
                  {tn.failed ? <div style={{ color: 'var(--vermilion-ink)' }}>{t('admin.tenants.failed', { count: tn.failed })}</div> : null}
                  {tn.quarantined ? (
                    <div>
                      <span className="chip-tone danger">{t('admin.quarantined', { count: tn.quarantined })}</span>
                    </div>
                  ) : null}
                </td>
                <td>{tn.accounts}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{bytes(tn.storageBytes)}</td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {usd(tn.usage.costUsd)} <span className="faint">· {t('admin.tenants.calls', { count: tn.usage.calls })}</span>
                  {tn.budgetUsd ? (
                    <div className="bar" style={{ width: 120, marginTop: 6 }}>
                      <span style={{ width: `${pct * 100}%`, background: pct >= 1 ? 'var(--danger)' : pct > 0.8 ? 'var(--warning)' : 'var(--success)' }} />
                    </div>
                  ) : null}
                </td>
                <td>
                  <BudgetInput value={tn.budgetUsd} onSave={(v) => tenant.mutate({ id: tn.id, patch: { budgetUsd: v } })} />
                  <OwnerReset token={token} tenantId={tn.id} />
                  <SeedButton token={token} tenantId={tn.id} tenantName={tn.name} onDone={refresh} />
                </td>
                <td>
                  <select
                    className="field"
                    value={tn.policy ?? ''}
                    aria-label={t('admin.tenants.policy')}
                    onChange={(e) => tenant.mutate({ id: tn.id, patch: { policy: e.target.value === '' ? null : e.target.value } })}
                  >
                    <option value="">
                      {t('admin.tenants.policyDefault', { policy: o.ai.defaultPolicy === 'cloud_allowed' ? t('admin.tenants.cloudAllowed') : t('admin.tenants.localOnly') })}
                    </option>
                    <option value="local_only">{t('admin.tenants.localOnly')}</option>
                    <option value="cloud_allowed">{t('admin.tenants.cloudAllowed')}</option>
                  </select>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
        </div>
      </div>
      <form
        className="inline-form"
        style={{ marginTop: 12, maxWidth: 520 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (newTenant.trim()) create.mutate();
        }}
      >
        <input className="field" value={newTenant} onChange={(e) => setNewTenant(e.target.value)} placeholder={t('admin.tenants.newTenant')} aria-label={t('admin.tenants.newTenant')} />
        <input className="field" type="email" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} placeholder={t('admin.tenants.ownerEmail')} aria-label={t('admin.tenants.ownerEmail')} />
        <label className="toggle">
          <input type="checkbox" checked={withDemo} onChange={(e) => setWithDemo(e.target.checked)} /> {t('admin.tenants.withDemo')}
        </label>
        <button className="btn" disabled={create.isPending}>
          <Plus /> {create.isPending ? t('admin.tenants.seeding') : t('admin.tenants.create')}
        </button>
      </form>
      {createdInfo?.inviteLink && (
        <div className="faint" style={{ maxWidth: 720, marginTop: 8 }}>
          {t('admin.tenants.inviteForOwner')}
          <input className="field" readOnly value={createdInfo.inviteLink} onFocus={(e) => e.target.select()} style={{ width: '100%' }} />
        </div>
      )}
      {createdInfo?.inviteError && <div className="error-box">{createdInfo.inviteError}</div>}

      <h2>{t('admin.system.title')}</h2>
      <div className="table-wrap panel">
        <div className="table-scroll">
      <table className="grid kv">
        <tbody>
          {Object.entries(o.system.models).map(([role, m]) => (
            <tr key={role}>
              <td className="muted">{lookup(`zia.system.roles.${role}`) ?? role}</td>
              <td>{m.configured ? `${m.model} · ${m.url}` : t('admin.system.notConnected')}</td>
            </tr>
          ))}
          {o.system.av && (
            <tr>
              <td className="muted">{t('admin.av.title')}</td>
              <td>
                {!o.system.av.configured ? (
                  <span className="chip-tone warning">{t('admin.av.notConfigured')}</span>
                ) : o.system.av.ok ? (
                  <span className="status ready">{t('admin.av.ok', { version: o.system.av.version ? ` · ${o.system.av.version}` : '' })}</span>
                ) : (
                  <span className="status failed block">{t('admin.av.down', { error: o.system.av.error ?? '?' })}</span>
                )}
                {o.system.av.required && <span className="faint" style={{ marginLeft: 8, fontSize: 12 }}>{t('admin.av.required')}</span>}
              </td>
            </tr>
          )}
          <tr>
            <td className="muted">{t('admin.system.jobs')}</td>
            <td>{o.system.jobs.map((j) => `${lookup(`admin.system.jobNames.${j.name}`) ?? j.name} · ${lookup(`admin.system.jobStates.${j.state}`) ?? j.state}: ${j.n}`).join(' · ') || '—'}</td>
          </tr>
        </tbody>
      </table>
        </div>
      </div>
    </div>
  );
}

/** A budget in USD that saves on Enter or when the field loses focus; empty means no limit. */
function BudgetInput({ value, onSave }: { value: number | null; onSave: (v: number | null) => void }) {
  const t = useT();
  const [v, setV] = useState(value === null ? '' : String(value));
  const save = () => {
    const next = v.trim() === '' ? null : Math.max(0, Number(v.replace(',', '.')));
    if (next !== value && !(next !== null && Number.isNaN(next))) onSave(next);
  };
  return (
    <form
      className="budget-input"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <span aria-hidden="true">$</span>
      <input className="field" value={v} onChange={(e) => setV(e.target.value)} onBlur={save} placeholder="∞" inputMode="decimal" aria-label={t('admin.tenants.budget')} title={t('admin.budgetSaveHint')} />
    </form>
  );
}

function GoogleSettings({ token, o, onSaved }: { token: string; o: AdminOverview; onSaved: () => void }) {
  const t = useT();
  const [clientId, setClientId] = useState(o.google.clientId ?? '');
  const [secret, setSecret] = useState('');
  const toast = useToast();
  const save = useMutation({
    mutationFn: () => api.admin.updateGoogle(token, { clientId, ...(secret ? { clientSecret: secret } : {}) }),
    onSuccess: () => {
      setSecret('');
      toast(t('admin.google.saved'));
      onSaved();
    },
    onError: (e) => toast((e as Error).message),
  });
  return (
    <div className="admin-card panel">
      <div className="prop">
        <div className="prop-key">{t('admin.google.status')}</div>
        <div className="prop-value">
          {o.google.configured ? <span className="status ready">{t('admin.google.configured')}</span> : <span className="status failed">{t('admin.google.notConfigured')}</span>}
        </div>
      </div>
      <div className="prop">
        <div className="prop-key">{t('admin.google.redirect')}</div>
        <div className="prop-value mono" style={{ overflowWrap: 'anywhere' }}>{o.google.redirectUri}</div>
      </div>
      <div className="prop">
        <div className="prop-key">{t('admin.google.clientId')}</div>
        <div className="prop-value">
          <input className="field" style={{ flex: 1 }} value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="….apps.googleusercontent.com" aria-label={t('admin.google.clientId')} />
        </div>
      </div>
      <div className="prop">
        <div className="prop-key">{t('admin.google.clientSecret')}</div>
        <div className="prop-value">
          <input
            className="field"
            type="password"
            style={{ flex: 1 }}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder={o.google.configured ? t('admin.google.keepUnchanged') : 'GOCSPX-…'}
            aria-label={t('admin.google.clientSecret')}
            autoComplete="new-password"
          />
          <button className="btn primary" disabled={clientId.length < 10 || (!o.google.configured && !secret)} onClick={() => save.mutate()}>
            {t('common.save')}
          </button>
        </div>
      </div>
      <p className="admin-help">{t('admin.google.help')}</p>
    </div>
  );
}

/** Operator help for a locked-out owner: a one-time reset link to hand over. */
function OwnerReset({ token, tenantId }: { token: string; tenantId: string }) {
  const t = useT();
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="owner-reset">
      <button
        type="button"
        className="btn sm"
        onClick={() =>
          api.admin.ownerReset(token, tenantId).then(
            (r) => setLink(r.link),
            (e: Error) => setError(e.message),
          )
        }
      >
        {t('admin.tenants.ownerReset')}
      </button>
      {link && (
        <div className="faint" style={{ fontSize: 11.5, marginTop: 4 }}>
          {t('admin.tenants.ownerResetDone')} <input className="field" readOnly value={link} onFocus={(e) => e.target.select()} style={{ width: '100%', fontSize: 11 }} />
        </div>
      )}
      {error && <div className="auth-error">{error}</div>}
    </div>
  );
}

/** Demo data for a tenant (runs once per tenant). */
function SeedButton({ token, tenantId, tenantName, onDone }: { token: string; tenantId: string; tenantName: string; onDone: () => void }) {
  const t = useT();
  const toast = useToast();
  const seed = useMutation({
    mutationFn: () => api.admin.seedTenant(token, tenantId),
    onSuccess: (r) => {
      toast(r.skipped ? t('admin.tenants.alreadySeeded') : t('admin.tenants.seeded', { count: r.items }));
      onDone();
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  return (
    <button type="button" className="btn sm" style={{ marginTop: 4 }} disabled={seed.isPending} onClick={() => window.confirm(t('admin.tenants.seedConfirm', { name: tenantName })) && seed.mutate()}>
      {seed.isPending ? t('admin.tenants.seeding') : t('admin.tenants.seed')}
    </button>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Briefcase, CalendarDays, Car, Check, Cloud, Cpu, Home, Inbox, Landmark, Mail, Plus, Search, ShieldCheck, Sparkles, Users, type LucideIcon } from 'lucide-react';
import { useRef, useState, type MutableRefObject } from 'react';
import { api, type ReminderPrefs } from '../../api';
import { browserLocale, useI18n, useT } from '../../i18n';
import { AddAccount, GoogleConnect } from '../../pages/Connections';
import { UploadDrop } from '../Fab';
import { DomainChips, useDomainChoice } from '../Onboarding';
import { ReminderFields } from '../ReminderFields';
import { Track, useToast } from '../ui';

/** A step's "save what I entered" action, run by "Weiter" (and skipped by "Überspringen"). */
export type Commit = MutableRefObject<(() => Promise<unknown>) | null>;

/** Zia's line and the one question of a step. */
export function StepHead({ say, title }: { say: string; title: string }) {
  return (
    <div className="setup-say">
      <span className="setup-orb" aria-hidden="true">
        <Sparkles />
      </span>
      <div>
        <p className="setup-bubble">{say}</p>
        <h2 id="setup-q" tabIndex={-1}>
          {title}
        </h2>
      </div>
    </div>
  );
}

/** 1 — Welcome: how Zia addresses you, and the language. */
export function HelloStep({ commit }: { commit: Commit }) {
  const t = useT();
  const qc = useQueryClient();
  const { setLocale } = useI18n();
  const auth = useQuery({ queryKey: ['auth'], queryFn: api.authStatus, staleTime: 60_000, retry: false });
  const user = auth.data?.user;
  const [name, setName] = useState(user?.displayName ?? '');
  const [lang, setLang] = useState<'de' | 'en' | null>(user?.locale ?? null);
  commit.current = async () => {
    if (user && name.trim() && name.trim() !== user.displayName) {
      await api.updateProfile({ displayName: name.trim() });
      void qc.invalidateQueries({ queryKey: ['auth'] });
    }
  };
  // The language switches at once, so the rest of the setup already speaks it.
  const pick = (next: 'de' | 'en' | null) => {
    setLang(next);
    setLocale(next ?? browserLocale());
    if (user) void api.updateProfile({ locale: next }).catch(() => undefined);
  };
  return (
    <>
      <StepHead say={t('setup.hello.say')} title={t('setup.hello.title')} />
      {user && (
        <input
          className="field setup-big-field"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('setup.hello.namePlaceholder')}
          aria-label={t('setup.hello.title')}
          autoComplete="given-name"
          maxLength={80}
          data-enter-next
        />
      )}
      <div className="setup-label">{t('setup.hello.language')}</div>
      <Track className="segmented setup-track" role="group" aria-label={t('setup.hello.language')}>
        <button type="button" className={lang === null ? 'on' : ''} aria-pressed={lang === null} onClick={() => pick(null)}>
          {t('auth.languageBrowser')}
        </button>
        <button type="button" className={lang === 'de' ? 'on' : ''} aria-pressed={lang === 'de'} onClick={() => pick('de')} lang="de">
          Deutsch
        </button>
        <button type="button" className={lang === 'en' ? 'on' : ''} aria-pressed={lang === 'en'} onClick={() => pick('en')} lang="en">
          English
        </button>
      </Track>
    </>
  );
}

/** 2 — Life domains (the same chips as the domain onboarding). */
export function DomainsStep({ commit }: { commit: Commit }) {
  const t = useT();
  const choice = useDomainChoice();
  const auth = useQuery({ queryKey: ['auth'], queryFn: api.authStatus, staleTime: 60_000, retry: false });
  // Life domains are the account's settings: only an owner (or a super admin) changes them.
  const user = auth.data?.user;
  const mayChange = !auth.data?.authEnabled || user?.role === 'owner' || !!user?.superadmin;
  commit.current = async () => {
    if (mayChange && choice.selected.size) await choice.save.mutateAsync();
  };
  return (
    <>
      <StepHead say={t('setup.domains.say')} title={t('setup.domains.title')} />
      {mayChange ? <DomainChips choice={choice} /> : <p className="muted">{t('setup.domains.ownerOnly')}</p>}
    </>
  );
}

const FACTS: Array<{ key: 'household' | 'employer' | 'car' | 'home' | 'bank'; icon: LucideIcon }> = [
  { key: 'household', icon: Users },
  { key: 'employer', icon: Briefcase },
  { key: 'car', icon: Car },
  { key: 'home', icon: Home },
  { key: 'bank', icon: Landmark },
];

/** 3 — About you: what the person types becomes a confirmed memory (origin user); nothing is guessed. */
export function AboutStep({ commit }: { commit: Commit }) {
  const t = useT();
  const toast = useToast();
  const [values, setValues] = useState<Record<string, string>>({});
  commit.current = async () => {
    const filled = FACTS.filter((f) => values[f.key]?.trim());
    if (!filled.length) return;
    await Promise.all(filled.map((f) => api.remember(t(`setup.about.facts.${f.key}`, { value: values[f.key]!.trim() }), 'fact', true)));
    setValues({});
    toast(t('setup.about.saved', { count: filled.length }));
  };
  return (
    <>
      <StepHead say={t('setup.about.say')} title={t('setup.about.title')} />
      <div className="setup-facts">
        {FACTS.map(({ key, icon: Icon }) => (
          <label key={key} className="setup-fact">
            <span className="setup-fact-ico" aria-hidden="true">
              <Icon />
            </span>
            <span className="setup-fact-label">{t(`setup.about.fields.${key}`)}</span>
            <input
              className="field"
              value={values[key] ?? ''}
              onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
              placeholder={t(`setup.about.placeholders.${key}`)}
              maxLength={200}
              data-enter-next
            />
          </label>
        ))}
      </div>
      <p className="setup-hint">{t('setup.about.hint')}</p>
    </>
  );
}

/** 4 — Mail and calendar: the Connections page's own flows, plus what Zia reads and never writes. */
export function ConnectStep({ commit }: { commit: Commit }) {
  const t = useT();
  commit.current = null;
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: api.accounts });
  const [adding, setAdding] = useState(false);
  // Back from Google's sign-in: its outcome, here rather than behind the dialog.
  const google = new URLSearchParams(window.location.search);
  return (
    <>
      <StepHead say={t('setup.connect.say')} title={t('setup.connect.title')} />
      {google.get('google') === 'connected' && <div className="notice">{t('connections.googleConnected')}</div>}
      {google.get('google') === 'error' && <div className="error-box">{t('connections.googleError', { message: google.get('message') ?? '' })}</div>}
      {!!accounts.data?.length && (
        <div className="setup-connected">
          {accounts.data.map((a) => (
            <span key={a.id} className="chip chip-on">
              {a.kind === 'ics' || a.kind === 'caldav' ? <CalendarDays size={14} /> : <Mail size={14} />} {a.name} <Check size={14} />
            </span>
          ))}
        </div>
      )}
      <GoogleConnect fromSetup />
      {adding ? (
        <AddAccount onDone={() => setAdding(false)} />
      ) : (
        <button type="button" className="setup-choice" onClick={() => setAdding(true)}>
          <span className="setup-choice-ico">
            <Plus />
          </span>
          <span className="setup-choice-text">
            <b>{t('setup.connect.otherAccount')}</b>
            <small>IMAP · ICS · CalDAV</small>
          </span>
        </button>
      )}
      <div className="setup-trust">
        <ShieldCheck />
        <span>
          <b>{t('setup.connect.readTitle')}</b> {t('setup.connect.read')}
        </span>
      </div>
    </>
  );
}

/** 5 — Reminders: how early payments, deadlines and appointments count as "soon"; the daily summary. */
export function RemindersStep({ commit }: { commit: Commit }) {
  const t = useT();
  const qc = useQueryClient();
  const saved = useQuery({ queryKey: ['reminders'], queryFn: api.reminders });
  const [patch, setPatch] = useState<Partial<ReminderPrefs>>({});
  commit.current = async () => {
    if (!Object.keys(patch).length) return;
    qc.setQueryData(['reminders'], await api.setReminders(patch));
    void qc.invalidateQueries({ queryKey: ['attention'] });
  };
  return (
    <>
      <StepHead say={t('setup.reminders.say')} title={t('setup.reminders.title')} />
      {saved.data ? (
        <div className="setup-reminders">
          <ReminderFields value={{ ...saved.data, ...patch }} onChange={(p) => setPatch((old) => ({ ...old, ...p }))} rowClass="setup-remind-row" />
        </div>
      ) : (
        <div className="skeleton" style={{ height: 132 }} />
      )}
    </>
  );
}

/** 6 — AI and privacy: where the model runs (everyone) and the privacy policy (operators). */
export function AiStep({ commit }: { commit: Commit }) {
  const t = useT();
  const toast = useToast();
  const status = useQuery({ queryKey: ['ai-status'], queryFn: api.aiStatus });
  const [choice, setChoice] = useState<'local_only' | 'cloud_allowed' | null>(null);
  const s = status.data;
  const policy = choice ?? s?.policy;
  commit.current = async () => {
    if (!s?.canChange || !choice || choice === s.policy) return;
    await api.setAiPolicy(choice);
    void status.refetch();
    toast(t('setup.ai.saved'));
  };
  const runs = !s ? null : s.local.configured ? 'local' : s.policy === 'cloud_allowed' && s.cloudReady ? 'cloud' : 'none';
  const options = [
    { key: 'local_only' as const, icon: ShieldCheck, title: t('setup.ai.localOnly'), desc: t('setup.ai.localOnlyDesc') },
    { key: 'cloud_allowed' as const, icon: Cloud, title: t('setup.ai.cloud'), desc: s && !s.cloudReady ? t('setup.ai.cloudOff') : t('setup.ai.cloudDesc') },
  ];
  return (
    <>
      <StepHead say={t('setup.ai.say')} title={t('setup.ai.title')} />
      <div className={`setup-status ${runs ?? 'pending'}`} role="status">
        {runs === 'cloud' ? <Cloud /> : <Cpu />}
        <span>
          {runs === 'local' ? t('setup.ai.statusLocal', { model: s?.local.model ?? '' }) : runs === 'cloud' ? t('setup.ai.statusCloud') : runs === 'none' ? t('setup.ai.statusNone') : ' '}
        </span>
      </div>
      <div className="setup-choices" role="radiogroup" aria-label={t('setup.ai.title')}>
        {options.map((o) => (
          <button
            key={o.key}
            type="button"
            role="radio"
            aria-checked={policy === o.key}
            className={`setup-choice ${policy === o.key ? 'on' : ''}`}
            disabled={!s?.canChange}
            onClick={() => setChoice(o.key)}
          >
            <span className="setup-choice-ico">
              <o.icon />
            </span>
            <span className="setup-choice-text">
              <b>{o.title}</b>
              <small>{o.desc}</small>
            </span>
            <Check className="setup-choice-check" />
          </button>
        ))}
      </div>
      {s && !s.canChange && <p className="setup-hint">{t('setup.ai.readOnly')}</p>}
    </>
  );
}

/** 7 — First documents: the "+" sheet's upload with live status, or example data (operators). */
export function DocsStep({ commit }: { commit: Commit }) {
  const t = useT();
  const toast = useToast();
  const qc = useQueryClient();
  commit.current = null;
  const input = useRef<HTMLInputElement>(null);
  const ai = useQuery({ queryKey: ['ai-status'], queryFn: api.aiStatus });
  const demo = useMutation({
    mutationFn: api.seedDemo,
    onSuccess: (r) => {
      toast(r.skipped ? t('setup.docs.demoSkipped') : t('setup.docs.demoDone', { count: r.items }));
      void qc.invalidateQueries();
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  return (
    <>
      <StepHead say={t('setup.docs.say')} title={t('setup.docs.title')} />
      <div className="setup-drop">
        <UploadDrop inputRef={input} />
      </div>
      {ai.data?.canChange && (
        <button type="button" className="setup-choice" disabled={demo.isPending || demo.isSuccess} onClick={() => demo.mutate()}>
          <span className="setup-choice-ico">{demo.isSuccess ? <Check /> : <Sparkles className={demo.isPending ? 'spin' : undefined} />}</span>
          <span className="setup-choice-text">
            <b>{demo.isPending ? t('setup.docs.demoLoading') : t('setup.docs.demo')}</b>
            <small>{t('setup.docs.demoDesc')}</small>
          </span>
        </button>
      )}
    </>
  );
}

/** 8 — A three-point tour, then the dashboard. */
export function TourStep({ commit }: { commit: Commit }) {
  const t = useT();
  commit.current = null;
  const points = [
    { icon: Inbox, title: t('setup.tour.inbox'), desc: t('setup.tour.inboxDesc') },
    { icon: Search, title: t('setup.tour.search'), desc: t('setup.tour.searchDesc') },
    { icon: Plus, title: t('setup.tour.plus'), desc: t('setup.tour.plusDesc') },
  ];
  return (
    <>
      <StepHead say={t('setup.tour.say')} title={t('setup.tour.title')} />
      <ol className="setup-tour">
        {points.map((p, i) => (
          <li key={p.title} style={{ animationDelay: `${120 + i * 70}ms` }}>
            <span className="setup-choice-ico">
              <p.icon />
            </span>
            <span className="setup-choice-text">
              <b>{p.title}</b>
              <small>{p.desc}</small>
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}

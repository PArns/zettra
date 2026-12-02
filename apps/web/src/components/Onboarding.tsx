import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, AtSign, Building2, Check, Hash, Plus, Sparkles, User } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, type LearningSuggestion } from '../api';
import { useI18n, useT } from '../i18n';
import { domainColor, domainStyle } from './domain';
import { LanguageSwitch, Portal, useToast } from './ui';

// The server derives a domain's key from its (German) title and shows built-in domains in the
// user's language, so suggestions are sent in German and only displayed translated.
const SUGGESTED_EN: Record<string, string> = {
  privat: 'Private',
  arbeit: 'Work',
  verein: 'Club',
  familie: 'Family',
  nebenjob: 'Side job',
  ehrenamt: 'Volunteering',
  selbststaendig: 'Self-employed',
};
const SUGGESTED = [
  { key: 'privat', title: 'Privat' },
  { key: 'arbeit', title: 'Arbeit' },
  { key: 'verein', title: 'Verein' },
  { key: 'familie', title: 'Familie' },
  { key: 'nebenjob', title: 'Nebenjob' },
  { key: 'ehrenamt', title: 'Ehrenamt' },
  { key: 'selbststaendig', title: 'Selbstständig' },
];

const KIND_ICON = { email_domain: AtSign, org: Building2, person: User, tag: Hash } as const;
const KIND_LABEL = {
  email_domain: 'onboarding.learn.kinds.email_domain',
  org: 'onboarding.learn.kinds.org',
  person: 'onboarding.learn.kinds.person',
  tag: 'onboarding.learn.kinds.tag',
} as const;

/**
 * The life-domain choice: suggested and own domains as chips. Shared by the domain onboarding and
 * the setup assistant; `save()` creates the chosen domains.
 */
export function useDomainChoice() {
  const qc = useQueryClient();
  const domains = useQuery({ queryKey: ['domains'], queryFn: api.domains });
  const [selected, setSelected] = useState<Set<string>>(new Set(['privat', 'arbeit', 'verein']));
  const [extra, setExtra] = useState<string[]>([]);
  useEffect(() => {
    if (domains.data?.length) setSelected(new Set(domains.data.map((d) => d.key)));
  }, [domains.data]);
  const save = useMutation({
    mutationFn: () => {
      const known = new Set(SUGGESTED.map((s) => s.key).concat(domains.data?.map((d) => d.key) ?? []));
      const existingKeys = [...selected].filter((k) => domains.data?.some((d) => d.key === k));
      const newTitles = [
        ...SUGGESTED.filter((s) => selected.has(s.key) && !domains.data?.some((d) => d.key === s.key)).map((s) => s.title),
        ...extra.filter((t) => !known.has(t.toLowerCase())),
      ];
      return api.chooseDomains(existingKeys, newTitles);
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['domains'] }),
  });
  return { selected, setSelected, extra, setExtra, save };
}

export function DomainChips({ choice }: { choice: ReturnType<typeof useDomainChoice> }) {
  const t = useT();
  const { locale } = useI18n();
  const { selected, setSelected, extra, setExtra } = choice;
  const [custom, setCustom] = useState('');
  return (
    <>
      <div className="chips ob-chips">
        {[...SUGGESTED, ...extra.map((t) => ({ key: t.toLowerCase(), title: t }))].map((s) => {
          const on = selected.has(s.key);
          return (
            <button
              key={s.key}
              type="button"
              className={`chip ${on ? 'chip-on' : ''}`}
              aria-pressed={on}
              style={on ? { borderColor: domainColor(s.key), boxShadow: `0 0 0 1px ${domainColor(s.key)}` } : undefined}
              onClick={() => setSelected((prev) => {
                const next = new Set(prev);
                if (next.has(s.key)) next.delete(s.key);
                else next.add(s.key);
                return next;
              })}
            >
              <span className="dot" style={{ background: domainColor(s.key) }} /> {(locale === 'en' && SUGGESTED_EN[s.key]) || s.title} {on && <Check size={14} />}
            </button>
          );
        })}
      </div>
      <form
        className="ob-add"
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const t = custom.trim();
          if (!t) return;
          setExtra((x) => [...x, t]);
          setSelected((prev) => new Set(prev).add(t.toLowerCase()));
          setCustom('');
        }}
      >
        <input
          className="note-input"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          placeholder={t('onboarding.domains.customPlaceholder')}
          aria-label={t('onboarding.domains.customPlaceholder')}
        />
        <button className="btn" type="submit">
          <Plus /> {t('onboarding.domains.add')}
        </button>
      </form>
    </>
  );
}

/**
 * Domain onboarding: 1) which life domains exist, 2) what Zia can learn them from — the
 * strongest signals already in the graph, each with a guess the user confirms or changes.
 */
export function Onboarding({ onDone }: { onDone: () => void }) {
  const t = useT();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const qc = useQueryClient();
  const toast = useToast();
  const choice = useDomainChoice();

  return (
    <Portal>
      <div className="onboarding-backdrop">
        <div className="onboarding glass" role="dialog" aria-modal="true" aria-labelledby="ob-title">
          <div className="ob-top">
            <span className="ob-step">{t('onboarding.step', { step, total: 3 })}</span>
            <LanguageSwitch />
          </div>
          <div className="steps">
            {[1, 2, 3].map((s) => (
              <span key={s} className={s <= step ? 'on' : ''} />
            ))}
          </div>
          {step === 1 && (
            <>
              <h2 id="ob-title">{t('onboarding.domains.title')}</h2>
              <p className="ob-sub">{t('onboarding.domains.sub')}</p>
              <DomainChips choice={choice} />
              <div className="ob-actions">
                <button className="btn" onClick={onDone}>
                  {t('onboarding.domains.later')}
                </button>
                <button className="btn brand" disabled={choice.selected.size === 0 || choice.save.isPending} onClick={() => choice.save.mutate(undefined, { onSuccess: () => setStep(2) })}>
                  {t('common.next')} <ArrowRight />
                </button>
              </div>
            </>
          )}
          {step === 2 && <LearnStep onBack={() => setStep(1)} onNext={(n) => {
            toast(n > 0 ? t('onboarding.learn.reclassified', { count: n }) : t('onboarding.learn.rulesSaved'));
            setStep(3);
          }} />}
          {step === 3 && (
            <>
              <h2 id="ob-title">{t('onboarding.done.title')}</h2>
              <p className="ob-sub">{t('onboarding.done.sub')}</p>
              <div className="ob-actions" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="btn brand"
                  onClick={async () => {
                    await api.completeOnboarding();
                    void qc.invalidateQueries();
                    onDone();
                  }}
                >
                  {t('onboarding.done.start')} <Sparkles />
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </Portal>
  );
}

function LearnStep({ onBack, onNext }: { onBack: () => void; onNext: (reclassified: number) => void }) {
  const t = useT();
  const domains = useQuery({ queryKey: ['domains'], queryFn: api.domains });
  const suggestions = useQuery({ queryKey: ['learning-suggestions'], queryFn: api.learningSuggestions });
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [ruleInput, setRuleInput] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!suggestions.data) return;
    const initial: Record<string, string> = {};
    // Only existing rules are preselected; machine guesses are shown as a hint and become a rule
    // only when the user clicks (a default "Privat" guess must never turn into a hard rule).
    for (const s of suggestions.data) if (s.ruleFor) initial[`${s.kind}:${s.ref}`] = s.ruleFor;
    setChoice(initial);
  }, [suggestions.data]);

  const grouped = useMemo(() => {
    const g: Record<string, LearningSuggestion[]> = {};
    for (const s of suggestions.data ?? []) (g[s.kind] ??= []).push(s);
    return g;
  }, [suggestions.data]);

  const learn = useMutation({
    mutationFn: async () => {
      // Free-text rules per domain: "@firma.de, kunde-xy.com" and keywords.
      for (const d of domains.data ?? []) {
        const raw = ruleInput[d.key];
        if (!raw?.trim()) continue;
        const parts = raw.split(/[,\s]+/).filter(Boolean);
        await api.domainRules(d.key, {
          emailDomains: [...d.rules.emailDomains, ...parts.filter((p) => p.includes('.')).map((p) => p.replace(/^@/, ''))],
          keywords: [...d.rules.keywords, ...parts.filter((p) => !p.includes('.'))],
        });
      }
      const assignments = Object.entries(choice)
        .filter(([, domain]) => domain && domain !== 'skip')
        .map(([key, domain]) => {
          const [kind, ...ref] = key.split(':');
          return { kind: kind as LearningSuggestion['kind'], ref: ref.join(':'), domain };
        });
      return api.learn(assignments);
    },
    onSuccess: (r) => onNext(r.reclassified),
  });

  const list = domains.data ?? [];
  return (
    <>
      <h2 id="ob-title">{t('onboarding.learn.title')}</h2>
      <p className="ob-sub">{t('onboarding.learn.sub')}</p>
      <div className="ob-list">
        {suggestions.data?.length === 0 && <div className="ob-empty">{t('onboarding.learn.empty')}</div>}
        {(['email_domain', 'org', 'person', 'tag'] as const).map((kind) =>
          grouped[kind]?.length ? (
            <div key={kind}>
              <div className="ob-group">{t(KIND_LABEL[kind])}</div>
              {grouped[kind]!.slice(0, 8).map((s) => {
                const Icon = KIND_ICON[kind];
                const k = `${s.kind}:${s.ref}`;
                return (
                  <div key={k} className="ob-row">
                    <Icon size={16} />
                    <span className="ob-label">
                      {s.label} <span className="faint">· {t('onboarding.learn.count', { count: s.count })}</span>
                      {s.guess && !s.ruleFor && !choice[k] && (
                        <span className="ob-guess">{t('onboarding.learn.guess', { domain: list.find((d) => d.key === s.guess)?.title ?? s.guess })}</span>
                      )}
                      {s.generic && <span className="ob-guess">{t('onboarding.learn.generic')}</span>}
                    </span>
                    <div className="seg">
                      {list.map((d) => (
                        <button
                          key={d.key}
                          className={`domain-btn ${choice[k] === d.key ? 'on' : ''}`}
                          aria-pressed={choice[k] === d.key}
                          style={domainStyle(d.key)}
                          onClick={() => setChoice((c) => ({ ...c, [k]: c[k] === d.key ? 'skip' : d.key }))}
                        >
                          {d.title}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null,
        )}
        <div className="ob-group">{t('onboarding.learn.ownRules')}</div>
        {list.map((d) => (
          <div key={d.key} className="ob-row">
            <span className="dot" style={{ background: domainColor(d.key) }} />
            <span className="ob-label" style={{ width: 110, flex: 'none' }}>
              {d.title}
            </span>
            <input
              className="note-input"
              style={{ minHeight: 0, height: 36, flex: 1 }}
              placeholder={
                d.key === 'arbeit'
                  ? t('onboarding.learn.rulePlaceholders.arbeit')
                  : d.key === 'verein'
                    ? t('onboarding.learn.rulePlaceholders.verein')
                    : t('onboarding.learn.rulePlaceholders.default')
              }
              aria-label={d.title}
              value={ruleInput[d.key] ?? ''}
              onChange={(e) => setRuleInput((r) => ({ ...r, [d.key]: e.target.value }))}
            />
          </div>
        ))}
      </div>
      <div className="ob-tips">
        <b>{t('onboarding.learn.tipsTitle')}</b> {t('onboarding.learn.tips')}
      </div>
      <div className="ob-actions">
        <button className="btn" onClick={onBack}>
          {t('common.back')}
        </button>
        <button className="btn brand" disabled={learn.isPending} onClick={() => learn.mutate()}>
          {learn.isPending ? t('onboarding.learn.submitting') : t('onboarding.learn.submit')} <ArrowRight />
        </button>
      </div>
    </>
  );
}

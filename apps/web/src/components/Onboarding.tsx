import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, AtSign, Building2, Check, Hash, Plus, Sparkles, User } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, type LearningSuggestion } from '../api';
import { domainColor } from './domain';
import { useToast } from './ui';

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
const KIND_LABEL = { email_domain: 'Absender-Domain', org: 'Organisation', person: 'Person', tag: 'Tag' } as const;

/**
 * Domain onboarding: 1) which life domains exist, 2) what Jarvis can learn them from — the
 * strongest signals already in the graph, each with a guess the user confirms or changes.
 */
export function Onboarding({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const qc = useQueryClient();
  const toast = useToast();
  const domains = useQuery({ queryKey: ['domains'], queryFn: api.domains });
  const [selected, setSelected] = useState<Set<string>>(new Set(['privat', 'arbeit', 'verein']));
  const [custom, setCustom] = useState('');
  const [extra, setExtra] = useState<string[]>([]);
  useEffect(() => {
    if (domains.data?.length) setSelected(new Set(domains.data.map((d) => d.key)));
  }, [domains.data]);

  const choose = useMutation({
    mutationFn: () => {
      const known = new Set(SUGGESTED.map((s) => s.key).concat(domains.data?.map((d) => d.key) ?? []));
      const existingKeys = [...selected].filter((k) => domains.data?.some((d) => d.key === k));
      const newTitles = [
        ...SUGGESTED.filter((s) => selected.has(s.key) && !domains.data?.some((d) => d.key === s.key)).map((s) => s.title),
        ...extra.filter((t) => !known.has(t.toLowerCase())),
      ];
      return api.chooseDomains(existingKeys, newTitles);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['domains'] });
      setStep(2);
    },
  });

  return (
    <div className="onboarding-backdrop">
      <div className="onboarding glass">
        <div className="steps">
          {[1, 2, 3].map((s) => (
            <span key={s} className={s <= step ? 'on' : ''} />
          ))}
        </div>
        {step === 1 && (
          <>
            <h2>Welche Lebensbereiche hast du?</h2>
            <p className="ob-sub">Jarvis trennt alles automatisch – Erinnerungen, Fixkosten und Suche lassen sich dann pro Bereich filtern.</p>
            <div className="chips ob-chips">
              {[...SUGGESTED, ...extra.map((t) => ({ key: t.toLowerCase(), title: t }))].map((s) => {
                const on = selected.has(s.key);
                return (
                  <button
                    key={s.key}
                    className={`chip ${on ? 'chip-on' : ''}`}
                    style={on ? { borderColor: domainColor(s.key), boxShadow: `0 0 0 1px ${domainColor(s.key)}` } : undefined}
                    onClick={() => setSelected((prev) => {
                      const next = new Set(prev);
                      if (next.has(s.key)) next.delete(s.key);
                      else next.add(s.key);
                      return next;
                    })}
                  >
                    <span className="dot" style={{ background: domainColor(s.key) }} /> {s.title} {on && <Check size={14} />}
                  </button>
                );
              })}
            </div>
            <form
              className="ob-add"
              onSubmit={(e) => {
                e.preventDefault();
                const t = custom.trim();
                if (!t) return;
                setExtra((x) => [...x, t]);
                setSelected((prev) => new Set(prev).add(t.toLowerCase()));
                setCustom('');
              }}
            >
              <input className="note-input" style={{ minHeight: 0, height: 40 }} value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Eigener Bereich, z. B. „Hausbau“ …" />
              <button className="btn" type="submit">
                <Plus /> Hinzufügen
              </button>
            </form>
            <div className="ob-actions">
              <button className="btn" onClick={onDone}>
                Später
              </button>
              <button className="btn primary" disabled={selected.size === 0 || choose.isPending} onClick={() => choose.mutate()}>
                Weiter <ArrowRight />
              </button>
            </div>
          </>
        )}
        {step === 2 && <LearnStep onBack={() => setStep(1)} onNext={(n) => {
          toast(n > 0 ? `${n} Einträge neu einsortiert` : 'Regeln gespeichert');
          setStep(3);
        }} />}
        {step === 3 && (
          <>
            <h2>Fertig – Jarvis lernt ab jetzt mit.</h2>
            <p className="ob-sub">
              Jede Korrektur zählt: Wenn du bei einem Dokument den Bereich änderst, sortiert Jarvis verwandte Einträge sofort mit um. Regeln kannst du jederzeit unter
              „Bereiche“ anpassen.
            </p>
            <div className="ob-actions">
              <button
                className="btn primary"
                onClick={async () => {
                  await api.completeOnboarding();
                  void qc.invalidateQueries();
                  onDone();
                }}
              >
                Los geht's <Sparkles />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function LearnStep({ onBack, onNext }: { onBack: () => void; onNext: (reclassified: number) => void }) {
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
      <h2>Woraus soll Jarvis lernen?</h2>
      <p className="ob-sub">
        Das sind die stärksten Signale in deinen Daten. Ordne sie einem Bereich zu – daraus werden Regeln, und alles Verbundene wird mit einsortiert.
      </p>
      <div className="ob-list">
        {suggestions.data?.length === 0 && (
          <div className="ob-empty">
            Noch keine Absender oder Organisationen erkannt. Sobald Mails und Dokumente da sind, schlage ich sie hier vor. Du kannst unten schon Regeln anlegen.
          </div>
        )}
        {(['email_domain', 'org', 'person', 'tag'] as const).map((kind) =>
          grouped[kind]?.length ? (
            <div key={kind}>
              <div className="ob-group">{KIND_LABEL[kind]}</div>
              {grouped[kind]!.slice(0, 8).map((s) => {
                const Icon = KIND_ICON[kind];
                const k = `${s.kind}:${s.ref}`;
                return (
                  <div key={k} className="ob-row">
                    <Icon size={16} />
                    <span className="ob-label">
                      {s.label} <span className="faint">· {s.count}×</span>
                      {s.guess && !s.ruleFor && !choice[k] && (
                        <span className="ob-guess">Vermutung: {list.find((d) => d.key === s.guess)?.title ?? s.guess}</span>
                      )}
                    </span>
                    <div className="seg">
                      {list.map((d) => (
                        <button
                          key={d.key}
                          className={choice[k] === d.key ? 'on' : ''}
                          style={choice[k] === d.key ? { background: domainColor(d.key), color: '#fff' } : undefined}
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
        <div className="ob-group">Eigene Regeln (Absender-Domains oder Stichworte)</div>
        {list.map((d) => (
          <div key={d.key} className="ob-row">
            <span className="dot" style={{ background: domainColor(d.key) }} />
            <span className="ob-label" style={{ width: 110, flex: 'none' }}>
              {d.title}
            </span>
            <input
              className="note-input"
              style={{ minHeight: 0, height: 36, flex: 1 }}
              placeholder={d.key === 'arbeit' ? '@firma.de, projekt' : d.key === 'verein' ? 'tsv-musterstadt.de, mitgliederversammlung' : '@meine-familie.de'}
              value={ruleInput[d.key] ?? ''}
              onChange={(e) => setRuleInput((r) => ({ ...r, [d.key]: e.target.value }))}
            />
          </div>
        ))}
      </div>
      <div className="ob-tips">
        <b>Weitere Lernquellen:</b> eigenes Mail-Postfach pro Bereich (z. B. Arbeits-Konto → Arbeit), getrennte Scanner-Ordner, und jede Korrektur am Dokument.
      </div>
      <div className="ob-actions">
        <button className="btn" onClick={onBack}>
          Zurück
        </button>
        <button className="btn primary" disabled={learn.isPending} onClick={() => learn.mutate()}>
          {learn.isPending ? 'Sortiere ein …' : 'Übernehmen & einsortieren'} <ArrowRight />
        </button>
      </div>
    </>
  );
}

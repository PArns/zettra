import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api';
import { useT } from '../../i18n';
import { Portal, useDialog, useToast } from '../ui';
import { STEPS, move, resumeIndex, shouldOpen, takeSetupResume, type StepKey } from './steps';
import { AboutStep, AiStep, ConnectStep, DocsStep, DomainsStep, HelloStep, RemindersStep, TourStep, type Commit } from './SetupSteps';
import './setup.css';

const VIEWS: Record<StepKey, (p: { commit: Commit }) => ReactNode> = {
  hello: HelloStep,
  domains: DomainsStep,
  about: AboutStep,
  connect: ConnectStep,
  reminders: RemindersStep,
  ai: AiStep,
  docs: DocsStep,
  tour: TourStep,
};

/** Opens the assistant from anywhere (account dialog, settings menu), at the saved step. */
export const openSetupAssistant = () => window.dispatchEvent(new Event('zettra:setup'));

/**
 * Mount point: opens the assistant once after a person's first sign-in, and again on request.
 * Shows nothing otherwise.
 */
export function SetupAssistantHost() {
  const auth = useQuery({ queryKey: ['auth'], queryFn: api.authStatus, staleTime: 60_000, retry: false });
  const onboarding = useQuery({ queryKey: ['onboarding'], queryFn: api.onboarding });
  const [start, setStart] = useState<number | null>(null);
  const auto = useRef(false);
  const user = auth.data?.user ?? null;
  useEffect(() => {
    if (auto.current || !auth.data || !onboarding.data) return;
    auto.current = true;
    // Back from Google's sign-in that was started in the assistant: continue where it was.
    const resume = takeSetupResume(window.location.search);
    if (resume !== null) return setStart(resume);
    if (shouldOpen({ authEnabled: auth.data.authEnabled, user, domainsDone: onboarding.data.domainsDone })) setStart(resumeIndex(user?.onboardingStep));
  }, [auth.data, onboarding.data, user]);
  const step = useRef(user?.onboardingStep);
  step.current = user?.onboardingStep;
  useEffect(() => {
    const open = () => setStart(resumeIndex(step.current));
    window.addEventListener('zettra:setup', open);
    return () => window.removeEventListener('zettra:setup', open);
  }, []);
  if (start === null) return null;
  return <SetupAssistant start={start} signedIn={!!user} onClose={() => setStart(null)} />;
}

/**
 * The setup assistant: Zia asks one thing per screen. Every step is optional ("Überspringen"),
 * the place is saved per person, and "Später weitermachen" puts it aside until it is reopened.
 */
function SetupAssistant({ start, signedIn, onClose }: { start: number; signedIn: boolean; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [index, setIndex] = useState(start);
  const [dir, setDir] = useState<1 | -1>(1);
  const [busy, setBusy] = useState(false);
  const commit: Commit = useRef(null);
  const ref = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLDivElement>(null);
  const key = STEPS[index]!;
  const last = index === STEPS.length - 1;
  const View = VIEWS[key];

  // Save the place (per person), and move focus to the new question for keyboard and reader users.
  useEffect(() => {
    if (signedIn) void api.updateProfile({ onboardingStep: key }).catch(() => undefined);
    if (index !== start) heading.current?.querySelector<HTMLElement>('h2')?.focus();
  }, [key, index, start, signedIn]);

  const go = (to: number) => {
    commit.current = null;
    setDir(to < index ? -1 : 1);
    setIndex(to);
  };
  const leave = async (finished: boolean) => {
    // The shared domain onboarding counts as done too, so the old dialog does not follow.
    await Promise.all([
      signedIn ? api.updateProfile(finished ? { onboarded: true, onboardingStep: null } : { onboarded: true }) : null,
      api.completeOnboarding(),
    ]).catch(() => undefined);
    void qc.invalidateQueries({ queryKey: ['auth'] });
    void qc.invalidateQueries({ queryKey: ['onboarding'] });
    onClose();
  };
  const next = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await commit.current?.();
      if (last) {
        await leave(true);
        navigate('/');
      } else go(move(index, 1));
    } catch (e) {
      toast(t('common.error', { message: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const later = () => {
    toast(t('setup.laterToast'));
    void leave(false);
  };
  useDialog(ref, later);
  // Open on the question, not on the first progress dot (which showed its ring and tooltip).
  useEffect(() => heading.current?.querySelector<HTMLElement>('h2')?.focus(), []);

  // Enter in a plain answer field moves on (fields of embedded forms keep their own Enter).
  const onKeyDown = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement;
    if (e.key === 'Enter' && !e.shiftKey && el.dataset.enterNext !== undefined) {
      e.preventDefault();
      void next();
    }
  };

  return (
    <Portal>
      <div className="onboarding-backdrop setup-backdrop">
        <div ref={ref} tabIndex={-1} className="setup glass" role="dialog" aria-modal="true" aria-labelledby="setup-q" onKeyDown={onKeyDown}>
          <header className="setup-head">
            <ol className="setup-progress" aria-label={t('setup.progress', { step: index + 1, total: STEPS.length })}>
              {STEPS.map((s, i) => (
                <li key={s}>
                  <button
                    type="button"
                    className={i < index ? 'done' : i === index ? 'on' : ''}
                    aria-current={i === index ? 'step' : undefined}
                    aria-label={t('setup.goTo', { step: i + 1, name: t(`setup.names.${s}`) })}
                    title={t(`setup.names.${s}`)}
                    onClick={() => i !== index && go(i)}
                  />
                </li>
              ))}
            </ol>
            <span className="setup-count" aria-hidden="true">
              {index + 1} / {STEPS.length}
            </span>
            <button type="button" className="icon-btn" aria-label={t('setup.later')} title={t('setup.later')} onClick={later}>
              <X />
            </button>
          </header>

          <div className="setup-body">
            <div key={key} ref={heading} className={`setup-step ${dir > 0 ? 'fwd' : 'back'}`}>
              <View commit={commit} />
            </div>
          </div>

          <footer className="setup-foot">
            <button type="button" className="btn ghost" style={{ visibility: index === 0 ? 'hidden' : undefined }} onClick={() => go(move(index, -1))}>
              <ArrowLeft /> {t('setup.back')}
            </button>
            <span className="setup-foot-gap" />
            {!last && (
              <button type="button" className="btn ghost" onClick={() => go(move(index, 1))}>
                {t('setup.skip')}
              </button>
            )}
            <button type="button" className="btn brand setup-next" disabled={busy} onClick={() => void next()}>
              {last ? t('setup.finish') : t('setup.next')} {last ? <Sparkles /> : <ArrowRight />}
            </button>
          </footer>
        </div>
      </div>
    </Portal>
  );
}

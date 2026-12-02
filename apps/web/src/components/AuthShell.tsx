import { AlertCircle, ArrowBigUpDash, CalendarClock, Eye, EyeOff, FileText, Lock, Mail, NotebookPen, Search, UserRound, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useState, type CSSProperties, type InputHTMLAttributes, type ReactNode } from 'react';
import { useT } from '../i18n';
import { passwordStrength } from '../lib/password';
import { Ambient, Brand, LanguageSwitch, ThemeSwitch } from './ui';
import './auth.css';

/**
 * The sign-in, setup and invitation screens share one frame: the brand and the language and theme
 * switches, the constellation with the value line, and one glass card for the form.
 */
export function AuthShell({ title, lead, children }: { title: string; lead: ReactNode; children: ReactNode }) {
  const t = useT();
  return (
    <div className="auth">
      <Ambient />
      <div className="auth-top">
        <Brand />
        <div className="auth-prefs">
          <LanguageSwitch />
          <ThemeSwitch />
        </div>
      </div>
      <section className="auth-hero" aria-labelledby="auth-tagline">
        <Constellation />
        <h2 id="auth-tagline" className="auth-tagline">
          {/* Two fixed lines: the break never depends on the font, so the swap cannot reflow it. */}
          <span>{t('auth.taglineA')}</span> <span>{t('auth.taglineB')}</span>
        </h2>
        <ul className="auth-proofs">
          <li>
            <Lock aria-hidden="true" /> {t('auth.proofLocal')}
          </li>
          <li>
            <CalendarClock aria-hidden="true" /> {t('auth.proofDeadlines')}
          </li>
          <li>
            <Search aria-hidden="true" /> {t('auth.proofZia')}
          </li>
        </ul>
      </section>
      <main className="auth-main">
        <div className="glass auth-card">
          <h1 id="auth-title">{title}</h1>
          <div className="auth-lead">{lead}</div>
          {children}
        </div>
      </main>
    </div>
  );
}

// ---- The constellation: documents, mails and notes that Zia threads together -----------------

type Slip = { x: number; y: number; kind: 'document' | 'email' | 'note' | 'event' | 'person' };
const ICON: Record<Slip['kind'], LucideIcon> = { document: FileText, email: Mail, note: NotebookPen, event: CalendarClock, person: UserRound };
// Hand-placed on a 640 × 520 canvas around the orb at its centre (320, 260): the same picture every time.
const SLIPS: Slip[] = [
  { x: 92, y: 74, kind: 'document' },
  { x: 268, y: 34, kind: 'email' },
  { x: 476, y: 82, kind: 'note' },
  { x: 556, y: 248, kind: 'event' },
  { x: 498, y: 420, kind: 'document' },
  { x: 300, y: 470, kind: 'person' },
  { x: 116, y: 396, kind: 'email' },
  { x: 54, y: 236, kind: 'note' },
];
const HUB = { x: 320, y: 260 };
// Pairs of slip indexes; -1 is the orb. The order is the order they are drawn in.
const THREADS: Array<[number, number]> = [
  [-1, 0], [-1, 3], [0, 1], [-1, 6], [1, 2], [2, 3], [-1, 4], [4, 5], [6, 7], [7, 0], [-1, 2], [5, 6],
];
const W = 76;
const H = 50;
const centre = (i: number) => (i < 0 ? HUB : { x: SLIPS[i]!.x + W / 2, y: SLIPS[i]!.y + H / 2 });
/** A gentle arc from a to b: a quadratic curve bowed 14 % of its length to one side. */
function arc(a: number, b: number) {
  const p = centre(a);
  const q = centre(b);
  const cx = (p.x + q.x) / 2 - (q.y - p.y) * 0.14;
  const cy = (p.y + q.y) / 2 + (q.x - p.x) * 0.14;
  return `M${p.x} ${p.y}Q${cx.toFixed(1)} ${cy.toFixed(1)} ${q.x} ${q.y}`;
}
const vars = (v: Record<string, number>) => v as CSSProperties;

/**
 * Pure SVG and CSS: threads draw in once, then a bead of light runs along a few of them. No
 * animation frame loop; it pauses while the tab is hidden and stands still under reduced motion.
 */
function Constellation() {
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.hidden);
  useEffect(() => {
    const on = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return (
    <div className={`auth-viz${hidden ? ' paused' : ''}`} aria-hidden="true">
      <svg viewBox="0 0 640 520" preserveAspectRatio="xMidYMid slice">
        <g className="viz-threads">
          {THREADS.map(([a, b], i) => (
            <path key={i} d={arc(a, b)} pathLength={1} style={vars({ '--i': i })} />
          ))}
        </g>
        <g className="viz-sparks">
          {THREADS.filter((_, i) => i % 3 === 0).map(([a, b], i) => (
            <path key={i} d={arc(a, b)} pathLength={1} style={vars({ '--i': i })} />
          ))}
        </g>
        {SLIPS.map((s, i) => {
          const Icon = ICON[s.kind];
          return (
            <g key={i} className={`viz-slip type-${s.kind}`} transform={`translate(${s.x} ${s.y})`} style={vars({ '--i': i })}>
              <rect className="viz-card" width={W} height={H} rx={11} />
              <rect className="viz-plate" x={9} y={9} width={20} height={20} rx={6} />
              <Icon x={12} y={12} width={14} height={14} strokeWidth={2.2} className="viz-icon" />
              <rect className="viz-line" x={35} y={13} width={30} height={4} rx={2} />
              <rect className="viz-line" x={35} y={21} width={20} height={4} rx={2} />
              <rect className="viz-line" x={9} y={37} width={56} height={4} rx={2} />
            </g>
          );
        })}
      </svg>
      <div className="auth-orb">
        <div className="orb" />
      </div>
    </div>
  );
}

// ---- Form parts -------------------------------------------------------------------------------

type FieldProps = { label: string } & InputHTMLAttributes<HTMLInputElement>;

export function Field({ label, ...input }: FieldProps) {
  return (
    <label className="auth-field">
      <span>{label}</span>
      <input {...input} />
    </label>
  );
}

/**
 * A password with a show/hide toggle and a Caps Lock badge inside the field, and for a new password
 * a strength meter on a fixed-height line below; nothing around it moves when either appears.
 */
export function PasswordField({ label, value, onChange, isNew, ...rest }: { label: string; value: string; onChange: (v: string) => void; isNew?: boolean } & Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'type'>) {
  const t = useT();
  const [shown, setShown] = useState(false);
  const [caps, setCaps] = useState(false);
  const noteId = useId();
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState?.('CapsLock') ?? false);
  const score = passwordStrength(value);
  const words = ['weak', 'weak', 'ok', 'good', 'strong'] as const;
  return (
    <div className="auth-field">
      <label htmlFor={`${noteId}-in`}>{label}</label>
      <div className="pw">
        <input
          id={`${noteId}-in`}
          type={shown ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKey}
          onKeyUp={onKey}
          onBlur={() => setCaps(false)}
          aria-describedby={`${noteId}-caps${isNew ? ` ${noteId}-note` : ''}`}
          autoCapitalize="none"
          spellCheck={false}
          {...rest}
        />
        {/* Caps Lock sits inside the field, next to the eye: it takes no line of its own. */}
        <span className="pw-caps" id={`${noteId}-caps`} aria-live="polite" title={caps ? t('auth.capsLock') : undefined}>
          {caps && (
            <>
              <ArrowBigUpDash aria-hidden="true" />
              <span className="sr-only">{t('auth.capsLock')}</span>
            </>
          )}
        </span>
        <button type="button" className="icon-btn pw-toggle" aria-label={shown ? t('auth.hidePassword') : t('auth.showPassword')} title={shown ? t('auth.hidePassword') : t('auth.showPassword')} onClick={() => setShown(!shown)}>
          {shown ? <EyeOff /> : <Eye />}
        </button>
      </div>
      {isNew && (
        <div className={`pw-meter s${score}`} id={`${noteId}-note`}>
          <span className="pw-bars" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
          <span>{score === 0 ? t('auth.passwordHint') : <>{t('auth.strengthLabel')}: {t(`auth.strength.${words[score]}`)}</>}</span>
        </div>
      )}
    </div>
  );
}

/** Errors in a slot of fixed height above the button, so the form never jumps; a lockout reads amber, not red. */
export function FormMessage({ error, tone = 'error' }: { error: string | null; tone?: 'error' | 'wait' }) {
  return (
    <div className={`auth-msg ${tone}`} role="alert">
      {error && (
        <>
          <AlertCircle aria-hidden="true" />
          <span>{error}</span>
        </>
      )}
    </div>
  );
}

/** The primary button keeps its label and width while busy; a small spinner appears at its end. */
export function SubmitButton({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <button className="btn primary auth-submit" type="submit" disabled={busy} aria-busy={busy}>
      {children}
      <span className={`auth-spinner${busy ? ' on' : ''}`} aria-hidden="true" />
    </button>
  );
}

import { useQuery } from '@tanstack/react-query';
import { api, type ReminderPrefs } from '../api';
import { useT } from '../i18n';
import { Track } from './ui';

const DAYS = [3, 7, 14, 30] as const;

/** The person's reminder horizon (days ahead that count as "soon"); 7 until loaded. */
export function useSoonDays(): number {
  return useQuery({ queryKey: ['reminders'], queryFn: api.reminders, staleTime: 60_000 }).data?.days ?? 7;
}

/**
 * Reminder preferences: how early payments, deadlines and appointments count as "soon", and
 * whether Zia prepares the daily summary. Controlled; the account dialog saves each change, the
 * setup assistant on "Weiter".
 */
export function ReminderFields({ value, onChange, rowClass = 'acct-row' }: { value: ReminderPrefs; onChange: (patch: Partial<ReminderPrefs>) => void; rowClass?: string }) {
  const t = useT();
  return (
    <>
      <div className={rowClass}>
        <span className="acct-label" title={t('auth.remindAheadTitle')}>
          {t('auth.remindAhead')}
        </span>
        <div className="acct-control">
          <Track className="segmented" role="group" aria-label={t('auth.remindAhead')}>
            {DAYS.map((d) => (
              <button key={d} type="button" className={value.days === d ? 'on' : ''} aria-pressed={value.days === d} onClick={() => onChange({ days: d })}>
                {t(`auth.remindOptions.d${d}`)}
              </button>
            ))}
          </Track>
        </div>
      </div>
      <div className={rowClass}>
        <span className="acct-label">{t('auth.dailyBrief')}</span>
        <div className="acct-control">
          <Track className="segmented" role="group" aria-label={t('auth.dailyBrief')}>
            <button type="button" className={value.dailyBrief ? 'on' : ''} aria-pressed={value.dailyBrief} onClick={() => onChange({ dailyBrief: true })}>
              {t('auth.on')}
            </button>
            <button type="button" className={!value.dailyBrief ? 'on' : ''} aria-pressed={!value.dailyBrief} onClick={() => onChange({ dailyBrief: false })}>
              {t('auth.off')}
            </button>
          </Track>
        </div>
      </div>
    </>
  );
}

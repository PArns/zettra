import { AudioLines, Mic, PenLine, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { PageHeader } from '../components/ui';
import { useT } from '../i18n';

/**
 * The slot for meeting recordings (`/meeting/new`). Recording, live notes, pen ink and speaker
 * recognition arrive with their server side; until then the page says what is coming.
 */
export function MeetingPage() {
  const t = useT();
  // SPEC-GAP: recording with live transcript, iPad ink and "who is this?" speaker questions.
  return (
    <div className="page">
      <PageHeader icon={Mic} title={t('meeting.title')} lead={t('meeting.lead')} />
      <section className="panel soon-panel">
        <span className="soon-orb" aria-hidden="true">
          <Mic />
        </span>
        <h2>{t('meeting.soonTitle')}</h2>
        <p className="muted">{t('meeting.soonBody')}</p>
        <ul className="soon-list">
          <li>
            <AudioLines /> {t('meeting.features.record')}
          </li>
          <li>
            <PenLine /> {t('meeting.features.ink')}
          </li>
          <li>
            <Users /> {t('meeting.features.speakers')}
          </li>
        </ul>
        <Link to="/inbox" className="btn">
          {t('meeting.back')}
        </Link>
      </section>
    </div>
  );
}

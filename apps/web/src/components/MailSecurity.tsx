import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AlertTriangle, Download, MailWarning, ShieldAlert, ShieldCheck, ShieldOff, ShieldQuestion } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, type MailClass, type NodeDetail, type NodeSummary, type SecurityInfo } from '../api';
import { useT, type MessageKey } from '../i18n';
import { reasonLabel } from '../lib/format';
import { Portal, useDialog, useToast } from './ui';

const CLASS_LABEL: Record<MailClass, MessageKey> = { spam: 'mail.class.spam', bulk: 'mail.class.bulk', normal: 'mail.class.normal' };
const SEC_LABEL: Record<string, MessageKey> = {
  unscanned: 'security.state.unscanned',
  clean: 'security.state.clean',
  suspicious: 'security.state.suspicious',
  quarantined: 'security.state.quarantined',
  released: 'security.state.released',
};

/** Spam and bulk e-mails get a chip; normal mail none. */
export function MailClassChip({ cls }: { cls: NodeSummary['mail_class'] }) {
  const t = useT();
  if (!cls || cls === 'normal') return null;
  return <span className={`chip-tone ${cls === 'spam' ? 'danger' : 'muted'}`}>{t(CLASS_LABEL[cls])}</span>;
}

/** Quarantined and suspicious files get a chip; clean and unscanned ones none in lists. */
export function SecurityChip({ security }: { security: NodeSummary['security'] }) {
  const t = useT();
  if (security !== 'quarantined' && security !== 'suspicious') return null;
  return (
    <span className={`chip-tone ${security === 'quarantined' ? 'danger' : 'warning'}`}>
      <ShieldAlert size={12} /> {t(SEC_LABEL[security]!)}
    </span>
  );
}

/** Files are previewed inline only once a scan found them clean (or the server predates scanning). */
export function canPreview(node: NodeSummary): boolean {
  return node.security === undefined || node.security === 'clean';
}

/**
 * The e-mail's class with its reasons, and the three corrections. "Remember" turns the choice
 * into a rule for the sender, an explicit user action as rules must be.
 */
export function MailClassPanel({ d }: { d: NodeDetail }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const [remember, setRemember] = useState(false);
  const cls = d.node.mail_class ?? 'normal';
  const field = d.fields.find((f) => f.key === 'mail_class');
  const reasons = (field?.evidence ?? []).map((e) => e.reason).filter((r): r is string => !!r).map(reasonLabel);
  const sender = d.edges.find((e) => e.kind === 'sender' && e.direction === 'out');
  const props = d.node.props as { droppedAttachments?: number; droppedReason?: string };
  const set = useMutation({
    mutationFn: (next: MailClass) => api.setMailClass(d.node.id, next, remember),
    onSuccess: (r) => {
      toast(r.reclassified > 0 ? t('mail.savedN', { count: r.reclassified, cls: t(CLASS_LABEL[r.mailClass]) }) : t('mail.saved', { cls: t(CLASS_LABEL[r.mailClass]) }));
      void qc.invalidateQueries();
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  return (
    <section className={`mail-panel panel cls-${cls}`}>
      <div className="mail-head">
        <MailWarning />
        <b>{t('mail.title')}</b>
        <span className={`chip-tone ${cls === 'spam' ? 'danger' : cls === 'bulk' ? 'muted' : 'success'}`}>{t(CLASS_LABEL[cls])}</span>
        {field && <span className="faint mail-origin">{field.origin === 'user' ? t('mail.byYou') : t('mail.auto', { origin: field.origin })}</span>}
      </div>
      {reasons.length > 0 && (
        <ul className="mail-reasons">
          {reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      )}
      {props.droppedAttachments ? (
        <p className="small-note">{t('mail.dropped', { count: props.droppedAttachments, reason: t(`mail.droppedReason.${props.droppedReason === 'limits' || props.droppedReason === 'nesting' || props.droppedReason === 'quota' ? props.droppedReason : 'spam'}`) })}</p>
      ) : null}
      <div className="mail-actions">
        <div className="seg">
          {(['normal', 'bulk', 'spam'] as const).map((c) => (
            <button key={c} type="button" className={(set.isPending ? set.variables : cls) === c ? 'on strong' : ''} disabled={set.isPending} onClick={() => set.mutate(c)}>
              {t(`mail.set.${c}`)}
            </button>
          ))}
        </div>
        {sender && (
          <label className="toggle">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> {t('mail.remember', { sender: sender.other_title ?? '' })}
          </label>
        )}
      </div>
    </section>
  );
}

/**
 * The scan verdict of a file. Quarantined and suspicious files say why (and which virus), and can
 * be released only through a confirmation that names the risk.
 */
export function SecurityBanner({ d }: { d: NodeDetail }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const sec = d.node.security;
  const info = ((d.node.props as { security?: SecurityInfo }).security ?? {}) as SecurityInfo;
  const act = useMutation({
    mutationFn: (action: 'release' | 'quarantine') => api.setSecurity(d.node.id, action),
    onSuccess: (_r, action) => {
      setConfirming(false);
      toast(action === 'release' ? t('security.released') : t('security.quarantinedToast'));
      void qc.invalidateQueries();
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  if (!sec || sec === 'clean') return null;
  const virus = info.av?.status === 'infected' ? info.av.signature ?? t('security.unknownVirus') : null;
  const reasons = [...(info.reasons ?? []), ...(sec === 'quarantined' && d.node.error && !(info.reasons ?? []).length ? [d.node.error] : [])];
  const tone = sec === 'quarantined' ? 'danger' : sec === 'suspicious' ? 'warning' : 'muted';
  const Icon = sec === 'quarantined' ? ShieldOff : sec === 'suspicious' ? ShieldAlert : sec === 'released' ? ShieldCheck : ShieldQuestion;
  return (
    <section className={`sec-banner tone-${tone}`} role={sec === 'quarantined' ? 'alert' : 'status'}>
      <Icon className="sec-ico" />
      <div className="sec-body">
        <b>{t(SEC_LABEL[sec]!)}</b>
        <p>{t(`security.explain.${sec}`)}</p>
        {virus && (
          <p className="sec-virus">
            <AlertTriangle size={14} /> {t('security.virus', { name: virus })}
          </p>
        )}
        {reasons.length > 0 && (
          <ul>
            {reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        )}
        <div className="sec-actions">
          {/* Blocked files are handled in the quarantine (why, check again, delete, admin release). */}
          {sec === 'quarantined' && (
            <Link className="btn" to={`/quarantine?id=${d.node.id}`}>
              <ShieldOff /> {t('security.openQuarantine')}
            </Link>
          )}
          {sec === 'suspicious' && (
            <button type="button" className="btn danger" onClick={() => setConfirming(true)}>
              {t('security.release')}
            </button>
          )}
          {sec !== 'quarantined' && (
            <button type="button" className="btn" disabled={act.isPending} onClick={() => act.mutate('quarantine')}>
              <ShieldOff /> {t('security.quarantine')}
            </button>
          )}
          {sec !== 'quarantined' && <DownloadLink id={d.node.id} quarantined={false} />}
        </div>
      </div>
      {confirming && <ReleaseDialog virus={virus} onCancel={() => setConfirming(false)} onConfirm={() => act.mutate('release')} busy={act.isPending} />}
    </section>
  );
}

/** Download only (never inline); a quarantined file asks first and is fetched with the server's override. */
export function DownloadLink({ id, quarantined }: { id: string; quarantined: boolean }) {
  const t = useT();
  const href = `/api/nodes/${id}/file${quarantined ? '?confirm=quarantined' : ''}`;
  return (
    <a
      className="btn ghost"
      href={href}
      download
      onClick={(e) => {
        if (quarantined && !window.confirm(t('security.downloadConfirm'))) e.preventDefault();
      }}
    >
      <Download /> {t('security.download')}
    </a>
  );
}

function ReleaseDialog({ virus, onCancel, onConfirm, busy }: { virus: string | null; onCancel: () => void; onConfirm: () => void; busy: boolean }) {
  const t = useT();
  const [ack, setAck] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, onCancel);
  return (
    <Portal>
      <div className="palette-backdrop" onMouseDown={onCancel}>
        <div ref={ref} className="confirm-dialog panel" role="alertdialog" aria-modal="true" aria-labelledby="rel-title" onMouseDown={(e) => e.stopPropagation()}>
          <h3 id="rel-title" className="confirm-title">
            <ShieldAlert /> {t('security.confirmTitle')}
          </h3>
          {virus && <p className="sec-virus big">{t('security.virus', { name: virus })}</p>}
          <p>{virus ? t('security.confirmInfected') : t('security.confirmText')}</p>
          <label className="toggle">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} autoFocus /> {t('security.ack')}
          </label>
          <div className="confirm-actions">
            <button type="button" className="btn" onClick={onCancel}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn danger solid" disabled={!ack || busy} onClick={onConfirm}>
              {t('security.releaseConfirm')}
            </button>
          </div>
        </div>
      </div>
    </Portal>
  );
}

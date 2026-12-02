import { useQuery } from '@tanstack/react-query';
import { Columns2, Download, ExternalLink, FileText, Music, Rows2, TextQuote } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, type NodeDetail } from '../../api';
import { useT } from '../../i18n';
import { canPreview, DownloadLink } from '../MailSecurity';
import { NodeIcon, Track } from '../ui';
import { ImageViewer } from './ImageViewer';
import { parseCsv } from './math';

// pdf.js (~1 MB with its worker) loads only when a PDF is opened.
const PdfViewer = lazy(() => import('./PdfViewer'));

type Layout = 'split' | 'stacked' | 'text';
type Kind = 'none' | 'blocked' | 'pdf' | 'image' | 'video' | 'audio' | 'csv' | 'text';
const LAYOUT_KEY = 'zettra.viewerLayout';

/** What the viewer can show for a node. Mirrors the server's inline allow-list in GET /api/nodes/:id/file. */
function kindOf(n: NodeDetail['node']): Kind {
  if (!n.blob_sha256) return 'none';
  if (!canPreview(n)) return 'blocked';
  const mime = (n.mime ?? '').toLowerCase();
  if (mime === 'application/pdf') return 'pdf';
  // SVG and other images are served as attachments (active content), so they never render inline.
  if (/^image\/(png|jpe?g|gif|webp|avif)$/.test(mime)) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime === 'text/csv') return 'csv';
  return 'text';
}

const WIDE = '(min-width: 1100px)';
function useWide(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(WIDE);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia(WIDE).matches,
  );
}

function readLayout(): Layout {
  try {
    const v = localStorage.getItem(LAYOUT_KEY);
    return v === 'stacked' || v === 'text' ? v : 'split';
  } catch {
    return 'split';
  }
}

/**
 * The original file of a node (PDF, image, audio, video, CSV) next to or above its extracted text.
 * `text` is the text column; the editor's "Seite bearbeiten" area takes this slot when it lands.
 * Risky files (anything not scanned clean) are never rendered, only offered as downloads.
 */
export function DocumentViewer({ d, hl, text }: { d: NodeDetail; hl: string | null; text: ReactNode }) {
  const t = useT();
  const wide = useWide();
  const [layout, setLayout] = useState<Layout>(readLayout);
  const [activeId, setActiveId] = useState(d.node.id);
  useEffect(() => setActiveId(d.node.id), [d.node.id]);

  // Attachments (ZIP members, mail attachments) point at their parent with `attachment_of`.
  const parentEdge = d.edges.find((e) => e.kind === 'attachment_of' && e.direction === 'out' && e.review !== 'rejected');
  const parent = useQuery({ queryKey: ['node', parentEdge?.other_id], queryFn: () => api.node(parentEdge!.other_id), enabled: !!parentEdge });
  const files = useMemo(() => {
    const root = parentEdge ? parent.data : d;
    if (!root) return [];
    const kids = root.edges.filter((e) => e.kind === 'attachment_of' && e.direction === 'in' && e.review !== 'rejected');
    if (kids.length === 0) return [];
    return [{ id: root.node.id, type: root.node.type, title: root.node.title }, ...kids.map((e) => ({ id: e.other_id, type: e.other_type, title: e.other_title }))];
  }, [d, parent.data, parentEdge]);

  const other = useQuery({ queryKey: ['node', activeId], queryFn: () => api.node(activeId), enabled: activeId !== d.node.id });
  const active = activeId === d.node.id ? d : other.data;
  const kind = active ? kindOf(active.node) : 'none';

  const pick = (l: Layout) => {
    setLayout(l);
    try {
      localStorage.setItem(LAYOUT_KEY, l);
    } catch {
      /* storage blocked */
    }
  };

  if (kind === 'none' && files.length === 0 && activeId === d.node.id) return <>{text}</>;

  const big = kind === 'pdf' || kind === 'image' || kind === 'video' || kind === 'csv';
  // Nothing to read beside it (a photo): the original takes the full width.
  const noText = !!active && active.pages.every((p) => !p.text.trim());
  const canSplit = wide && !noText;
  const effective: Layout = !big ? 'stacked' : layout === 'split' && !canSplit ? 'stacked' : layout;
  const name = active?.node.original_name ?? active?.node.title ?? t('node.original');

  return (
    <div className={`dv dv-${effective}`}>
      {(files.length > 0 || big) && (
        <div className="dv-head">
          {files.length > 0 && (
            <div className="dv-files" role="group" aria-label={t('viewer.files')}>
              {files.map((f) => (
                <button key={f.id} type="button" className={`dv-file ${f.id === activeId ? 'on' : ''}`} aria-pressed={f.id === activeId} title={f.title ?? undefined} onClick={() => setActiveId(f.id)}>
                  <NodeIcon type={f.type} size={14} />
                  <span>{f.id === d.node.id ? t('viewer.thisFile') : (f.title ?? t('common.untitled'))}</span>
                </button>
              ))}
              {activeId !== d.node.id && (
                <Link className="icon-btn" to={`/n/${activeId}`} title={t('viewer.openEntry')} aria-label={t('viewer.openEntry')}>
                  <ExternalLink />
                </Link>
              )}
            </div>
          )}
          {big && (
            <Track className="segmented dv-layout" role="group" aria-label={t('viewer.view')}>
              {canSplit && (
                <button type="button" className={effective === 'split' ? 'on' : ''} aria-pressed={effective === 'split'} title={t('viewer.layoutSplit')} aria-label={t('viewer.layoutSplit')} onClick={() => pick('split')}>
                  <Columns2 size={14} />
                </button>
              )}
              <button type="button" className={effective === 'stacked' ? 'on' : ''} aria-pressed={effective === 'stacked'} title={t('viewer.layoutStacked')} aria-label={t('viewer.layoutStacked')} onClick={() => pick('stacked')}>
                <Rows2 size={14} />
              </button>
              <button type="button" className={effective === 'text' ? 'on' : ''} aria-pressed={effective === 'text'} title={t('viewer.layoutText')} aria-label={t('viewer.layoutText')} onClick={() => pick('text')}>
                <TextQuote size={14} />
              </button>
            </Track>
          )}
        </div>
      )}
      <div className="dv-body">
        {effective !== 'text' && (
          <div className="dv-pane">
            {!active ? <div className="dv-box skeleton" /> : <Body d={active} kind={kind} hl={activeId === d.node.id ? hl : null} name={name} />}
          </div>
        )}
        {/* Slot: the editor's "Seite bearbeiten" area replaces the extracted text here. */}
        <div className="dv-text">{text}</div>
      </div>
    </div>
  );
}

function Body({ d, kind, hl, name }: { d: NodeDetail; kind: Kind; hl: string | null; name: string }) {
  const t = useT();
  const url = `/api/nodes/${d.node.id}/file`;
  switch (kind) {
    case 'blocked':
      return (
        <div className="download-only">
          {d.node.security === 'quarantined' ? (
            <Link className="btn" to={`/quarantine?id=${d.node.id}`}>
              {t('security.openQuarantine')}
            </Link>
          ) : (
            <DownloadLink id={d.node.id} quarantined={false} />
          )}
          <span className="faint">{t('security.noPreview')}</span>
        </div>
      );
    case 'pdf':
      return (
        <Suspense fallback={<ViewerSkeleton />}>
          <PdfViewer key={url} url={url} name={name} hl={hl} />
        </Suspense>
      );
    case 'image':
      return <ImageViewer key={url} url={url} alt={name} />;
    case 'video':
      return (
        <div className="dv-box dv-video">
          <video controls playsInline preload="metadata" src={url} aria-label={name} />
        </div>
      );
    case 'audio':
      return (
        <div className="dv-audio">
          <span className="dv-audio-icon">
            <Music />
          </span>
          <span className="dv-audio-name">{name}</span>
          <audio controls preload="metadata" src={url} aria-label={name} />
        </div>
      );
    case 'csv':
      return <CsvTable text={d.pages.map((p) => p.text).join('\n')} url={url} />;
    case 'text':
      return <TextOnly url={url} />;
    default:
      return (
        <div className="dv-state">
          <NodeIcon type={d.node.type} />
          <span>{d.node.title ?? t('common.untitled')}</span>
          <Link className="btn ghost sm" to={`/n/${d.node.id}`}>
            <ExternalLink /> {t('viewer.openEntry')}
          </Link>
        </div>
      );
  }
}

export function ViewerSkeleton() {
  const t = useT();
  return (
    <div className="dv-box dv-skel" aria-busy="true" aria-label={t('viewer.loading')}>
      <div className="dv-skel-bar skeleton" />
      <div className="dv-skel-page skeleton" />
    </div>
  );
}

function TextOnly({ url }: { url: string }) {
  const t = useT();
  return (
    <div className="dv-state">
      <FileText />
      <b>{t('viewer.textOnly')}</b>
      <span className="faint">{t('viewer.noPreviewType')}</span>
      <a className="btn ghost sm" href={url} download>
        <Download /> {t('viewer.download')}
      </a>
    </div>
  );
}

const CSV_ROWS = 500;

function CsvTable({ text, url }: { text: string; url: string }) {
  const t = useT();
  // shortcut: parses the extracted text, capped at 2 MB and 500 rows; bigger files fall back to "text only".
  const rows = useMemo(() => (text.length > 2_000_000 ? [] : parseCsv(text, CSV_ROWS + 1)), [text]);
  if (rows.length < 2) return <TextOnly url={url} />;
  const [head = [], ...body] = rows;
  return (
    <div className="dv-box dv-csv">
      <div className="dv-csv-scroll">
        <table className="grid">
          <thead>
            <tr>
              {head.map((c, i) => (
                <th key={i}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.slice(0, CSV_ROWS).map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j}>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {body.length > CSV_ROWS && <div className="dv-csv-foot faint">{t('viewer.csvFirstRows', { count: CSV_ROWS })}</div>}
    </div>
  );
}

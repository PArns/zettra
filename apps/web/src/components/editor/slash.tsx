import type { ChainedCommands } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import {
  AlertTriangle,
  AtSign,
  CalendarDays,
  CheckCircle2,
  CheckSquare,
  ChevronRight,
  Code,
  Columns2,
  FileInput,
  Heading1,
  Heading2,
  Heading3,
  ImageUp,
  Info,
  LinkHorizontal,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  PenLine,
  Pilcrow,
  Quote,
  Table,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { uuid } from './InkBlock';

export type SlashGroup = 'basic' | 'tasks' | 'embed' | 'media' | 'layout';
export const SLASH_GROUPS: SlashGroup[] = ['basic', 'tasks', 'embed', 'media', 'layout'];

/** What a slash item may need beyond the chain: the page's own file picker. */
export interface SlashHost {
  pickFiles: () => void;
}

export interface SlashItem {
  key: string;
  group: SlashGroup;
  icon: ReactNode;
  run: (c: ChainedCommands, host: SlashHost) => ChainedCommands;
  /** Other words that find it ("aufgabe" → To-do), typed without umlauts too. */
  also: string[];
}

const today = () => new Date().toLocaleDateString('en-CA');
const para = { type: 'paragraph' };

/** Every block the "/" menu offers, in menu order within its group. */
export const SLASH: SlashItem[] = [
  { key: 'text', group: 'basic', icon: <Pilcrow />, run: (c) => c.setParagraph(), also: ['absatz', 'paragraph', 'normal'] },
  { key: 'h1', group: 'basic', icon: <Heading1 />, run: (c) => c.setHeading({ level: 1 }), also: ['ueberschrift', 'überschrift', 'titel', 'gross', 'groß', 'heading'] },
  { key: 'h2', group: 'basic', icon: <Heading2 />, run: (c) => c.setHeading({ level: 2 }), also: ['ueberschrift', 'überschrift', 'titel', 'heading'] },
  { key: 'h3', group: 'basic', icon: <Heading3 />, run: (c) => c.setHeading({ level: 3 }), also: ['ueberschrift', 'überschrift', 'klein', 'heading'] },
  { key: 'bullet', group: 'basic', icon: <List />, run: (c) => c.toggleBulletList(), also: ['liste', 'aufzaehlung', 'aufzählung', 'punkte', 'list'] },
  { key: 'numbered', group: 'basic', icon: <ListOrdered />, run: (c) => c.toggleOrderedList(), also: ['nummer', 'nummeriert', 'zahlen', 'numbered'] },
  { key: 'quote', group: 'basic', icon: <Quote />, run: (c) => c.toggleBlockquote(), also: ['zitat', 'quote'] },
  { key: 'divider', group: 'basic', icon: <Minus />, run: (c) => c.setHorizontalRule(), also: ['trennlinie', 'linie', 'trenner', 'hr', 'divider'] },
  { key: 'code', group: 'basic', icon: <Code />, run: (c) => c.toggleCodeBlock(), also: ['quelltext', 'programm', 'code'] },

  { key: 'todo', group: 'tasks', icon: <CheckSquare />, run: (c) => c.toggleTaskList(), also: ['aufgabe', 'aufgaben', 'checkbox', 'haken', 'task', 'todo'] },
  { key: 'openTasks', group: 'tasks', icon: <ListChecks />, run: (c) => c.insertContent([{ type: 'openTasks', attrs: { scope: 'note' } }, para]), also: ['aufgaben-liste', 'aufgabenliste', 'offene aufgaben', 'zu erledigen', 'tasks'] },
  { key: 'date', group: 'tasks', icon: <CalendarDays />, run: (c) => c.insertContent([{ type: 'date', attrs: { date: today() } }, { type: 'text', text: ' ' }]), also: ['datum', 'termin', 'frist', 'erinnerung', 'heute', 'morgen', 'date', 'due'] },

  { key: 'embed', group: 'embed', icon: <FileInput />, run: (c) => c.insertContent([{ type: 'embed', attrs: { id: null } }, para]), also: ['einbetten', 'dokument', 'karte', 'pdf', 'mail', 'embed'] },
  { key: 'mention', group: 'embed', icon: <AtSign />, run: (c) => c.insertContent('@'), also: ['verweis', 'link', 'erwaehnen', 'erwähnen', 'person', 'mention'] },
  { key: 'linked', group: 'embed', icon: <LinkHorizontal />, run: (c) => c.insertContent([{ type: 'linkedNodes' }, para]), also: ['verknuepft', 'verknüpft', 'verknüpfte dokumente', 'verbindungen', 'backlinks', 'linked'] },

  { key: 'upload', group: 'media', icon: <ImageUp />, run: (c, host) => (host.pickFiles(), c), also: ['bild', 'foto', 'datei', 'hochladen', 'anhang', 'image', 'file', 'upload'] },
  // A drawing sheet, then a fresh line so writing goes on below it.
  { key: 'ink', group: 'media', icon: <PenLine />, run: (c) => c.insertContent([{ type: 'ink', attrs: { id: uuid() } }, para]), also: ['handschrift', 'zeichnen', 'skizze', 'stift', 'draw', 'pen', 'sketch'] },

  { key: 'table', group: 'layout', icon: <Table />, run: (c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }), also: ['tabelle', 'table'] },
  { key: 'toggle', group: 'layout', icon: <ChevronRight />, run: (c) => c.wrapIn('toggle'), also: ['aufklappbar', 'ausklappen', 'einklappen', 'toggle', 'details'] },
  {
    key: 'columns',
    group: 'layout',
    icon: <Columns2 />,
    // Inserted, then the cursor goes into the first column (insertContent leaves it in the last).
    run: (c) =>
      c.insertContent({ type: 'columns', content: [{ type: 'column', content: [para] }, { type: 'column', content: [para] }] }).command(({ tr }) => {
        const { $from } = tr.selection;
        for (let d = $from.depth; d > 0; d--)
          if ($from.node(d).type.name === 'columns') {
            tr.setSelection(TextSelection.near(tr.doc.resolve($from.start(d) + 1)));
            break;
          }
        return true;
      }),
    also: ['spalten', 'zwei spalten', 'nebeneinander', 'columns'],
  },
  { key: 'callout', group: 'layout', icon: <Info />, run: (c) => c.wrapIn('callout', { variant: 'info' }), also: ['hinweis', 'box', 'info', 'callout'] },
  { key: 'warn', group: 'layout', icon: <AlertTriangle />, run: (c) => c.wrapIn('callout', { variant: 'warn' }), also: ['warnung', 'achtung', 'vorsicht', 'warning'] },
  { key: 'success', group: 'layout', icon: <CheckCircle2 />, run: (c) => c.wrapIn('callout', { variant: 'success' }), also: ['erfolg', 'erledigt', 'gut', 'success'] },
];

/** The blocks a block can be turned into (⋮⋮ menu and the bubble's "Umwandeln"). */
export const TURN_INTO = ['text', 'h1', 'h2', 'h3', 'bullet', 'numbered', 'todo', 'quote', 'callout', 'toggle', 'code'];

export const fold = (x: string) => x.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');

export interface SlashEntry {
  item: SlashItem;
  /** Section header above this row ("Zuletzt", "Basis" …); only on the first row of a section. */
  section?: SlashGroup | 'recent';
}

/**
 * The menu for a filter. Empty: the recently used items first, then every group in order. Typed:
 * one flat list, best first — label starts with it, then a word of the label, then key or synonym.
 */
export function slashEntries(query: string, label: (key: string) => string, recent: string[] = [], items: SlashItem[] = SLASH): SlashEntry[] {
  const q = fold(query.trim());
  if (!q) {
    const recentItems = recent.map((k) => items.find((s) => s.key === k)).filter((s): s is SlashItem => !!s).slice(0, 3);
    const out: SlashEntry[] = recentItems.map((item, i) => ({ item, ...(i === 0 ? { section: 'recent' as const } : {}) }));
    for (const g of SLASH_GROUPS) {
      const inGroup = items.filter((s) => s.group === g && !recentItems.includes(s));
      out.push(...inGroup.map((item, i) => ({ item, ...(i === 0 ? { section: g } : {}) })));
    }
    return out;
  }
  const score = (s: SlashItem): number => {
    const l = fold(label(s.key));
    if (l.startsWith(q)) return 0;
    if (l.split(/[\s-]+/).some((w) => w.startsWith(q))) return 1;
    if ([s.key, ...s.also].some((w) => fold(w).startsWith(q))) return 2;
    if ([l, s.key, ...s.also].some((w) => fold(w).includes(q))) return 3;
    return 9;
  };
  return items
    .map((item, i) => ({ item, i, s: score(item) }))
    .filter((x) => x.s < 9)
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map(({ item }) => ({ item }));
}

const RECENT_KEY = 'zettra.slash.recent';
export function recentSlash(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
export function rememberSlash(key: string): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([key, ...recentSlash().filter((k) => k !== key)].slice(0, 3)));
  } catch {
    // Private mode: the menu simply has no "recent" section.
  }
}

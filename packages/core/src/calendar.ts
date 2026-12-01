/**
 * iCalendar (RFC 5545) → plain event occurrences. Recurring series are expanded inside a window,
 * overridden occurrences (RECURRENCE-ID) replace their slot, cancelled ones are dropped.
 */

import ICAL from 'ical.js';

export interface CalendarParty {
  email: string;
  name?: string;
  status?: string;
}

export interface CalendarEvent {
  /** Stable identity of this occurrence: UID for single events, UID#start for occurrences. */
  key: string;
  uid: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
  description?: string;
  url?: string;
  status?: string;
  organizer?: CalendarParty;
  attendees: CalendarParty[];
  recurring: boolean;
  sequence: number;
}

export interface ParseWindow {
  from: Date;
  to: Date;
  /** Upper bound of occurrences per series. */
  maxPerSeries?: number;
}

function mail(value: unknown): string | undefined {
  const s = String(value ?? '').trim();
  const m = /^mailto:(.+)$/i.exec(s);
  const addr = (m ? m[1]! : s).trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+$/.test(addr) ? addr : undefined;
}

function party(prop: InstanceType<typeof ICAL.Property> | null | undefined): CalendarParty | undefined {
  if (!prop) return undefined;
  const email = mail(prop.getFirstValue());
  if (!email) return undefined;
  const cn = prop.getParameter('cn');
  const partstat = prop.getParameter('partstat');
  return {
    email,
    ...(typeof cn === 'string' && cn.trim() ? { name: cn.trim() } : {}),
    ...(typeof partstat === 'string' ? { status: partstat.toLowerCase() } : {}),
  };
}

function text(value: unknown): string | undefined {
  const s = typeof value === 'string' ? value.trim() : '';
  return s ? s : undefined;
}

function iso(t: InstanceType<typeof ICAL.Time>): string {
  // All-day dates stay dates; timed values become UTC instants.
  if (t.isDate) return `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
  return t.toJSDate().toISOString();
}

export function parseIcs(ics: string, window: ParseWindow): CalendarEvent[] {
  const root = new ICAL.Component(ICAL.parse(ics));
  for (const vtz of root.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(vtz);

  const vevents = root.getAllSubcomponents('vevent');
  const byUid = new Map<string, { master?: InstanceType<typeof ICAL.Event>; exceptions: InstanceType<typeof ICAL.Event>[] }>();
  for (const v of vevents) {
    const ev = new ICAL.Event(v);
    if (!ev.uid) continue;
    const entry = byUid.get(ev.uid) ?? { exceptions: [] };
    if (ev.isRecurrenceException()) entry.exceptions.push(ev);
    else entry.master = ev;
    byUid.set(ev.uid, entry);
  }

  const out: CalendarEvent[] = [];
  const max = window.maxPerSeries ?? 200;
  const fromMs = window.from.getTime();
  const toMs = window.to.getTime();

  const build = (ev: InstanceType<typeof ICAL.Event>, start: InstanceType<typeof ICAL.Time>, end: InstanceType<typeof ICAL.Time>, recurring: boolean): CalendarEvent | undefined => {
    const status = text(ev.component.getFirstPropertyValue('status'))?.toLowerCase();
    if (status === 'cancelled') return undefined;
    const startIso = iso(start);
    const organizer = party(ev.component.getFirstProperty('organizer'));
    const attendees = ev.attendees.map((a) => party(a)).filter((a): a is CalendarParty => !!a);
    const location = text(ev.location);
    const description = text(ev.description);
    const url = text(ev.component.getFirstPropertyValue('url'));
    return {
      key: recurring ? `${ev.uid}#${startIso}` : ev.uid,
      uid: ev.uid,
      title: text(ev.summary) ?? '(ohne Titel)',
      start: startIso,
      end: iso(end),
      allDay: start.isDate,
      ...(location ? { location } : {}),
      ...(description ? { description } : {}),
      ...(url ? { url } : {}),
      ...(status ? { status } : {}),
      ...(organizer ? { organizer } : {}),
      attendees,
      recurring,
      sequence: Number(ev.sequence ?? 0),
    };
  };

  for (const [, { master, exceptions }] of byUid) {
    if (master && master.isRecurring()) {
      for (const ex of exceptions) master.relateException(ex);
      const it = master.iterator();
      let count = 0;
      for (let next = it.next(); next; next = it.next()) {
        const ms = next.toJSDate().getTime();
        if (ms > toMs) break;
        const details = master.getOccurrenceDetails(next);
        if (details.endDate.toJSDate().getTime() < fromMs) continue;
        const e = build(details.item, details.startDate, details.endDate, true);
        if (e) out.push(e);
        if (++count >= max) break;
      }
      continue;
    }
    // Single event (or orphan exceptions without their master).
    for (const ev of master ? [master] : exceptions) {
      const end = ev.endDate ?? ev.startDate;
      if (end.toJSDate().getTime() < fromMs || ev.startDate.toJSDate().getTime() > toMs) continue;
      const e = build(ev, ev.startDate, end, false);
      if (e) out.push(e);
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

/** Human-readable text of an event — what gets indexed and matched against notes. */
export function eventText(e: Pick<CalendarEvent, 'title' | 'location' | 'description' | 'organizer' | 'attendees'>): string {
  const people = [e.organizer, ...e.attendees].filter(Boolean).map((p) => p!.name ?? p!.email);
  return [
    e.title,
    e.location ? `Ort: ${e.location}` : '',
    people.length ? `Teilnehmer: ${[...new Set(people)].join(', ')}` : '',
    e.description ?? '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Extracts the UIDs of calendar invitations (text/calendar parts) found in a mail. */
export function icsUids(ics: string): string[] {
  return [...ics.matchAll(/^UID:(.+)$/gim)].map((m) => m[1]!.trim());
}

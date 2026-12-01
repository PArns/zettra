import { describe, expect, it } from 'vitest';
import { eventText, icsUids, isBulkMail, matchMeeting, parseIcs, scoreMeeting } from './index.js';

const ICS = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Test//DE
BEGIN:VTIMEZONE
TZID:Europe/Berlin
BEGIN:STANDARD
DTSTART:19701025T030000
RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:19700329T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
END:DAYLIGHT
END:VTIMEZONE
BEGIN:VEVENT
UID:sprint-1@acme.de
DTSTAMP:20261101T000000Z
DTSTART;TZID=Europe/Berlin:20261204T100000
DTEND;TZID=Europe/Berlin:20261204T110000
SUMMARY:Sprint Planning Q1
LOCATION:Raum Atlas
DESCRIPTION:Agenda: Ziele\\, Kapazität
ORGANIZER;CN=Anna Schmidt:mailto:anna@acme.de
ATTENDEE;CN=Ben Weber;PARTSTAT=ACCEPTED:mailto:ben@acme.de
ATTENDEE;CN=Ich:mailto:me@acme.de
END:VEVENT
BEGIN:VEVENT
UID:weekly@acme.de
DTSTAMP:20261101T000000Z
DTSTART;TZID=Europe/Berlin:20261201T093000
DTEND;TZID=Europe/Berlin:20261201T094500
RRULE:FREQ=WEEKLY;COUNT=4
SUMMARY:Daily Standup
END:VEVENT
BEGIN:VEVENT
UID:weekly@acme.de
RECURRENCE-ID;TZID=Europe/Berlin:20261208T093000
DTSTAMP:20261101T000000Z
DTSTART;TZID=Europe/Berlin:20261208T140000
DTEND;TZID=Europe/Berlin:20261208T141500
SUMMARY:Daily Standup (verschoben)
END:VEVENT
BEGIN:VEVENT
UID:cancelled@acme.de
DTSTAMP:20261101T000000Z
DTSTART:20261210T090000Z
DTEND:20261210T100000Z
STATUS:CANCELLED
SUMMARY:Abgesagt
END:VEVENT
BEGIN:VEVENT
UID:holiday@privat
DTSTAMP:20261101T000000Z
DTSTART;VALUE=DATE:20261224
DTEND;VALUE=DATE:20261225
SUMMARY:Heiligabend
END:VEVENT
END:VCALENDAR`;

const window = { from: new Date('2026-11-01T00:00:00Z'), to: new Date('2027-01-31T00:00:00Z') };

describe('parseIcs', () => {
  const events = parseIcs(ICS, window);

  it('parses single events with timezone, people and location', () => {
    const e = events.find((x) => x.uid === 'sprint-1@acme.de')!;
    expect(e).toMatchObject({
      key: 'sprint-1@acme.de',
      title: 'Sprint Planning Q1',
      start: '2026-12-04T09:00:00.000Z',
      end: '2026-12-04T10:00:00.000Z',
      allDay: false,
      location: 'Raum Atlas',
      description: 'Agenda: Ziele, Kapazität',
      organizer: { email: 'anna@acme.de', name: 'Anna Schmidt' },
      recurring: false,
    });
    expect(e.attendees).toEqual([
      { email: 'ben@acme.de', name: 'Ben Weber', status: 'accepted' },
      { email: 'me@acme.de', name: 'Ich' },
    ]);
  });

  it('expands recurrences and applies overridden occurrences', () => {
    const standups = events.filter((x) => x.uid === 'weekly@acme.de');
    expect(standups.map((s) => [s.start, s.title])).toEqual([
      ['2026-12-01T08:30:00.000Z', 'Daily Standup'],
      ['2026-12-08T13:00:00.000Z', 'Daily Standup (verschoben)'],
      ['2026-12-15T08:30:00.000Z', 'Daily Standup'],
      ['2026-12-22T08:30:00.000Z', 'Daily Standup'],
    ]);
    expect(new Set(standups.map((s) => s.key)).size).toBe(4);
  });

  it('drops cancelled events and keeps all-day dates as dates', () => {
    expect(events.some((x) => x.uid === 'cancelled@acme.de')).toBe(false);
    expect(events.find((x) => x.uid === 'holiday@privat')).toMatchObject({ start: '2026-12-24', end: '2026-12-25', allDay: true });
  });

  it('respects the window', () => {
    expect(parseIcs(ICS, { from: new Date('2026-12-10T00:00:00Z'), to: new Date('2026-12-20T00:00:00Z') }).map((e) => e.title)).toEqual(['Daily Standup']);
  });

  it('renders event text and finds invitation UIDs', () => {
    const e = events.find((x) => x.uid === 'sprint-1@acme.de')!;
    expect(eventText(e)).toContain('Teilnehmer: Anna Schmidt, Ben Weber, Ich');
    expect(icsUids(ICS)).toContain('sprint-1@acme.de');
  });
});

describe('meeting matching', () => {
  const sprint = {
    id: 'e1',
    title: 'Sprint Planning Q1',
    start: '2026-12-04T09:00:00.000Z',
    end: '2026-12-04T10:00:00.000Z',
    people: [{ name: 'Anna Schmidt', email: 'anna@acme.de' }, { name: 'Ben Weber', email: 'ben@acme.de' }],
  };
  const standup = { id: 'e2', title: 'Daily Standup', start: '2026-12-04T08:30:00.000Z', end: '2026-12-04T08:45:00.000Z', people: [] };

  it('links notes written right after the meeting that talk about it', () => {
    const m = matchMeeting({ title: 'Notizen Sprint Planning', text: 'Ben übernimmt das Backlog. Anna klärt Kapazität.', time: '2026-12-04T10:20:00.000Z' }, [sprint, standup]);
    expect(m?.eventId).toBe('e1');
    expect(m!.reasons.join(' ')).toMatch(/nach dem Termin/);
    expect(m!.reasons.join(' ')).toMatch(/Teilnehmer erwähnt/);
  });

  it('does not link on time alone', () => {
    expect(matchMeeting({ title: 'Einkaufsliste', text: 'Milch, Brot', time: '2026-12-04T09:30:00.000Z' }, [sprint])).toBeUndefined();
  });

  it('links strongly matching notes written later', () => {
    const m = matchMeeting({ title: 'Sprint Planning Q1 – Protokoll', text: 'Teilnehmer: Anna Schmidt, Ben Weber', time: '2026-12-06T12:00:00.000Z' }, [sprint]);
    expect(m?.eventId).toBe('e1');
  });

  it('scores attendee mentions by first name', () => {
    expect(scoreMeeting({ title: 'x', text: 'Mit Anna gesprochen', time: '2026-12-04T09:10:00.000Z' }, sprint).reasons).toContain('Teilnehmer erwähnt: Anna Schmidt');
  });
});

describe('bulk mail', () => {
  it('recognises newsletters and notifications', () => {
    expect(isBulkMail({ 'list-unsubscribe': '<mailto:x>' })).toBe(true);
    expect(isBulkMail({ precedence: 'bulk' })).toBe(true);
    expect(isBulkMail({}, 'noreply@shop.de')).toBe(true);
    expect(isBulkMail({ 'auto-submitted': 'no' }, 'anna@acme.de')).toBe(false);
  });
});

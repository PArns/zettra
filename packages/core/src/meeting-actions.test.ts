import { describe, expect, it } from 'vitest';
import {
  actionKey,
  buildActionItemsPrompt,
  dedupeActionItems,
  findDuePhrase,
  localDay,
  validTimeZone,
  heuristicActionItems,
  noteActionItems,
  parseActionItems,
  parseDuePhrase,
  resolveAssignee,
  setNoteTodo,
  type TranscriptLine,
} from './meeting-actions.js';

// 2026-12-02 is a Wednesday.
const WED = '2026-12-02';

describe('parseDuePhrase (relative to the meeting date)', () => {
  it.each([
    ['heute', '2026-12-02'],
    ['bis morgen', '2026-12-03'],
    ['übermorgen', '2026-12-04'],
    ['tomorrow', '2026-12-03'],
    ['bis Freitag', '2026-12-04'],
    ['nächsten Montag', '2026-12-07'],
    ['by friday', '2026-12-04'],
    ['Mittwoch', '2026-12-09'], // said on a Wednesday: next week's
    ['diese Woche', '2026-12-04'],
    ['Ende der Woche', '2026-12-04'],
    ['end of week', '2026-12-04'],
    ['nächste Woche', '2026-12-07'],
    ['next week', '2026-12-07'],
    ['Ende nächster Woche', '2026-12-11'],
    ['in 3 Tagen', '2026-12-05'],
    ['in zwei Wochen', '2026-12-16'],
    ['within two weeks', '2026-12-16'],
    ['Ende des Monats', '2026-12-31'],
    ['15.12.', '2026-12-15'],
    ['bis 10.1.', '2027-01-10'], // already past this year → next year
    ['15.12.2026', '2026-12-15'],
    ['2027-02-01', '2027-02-01'],
    ['20. Dezember', '2026-12-20'],
  ])('%s → %s', (phrase, want) => expect(parseDuePhrase(phrase, WED)).toBe(want));

  it('a Saturday meeting: "Ende der Woche" is not in the past', () => expect(parseDuePhrase('Ende der Woche', '2026-12-05')).toBe('2026-12-05'));
  it('unknown phrases and bad reference dates give no date', () => {
    expect(parseDuePhrase('irgendwann', WED)).toBeUndefined();
    expect(parseDuePhrase('31.2.', WED)).toBeUndefined();
    expect(parseDuePhrase('morgen', 'gestern')).toBeUndefined();
  });
  it('finds the phrase inside a sentence', () => {
    expect(findDuePhrase('Anna schickt das Angebot bis Freitag raus')).toBe('Freitag');
    expect(findDuePhrase('Ich melde mich übermorgen')).toBe('übermorgen');
    expect(findDuePhrase('Bitte bis nächste Woche prüfen')).toBe('nächste Woche');
    expect(findDuePhrase('Kein Termin')).toBeUndefined();
  });
});

describe('noteActionItems', () => {
  it('checkboxes, TODO/Aufgabe/arrow lines with @assignee and due phrase', () => {
    const items = noteActionItems(
      ['Budget steht.', '[ ] Raum buchen', '- [x] Protokoll verschicken', '☐ Getränke', 'TODO: @Anna Angebot schicken bis Freitag', 'Aufgabe – Vertrag prüfen', '→ @bob Rückruf morgen', '[ ] raum buchen'].join('\n'),
    );
    expect(items).toEqual([
      { text: 'Raum buchen', checked: false },
      { text: 'Protokoll verschicken', checked: true },
      { text: 'Getränke', checked: false },
      { text: '@Anna Angebot schicken bis Freitag', checked: false, assignee: 'Anna', duePhrase: 'Freitag' },
      { text: 'Vertrag prüfen', checked: false },
      { text: '@bob Rückruf morgen', checked: false, assignee: 'bob', duePhrase: 'morgen' },
    ]);
  });
  it('ordinary text is no to-do', () => expect(noteActionItems('Wir haben über das Budget gesprochen.\nNächster Termin im Januar.')).toEqual([]));
});

const lines: TranscriptLine[] = [
  { id: 'u0', start: 0, text: 'Hallo zusammen, das Budget steht.', speaker: 'Anna' },
  { id: 'u1', start: 5, text: 'Ich schicke das Angebot bis Freitag.', speaker: 'Anna' },
  { id: 'u2', start: 9, text: 'Wer kümmert sich um die Kündigung?', speaker: 'Bob' },
  { id: 'u3', start: 14, text: 'Bob, kannst du den Vertrag bis nächste Woche prüfen?', speaker: 'Anna' },
  { id: 'u4', start: 20, text: "I'll update the slides tomorrow.", speaker: 'Sprecher 2' },
];

describe('heuristicActionItems', () => {
  it('commitments and requests, not questions or chatter', () => {
    expect(heuristicActionItems(lines)).toEqual([
      { utteranceId: 'u1', at: 5, title: 'Ich schicke das Angebot bis Freitag.', assigneeIsSpeaker: true, duePhrase: 'Freitag', confidence: 0.45 },
      { utteranceId: 'u3', at: 14, title: 'Bob, kannst du den Vertrag bis nächste Woche prüfen?', assignee: 'Bob', assigneeIsSpeaker: false, duePhrase: 'nächste Woche', confidence: 0.45 },
      { utteranceId: 'u4', at: 20, title: "I'll update the slides tomorrow.", assigneeIsSpeaker: true, duePhrase: 'tomorrow', confidence: 0.45 },
    ]);
  });
});

describe('model output', () => {
  it('the prompt numbers the lines and names the speakers', () => {
    const p = buildActionItemsPrompt(lines);
    expect(p).toContain('[1] Anna: Ich schicke das Angebot bis Freitag.');
    expect(p).toContain('Never compute a date');
  });
  it('keeps only lines that exist and due phrases quoted from that line', () => {
    const items = parseActionItems(
      {
        items: [
          { line: 1, title: 'Angebot schicken', assignee: null, assigneeIsSpeaker: true, due: 'bis Freitag', confidence: 0.9 },
          { line: 3, title: 'Vertrag prüfen', assignee: 'Bob', due: 'Montag', confidence: 0.8 }, // invented due
          { line: 42, title: 'Halluziniert', confidence: 0.9 },
        ],
      },
      lines,
    );
    expect(items).toEqual([
      { utteranceId: 'u1', at: 5, title: 'Angebot schicken', assigneeIsSpeaker: true, duePhrase: 'Freitag', confidence: 0.9 },
      { utteranceId: 'u3', at: 14, title: 'Vertrag prüfen', assignee: 'Bob', assigneeIsSpeaker: false, confidence: 0.8 },
    ]);
  });
  it('rejects malformed output', () => expect(() => parseActionItems({ items: [{ line: 'x' }] }, lines)).toThrow());
});

describe('dedupe and assignees', () => {
  it('same wording or same moment with similar words is one item', () => {
    expect(actionKey('Angebot  schicken!')).toBe('angebot schicken');
    const known = [{ title: 'Angebot an Müller schicken', at: 5 }];
    const out = dedupeActionItems(
      [
        { title: 'angebot an müller schicken', at: 30 }, // same words, other time
        { title: 'Das Angebot an Müller senden', at: 5.5 }, // reworded, same moment
        { title: 'Vertrag prüfen', at: 14 },
        { title: 'Vertrag prüfen.', at: 14 },
        { title: 'Slides aktualisieren', at: 5 }, // same moment, other task
      ],
      known,
    );
    expect(out.map((x) => x.title)).toEqual(['Vertrag prüfen', 'Slides aktualisieren']);
  });
  it('resolves a full name or an unambiguous first name', () => {
    const people = [
      { id: 'a', name: 'Anna Berger' },
      { id: 'b', name: 'Bob Stein' },
      { id: 'b2', name: 'Bob Meyer' },
    ];
    expect(resolveAssignee('Anna', people)).toBe('a');
    expect(resolveAssignee('@anna.berger', people)).toBe('a');
    expect(resolveAssignee('Bob', people)).toBeUndefined();
    expect(resolveAssignee('Bob Meyer', people)).toBe('b2');
    expect(resolveAssignee('Carla', people)).toBeUndefined();
  });
});

describe('local day', () => {
  it('counts the day in the zone, not in UTC', () => {
    const justAfterMidnightBerlin = new Date('2026-12-03T23:30:00Z'); // 00:30 on 4 Dec in Berlin
    expect(localDay(justAfterMidnightBerlin, 'Europe/Berlin')).toBe('2026-12-04');
    expect(localDay(justAfterMidnightBerlin, 'America/New_York')).toBe('2026-12-03');
    expect(localDay(justAfterMidnightBerlin)).toBe('2026-12-04'); // default Europe/Berlin
    expect(localDay(justAfterMidnightBerlin, 'Mars/Base')).toBe('2026-12-04'); // unknown → default
    expect(validTimeZone('Europe/Berlin')).toBe(true);
    expect(validTimeZone('nope')).toBe(false);
  });
});

describe('setNoteTodo (a task done elsewhere ticks its line)', () => {
  const text = 'Budget besprochen.\n  - [ ] Raum  buchen\n☐ Agenda schreiben\nTODO: Protokoll';
  it('changes only the matching line, keeping indentation and list marker', () => {
    expect(setNoteTodo(text, 'raum buchen', true)).toBe('Budget besprochen.\n  - [x] Raum  buchen\n☐ Agenda schreiben\nTODO: Protokoll');
    expect(setNoteTodo(text, 'agenda schreiben', true)).toBe('Budget besprochen.\n  - [ ] Raum  buchen\n☑ Agenda schreiben\nTODO: Protokoll');
    expect(setNoteTodo(setNoteTodo(text, 'raum buchen', true)!, 'raum buchen', false)).toBe(text);
  });
  it('is undefined without a box to tick or when nothing changes', () => {
    expect(setNoteTodo(text, 'protokoll', true)).toBeUndefined();
    expect(setNoteTodo(text, 'raum buchen', false)).toBeUndefined();
    expect(setNoteTodo(text, 'fehlt', true)).toBeUndefined();
  });
});

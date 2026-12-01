import { describe, expect, it } from 'vitest';
import { planMerge } from './merge.js';
import {
  BUILTIN_SUPERTAGS,
  builtinDefinition,
  coerceValue,
  descendants,
  fieldTypes,
  localizeSupertag,
  pickBest,
  resolveFields,
  slugKey,
  validateDefinition,
  type SupertagDef,
} from './supertag.js';

const def = (id: string, parentId: string | null, fields: SupertagDef['fields'] = []): SupertagDef => ({ id, key: id, name: id, builtin: false, parentId, fields });

describe('supertags', () => {
  const defs = [
    def('contract', null, [{ key: 'contract_no', label: 'Nr', type: 'text' }, { key: 'monthly_cost', label: 'Kosten', type: 'money' }]),
    def('policy', 'contract', [{ key: 'insurer', label: 'Versicherer', type: 'org' }, { key: 'monthly_cost', label: 'Beitrag', type: 'money' }]),
    def('kfz', 'policy', [{ key: 'license_plate', label: 'Kennzeichen', type: 'text' }]),
    def('other', null),
  ];

  it('resolves inherited fields root first; a child re-declaring a key overrides it in place', () => {
    expect(resolveFields(defs, 'kfz').map((f) => [f.key, f.label, f.from])).toEqual([
      ['contract_no', 'Nr', 'contract'],
      ['monthly_cost', 'Beitrag', 'policy'],
      ['insurer', 'Versicherer', 'policy'],
      ['license_plate', 'Kennzeichen', 'kfz'],
    ]);
  });

  it('collects descendants for the instance query', () => {
    expect(descendants(defs, 'contract')).toEqual(['contract', 'policy', 'kfz']);
    expect(descendants(defs, 'other')).toEqual(['other']);
  });

  it('validates definitions: keys, duplicates, select options, cycles and one column per key', () => {
    const others = defs.filter((d) => d.id !== 'contract');
    expect(validateDefinition({ id: 'contract', key: 'contract', name: 'Vertrag', parentId: 'kfz', fields: [] }, others)).toEqual(['parent would create a cycle']);
    expect(validateDefinition({ key: 'neu', name: 'Neu', parentId: 'missing', fields: [] }, defs)).toEqual(['unknown parent']);
    expect(validateDefinition({ key: 'kfz', name: 'x', fields: [] }, defs)).toEqual(['key "kfz" is taken']);
    expect(
      validateDefinition(
        {
          key: 'neu',
          name: 'Neu',
          fields: [
            { key: 'a', label: 'A', type: 'select' },
            { key: 'a', label: 'A2', type: 'text' },
            { key: 'monthly_cost', label: 'Kosten', type: 'date' },
            { key: 'Bad', label: 'x', type: 'text' },
          ],
        },
        defs,
      ),
    ).toEqual(['select field "a" needs options', 'duplicate field "a"', 'field "monthly_cost" is already a money field elsewhere', 'invalid field key "Bad"']);
    expect(validateDefinition({ key: 'neu', name: 'Neu', parentId: 'policy', fields: [{ key: 'premium', label: 'P', type: 'number' }] }, defs)).toEqual([]);
  });

  it('coerces input into the typed column', () => {
    expect(coerceValue({ type: 'money' }, '1.234,56 €')).toEqual({ num: 1234.56 });
    expect(coerceValue({ type: 'number' }, '3,5')).toEqual({ num: 3.5 });
    expect(coerceValue({ type: 'number' }, 'abc')).toBe('not a number');
    expect(coerceValue({ type: 'date' }, '24.12.2026')).toEqual({ date: '2026-12-24' });
    expect(coerceValue({ type: 'date' }, '2026-02-30')).toMatch(/not a date/);
    expect(coerceValue({ type: 'checkbox' }, true)).toEqual({ bool: true });
    expect(coerceValue({ type: 'select', options: ['aktiv'] }, 'aktiv')).toEqual({ text: 'aktiv' });
    expect(coerceValue({ type: 'select', options: ['aktiv'] }, 'weg')).toMatch(/one of/);
    expect(coerceValue({ type: 'url' }, 'javascript:alert(1)')).toMatch(/only http/);
    expect(coerceValue({ type: 'url' }, 'https://example.org')).toEqual({ text: 'https://example.org' });
    expect(coerceValue({ type: 'org' }, { id: '0190a4c2-0000-7000-8000-000000000001' })).toEqual({ node: '0190a4c2-0000-7000-8000-000000000001' });
    expect(coerceValue({ type: 'org' }, 'Stadtwerke')).toEqual({ text: 'Stadtwerke' });
    expect(coerceValue({ type: 'text' }, '  ')).toBe('empty text');
  });

  it('shows user decisions first, then the most confident machine value, never a rejected one', () => {
    const rows = [
      { id: 1, key: 'a', review: 'unreviewed', origin: 'model', confidence: 0.9 },
      { id: 2, key: 'a', review: 'corrected', origin: 'user', confidence: 1 },
      { id: 3, key: 'b', review: 'rejected', origin: 'model', confidence: 0.99 },
      { id: 4, key: 'b', review: 'unreviewed', origin: 'heuristic', confidence: 0.4 },
      { id: 5, key: 'b', review: 'unreviewed', origin: 'model', confidence: 0.6 },
    ];
    const best = pickBest(rows);
    expect([best.get('a')?.id, best.get('b')?.id]).toEqual([2, 5]);
  });

  it('built-ins are consistent: valid keys, one column per field key, parents exist', () => {
    const asDefs = BUILTIN_SUPERTAGS.map((b) => ({ id: b.key, key: b.key, builtin: true, parentId: b.parent ?? null, ...builtinDefinition(b) }));
    for (const d of asDefs) expect(validateDefinition(d, asDefs.filter((x) => x.id !== d.id))).toEqual([]);
    expect(fieldTypes(asDefs).get('amount_gross')).toBe('money');
    expect(resolveFields(asDefs, 'policy').map((x) => x.key)).toContain('cancel_by');
    expect(slugKey('Nächste Hauptuntersuchung')).toBe('naechste_hauptuntersuchung');
    expect(slugKey('2. Wohnsitz')).toBe('f_2_wohnsitz');
  });

  it('localises unchanged built-in names, keeps what the user renamed', () => {
    const d = { key: 'invoice', builtin: true, ...builtinDefinition(BUILTIN_SUPERTAGS[0]!) };
    expect(localizeSupertag(d, 'en').name).toBe('Invoice');
    expect(localizeSupertag({ ...d, name: 'Belege' }, 'en').name).toBe('Belege');
    expect(localizeSupertag(d, 'en').fields[0]!.label).toBe('Issuer');
  });

  it('a pipeline re-run keeps agent proposals and accumulates supertags', () => {
    const plan = planMerge(
      [
        { id: 'agent', identity: 'has_supertag:car', slot: 'has_supertag', review: 'unreviewed', origin: 'agent' },
        { id: 'user', identity: 'has_supertag:project', slot: 'has_supertag', review: 'confirmed', origin: 'user' },
        { id: 'old', identity: 'has_supertag:contract', slot: 'has_supertag', review: 'unreviewed', origin: 'heuristic' },
      ],
      [{ identity: 'has_supertag:invoice', slot: 'has_supertag' }],
      { managedSlots: ['has_supertag'] },
    );
    expect(plan.remove).toEqual(['old']);
    expect(plan.insert.map((p) => p.identity)).toEqual(['has_supertag:invoice']);
  });
});

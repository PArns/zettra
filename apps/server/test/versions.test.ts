import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, AppContext } from '../src/context.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ingest } from '../src/services/ingest.js';
import { ledger, openTasks } from '../src/services/assistant.js';
import { getNode } from '../src/services/nodes.js';
import { setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('versions'));
});
afterAll(async () => {
  await close?.();
});

async function add(text: string, filename: string) {
  const r = await ingest(ctx, actor, { bytes: new TextEncoder().encode(text), filename, source: 'upload' });
  await runPipeline(ctx, actor.tenantId, r.nodeId);
  return r.nodeId;
}

const nextYear = new Date().getFullYear() + 1;

describe('version diff', () => {
  it('a price-change letter is linked to the contract with what changed, and asks keep-or-cancel', async () => {
    const contract = await add(
      ['Telekom Deutschland GmbH', 'Vertragsdatum: 15.01.2025', 'Auftragsbestätigung MagentaMobil M', 'Vertragsnummer: MM-2024-991', 'Monatlicher Grundpreis 39,95 €', 'Kündigungsfrist 1 Monat.'].join('\n'),
      'vertrag.txt',
    );
    const letter = await add(
      [
        'Telekom Deutschland GmbH',
        `Bonn, 20.11.${nextYear - 1}`,
        'Preisanpassung Ihres Tarifs',
        'Vertragsnummer: MM-2024-991',
        `Ihr monatlicher Grundpreis ändert sich ab dem 01.02.${nextYear} von 39,95 € auf 44,95 €.`,
        `Sie haben ein Sonderkündigungsrecht: Sie können bis zum 31.01.${nextYear} kündigen.`,
      ].join('\n'),
      'preisanpassung.txt',
    );
    const d = (await getNode(ctx, actor, letter))!;
    const f = (k: string) => d.fields.find((x) => x.key === k);
    expect([Number(f('price_old')!.value_num), Number(f('price_new')!.value_num), Number(f('monthly_cost')!.value_num)]).toEqual([39.95, 44.95, 44.95]);

    const edge = d.edges.find((e) => e.kind === 'follows_up' && e.other_id === contract)!;
    expect(edge).toBeTruthy();
    const ev = (edge.evidence as Array<{ changes: Array<{ key: string; from: number; to: number; direction: string; ratio: number }>; added: string[] }>)[0]!;
    expect(ev.changes).toContainEqual({ key: 'monthly_cost', from: 39.95, to: 44.95, direction: 'up', ratio: 0.125 });
    // Different letters (contract vs. price notice): facts, no sentence noise.
    expect(ev.added).toEqual([]);

    const task = (await openTasks(ctx, actor)).find((t) => t.kind === 'price_change')!;
    expect(task.title).toBe('Telekom Deutschland GmbH: Preis steigt 39,95 € → 44,95 € – behalten oder kündigen?');
    expect(task.due).toBe(`${nextYear}-01-31`);
    expect((await openTasks(ctx, actor, undefined, undefined, 'en')).find((t) => t.kind === 'price_change')!.title).toBe(
      'Telekom Deutschland GmbH: price rises €39.95 → €44.95 – keep or cancel?',
    );
    // The fixed-cost ledger counts the contract once, at the new price.
    const tel = (await ledger(ctx, actor)).items.filter((i) => /telekom/i.test(i.issuer ?? ''));
    expect(tel.map((i) => i.monthly)).toEqual([44.95]);
  });

  it('documents that only share a number but say the same thing are not versions', async () => {
    const a = await add(['Stadtwerke Musterstadt GmbH', 'Kundennummer: 55001234', 'Abschlag monatlich 80,00 €'].join('\n'), 'abschlag1.txt');
    const b = await add(['Stadtwerke Musterstadt GmbH', 'Kundennummer: 55001234', 'Abschlag monatlich 80,00 €'].join('\n') + '\n', 'abschlag2.txt');
    const edges = (await getNode(ctx, actor, b))!.edges.filter((e) => e.kind === 'follows_up' && e.other_id === a);
    expect(edges).toHaveLength(0);
  });
});

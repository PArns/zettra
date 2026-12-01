/**
 * Demo data: a small, realistic German household — invoices, contracts, a tax notice, e-mails (one
 * newsletter, one spam), meeting notes — with dates relative to today, run through the full
 * pipeline. Safe to re-run: identical content is deduplicated by hash.
 *
 *   pnpm --filter @zettra/server seed
 */
import { sql } from 'kysely';
import { createAppContext } from '../app-context.js';
import { loadConfig } from '../config.js';
import { createDb, withTenant } from '../db/db.js';
import { migrate } from '../db/migrate.js';
import { runPipeline } from '../pipeline/pipeline.js';
import { completeOnboarding, seedDomains } from '../services/domains.js';
import { ingest } from '../services/ingest.js';

const config = loadConfig();
const { db: migrationDb, pool } = createDb(config.DATABASE_URL, 1);
await migrate(pool, () => {});
await migrationDb.destroy();

const { ctx, actor, close } = await createAppContext(config);

// Idempotent: the sample set is generated relative to today, so a second run would add copies.
const tenant = await ctx.db.selectFrom('tenant').select('settings').where('id', '=', actor.tenantId).executeTakeFirstOrThrow();
if ((tenant.settings as { demoSeeded?: boolean }).demoSeeded && !process.argv.includes('--force')) {
  console.log('[seed] demo data already present (use --force to add it again)');
  await close();
  process.exit(0);
}

const day = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d;
};
const dmy = (d: Date) => `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
const rfc = (d: Date) => d.toUTCString().replace('GMT', '+0000');

function eml(o: { from: string; subject: string; body: string; date: Date; id: string; headers?: Record<string, string> }): string {
  return [
    `From: ${o.from}`,
    'To: Alex Beispiel <alex@example.org>',
    `Subject: ${o.subject}`,
    `Date: ${rfc(o.date)}`,
    `Message-ID: <${o.id}@seed.zettra>`,
    ...Object.entries(o.headers ?? {}).map(([k, v]) => `${k}: ${v}`),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    o.body,
  ].join('\r\n');
}

const docs: Array<{ name: string; text: string; type?: 'note' }> = [
  {
    name: 'Mahnung Stadtwerke.txt',
    text: [
      'Stadtwerke Musterstadt GmbH',
      `Musterstadt, ${dmy(day(-12))}`,
      'Zahlungserinnerung – Rechnung Nr. 2026-44817',
      'Kundennummer: 55001234',
      'Gesamtbetrag 84,00 €',
      `Bitte zu zahlen bis ${dmy(day(-2))}`,
      'IBAN DE02120300000000202051',
    ].join('\n'),
  },
  {
    name: 'Telekom Rechnung.txt',
    text: [
      'Telekom Deutschland GmbH',
      `Rechnungsdatum: ${dmy(day(-8))}`,
      'Rechnungsnummer: 4711-0815-26',
      'Kundennummer: 55512345',
      'Vertragsnummer: MM-2024-991',
      'Ihr Mobilfunkvertrag MagentaMobil M, monatlich 39,95 €',
      'Gesamtbetrag 39,95 €',
      `Zahlbar bis ${dmy(day(2))}`,
      'IBAN DE02100100100006820101',
    ].join('\n'),
  },
  {
    name: 'Telekom Vertrag.txt',
    text: [
      'Telekom Deutschland GmbH',
      'Auftragsbestätigung MagentaMobil M',
      'Vertragsnummer: MM-2024-991',
      'Vertragsbeginn: 31.12.2024',
      'Mindestlaufzeit 24 Monate',
      'Der Vertrag verlängert sich danach um jeweils 12 Monate, Kündigungsfrist 1 Monat.',
      'Monatlicher Grundpreis 39,95 €',
    ].join('\n'),
  },
  {
    name: 'Telekom Preisanpassung.txt',
    text: [
      'Telekom Deutschland GmbH',
      `Bonn, ${dmy(day(-3))}`,
      'Preisanpassung Ihres Mobilfunktarifs',
      'Vertragsnummer: MM-2024-991',
      `Ihr monatlicher Grundpreis ändert sich ab dem ${dmy(day(40))} von 39,95 € auf 44,95 €.`,
      `Sie haben ein Sonderkündigungsrecht: Sie können bis zum ${dmy(day(30))} kündigen.`,
    ].join('\n'),
  },
  {
    name: 'Allianz KFZ.txt',
    text: [
      'Allianz Versicherungs-AG',
      'Versicherungsschein KFZ-Versicherung',
      'Versicherungsnummer: AS-883-221',
      'Kennzeichen: M-ZT 2026, Vollkasko',
      'Beitrag monatlich 57,02 €',
      `Vertragsende: ${dmy(day(45))}`,
      `Kündigung bis ${dmy(day(14))} möglich.`,
    ].join('\n'),
  },
  {
    name: 'TSV Beitrag.txt',
    text: [
      'TSV Musterstadt e.V.',
      'Mitgliedsbeitrag 2027',
      'Einladung zur Mitgliederversammlung',
      `Termin am ${dmy(day(9))} um 19 Uhr im Vereinsheim`,
      'Jahresbeitrag 120,00 €',
    ].join('\n'),
  },
  {
    name: 'Steuerbescheid 2025.txt',
    text: [
      'Finanzamt Musterstadt',
      `Bescheid für 2025 über Einkommensteuer vom ${dmy(day(-4))}`,
      'Aktenzeichen 123/456/78901',
      'Festgesetzte Einkommensteuer 4.812,00 €',
      `Gegen diesen Bescheid können Sie innerhalb eines Monats Einspruch einlegen, Frist bis ${dmy(day(25))}.`,
    ].join('\n'),
  },
  {
    name: 'Projekt Atlas – Notizen.md',
    type: 'note',
    text: ['# Projekt Atlas Review', '', '- Kunde Müller wünscht Angebot bis Freitag', '- Sprint 14: Export-Funktion fertig', '- Nächster Termin mit dem Team in zwei Wochen'].join('\n'),
  },
];

const mails = [
  eml({
    from: 'Jana Müller <jana.mueller@mueller-bau.example>',
    subject: 'Angebot Müller – bitte bis Freitag prüfen',
    date: day(-1),
    id: 'angebot-mueller',
    body: 'Hallo Alex,\n\nanbei die Eckdaten für das Angebot zum Projekt Atlas. Bitte gib mir bis Freitag Rückmeldung.\n\nViele Grüße\nJana',
  }),
  eml({
    from: 'Shop Deals <news@deals-shop.example>',
    subject: 'Black Week: 30 % auf alles',
    date: day(-1),
    id: 'black-week',
    headers: { 'List-Unsubscribe': '<mailto:unsubscribe@deals-shop.example>', Precedence: 'bulk' },
    body: 'Nur diese Woche: 30 % Rabatt auf das gesamte Sortiment!',
  }),
  eml({
    from: 'PayPal Kundenservice <sicherheit@paypal-konto-check.example>',
    subject: 'Ihr Konto wurde eingeschränkt',
    date: day(-2),
    id: 'phishing',
    headers: { 'Authentication-Results': 'mx.example.org; spf=fail; dkim=fail; dmarc=fail', 'X-Spam-Flag': 'YES' },
    body: 'Bitte bestätigen Sie umgehend Ihre Daten, sonst wird Ihr Konto gesperrt. Gesamtbetrag 1,00 €.',
  }),
];

const ids: string[] = [];
// The default life domains (Privat / Arbeit / Verein), so classification has targets.
await withTenant(ctx.db, actor.tenantId, (tx) => seedDomains(tx, actor));
// Demo data comes with its domains chosen, so the app opens straight on the dashboard.
await completeOnboarding(ctx, actor);
for (const d of docs) {
  const r = await ingest(ctx, actor, { bytes: new TextEncoder().encode(d.text), filename: d.name, source: 'upload', ...(d.type ? { type: d.type } : {}) });
  ids.push(r.nodeId);
}
for (const m of mails) {
  const r = await ingest(ctx, actor, { bytes: new TextEncoder().encode(m), filename: 'mail.eml', source: 'upload' });
  ids.push(r.nodeId);
}
// Process now instead of waiting for a worker (attachments etc. are picked up by the worker later).
for (const id of ids) await runPipeline(ctx, actor.tenantId, id).catch((e: Error) => console.warn(`[seed] ${id}: ${e.message}`));
await ctx.db
  .updateTable('tenant')
  .set({ settings: sql`settings || '{"demoSeeded": true}'::jsonb` })
  .where('id', '=', actor.tenantId)
  .execute();
console.log(`[seed] ${ids.length} items ingested and processed`);
await close();

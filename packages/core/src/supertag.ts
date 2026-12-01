/**
 * Supertags (entity types, like Tana's supertags): a user-editable type that turns any node into
 * an instance with typed fields. Definitions are `node(type='supertag')` rows; applying one is a
 * `has_supertag` edge; field values live in `node_field` under the field's key. This module holds
 * the pure parts: field types, value coercion, inheritance resolution and the built-in seed.
 */
import { parseAmount } from './fields.js';
import type { Locale } from './locale.js';

export const FIELD_TYPES = ['text', 'number', 'money', 'date', 'person', 'org', 'node', 'select', 'checkbox', 'url'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** The typed `node_field` column a field type is stored in (invariant 6). */
export type ValueColumn = 'text' | 'num' | 'date' | 'node' | 'bool';
export function valueColumn(type: FieldType): ValueColumn {
  switch (type) {
    case 'number':
    case 'money':
      return 'num';
    case 'date':
      return 'date';
    case 'person':
    case 'org':
    case 'node':
      return 'node';
    case 'checkbox':
      return 'bool';
    default:
      return 'text';
  }
}

export const isRefType = (t: FieldType) => t === 'person' || t === 'org' || t === 'node';

export interface SupertagField {
  key: string;
  label: string;
  type: FieldType;
  /** Choices for `select`. */
  options?: string[];
  required?: boolean;
}

export interface SupertagDef {
  id: string;
  key: string;
  name: string;
  icon?: string | null;
  color?: string | null;
  parentId?: string | null;
  builtin: boolean;
  hidden?: boolean;
  /** Own fields in display order (inherited ones come from `resolveFields`). */
  fields: SupertagField[];
  /** Built-ins only: the pipeline suggests this supertag for documents of this doc_type. */
  docType?: string | null;
  /** Built-ins only: every node of this type is an instance (intrinsic, never a guess). */
  nodeType?: string | null;
}

export const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

/** "Kennzeichen (Auto)" → "kennzeichen_auto"; German umlauts are spelled out. */
export function slugKey(label: string): string {
  const s = label
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return /^[a-z]/.test(s) ? s : `f_${s}`.slice(0, 40);
}

/** Ids of `id` and every supertag that extends it (directly or transitively). */
export function descendants(defs: SupertagDef[], id: string): string[] {
  const out = [id];
  for (let i = 0; i < out.length; i++) for (const d of defs) if (d.parentId === out[i] && !out.includes(d.id)) out.push(d.id);
  return out;
}

/** Ancestors from the root down to (and including) `id`; a cycle or missing parent stops the walk. */
export function lineage(defs: SupertagDef[], id: string): SupertagDef[] {
  const byId = new Map(defs.map((d) => [d.id, d]));
  const chain: SupertagDef[] = [];
  for (let d = byId.get(id); d && !chain.includes(d); d = d.parentId ? byId.get(d.parentId) : undefined) chain.unshift(d);
  return chain;
}

export interface ResolvedField extends SupertagField {
  /** The supertag that declares the field (the instance's own or an ancestor). */
  from: string;
}

/** Effective fields: inherited first (root → leaf), a re-declared key keeps its place but takes the child's definition. */
export function resolveFields(defs: SupertagDef[], id: string): ResolvedField[] {
  const out: ResolvedField[] = [];
  for (const d of lineage(defs, id)) {
    for (const f of d.fields) {
      const at = out.findIndex((x) => x.key === f.key);
      const r = { ...f, from: d.id };
      if (at >= 0) out[at] = r;
      else out.push(r);
    }
  }
  return out;
}

/** Tenant-wide type per field key: one key is one `node_field` column everywhere. */
export function fieldTypes(defs: SupertagDef[]): Map<string, FieldType> {
  const m = new Map<string, FieldType>();
  for (const d of defs) for (const f of d.fields) if (!m.has(f.key)) m.set(f.key, f.type);
  return m;
}

export interface DefinitionInput {
  key: string;
  name: string;
  parentId?: string | null;
  fields: SupertagField[];
}

/** Problems with a definition, given all others (excluding its own previous version). Empty = valid. */
export function validateDefinition(input: DefinitionInput & { id?: string }, others: SupertagDef[]): string[] {
  const errors: string[] = [];
  if (!KEY_RE.test(input.key)) errors.push(`invalid key "${input.key}"`);
  if (!input.name.trim()) errors.push('name is required');
  if (others.some((o) => o.key === input.key)) errors.push(`key "${input.key}" is taken`);
  if (input.parentId) {
    // `others` lacks this definition, so a walk up from the parent stops right below it on a cycle.
    if (input.id && (input.parentId === input.id || lineage(others, input.parentId)[0]?.parentId === input.id)) errors.push('parent would create a cycle');
    else if (!others.some((o) => o.id === input.parentId)) errors.push('unknown parent');
  }
  const seen = new Set<string>();
  const types = fieldTypes(others);
  for (const f of input.fields) {
    if (!KEY_RE.test(f.key)) errors.push(`invalid field key "${f.key}"`);
    if (seen.has(f.key)) errors.push(`duplicate field "${f.key}"`);
    seen.add(f.key);
    if (!f.label.trim()) errors.push(`field "${f.key}" needs a label`);
    if (!FIELD_TYPES.includes(f.type)) errors.push(`field "${f.key}" has unknown type "${f.type}"`);
    if (f.type === 'select' && !f.options?.length) errors.push(`select field "${f.key}" needs options`);
    const existing = types.get(f.key);
    if (existing && valueColumn(existing) !== valueColumn(f.type)) {
      errors.push(`field "${f.key}" is already a ${existing} field elsewhere`);
    }
  }
  return errors;
}

/** A field value ready for `node_field` (exactly one column set). */
export type FieldValue = { text: string } | { num: number } | { date: string } | { node: string } | { bool: boolean };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Coerces raw input (UI or agent) into the field's column, or returns an error string.
 * Ref fields take `{ id }` for a linked node or a plain string for a not-yet-linked name.
 */
export function coerceValue(field: Pick<SupertagField, 'type' | 'options'>, raw: unknown): FieldValue | string {
  switch (field.type) {
    case 'number':
    case 'money': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? (field.type === 'money' ? parseAmount(raw.trim()) : Number(raw.trim().replace(',', '.'))) : NaN;
      return n !== null && Number.isFinite(n) && !(typeof raw === 'string' && !raw.trim()) ? { num: n } : 'not a number';
    }
    case 'date': {
      const s = typeof raw === 'string' ? raw.trim() : '';
      const de = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
      const iso = de ? `${de[3]}-${de[2]!.padStart(2, '0')}-${de[1]!.padStart(2, '0')}` : s.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return 'not a date (YYYY-MM-DD)';
      const d = new Date(`${iso}T00:00:00Z`);
      return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? 'not a date (YYYY-MM-DD)' : { date: iso };
    }
    case 'checkbox':
      if (typeof raw === 'boolean') return { bool: raw };
      if (raw === 'true' || raw === 'false') return { bool: raw === 'true' };
      return 'not true/false';
    case 'person':
    case 'org':
    case 'node': {
      if (raw && typeof raw === 'object' && 'id' in raw && typeof raw.id === 'string' && UUID_RE.test(raw.id)) return { node: raw.id };
      return typeof raw === 'string' && raw.trim() ? { text: raw.trim().slice(0, 500) } : 'expected { id } or a name';
    }
    case 'url': {
      const s = typeof raw === 'string' ? raw.trim() : '';
      try {
        const u = new URL(s);
        return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:' ? { text: s } : 'only http(s) and mailto links';
      } catch {
        return 'not a URL';
      }
    }
    case 'select':
      return typeof raw === 'string' && field.options?.includes(raw) ? { text: raw } : `one of: ${(field.options ?? []).join(', ')}`;
    default: {
      const s = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' ? String(raw) : '';
      return s ? { text: s.slice(0, 2000) } : 'empty text';
    }
  }
}

/** A stored `node_field` row as far as choosing the shown value is concerned. */
export interface FieldRow {
  key: string;
  review: string;
  origin: string;
  confidence: number;
}

/** The value a field shows: user decisions first, then the most confident machine value; rejected never. */
export function pickBest<R extends FieldRow>(rows: R[]): Map<string, R> {
  const rank = (r: R) => (r.review === 'corrected' || r.origin === 'user' ? 3 : r.review === 'confirmed' ? 2 : 1);
  const best = new Map<string, R>();
  for (const r of rows) {
    if (r.review === 'rejected') continue;
    const cur = best.get(r.key);
    if (!cur || rank(r) > rank(cur) || (rank(r) === rank(cur) && r.confidence > cur.confidence)) best.set(r.key, r);
  }
  return best;
}

// ---- built-ins ------------------------------------------------------------------------------

type L = { de: string; en: string };
interface BuiltinField extends Omit<SupertagField, 'label'> {
  label: L;
}
export interface BuiltinSupertag {
  key: string;
  name: L;
  icon: string;
  color: string;
  parent?: string;
  docType?: string;
  nodeType?: string;
  fields: BuiltinField[];
}

const f = (key: string, de: string, en: string, type: FieldType, options?: string[]): BuiltinField => ({ key, label: { de, en }, type, ...(options ? { options } : {}) });

/**
 * Seeded per tenant; field keys are the ones the pipeline already extracts (design doc §5.6), so
 * existing facts show up as supertag fields at once. Editable and hideable, never deletable.
 */
export const BUILTIN_SUPERTAGS: BuiltinSupertag[] = [
  {
    key: 'invoice', name: { de: 'Rechnung', en: 'Invoice' }, icon: '🧾', color: 'amber', docType: 'invoice',
    fields: [
      f('issuer', 'Aussteller', 'Issuer', 'org'), f('invoice_no', 'Rechnungsnummer', 'Invoice no.', 'text'), f('due_date', 'Fällig am', 'Due', 'date'),
      f('amount_gross', 'Betrag', 'Amount', 'money'), f('iban', 'IBAN', 'IBAN', 'text'), f('customer_no', 'Kundennummer', 'Customer no.', 'text'),
    ],
  },
  {
    key: 'contract', name: { de: 'Vertrag', en: 'Contract' }, icon: '📄', color: 'blue', docType: 'contract',
    fields: [
      f('contract_no', 'Vertragsnummer', 'Contract no.', 'text'), f('contract_start', 'Beginn', 'Start', 'date'), f('contract_end', 'Ende', 'End', 'date'),
      f('notice_period', 'Kündigungsfrist', 'Notice period', 'text'), f('cancel_by', 'Kündigen bis', 'Cancel by', 'date'), f('monthly_cost', 'Kosten / Monat', 'Cost / month', 'money'),
    ],
  },
  {
    key: 'policy', name: { de: 'Versicherung', en: 'Insurance' }, icon: '🛡️', color: 'teal', parent: 'contract', docType: 'policy',
    fields: [f('insurer', 'Versicherer', 'Insurer', 'org'), f('policy_no', 'Versicherungsnummer', 'Policy no.', 'text'), f('premium', 'Beitrag', 'Premium', 'money')],
  },
  {
    key: 'payslip', name: { de: 'Lohnabrechnung', en: 'Payslip' }, icon: '💶', color: 'green', docType: 'payslip',
    fields: [f('employer', 'Arbeitgeber', 'Employer', 'org'), f('period', 'Zeitraum', 'Period', 'text'), f('gross', 'Brutto', 'Gross', 'money'), f('net', 'Netto', 'Net', 'money')],
  },
  {
    key: 'authority_letter', name: { de: 'Behördenschreiben', en: 'Official letter' }, icon: '🏛️', color: 'slate', docType: 'authority_letter',
    fields: [f('authority', 'Behörde', 'Authority', 'org'), f('file_ref', 'Aktenzeichen', 'File ref.', 'text'), f('response_deadline', 'Frist', 'Deadline', 'date')],
  },
  { key: 'person', name: { de: 'Person', en: 'Person' }, icon: '👤', color: 'violet', nodeType: 'person', fields: [f('email', 'E-Mail', 'E-mail', 'text'), f('phone', 'Telefon', 'Phone', 'text'), f('birthday', 'Geburtstag', 'Birthday', 'date')] },
  { key: 'org', name: { de: 'Organisation', en: 'Organisation' }, icon: '🏢', color: 'indigo', nodeType: 'org', fields: [f('website', 'Website', 'Website', 'url'), f('customer_no', 'Kundennummer', 'Customer no.', 'text')] },
  { key: 'event', name: { de: 'Termin', en: 'Appointment' }, icon: '📅', color: 'sky', nodeType: 'event', fields: [f('location', 'Ort', 'Location', 'text')] },
  { key: 'task', name: { de: 'Aufgabe', en: 'Task' }, icon: '✅', color: 'lime', nodeType: 'task', fields: [f('assignee', 'Zuständig', 'Assignee', 'person')] },
  { key: 'case', name: { de: 'Vorgang', en: 'Case' }, icon: '🗂️', color: 'orange', nodeType: 'case', fields: [f('file_ref', 'Aktenzeichen', 'File ref.', 'text')] },
  {
    key: 'project', name: { de: 'Projekt', en: 'Project' }, icon: '🚀', color: 'pink',
    fields: [f('status', 'Status', 'Status', 'select', ['geplant', 'aktiv', 'pausiert', 'erledigt']), f('start', 'Start', 'Start', 'date'), f('deadline', 'Deadline', 'Deadline', 'date'), f('owner', 'Verantwortlich', 'Owner', 'person')],
  },
  {
    key: 'car', name: { de: 'Auto', en: 'Car' }, icon: '🚗', color: 'red',
    fields: [f('license_plate', 'Kennzeichen', 'Licence plate', 'text'), f('model', 'Modell', 'Model', 'text'), f('first_registration', 'Erstzulassung', 'First registration', 'date'), f('inspection_due', 'Nächste HU', 'Next inspection', 'date'), f('insurer', 'Versicherer', 'Insurer', 'org')],
  },
  {
    key: 'home', name: { de: 'Wohnung', en: 'Home' }, icon: '🏠', color: 'brown',
    fields: [f('address', 'Adresse', 'Address', 'text'), f('landlord', 'Vermieter', 'Landlord', 'person'), f('rent', 'Miete', 'Rent', 'money'), f('move_in', 'Einzug', 'Move-in', 'date')],
  },
];

/** The stored (German) definition of a built-in; labels are localised on read when unchanged. */
export function builtinDefinition(b: BuiltinSupertag): { name: string; fields: SupertagField[] } {
  return { name: b.name.de, fields: b.fields.map((x) => ({ ...x, label: x.label.de })) };
}

/** Shows built-in names/labels in the reader's language unless the user renamed them. */
export function localizeSupertag<D extends Pick<SupertagDef, 'key' | 'name' | 'builtin'> & { fields: SupertagField[] }>(d: D, locale: Locale): D {
  const b = d.builtin ? BUILTIN_SUPERTAGS.find((x) => x.key === d.key) : undefined;
  if (!b || locale === 'de') return d;
  return {
    ...d,
    name: d.name === b.name.de ? b.name.en : d.name,
    fields: d.fields.map((x) => {
      const bf = b.fields.find((y) => y.key === x.key);
      return bf && x.label === bf.label.de ? { ...x, label: bf.label.en } : x;
    }),
  };
}

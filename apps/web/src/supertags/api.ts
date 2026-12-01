import { jsonBody, request } from '../api';

/** Client for the supertag endpoints (design doc §16i). */

export const FIELD_TYPES = ['text', 'number', 'money', 'date', 'person', 'org', 'node', 'select', 'checkbox', 'url'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface StField {
  key: string;
  label: string;
  type: FieldType;
  options?: string[];
  required?: boolean;
}
export interface ResolvedStField extends StField {
  /** The supertag declaring it (own or an ancestor). */
  from: string;
}

export interface Supertag {
  id: string;
  key: string;
  name: string;
  icon: string | null;
  color: string | null;
  parentId: string | null;
  builtin: boolean;
  hidden: boolean;
  docType: string | null;
  nodeType: string | null;
  fields: StField[];
  allFields: ResolvedStField[];
  count?: number;
}

export type RefValue = { id: string; title: string | null; type: string | null };
export type StValue = string | number | boolean | RefValue | null;
export interface FieldValueView {
  fieldId: string;
  value: StValue;
  origin: string;
  review: string;
  confidence: number;
}

export interface NodeSupertag {
  id: string;
  key: string;
  name: string;
  icon: string | null;
  color: string | null;
  builtin: boolean;
  intrinsic: boolean;
  edge: { id: string; origin: string; review: string; confidence: number } | null;
  fields: Array<ResolvedStField & { value: FieldValueView | null }>;
}

export type FilterOp = 'eq' | 'contains' | 'gt' | 'lt' | 'empty' | 'set';
export interface InstanceFilter {
  key: string;
  op: FilterOp;
  value?: unknown;
}

export interface Instances {
  supertag: { id: string; key: string; name: string; icon: string | null; color: string | null };
  columns: ResolvedStField[];
  total: number;
  offset: number;
  rows: Array<{
    node: { id: string; type: string; title: string | null; occurredAt: string | null };
    via: { supertagId: string; origin: string; review: string } | null;
    values: Record<string, FieldValueView | null>;
  }>;
}

export type DefinitionInput = { name: string; icon?: string | null; color?: string | null; parentId?: string | null; fields?: StField[]; hidden?: boolean };

export const stApi = {
  list: (hidden = false) => request<Supertag[]>(`/api/supertags${hidden ? '?hidden=1' : ''}`),
  get: (id: string) => request<Supertag>(`/api/supertags/${id}`),
  create: (input: DefinitionInput) => request<{ id: string }>('/api/supertags', { method: 'POST', ...jsonBody(input) }),
  update: (id: string, patch: Partial<DefinitionInput>) => request<{ ok: true }>(`/api/supertags/${id}`, { method: 'PATCH', ...jsonBody(patch) }),
  remove: (id: string) => request<{ ok: true }>(`/api/supertags/${id}`, { method: 'DELETE' }),
  instances: (id: string, q: { sort?: string; dir?: 'asc' | 'desc'; q?: string; filters?: InstanceFilter[]; limit?: number; offset?: number }) => {
    const p = new URLSearchParams();
    if (q.sort) p.set('sort', q.sort);
    if (q.dir) p.set('dir', q.dir);
    if (q.q) p.set('q', q.q);
    if (q.filters?.length) p.set('filter', JSON.stringify(q.filters));
    if (q.limit) p.set('limit', String(q.limit));
    if (q.offset) p.set('offset', String(q.offset));
    return request<Instances>(`/api/supertags/${id}/instances?${p}`);
  },
  ofNode: (nodeId: string) => request<NodeSupertag[]>(`/api/nodes/${nodeId}/supertags`),
  apply: (nodeId: string, supertagId: string) => request<{ status: string }>(`/api/nodes/${nodeId}/supertags/${supertagId}`, { method: 'PUT' }),
  unapply: (nodeId: string, supertagId: string) => request<{ ok: true }>(`/api/nodes/${nodeId}/supertags/${supertagId}`, { method: 'DELETE' }),
  setField: (nodeId: string, key: string, value: unknown) => request<{ status: string }>(`/api/nodes/${nodeId}/fields/${key}`, { method: 'PUT', ...jsonBody({ value }) }),
  clearField: (nodeId: string, key: string) => request<{ ok: true }>(`/api/nodes/${nodeId}/fields/${key}`, { method: 'DELETE' }),
};

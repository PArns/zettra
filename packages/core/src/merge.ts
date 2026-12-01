/**
 * Decides how a fresh pipeline result is merged into what is already stored, so that user
 * decisions survive re-runs (invariants 4 + 5). Pure; the server executes the plan.
 */

import { isUserDecided, type ReviewState } from './model.js';

export interface ExistingFact {
  id: string;
  /** Identity of the fact, e.g. `${kind}:${dst}` for edges or `${key}=${value}` for fields. */
  identity: string;
  /** Grouping key that a new proposal may replace, e.g. the edge kind or the field key. */
  slot: string;
  review: ReviewState;
  origin: string;
}

export interface ProposedFact {
  identity: string;
  slot: string;
}

export interface MergePlan<P extends ProposedFact> {
  insert: P[];
  /** Existing machine facts refreshed by the proposal (confidence / evidence update). */
  update: Array<{ id: string; proposal: P }>;
  /** Unreviewed machine facts no longer supported by the new run. */
  remove: string[];
  /** Proposals dropped because the user rejected them before. */
  suppressed: P[];
}

export function planMerge<P extends ProposedFact>(
  existing: ExistingFact[],
  proposed: P[],
  options: { managedSlots: string[] },
): MergePlan<P> {
  const managed = new Set(options.managedSlots);
  const byIdentity = new Map(existing.map((e) => [e.identity, e]));
  const proposedIds = new Set(proposed.map((p) => p.identity));
  // A slot the user filled by hand is not overridden by new machine guesses.
  const userSlots = new Set(
    existing.filter((e) => e.origin === 'user' || e.review === 'corrected').map((e) => e.slot),
  );

  const plan: MergePlan<P> = { insert: [], update: [], remove: [], suppressed: [] };
  for (const p of proposed) {
    const current = byIdentity.get(p.identity);
    if (current) {
      if (current.review === 'rejected') plan.suppressed.push(p);
      else if (!isUserDecided(current.review) && current.origin !== 'user') {
        plan.update.push({ id: current.id, proposal: p });
      }
      // confirmed / corrected / user-made: keep as is.
      continue;
    }
    if (userSlots.has(p.slot) && isSingleValuedSlot(p.slot)) {
      plan.suppressed.push(p);
      continue;
    }
    plan.insert.push(p);
  }
  for (const e of existing) {
    if (!managed.has(e.slot)) continue;
    // Agent proposals wait for the user's review; a pipeline re-run does not withdraw them.
    if (e.review !== 'unreviewed' || e.origin === 'user' || e.origin === 'connector' || e.origin === 'agent') continue;
    if (!proposedIds.has(e.identity)) plan.remove.push(e.id);
  }
  return plan;
}

/** Slots that hold exactly one value per node; multi-valued slots (tags, topics) accumulate. */
const MULTI_VALUED = new Set(['tagged_with', 'about_topic', 'mentions', 'related', 'in_case', 'iban', 'has_supertag']);
export function isSingleValuedSlot(slot: string): boolean {
  return !MULTI_VALUED.has(slot);
}

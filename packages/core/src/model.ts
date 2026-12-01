/**
 * Shared vocabulary of the Zettra data model (design doc §5).
 * Values are persisted as plain text in Postgres; keep these lists append-only.
 */

export const NODE_TYPES = [
  'document',
  'page',
  'email',
  'thread',
  'event',
  'transcript',
  'person',
  'org',
  'place',
  'tag',
  'topic',
  'case',
  'task',
  'reminder',
  'canvas',
  'note',
  'collection',
  'domain',
  'supertag',
] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export const EDGE_KINDS = [
  'tagged_with',
  'about_topic',
  'in_case',
  'mentions',
  'attachment_of',
  'reply_to',
  'part_of',
  'same_entity',
  'related',
  'follows_up',
  'invoice_for',
  'transcript_of',
  'embedded_in',
  'annotates',
  'derived_from',
  'participant',
  'sender',
  'recipient',
  'due_for',
  'child_of',
  'in_domain',
  'notes_of',
  'invitation_for',
  'has_supertag',
] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

/** Who produced a fact. `heuristic` = deterministic rules without a model. */
export const ORIGINS = ['user', 'rule', 'heuristic', 'model', 'connector', 'agent'] as const;
export type Origin = (typeof ORIGINS)[number];

/**
 * Review lifecycle — "automatic first, correct later" (design doc §5.3).
 * Machine output starts as `unreviewed` and is immediately active.
 */
export const REVIEW_STATES = ['unreviewed', 'confirmed', 'corrected', 'rejected'] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];

export const NODE_STATUSES = ['ingesting', 'ready', 'failed'] as const;
export type NodeStatus = (typeof NODE_STATUSES)[number];

export const FEEDBACK_VERDICTS = ['correct', 'wrong', 'partial'] as const;
export type FeedbackVerdict = (typeof FEEDBACK_VERDICTS)[number];

/** Rough content class of an ingested file, decides the extraction path. */
export const CONTENT_KINDS = [
  'pdf',
  'archive',
  'image',
  'audio',
  'video',
  'email',
  'text',
  'html',
  'office',
  'calendar',
  'unknown',
] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];

/** A review state that a later pipeline run must never touch (invariant 5). */
export function isUserDecided(review: ReviewState): boolean {
  return review === 'confirmed' || review === 'corrected' || review === 'rejected';
}

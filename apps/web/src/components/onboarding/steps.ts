/**
 * The setup assistant's steps and the rules for opening and resuming it. Pure, so it is unit-tested.
 * SPEC-GAP: reminder preferences (what to be reminded of, how far ahead) get a step here once such
 * settings exist; today reminders follow the due dates on each entry.
 */
export const STEPS = ['hello', 'domains', 'about', 'connect', 'ai', 'docs', 'tour'] as const;
export type StepKey = (typeof STEPS)[number];

/** Where to start: the saved step when it still exists, else the first. */
export function resumeIndex(saved: string | null | undefined): number {
  return Math.max(0, STEPS.indexOf(saved as StepKey));
}

/** The next index in `dir`, kept inside the steps. */
export function move(index: number, dir: 1 | -1): number {
  return Math.min(STEPS.length - 1, Math.max(0, index + dir));
}

/**
 * Opens by itself once after the first sign-in (per person). Without login there is no person,
 * so it follows the shared domain onboarding instead.
 */
export function shouldOpen(s: { authEnabled: boolean; user: { onboardedAt?: string | null } | null; domainsDone: boolean | undefined }): boolean {
  if (s.authEnabled) return !!s.user && !s.user.onboardedAt;
  return s.domainsDone === false;
}

/** "Continue" while a step is saved (put aside midway), "open again" once finished. */
export function reopenMode(user: { onboardingStep?: string | null } | null | undefined): 'continue' | 'again' {
  return user?.onboardingStep && resumeIndex(user.onboardingStep) > 0 ? 'continue' : 'again';
}

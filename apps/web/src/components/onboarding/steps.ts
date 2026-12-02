/** The setup assistant's steps and the rules for opening and resuming it. Pure, so it is unit-tested. */
export const STEPS = ['hello', 'domains', 'about', 'connect', 'reminders', 'ai', 'docs', 'tour'] as const;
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

const RESUME_KEY = 'zettra:setup-resume';

/** Before leaving for Google's sign-in from the assistant: reopen it at the connect step on return. */
export function markSetupResume(): void {
  try {
    sessionStorage.setItem(RESUME_KEY, 'connect');
  } catch {
    /* storage blocked: the assistant just stays closed */
  }
}

/**
 * Back from Google's redirect (`?google=connected|error`) with the assistant open before: the step
 * to reopen at, once (the marker is consumed). Null otherwise.
 */
export function takeSetupResume(search: string, storage: Pick<Storage, 'getItem' | 'removeItem'> | undefined = globalThis.sessionStorage): number | null {
  try {
    const step = storage?.getItem(RESUME_KEY);
    if (!step || !new URLSearchParams(search).has('google')) return null;
    storage!.removeItem(RESUME_KEY);
    return resumeIndex(step);
  } catch {
    return null;
  }
}

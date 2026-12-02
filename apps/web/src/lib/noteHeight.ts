/** The quick note's writing box: the person drags its height, it is remembered per browser. */
export const NOTE_HEIGHT = { min: 120, initial: 148, step: 24 } as const;
const KEY = 'zettra.quickNoteHeight';

/** Keeps a height inside the box limits; the top limit leaves room for the sheet's other rows. */
export function clampHeight(px: number, viewport: number): number {
  const max = Math.max(NOTE_HEIGHT.min, Math.round(viewport * 0.6));
  return Math.round(Math.min(max, Math.max(NOTE_HEIGHT.min, px)));
}

export function loadHeight(): number {
  try {
    const v = Number(localStorage.getItem(KEY));
    return v > 0 ? v : NOTE_HEIGHT.initial;
  } catch {
    return NOTE_HEIGHT.initial;
  }
}

export function saveHeight(px: number): void {
  try {
    localStorage.setItem(KEY, String(px));
  } catch {
    /* private window: the height is just not remembered */
  }
}

/** The server's minimum (`MIN_PASSWORD` in services/auth.ts). */
export const MIN_PASSWORD = 10;

/**
 * A rough strength hint for a new password: 0 = too short (the server refuses it), 1 weak … 4 strong.
 * Length counts most; mixing letter case, digits and symbols adds one step. Only a hint, never a gate.
 */
export function passwordStrength(pw: string): 0 | 1 | 2 | 3 | 4 {
  if (pw.length < MIN_PASSWORD) return 0;
  // "aaaaaaaaaa", "1212121212": few distinct characters stay weak, however long.
  if (new Set(pw.toLowerCase()).size < 5) return 1;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  const score = 1 + (pw.length >= 14 ? 1 : 0) + (pw.length >= 20 ? 1 : 0) + (classes >= 3 ? 1 : 0);
  return Math.min(4, score) as 1 | 2 | 3 | 4;
}

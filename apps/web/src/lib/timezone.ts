/** IANA zones the browser knows (for the zone pickers). */
export function allZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return [];
  }
}

export const browserZone = (): string | undefined => Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;

/**
 * What an entry in a zone picker means: 'auto' (the automatic choice, when offered), a known zone
 * (case-insensitive, spaces for underscores), or undefined — not a zone, keep the previous value.
 */
export function parseZone(text: string, zones: readonly string[], autoLabel?: string): string | undefined {
  const q = text.trim();
  if (autoLabel && q === autoLabel) return 'auto';
  const norm = (z: string) => z.toLowerCase().replace(/[\s_]+/g, '_');
  return zones.find((z) => norm(z) === norm(q));
}

/** "Europe/Berlin" → "Europe/Berlin (UTC+1)", the offset at `at`. */
export function zoneLabel(zone: string, at = new Date()): string {
  try {
    const off = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value;
    return off ? `${zone} (${off.replace('GMT', 'UTC')})` : zone;
  } catch {
    return zone;
  }
}

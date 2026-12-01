/**
 * Where the user came from, for breadcrumbs that follow the real path ("Themen › Auto › …")
 * instead of a fixed "Briefkasten › Dokument". The shell records each route change.
 */
let current: string | null = null;
let previous: string | null = null;

export function recordPath(path: string) {
  if (path === current) return;
  previous = current;
  current = path;
}

/** The route before the current one (pathname plus search), or null on a fresh load. */
export function previousPath(): string | null {
  return previous;
}

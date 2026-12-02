import { useSyncExternalStore } from 'react';

/** Chrome/Edge's install prompt event (not in the DOM typings). */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const standalone = () =>
  typeof window !== 'undefined' &&
  (window.matchMedia?.('(display-mode: standalone)').matches || window.matchMedia?.('(display-mode: window-controls-overlay)').matches || (navigator as { standalone?: boolean }).standalone === true);

// Safari has no install prompt; it installs from its own menus (home screen on iOS, Dock on macOS).
const safari = () => typeof navigator !== 'undefined' && /^((?!chrome|chromium|crios|fxios|edg|android).)*safari/i.test(navigator.userAgent);

// The prompt fires early, often before React mounts: catch it at module load.
let deferred: InstallPromptEvent | null = null;
let installed = standalone();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    emit();
  });
}

export type InstallKind = 'prompt' | 'safari' | null;
const kind = (): InstallKind => (installed ? null : deferred ? 'prompt' : safari() ? 'safari' : null);

/** How Zettra can be installed here: Chrome/Edge's prompt, a Safari hint, or not at all (installed, unsupported). */
export function useInstall(): { kind: InstallKind; prompt: () => Promise<void> } {
  const k = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    kind,
    () => null,
  );
  return {
    kind: k,
    prompt: async () => {
      const e = deferred;
      if (!e) return;
      deferred = null; // the event can prompt only once
      emit();
      await e.prompt();
    },
  };
}

/**
 * Registers the service worker (production build only) and calls `onUpdate` when a new version
 * waits; `apply` from the callback activates it and reloads the page.
 */
export function registerServiceWorker(onUpdate: (apply: () => void) => void) {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const offer = (waiting: ServiceWorker) =>
    onUpdate(() => {
      navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
      waiting.postMessage('skip-waiting');
    });
  void navigator.serviceWorker.register('/sw.js', { scope: '/' }).then((reg) => {
    if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const next = reg.installing;
      // The first install has no controller yet: that is not an update.
      next?.addEventListener('statechange', () => next.state === 'installed' && navigator.serviceWorker.controller && offer(next));
    });
    // An app window can stay open for days without a navigation: look for a release hourly.
    setInterval(() => void reg.update().catch(() => undefined), 3600_000);
  });
}

/** Title, text and link from the share sheet as one note text (apps often repeat the link in the text). */
export function sharedText({ title = '', text = '', url = '' }: { title?: string; text?: string; url?: string }): string {
  const parts = [title.trim(), text.trim()].filter(Boolean);
  if (url.trim() && !parts.some((p) => p.includes(url.trim()))) parts.push(url.trim());
  return parts.join('\n\n');
}

/** What the service worker parked from the share sheet (and clears it), or null. */
export async function takeShared(): Promise<{ text: string; files: File[] } | null> {
  if (!('caches' in window) || !(await caches.has('zettra-share'))) return null;
  const cache = await caches.open('zettra-share');
  const meta = await cache.match('/share/meta');
  if (!meta) return null;
  const files: File[] = [];
  for (const req of await cache.keys()) {
    if (!new URL(req.url).pathname.startsWith('/share/file/')) continue;
    const res = await cache.match(req);
    if (!res) continue;
    const name = decodeURIComponent(res.headers.get('x-name') ?? '') || 'shared';
    files.push(new File([await res.blob()], name, { type: res.headers.get('content-type') ?? '' }));
  }
  const text = sharedText(await meta.json());
  await caches.delete('zettra-share');
  return { text, files };
}

/** Files handed over by the OS ("Öffnen mit Zettra", manifest file_handlers); Chromium desktop only. */
export function onLaunchFiles(take: (files: File[]) => void) {
  const queue = (window as { launchQueue?: { setConsumer: (c: (p: { files?: FileSystemFileHandle[] }) => void) => void } }).launchQueue;
  queue?.setConsumer(async (params) => {
    if (!params.files?.length) return;
    take(await Promise.all(params.files.map((h) => h.getFile())));
  });
}

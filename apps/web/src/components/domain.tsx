import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { api, type Domain } from '../api';

interface DomainState {
  /** Selected domain key, or 'all'. */
  domain: string;
  setDomain: (key: string) => void;
  domains: Domain[];
}

const Ctx = createContext<DomainState>({ domain: 'all', setDomain: () => {}, domains: [] });

const STORAGE_KEY = 'zettra.domain';

function readStored(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? 'all';
  } catch {
    return 'all';
  }
}

/** The active life domain (Privat / Arbeit / …) filters the whole workspace. */
export function DomainProvider({ children }: { children: ReactNode }) {
  const [domain, setDomainState] = useState(readStored);
  const q = useQuery({ queryKey: ['domains'], queryFn: api.domains, refetchInterval: 30_000 });
  const setDomain = (key: string) => {
    setDomainState(key);
    try {
      localStorage.setItem(STORAGE_KEY, key);
    } catch {
      /* private mode */
    }
  };
  // Default domain (Privat) first, then in creation order.
  const domains = [...(q.data ?? [])].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  const valid = domain === 'all' || domains.length === 0 || domains.some((d) => d.key === domain) ? domain : 'all';
  return <Ctx.Provider value={{ domain: valid, setDomain, domains }}>{children}</Ctx.Provider>;
}

export const useDomain = () => useContext(Ctx);

/**
 * Colour per domain for chips and dots, in park.fan's badge tones: dark enough that white text on
 * it clears 4.5 : 1, the brand blue and green for the two main domains.
 */
export function domainColor(key: string): string {
  const palette: Record<string, string> = {
    privat: 'oklch(0.52 0.15 150)',
    arbeit: 'oklch(0.5 0.13 241)',
    verein: 'oklch(0.53 0.15 62)',
    familie: 'oklch(0.52 0.19 350)',
    nebenjob: 'oklch(0.5 0.1 200)',
    ehrenamt: 'oklch(0.54 0.18 40)',
  };
  if (palette[key]) return palette[key]!;
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `oklch(0.52 0.14 ${h})`;
}

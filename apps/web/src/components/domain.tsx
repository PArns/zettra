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
 * Colour per domain, from Zettra's ink palette: deep enough that white text on it stays readable.
 * Privat is jade, Arbeit indigo, Verein terracotta.
 */
export function domainColor(key: string): string {
  const palette: Record<string, string> = {
    privat: 'oklch(0.52 0.11 165)',
    arbeit: 'oklch(0.48 0.18 274)',
    verein: 'oklch(0.55 0.15 42)',
    familie: 'oklch(0.53 0.16 355)',
    nebenjob: 'oklch(0.5 0.09 215)',
    ehrenamt: 'oklch(0.56 0.12 78)',
  };
  if (palette[key]) return palette[key]!;
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `oklch(0.52 0.12 ${h})`;
}

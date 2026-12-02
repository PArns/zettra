import { describe, expect, it } from 'vitest';
import { STEPS, move, reopenMode, resumeIndex, shouldOpen, takeSetupResume } from './steps';

describe('setup assistant steps', () => {
  it('resumes at the saved step, or at the start for unknown or missing steps', () => {
    expect(resumeIndex('about')).toBe(STEPS.indexOf('about'));
    expect(resumeIndex(null)).toBe(0);
    expect(resumeIndex('reminders')).toBe(4);
    expect(resumeIndex('gone')).toBe(0);
  });

  it('moves one step and stays inside the range', () => {
    expect(move(0, -1)).toBe(0);
    expect(move(0, 1)).toBe(1);
    expect(move(STEPS.length - 1, 1)).toBe(STEPS.length - 1);
  });

  it('opens once per person after the first sign-in; without login it follows the domain onboarding', () => {
    expect(shouldOpen({ authEnabled: true, user: { onboardedAt: null }, domainsDone: true })).toBe(true);
    expect(shouldOpen({ authEnabled: true, user: { onboardedAt: '2026-12-02T10:00:00Z' }, domainsDone: false })).toBe(false);
    expect(shouldOpen({ authEnabled: true, user: null, domainsDone: false })).toBe(false);
    expect(shouldOpen({ authEnabled: false, user: null, domainsDone: false })).toBe(true);
    expect(shouldOpen({ authEnabled: false, user: null, domainsDone: undefined })).toBe(false);
  });

  it('offers "continue" only when put aside midway', () => {
    expect(reopenMode({ onboardingStep: 'connect' })).toBe('continue');
    expect(reopenMode({ onboardingStep: 'hello' })).toBe('again');
    expect(reopenMode({ onboardingStep: null })).toBe('again');
    expect(reopenMode(null)).toBe('again');
  });
});

describe('setup assistant after the Google redirect', () => {
  const store = (v: string | null) => {
    const m = new Map(v ? [['zettra:setup-resume', v]] : []);
    return { getItem: (k: string) => m.get(k) ?? null, removeItem: (k: string) => void m.delete(k), m };
  };
  it('reopens at the connect step once, only when coming back from Google', () => {
    const s = store('connect');
    expect(takeSetupResume('?tab=x', s)).toBeNull();
    expect(s.m.size).toBe(1);
    expect(takeSetupResume('?google=connected', s)).toBe(STEPS.indexOf('connect'));
    expect(takeSetupResume('?google=connected', s)).toBeNull();
    expect(takeSetupResume('?google=error&message=x', store('connect'))).toBe(STEPS.indexOf('connect'));
    expect(takeSetupResume('?google=connected', store(null))).toBeNull();
    expect(takeSetupResume('?google=connected', undefined)).toBeNull();
  });
});

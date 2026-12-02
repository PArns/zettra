import { useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { useCallback, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, api, type Feature } from '../api';
import { intlLocale, t, useT } from '../i18n';
import { formatNumber } from '../lib/format';
import { formatBytes } from '../lib/quota';
import { PageHeader, useToast } from './ui';

/** The signed-in person's features (from their group) and their usage against the limits. */
export function useMe() {
  return useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 30_000, retry: false });
}

/** Whether the person may use a feature; true while loading, so the common case does not flicker. */
export function useFeature(feature: Feature): boolean {
  const me = useMe();
  return me.data ? me.data.features.includes(feature) : true;
}

/** A page whose feature is not in the person's group shows a plain notice instead. */
export function FeatureGate({ feature, children }: { feature: Feature; children: ReactNode }) {
  const tr = useT();
  if (useFeature(feature)) return <>{children}</>;
  return (
    <div className="page">
      <PageHeader icon={Lock} title={tr('quota.notAvailable.title')} lead={tr('quota.notAvailable.lead')} />
    </div>
  );
}

/** A friendly text for limit and feature errors; undefined for everything else. */
export function friendlyError(err: unknown): string | undefined {
  if (!(err instanceof ApiError)) return undefined;
  const d = err.data;
  if (d.code === 'quota_exceeded') {
    const max = Number(d.max ?? 0);
    return d.limit === 'bytes' ? t('quota.fullBytes', { max: formatBytes(max, intlLocale()) }) : t('quota.fullDocs', { max: formatNumber(max) });
  }
  if (d.code === 'feature_disabled') return t('quota.featureDisabled');
  return undefined;
}

/** Error toasts: over the limit says so and offers "Aufräumen" (the inbox); others show the message. */
export function useErrorToast() {
  const toast = useToast();
  const navigate = useNavigate();
  return useCallback(
    (err: unknown, fallback?: (message: string) => string) => {
      const friendly = friendlyError(err);
      if (friendly && err instanceof ApiError && err.data.code === 'quota_exceeded') toast(friendly, { label: t('quota.cleanUp'), run: () => navigate('/inbox') });
      else toast(friendly ?? (fallback ? fallback((err as Error).message) : t('common.error', { message: (err as Error).message })));
    },
    [toast, navigate],
  );
}

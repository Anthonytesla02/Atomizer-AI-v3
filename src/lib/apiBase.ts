import { Capacitor } from '@capacitor/core';

/**
 * Default hosted HTTPS backend for native Capacitor Android builds when
 * VITE_API_BASE_URL is not explicitly supplied at build time.
 * After publishing in a new Google AI Studio account, replace this URL
 * with your new published app URL (no trailing slash).
 */
export const DEFAULT_HOSTED_API_BASE =
  'https://ais-pre-mrse32vwu5zcrxb5sskp7h-886865286783.europe-west2.run.app';

export function resolveApiBaseUrl(): string {
  const explicit = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');
  if (explicit) return explicit;
  if (Capacitor.isNativePlatform()) {
    return DEFAULT_HOSTED_API_BASE;
  }
  return '';
}

export function buildApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${resolveApiBaseUrl()}${normalizedPath}`;
}

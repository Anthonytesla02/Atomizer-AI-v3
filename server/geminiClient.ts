import { GoogleGenAI } from '@google/genai';

const GEMINI_USER_AGENT = 'aistudio-build';

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey = '';

export function getGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || '').trim();
}

export function hasGeminiApiKey(): boolean {
  return getGeminiApiKey().length > 0;
}

/**
 * Lazily creates (or refreshes if env changed) a shared server-side Gemini client.
 * Returning null when GEMINI_API_KEY is unset allows callers to decide between
 * a graceful local fallback (e.g. exercise grading) and a clear setup message.
 */
export function getGeminiClient(): GoogleGenAI | null {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    return null;
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': GEMINI_USER_AGENT } },
    });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

export function getMissingGeminiKeyMessage(): string {
  return 'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets, then republish the app to enable AI responses.';
}

export function getGeminiErrorStatus(err: unknown): number {
  if (!err || typeof err !== 'object') return 0;
  const e = err as { status?: number; statusCode?: number };
  return Number(e.status ?? e.statusCode ?? 0) || 0;
}

export function formatGeminiError(err: unknown, fallbackMessage: string): string {
  const status = getGeminiErrorStatus(err);
  const rawMessage = err instanceof Error ? err.message : String(err || '');

  if (
    !hasGeminiApiKey() ||
    /GEMINI_API_KEY is not configured/i.test(rawMessage)
  ) {
    return getMissingGeminiKeyMessage();
  }

  if (status === 403 || status === 401 || /API_KEY_INVALID|invalid api key|permission denied/i.test(rawMessage)) {
    return 'Your GEMINI_API_KEY was rejected. Verify it in Settings > Secrets and republish the app.';
  }

  if (status === 429 || /quota|rate.?limit|RESOURCE_EXHAUSTED/i.test(rawMessage)) {
    return 'AI rate limit reached right now. Please wait a moment and try again, or check your key quota in Settings > Secrets.';
  }

  return rawMessage || fallbackMessage;
}

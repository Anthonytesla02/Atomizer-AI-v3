import { AVATAR_COLOR_OPTIONS, DAILY_GOAL_OPTIONS, type UserProfileRecord } from '../types/account';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function sanitizeDisplayName(name: string, fallback = 'Learner'): string {
  const cleaned = String(name || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

export function sanitizeProfilePatch(
  input: Partial<
    Pick<
      UserProfileRecord,
      'displayName' | 'bio' | 'studyGoal' | 'dailyGoalMinutes' | 'avatarColor' | 'photoURL'
    >
  >
): {
  displayName?: string;
  bio?: string;
  studyGoal?: string;
  dailyGoalMinutes?: number;
  avatarColor?: string;
  photoURL?: string;
} {
  const out: {
    displayName?: string;
    bio?: string;
    studyGoal?: string;
    dailyGoalMinutes?: number;
    avatarColor?: string;
    photoURL?: string;
  } = {};

  if (input.displayName !== undefined) {
    out.displayName = sanitizeDisplayName(input.displayName);
  }
  if (input.bio !== undefined) {
    out.bio = String(input.bio || '').trim().slice(0, 240);
  }
  if (input.studyGoal !== undefined) {
    out.studyGoal = String(input.studyGoal || '').trim().slice(0, 80);
  }
  if (input.dailyGoalMinutes !== undefined) {
    const raw = Number(input.dailyGoalMinutes);
    if (Number.isFinite(raw)) {
      const clamped = Math.max(5, Math.min(240, Math.round(raw)));
      out.dailyGoalMinutes = clamped;
    } else {
      out.dailyGoalMinutes = DAILY_GOAL_OPTIONS[1];
    }
  }
  if (input.avatarColor !== undefined) {
    const color = String(input.avatarColor || '').trim();
    out.avatarColor = HEX_COLOR_RE.test(color) ? color : AVATAR_COLOR_OPTIONS[0];
  }
  if (input.photoURL !== undefined) {
    const url = String(input.photoURL || '').trim();
    if (!url || /^https:\/\//i.test(url)) {
      out.photoURL = url.slice(0, 600);
    }
  }
  return out;
}

export function getUserInitials(displayName?: string | null, email?: string | null): string {
  const name = String(displayName || '').trim();
  if (name) {
    const parts = name.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
    return parts[0].slice(0, 2).toUpperCase();
  }
  const mail = String(email || '').trim();
  if (mail) {
    return mail.slice(0, 2).toUpperCase();
  }
  return 'AT';
}

export function getUserProviderIds(
  user: { providerData?: Array<{ providerId?: string | null }> } | null
): string[] {
  if (!user || !Array.isArray(user.providerData)) return [];
  const ids = new Set<string>();
  for (const p of user.providerData) {
    if (p?.providerId) ids.add(p.providerId);
  }
  return Array.from(ids);
}

export function formatProviderLabel(providerId: string): string {
  switch (providerId) {
    case 'google.com':
      return 'Google';
    case 'password':
      return 'Email & Password';
    case 'apple.com':
      return 'Apple';
    default:
      return providerId || 'Account';
  }
}

export function validatePasswordChange(params: {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
  requireCurrent?: boolean;
}): string | null {
  const { currentPassword, newPassword, confirmPassword, requireCurrent = true } = params;
  if (requireCurrent && !currentPassword) {
    return 'Please enter your current password.';
  }
  if (!newPassword || newPassword.length < 6) {
    return 'New password must be at least 6 characters long.';
  }
  if (requireCurrent && currentPassword === newPassword) {
    return 'Choose a new password different from your current password.';
  }
  if (newPassword !== confirmPassword) {
    return 'New password and confirmation do not match.';
  }
  return null;
}

export function getPasswordStrength(password: string): { score: number; label: string } {
  const val = String(password || '');
  if (!val) return { score: 0, label: '' };
  let score = 0;
  if (val.length >= 6) score += 1;
  if (val.length >= 10) score += 1;
  if (/[A-Z]/.test(val) && /[a-z]/.test(val)) score += 1;
  if (/[a-zA-Z]/.test(val) && (/\d/.test(val) || /[^a-zA-Z0-9]/.test(val))) score += 1;
  const labels = ['', 'Weak', 'Fair', 'Good', 'Strong'];
  return { score, label: labels[Math.min(4, score)] };
}

export function formatMemberSince(raw?: string | null): string {
  if (!raw) return '';
  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    year: 'numeric',
  }).format(dt);
}

export function clearScopedLocalStorageForUser(uid: string): void {
  if (!uid || typeof window === 'undefined' || !window.localStorage) return;
  try {
    const keysToDelete: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith('atomize_')) continue;
      if (key.endsWith(`_${uid}`) || key.includes(`_${uid}_`)) {
        keysToDelete.push(key);
      }
    }
    for (const key of keysToDelete) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
}

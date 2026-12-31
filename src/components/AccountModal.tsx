import type { User } from 'firebase/auth';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  LogOut,
  MailCheck,
  RefreshCw,
  Shield,
  ShieldAlert,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import {
  changeAccountPassword,
  formatAuthError,
  linkPasswordToCurrentAccount,
  reauthenticateCurrentUser,
  reloadCurrentUser,
  requestAccountEmailChange,
  resendVerificationEmail,
} from '../lib/firebase';
import {
  AVATAR_COLOR_OPTIONS,
  DAILY_GOAL_OPTIONS,
  STUDY_GOAL_OPTIONS,
  type UserProfileRecord,
} from '../types/account';
import {
  formatMemberSince,
  formatProviderLabel,
  getPasswordStrength,
  getUserInitials,
  getUserProviderIds,
  validatePasswordChange,
} from '../utils/accountLogic';

type AccountTab = 'profile' | 'security' | 'sync';

export interface AccountModalProps {
  user: User | null;
  profile: UserProfileRecord | null;
  summary: {
    coursesCount: number;
    lessonsMastered: number;
    quizAttemptsCount: number;
    focusStreakDays: number;
  };
  syncSlot: ReactNode;
  initialTab?: AccountTab;
  onClose: () => void;
  onOpenAuth: () => void;
  onSignOut: () => Promise<void>;
  onSaveProfile: (patch: {
    displayName: string;
    bio: string;
    studyGoal: string;
    dailyGoalMinutes: number;
    avatarColor: string;
    photoURL: string;
  }) => Promise<UserProfileRecord>;
  onUserReloaded: (updatedUser: User) => void;
  onDeleteAccount: (options: { currentPassword?: string }) => Promise<void>;
}

export function AccountModal({
  user,
  profile,
  summary,
  syncSlot,
  initialTab,
  onClose,
  onOpenAuth,
  onSignOut,
  onSaveProfile,
  onUserReloaded,
  onDeleteAccount,
}: AccountModalProps) {
  const [tab, setTab] = useState<AccountTab>(
    user ? initialTab || 'profile' : 'sync'
  );

  // Profile form state
  const [displayName, setDisplayName] = useState(
    profile?.displayName || user?.displayName || ''
  );
  const [bio, setBio] = useState(profile?.bio || '');
  const [studyGoal, setStudyGoal] = useState(
    profile?.studyGoal || STUDY_GOAL_OPTIONS[0]
  );
  const [dailyGoalMinutes, setDailyGoalMinutes] = useState(
    profile?.dailyGoalMinutes || DAILY_GOAL_OPTIONS[1]
  );
  const [avatarColor, setAvatarColor] = useState(
    profile?.avatarColor || AVATAR_COLOR_OPTIONS[0]
  );
  const [usePhotoUrl, setUsePhotoUrl] = useState(
    profile?.photoURL !== undefined ? Boolean(profile.photoURL) : Boolean(user?.photoURL)
  );
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);

  // Security state
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyNotice, setVerifyNotice] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordNotice, setPasswordNotice] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);

  const [newEmail, setNewEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailNotice, setEmailNotice] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);

  // Delete account state
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setDisplayName(profile?.displayName || user?.displayName || '');
    setBio(profile?.bio || '');
    setStudyGoal(profile?.studyGoal || STUDY_GOAL_OPTIONS[0]);
    setDailyGoalMinutes(profile?.dailyGoalMinutes || DAILY_GOAL_OPTIONS[1]);
    setAvatarColor(profile?.avatarColor || AVATAR_COLOR_OPTIONS[0]);
    setUsePhotoUrl(
      profile?.photoURL !== undefined ? Boolean(profile.photoURL) : Boolean(user?.photoURL)
    );
  }, [profile, user]);

  useEffect(() => {
    if (!user && tab !== 'sync') {
      setTab('sync');
    }
  }, [user, tab]);

  const providerIds = getUserProviderIds(user);
  const hasPasswordProvider = providerIds.includes('password');
  const hasGoogleProvider = providerIds.includes('google.com');
  const googlePhotoUrl =
    (user?.photoURL && /^https:\/\//i.test(user.photoURL) ? user.photoURL : '') ||
    (profile?.photoURL && /^https:\/\//i.test(profile.photoURL) ? profile.photoURL : '');
  const activePhotoUrl = usePhotoUrl ? googlePhotoUrl : '';
  const shownName =
    profile?.displayName || user?.displayName || user?.email?.split('@')[0] || 'Learner';
  const initials = getUserInitials(shownName, user?.email);
  const memberSince = formatMemberSince(
    profile?.createdAt || user?.metadata?.creationTime || ''
  );
  const strength = getPasswordStrength(newPassword);

  async function handleSaveProfileSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    setProfileNotice(null);
    const cleaned = displayName.trim();
    if (!cleaned) {
      setProfileNotice({ kind: 'err', text: 'Display name cannot be empty.' });
      return;
    }
    setSavingProfile(true);
    try {
      await onSaveProfile({
        displayName: cleaned,
        bio,
        studyGoal,
        dailyGoalMinutes,
        avatarColor,
        photoURL: usePhotoUrl ? googlePhotoUrl : '',
      });
      setProfileNotice({ kind: 'ok', text: 'Profile saved and synced to your account.' });
    } catch (err) {
      setProfileNotice({
        kind: 'err',
        text: formatAuthError(err) || 'Could not save your profile right now.',
      });
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleSendVerification() {
    setVerifyBusy(true);
    setVerifyNotice(null);
    try {
      await resendVerificationEmail();
      setVerifyNotice({
        kind: 'ok',
        text: `Verification link sent to ${user?.email || 'your email'}. Open it, then tap Refresh status.`,
      });
    } catch (err) {
      setVerifyNotice({
        kind: 'err',
        text: formatAuthError(err) || 'Could not send verification email right now.',
      });
    } finally {
      setVerifyBusy(false);
    }
  }

  async function handleRefreshVerification() {
    setVerifyBusy(true);
    setVerifyNotice(null);
    try {
      const updated = await reloadCurrentUser();
      if (updated) {
        onUserReloaded(updated);
        setVerifyNotice({
          kind: updated.emailVerified ? 'ok' : 'err',
          text: updated.emailVerified
            ? 'Email verified! Your account status is up to date.'
            : 'Not verified yet. Open the link in your inbox (or spam folder) and try again.',
        });
      }
    } catch (err) {
      setVerifyNotice({
        kind: 'err',
        text: formatAuthError(err) || 'Could not refresh verification status.',
      });
    } finally {
      setVerifyBusy(false);
    }
  }

  async function handlePasswordSubmit(e: FormEvent) {
    e.preventDefault();
    setPasswordNotice(null);
    const validationErr = validatePasswordChange({
      currentPassword,
      newPassword,
      confirmPassword,
      requireCurrent: hasPasswordProvider,
    });
    if (validationErr) {
      setPasswordNotice({ kind: 'err', text: validationErr });
      return;
    }

    setPasswordBusy(true);
    try {
      if (hasPasswordProvider) {
        await changeAccountPassword(currentPassword, newPassword);
        setPasswordNotice({ kind: 'ok', text: 'Your password has been updated.' });
      } else {
        await linkPasswordToCurrentAccount(newPassword);
        const refreshed = await reloadCurrentUser();
        if (refreshed) onUserReloaded(refreshed);
        setPasswordNotice({
          kind: 'ok',
          text: 'Password added! You can now sign in with either Google or Email & Password.',
        });
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      const msg = formatAuthError(err);
      if (msg) setPasswordNotice({ kind: 'err', text: msg });
    } finally {
      setPasswordBusy(false);
    }
  }

  async function handleEmailChangeSubmit(e: FormEvent) {
    e.preventDefault();
    setEmailNotice(null);
    const trimmed = newEmail.trim();
    if (!trimmed || !trimmed.includes('@')) {
      setEmailNotice({ kind: 'err', text: 'Please enter a valid new email address.' });
      return;
    }
    if (user?.email && trimmed.toLowerCase() === user.email.toLowerCase()) {
      setEmailNotice({ kind: 'err', text: 'Enter a different email address from your current one.' });
      return;
    }
    if (!emailPassword) {
      setEmailNotice({ kind: 'err', text: 'Enter your current password to confirm this change.' });
      return;
    }
    setEmailBusy(true);
    try {
      await requestAccountEmailChange(emailPassword, trimmed);
      setEmailNotice({
        kind: 'ok',
        text: `Verification link sent to ${trimmed}. Your login email updates once you open that link.`,
      });
      setNewEmail('');
      setEmailPassword('');
    } catch (err) {
      const msg = formatAuthError(err);
      if (msg) setEmailNotice({ kind: 'err', text: msg });
    } finally {
      setEmailBusy(false);
    }
  }

  async function handleDeleteConfirm(e: FormEvent) {
    e.preventDefault();
    setDeleteError(null);
    if (deleteConfirmText.trim().toUpperCase() !== 'DELETE') {
      setDeleteError('Type DELETE in all caps to confirm permanent account removal.');
      return;
    }
    if (hasPasswordProvider && !deletePassword) {
      setDeleteError('Enter your current password to confirm account deletion.');
      return;
    }
    setDeleteBusy(true);
    try {
      if (hasPasswordProvider) {
        await reauthenticateCurrentUser({ currentPassword: deletePassword });
      } else if (hasGoogleProvider) {
        await reauthenticateCurrentUser();
      }
      await onDeleteAccount({ currentPassword: deletePassword || undefined });
      onClose();
    } catch (err) {
      const msg = formatAuthError(err);
      if (msg) {
        setDeleteError(msg);
      } else {
        setDeleteError('Account deletion was canceled.');
      }
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Account Settings"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/38 backdrop-blur-md pt-[calc(1rem+var(--safe-top))] pb-[calc(1rem+var(--safe-bottom))] pl-[calc(1rem+var(--safe-left))] pr-[calc(1rem+var(--safe-right))]"
      onClick={onClose}
    >
      <div
        className="glass-modal w-full max-w-2xl max-h-[calc(100dvh-2rem-var(--safe-top)-var(--safe-bottom))] flex flex-col rounded-3xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 pt-4 pb-3 border-b border-white/60 shrink-0 bg-white/35 backdrop-blur-md">
          <div>
            <p className="text-sm font-bold text-[#182230]">Account</p>
            <p className="text-[11px] text-[#182230]/60">
              {user ? 'Profile, security, cloud backup & preferences' : 'Sign in to sync across devices'}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close account dialog"
            onClick={onClose}
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-[#182230]/60 hover:text-[#182230] hover:bg-[#182230]/8 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Identity Strip + Tabs */}
        <div className="px-4 sm:px-6 pt-4 pb-3 space-y-4 border-b border-[#182230]/8 bg-white/20 shrink-0">
          {user ? (
            <>
              <div className="flex items-center gap-3.5 min-w-0">
                {activePhotoUrl ? (
                  <img
                    src={activePhotoUrl}
                    alt={shownName}
                    className="w-12 h-12 rounded-2xl object-cover border border-white/80 shadow-sm shrink-0"
                  />
                ) : (
                  <div
                    className="w-12 h-12 rounded-2xl text-white font-bold text-base flex items-center justify-center shadow-sm shrink-0"
                    style={{ backgroundColor: avatarColor }}
                    aria-hidden="true"
                  >
                    {initials}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <h2 className="text-base font-bold text-[#182230] truncate">{shownName}</h2>
                    {user.emailVerified ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#059669]">
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Verified
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setTab('security')}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#B45309] hover:underline cursor-pointer"
                      >
                        <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        Verify email
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-[#182230]/65 truncate">{user.email}</p>
                  <p className="text-[11px] text-[#182230]/55 mt-0.5">
                    {providerIds.map(formatProviderLabel).join(' · ') || 'Account'}
                    {memberSince ? ` · Joined ${memberSince}` : ''}
                  </p>
                </div>
              </div>

              <div
                role="tablist"
                aria-label="Account sections"
                className="inline-flex items-center gap-1 p-1 bg-[#182230]/6 rounded-xl w-full"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'profile'}
                  onClick={() => setTab('profile')}
                  className={`flex-1 px-3 py-2 min-h-[38px] text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    tab === 'profile'
                      ? 'bg-[#182230] text-white shadow-sm'
                      : 'text-[#182230]/70 hover:text-[#182230]'
                  }`}
                >
                  <UserIcon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Profile</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'security'}
                  onClick={() => setTab('security')}
                  className={`flex-1 px-3 py-2 min-h-[38px] text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    tab === 'security'
                      ? 'bg-[#182230] text-white shadow-sm'
                      : 'text-[#182230]/70 hover:text-[#182230]'
                  }`}
                >
                  <Shield className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Security</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'sync'}
                  onClick={() => setTab('sync')}
                  className={`flex-1 px-3 py-2 min-h-[38px] text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    tab === 'sync'
                      ? 'bg-[#182230] text-white shadow-sm'
                      : 'text-[#182230]/70 hover:text-[#182230]'
                  }`}
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Sync &amp; App</span>
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-sm font-bold text-[#182230]">Guest Mode</p>
                <p className="text-xs text-[#182230]/65">
                  Create an account or sign in to save your profile, courses, and progress across devices.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAuth();
                }}
                className="min-h-[42px] px-4 py-2 bg-[#1D4ED8] text-white text-xs font-semibold rounded-xl hover:bg-[#1D4ED8]/90 inline-flex items-center justify-center gap-2 shrink-0 cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Sign In / Create Account</span>
              </button>
            </div>
          )}
        </div>

        {/* Scrollable Body */}
        <div className="overflow-y-auto overscroll-contain min-h-0 flex-1 p-4 sm:p-6 space-y-5">
          {user && tab === 'profile' && (
            <form onSubmit={(e) => void handleSaveProfileSubmit(e)} className="space-y-5">
              {/* Quick Stats Row */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-xl bg-white/70 border border-white/80 p-3">
                  <p className="text-[11px] text-[#182230]/60 font-medium">Courses</p>
                  <p className="text-lg font-bold text-[#182230] font-mono tabular-nums mt-0.5">
                    {summary.coursesCount}
                  </p>
                </div>
                <div className="rounded-xl bg-white/70 border border-white/80 p-3">
                  <p className="text-[11px] text-[#182230]/60 font-medium">Lessons Passed</p>
                  <p className="text-lg font-bold text-[#182230] font-mono tabular-nums mt-0.5">
                    {summary.lessonsMastered}
                  </p>
                </div>
                <div className="rounded-xl bg-white/70 border border-white/80 p-3">
                  <p className="text-[11px] text-[#182230]/60 font-medium">Quiz Attempts</p>
                  <p className="text-lg font-bold text-[#182230] font-mono tabular-nums mt-0.5">
                    {summary.quizAttemptsCount}
                  </p>
                </div>
                <div className="rounded-xl bg-white/70 border border-white/80 p-3">
                  <p className="text-[11px] text-[#182230]/60 font-medium">Focus Streak</p>
                  <p className="text-lg font-bold text-[#182230] font-mono tabular-nums mt-0.5">
                    {summary.focusStreakDays}d
                  </p>
                </div>
              </div>

              <div className="bg-white/85 border border-white/90 rounded-2xl p-4 sm:p-5 space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="account-display-name" className="block text-xs font-semibold text-[#182230]">
                    Display Name
                  </label>
                  <input
                    id="account-display-name"
                    type="text"
                    required
                    maxLength={120}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Your name"
                    className="w-full min-h-[44px] px-3.5 bg-[#F7F8FA] border border-[#182230]/15 rounded-xl text-sm text-[#182230] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                {/* Avatar Appearance */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#182230]">Avatar Appearance</span>
                    {googlePhotoUrl && (
                      <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#182230]/70 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={usePhotoUrl}
                          onChange={(e) => setUsePhotoUrl(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[#1D4ED8]"
                        />
                        Use Google photo
                      </label>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    {AVATAR_COLOR_OPTIONS.map((color) => {
                      const selected = avatarColor.toLowerCase() === color.toLowerCase();
                      return (
                        <button
                          key={color}
                          type="button"
                          aria-label={`Select avatar color ${color}`}
                          aria-pressed={selected}
                          onClick={() => {
                            setAvatarColor(color);
                            setUsePhotoUrl(false);
                          }}
                          className={`w-9 h-9 rounded-xl flex items-center justify-center transition-transform cursor-pointer ${
                            selected ? 'ring-2 ring-offset-2 ring-[#1D4ED8] scale-105' : 'hover:scale-105'
                          }`}
                          style={{ backgroundColor: color }}
                        >
                          {selected && <Check className="w-4 h-4 text-white" aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label htmlFor="account-study-goal" className="block text-xs font-semibold text-[#182230]">
                      Study Goal
                    </label>
                    <select
                      id="account-study-goal"
                      value={studyGoal}
                      onChange={(e) => setStudyGoal(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 bg-[#F7F8FA] border border-[#182230]/15 rounded-xl text-sm text-[#182230] focus:outline-none focus:border-[#1D4ED8] cursor-pointer"
                    >
                      {STUDY_GOAL_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="account-daily-goal" className="block text-xs font-semibold text-[#182230]">
                      Daily Target
                    </label>
                    <select
                      id="account-daily-goal"
                      value={dailyGoalMinutes}
                      onChange={(e) => setDailyGoalMinutes(Number(e.target.value))}
                      className="w-full min-h-[44px] px-3.5 bg-[#F7F8FA] border border-[#182230]/15 rounded-xl text-sm text-[#182230] focus:outline-none focus:border-[#1D4ED8] cursor-pointer"
                    >
                      {DAILY_GOAL_OPTIONS.map((mins) => (
                        <option key={mins} value={mins}>
                          {mins} minutes / day
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="account-bio" className="block text-xs font-semibold text-[#182230]">
                      Bio or Current Focus
                    </label>
                    <span className="text-[11px] text-[#182230]/45 font-mono tabular-nums">
                      {bio.length}/240
                    </span>
                  </div>
                  <textarea
                    id="account-bio"
                    rows={3}
                    maxLength={240}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder="e.g. Studying General Chemistry & College Physics for finals"
                    className="w-full p-3 bg-[#F7F8FA] border border-[#182230]/15 rounded-xl text-sm text-[#182230] resize-none focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                {profileNotice && (
                  <div
                    role={profileNotice.kind === 'err' ? 'alert' : 'status'}
                    className={`flex items-start gap-2 text-xs px-3.5 py-2.5 rounded-xl border ${
                      profileNotice.kind === 'ok'
                        ? 'bg-[#059669]/8 border-[#059669]/25 text-[#065F46]'
                        : 'bg-[#182230]/5 border-[#182230]/20 text-[#182230]'
                    }`}
                  >
                    {profileNotice.kind === 'ok' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" aria-hidden="true" />
                    )}
                    <span>{profileNotice.text}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="min-h-[44px] px-5 py-2.5 bg-[#1D4ED8] text-white text-xs font-semibold rounded-xl hover:bg-[#1D4ED8]/90 disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    {savingProfile ? 'Saving…' : 'Save Profile'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void onSignOut()}
                    className="min-h-[44px] px-4 py-2.5 text-xs font-semibold text-[#182230]/75 hover:text-[#182230] hover:bg-[#182230]/6 rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>
            </form>
          )}

          {user && tab === 'security' && (
            <div className="space-y-4">
              {/* Email Verification */}
              <section className="bg-white/85 border border-white/90 rounded-2xl p-4 sm:p-5 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <MailCheck
                      className={`w-4 h-4 mt-0.5 shrink-0 ${
                        user.emailVerified ? 'text-[#059669]' : 'text-[#B45309]'
                      }`}
                      aria-hidden="true"
                    />
                    <div className="space-y-0.5">
                      <h3 className="text-sm font-bold text-[#182230]">Email Verification</h3>
                      <p className="text-xs text-[#182230]/65">
                        {user.emailVerified
                          ? `${user.email} is verified.`
                          : `Verify ${user.email} to secure password resets and account recovery.`}
                      </p>
                    </div>
                  </div>
                </div>

                {!user.emailVerified && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={verifyBusy}
                      onClick={() => void handleSendVerification()}
                      className="min-h-[40px] px-3.5 py-2 bg-[#1D4ED8] text-white text-xs font-semibold rounded-xl hover:bg-[#1D4ED8]/90 disabled:opacity-60 cursor-pointer"
                    >
                      {verifyBusy ? 'Sending…' : 'Send Verification Email'}
                    </button>
                    <button
                      type="button"
                      disabled={verifyBusy}
                      onClick={() => void handleRefreshVerification()}
                      className="min-h-[40px] px-3.5 py-2 bg-[#F7F8FA] border border-[#182230]/15 text-[#182230] text-xs font-semibold rounded-xl hover:bg-[#182230]/6 disabled:opacity-60 cursor-pointer"
                    >
                      Refresh Status
                    </button>
                  </div>
                )}

                {verifyNotice && (
                  <p
                    role={verifyNotice.kind === 'err' ? 'alert' : 'status'}
                    className={`text-xs rounded-xl px-3 py-2 border ${
                      verifyNotice.kind === 'ok'
                        ? 'bg-[#059669]/8 border-[#059669]/25 text-[#065F46]'
                        : 'bg-[#182230]/5 border-[#182230]/20 text-[#182230]'
                    }`}
                  >
                    {verifyNotice.text}
                  </p>
                )}
              </section>

              {/* Password Management */}
              <section className="bg-white/85 border border-white/90 rounded-2xl p-4 sm:p-5 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5">
                    <KeyRound className="w-4 h-4 text-[#1D4ED8] mt-0.5 shrink-0" aria-hidden="true" />
                    <div className="space-y-0.5">
                      <h3 className="text-sm font-bold text-[#182230]">
                        {hasPasswordProvider ? 'Change Password' : 'Add Email & Password Login'}
                      </h3>
                      <p className="text-xs text-[#182230]/65">
                        {hasPasswordProvider
                          ? 'Confirm your current password to set a new one.'
                          : 'You currently sign in with Google. Add a password so you can also sign in with email.'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={showPasswords ? 'Hide passwords' : 'Show passwords'}
                    onClick={() => setShowPasswords((v) => !v)}
                    className="p-2 rounded-lg text-[#182230]/55 hover:text-[#182230] hover:bg-[#182230]/6 cursor-pointer"
                  >
                    {showPasswords ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>

                <form onSubmit={(e) => void handlePasswordSubmit(e)} className="space-y-3">
                  {hasPasswordProvider && (
                    <input
                      type={showPasswords ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="Current password"
                      className="w-full min-h-[42px] px-3.5 bg-[#F7F8FA] border border-[#182230]/15 rounded-xl text-sm text-[#182230] focus:outline-none focus:border-[#1D4ED8]"
                    />
                  )}
                  <div className="grid sm:grid-cols-2 gap-3">
                    <input
                      type={showPasswords ? 'text' : 'password'}
                      autoComplete="new-password"
                      minLength={6}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="New password (6+ chars)"
                      className="w-full min-h-[42px] px-3.5 bg-[#F7F8FA] border border-[#182230]/15 rounded-xl text-sm text-[#182230] focus:outline-none focus:border-[#1D4ED8]"
                    />
                    <input
                      type={showPasswords ? 'text' : 'password'}
                      autoComplete="new-password"
                      minLength={6}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Confirm new password"
                      className="w-full min-h-[42px] px-3.5 bg-[#F7F8FA] border border-[#182230]/15 rounded-xl text-sm text-[#182230] focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>

                  {newPassword && (
                    <div className="flex items-center gap-2">
                      <div className="flex-1 flex gap-1">
                        {[1, 2, 3, 4].map((level) => (
                          <span
                            key={level}
                            className={`h-1.5 flex-1 rounded-full ${
                              strength.score >= level
                                ? strength.score >= 3
                                  ? 'bg-[#059669]'
                                  : strength.score === 2
                                    ? 'bg-[#B45309]'
                                    : 'bg-[#DC2626]'
                                : 'bg-[#182230]/10'
                            }`}
                          />
                        ))}
                      </div>
                      <span className="text-[11px] font-medium text-[#182230]/65 w-12 text-right">
                        {strength.label}
                      </span>
                    </div>
                  )}

                  {passwordNotice && (
                    <p
                      role={passwordNotice.kind === 'err' ? 'alert' : 'status'}
                      className={`text-xs rounded-xl px-3 py-2 border ${
                        passwordNotice.kind === 'ok'
                          ? 'bg-[#059669]/8 border-[#059669]/25 text-[#065F46]'
                          : 'bg-[#182230]/5 border-[#182230]/20 text-[#182230]'
                      }`}
                    >
                      {passwordNotice.text}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={passwordBusy}
                    className="min-h-[40px] px-4 py-2 bg-[#182230] text-white text-xs font-semibold rounded-xl hover:bg-[#182230]/90 disabled:opacity-60 cursor-pointer"
                  >
                    {passwordBusy
                      ? 'Updating…'
                      : hasPasswordProvider
                        ? 'Update Password'
                        : 'Set Password'}
                  </button>
                </form>
              </section>

              {/* Change Email (for password accounts) */}
              {hasPasswordProvider && (
                <section className="bg-white/85 border border-white/90 rounded-2xl p-4 sm:p-5 space-y-3">
                  <div className="space-y-0.5">
                    <h3 className="text-sm font-bold text-[#182230]">Change Email Address</h3>
                    <p className="text-xs text-[#182230]/65">
                      We will send a confirmation link to your new email before updating your login.
                    </p>
                  </div>
                  <form onSubmit={(e) => void handleEmailChangeSubmit(e)} className="space-y-3">
                    <div className="grid sm:grid-cols-2 gap-3">
                      <input
                        type="email"
                        autoComplete="email"
                        value={newEmail}
                        onChange={(e) => setNewEmail(e.target.value)}
                        placeholder="New email address"
                        className="w-full min-h-[42px] px-3.5 bg-[#F7F8FA] border border-[#182230]/15 rounded-xl text-sm text-[#182230] focus:outline-none focus:border-[#1D4ED8]"
                      />
                      <input
                        type={showPasswords ? 'text' : 'password'}
                        autoComplete="current-password"
                        value={emailPassword}
                        onChange={(e) => setEmailPassword(e.target.value)}
                        placeholder="Current password"
                        className="w-full min-h-[42px] px-3.5 bg-[#F7F8FA] border border-[#182230]/15 rounded-xl text-sm text-[#182230] focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    {emailNotice && (
                      <p
                        role={emailNotice.kind === 'err' ? 'alert' : 'status'}
                        className={`text-xs rounded-xl px-3 py-2 border ${
                          emailNotice.kind === 'ok'
                            ? 'bg-[#059669]/8 border-[#059669]/25 text-[#065F46]'
                            : 'bg-[#182230]/5 border-[#182230]/20 text-[#182230]'
                        }`}
                      >
                        {emailNotice.text}
                      </p>
                    )}
                    <button
                      type="submit"
                      disabled={emailBusy}
                      className="min-h-[40px] px-4 py-2 bg-[#F7F8FA] border border-[#182230]/15 text-[#182230] text-xs font-semibold rounded-xl hover:bg-[#182230]/6 disabled:opacity-60 cursor-pointer"
                    >
                      {emailBusy ? 'Sending link…' : 'Send Email Change Link'}
                    </button>
                  </form>
                </section>
              )}

              {/* Sign-In Methods & Danger Zone */}
              <section className="bg-white/85 border border-white/90 rounded-2xl p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[#182230]">Sign-In Methods</h3>
                    <p className="text-xs text-[#182230]/65">
                      {providerIds.map(formatProviderLabel).join(' and ') || 'Standard account'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onSignOut()}
                    className="min-h-[38px] px-3.5 py-2 bg-[#F7F8FA] border border-[#182230]/15 text-[#182230] text-xs font-semibold rounded-xl hover:bg-[#182230]/6 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Sign Out</span>
                  </button>
                </div>

                <div className="h-px bg-[#182230]/8" />

                {!deleteOpen ? (
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-start gap-2">
                      <ShieldAlert className="w-4 h-4 text-[#DC2626] mt-0.5 shrink-0" aria-hidden="true" />
                      <div>
                        <p className="text-xs font-bold text-[#182230]">Delete Account</p>
                        <p className="text-[11px] text-[#182230]/60">
                          Permanently delete your account, courses, and cloud progress.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteOpen(true);
                        setDeleteError(null);
                      }}
                      className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-[#DC2626] bg-[#DC2626]/8 hover:bg-[#DC2626]/14 rounded-xl shrink-0 cursor-pointer"
                    >
                      Delete…
                    </button>
                  </div>
                ) : (
                  <form
                    onSubmit={(e) => void handleDeleteConfirm(e)}
                    className="rounded-xl bg-[#DC2626]/6 border border-[#DC2626]/20 p-3.5 space-y-3"
                  >
                    <p className="text-xs font-semibold text-[#7F1D1D] leading-relaxed">
                      This permanently removes your Atomize account, saved courses, quiz history, and settings. Type <span className="font-mono font-bold">DELETE</span> to confirm.
                    </p>
                    <input
                      type="text"
                      value={deleteConfirmText}
                      onChange={(e) => setDeleteConfirmText(e.target.value)}
                      placeholder="Type DELETE"
                      className="w-full min-h-[40px] px-3 bg-white border border-[#DC2626]/30 rounded-xl text-sm text-[#182230] focus:outline-none focus:border-[#DC2626]"
                    />
                    {hasPasswordProvider && (
                      <input
                        type={showPasswords ? 'text' : 'password'}
                        autoComplete="current-password"
                        value={deletePassword}
                        onChange={(e) => setDeletePassword(e.target.value)}
                        placeholder="Confirm current password"
                        className="w-full min-h-[40px] px-3 bg-white border border-[#DC2626]/30 rounded-xl text-sm text-[#182230] focus:outline-none focus:border-[#DC2626]"
                      />
                    )}
                    {deleteError && (
                      <p role="alert" className="text-xs text-[#991B1B] font-medium">
                        {deleteError}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="submit"
                        disabled={deleteBusy}
                        className="min-h-[38px] px-3.5 py-2 bg-[#DC2626] text-white text-xs font-semibold rounded-xl hover:bg-[#B91C1C] disabled:opacity-60 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{deleteBusy ? 'Deleting…' : 'Permanently Delete'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={deleteBusy}
                        onClick={() => {
                          setDeleteOpen(false);
                          setDeleteConfirmText('');
                          setDeletePassword('');
                          setDeleteError(null);
                        }}
                        className="min-h-[38px] px-3.5 py-2 text-xs font-semibold text-[#182230]/75 hover:bg-white/70 rounded-xl cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </section>
            </div>
          )}

          {tab === 'sync' && syncSlot}
        </div>
      </div>
    </div>
  );
}

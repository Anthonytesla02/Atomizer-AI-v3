import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatMemberSince,
  formatProviderLabel,
  getPasswordStrength,
  getUserInitials,
  getUserProviderIds,
  sanitizeDisplayName,
  sanitizeProfilePatch,
  validatePasswordChange,
} from './accountLogic';

describe('accountLogic', () => {
  it('sanitizes display names and profile patches with bounds', () => {
    assert.equal(sanitizeDisplayName('  Ada   Lovelace  '), 'Ada Lovelace');
    assert.equal(sanitizeDisplayName('   ', 'Learner'), 'Learner');

    const patch = sanitizeProfilePatch({
      displayName: 'Grace Hopper',
      bio: 'x'.repeat(300),
      studyGoal: 'Exam prep',
      dailyGoalMinutes: 500,
      avatarColor: 'not-a-color',
      photoURL: 'javascript:alert(1)',
    });
    assert.equal(patch.displayName, 'Grace Hopper');
    assert.equal(patch.bio?.length, 240);
    assert.equal(patch.dailyGoalMinutes, 240);
    assert.equal(patch.avatarColor, '#1D4ED8');
    assert.equal(patch.photoURL, undefined);

    const validPhoto = sanitizeProfilePatch({
      photoURL: 'https://lh3.googleusercontent.com/avatar.png',
      avatarColor: '#0F766E',
    });
    assert.equal(validPhoto.photoURL, 'https://lh3.googleusercontent.com/avatar.png');
    assert.equal(validPhoto.avatarColor, '#0F766E');
  });

  it('extracts initials and provider labels accurately', () => {
    assert.equal(getUserInitials('Ada Lovelace', 'ada@example.com'), 'AL');
    assert.equal(getUserInitials('Anthony', 'anthony@example.com'), 'AN');
    assert.equal(getUserInitials('', 'zert@example.com'), 'ZE');

    const providers = getUserProviderIds({
      providerData: [{ providerId: 'google.com' }, { providerId: 'password' }, { providerId: 'google.com' }],
    });
    assert.deepEqual(providers, ['google.com', 'password']);
    assert.equal(formatProviderLabel('google.com'), 'Google');
    assert.equal(formatProviderLabel('password'), 'Email & Password');
  });

  it('validates password changes and scores strength', () => {
    assert.ok(validatePasswordChange({ currentPassword: '', newPassword: 'password1', confirmPassword: 'password1' }));
    assert.ok(validatePasswordChange({ currentPassword: 'old', newPassword: '123', confirmPassword: '123' }));
    assert.ok(validatePasswordChange({ currentPassword: 'old', newPassword: 'old', confirmPassword: 'old' }));
    assert.ok(validatePasswordChange({ currentPassword: 'old', newPassword: 'newpassword1', confirmPassword: 'other' }));
    assert.equal(
      validatePasswordChange({ currentPassword: 'old', newPassword: 'newpassword1', confirmPassword: 'newpassword1' }),
      null
    );
    assert.equal(
      validatePasswordChange({ currentPassword: '', newPassword: 'newpassword1', confirmPassword: 'newpassword1', requireCurrent: false }),
      null
    );

    assert.equal(getPasswordStrength('').score, 0);
    assert.equal(getPasswordStrength('123456').label, 'Weak');
    assert.equal(getPasswordStrength('StrongPass123!').label, 'Strong');
  });

  it('formats member-since timestamps safely', () => {
    assert.equal(formatMemberSince('invalid'), '');
    assert.match(formatMemberSince('2026-04-15T12:00:00.000Z'), /2026/);
  });
});

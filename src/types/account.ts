export interface UserProfileRecord {
  uid: string;
  email: string;
  displayName: string;
  bio?: string;
  studyGoal?: string;
  dailyGoalMinutes?: number;
  avatarColor?: string;
  photoURL?: string;
  createdAt?: string;
  updatedAt?: string;
}

export const STUDY_GOAL_OPTIONS = [
  'Exam prep',
  'Class supplement',
  'Self-study',
  'Homework mastery',
  'Career & certification',
] as const;

export const DAILY_GOAL_OPTIONS = [15, 30, 45, 60, 90, 120] as const;

export const AVATAR_COLOR_OPTIONS = [
  '#1D4ED8', // Royal Cobalt (brand default)
  '#0F766E', // Deep Teal
  '#182230', // Graphite Navy
  '#4338CA', // Indigo
  '#B45309', // Warm Amber
  '#BE185D', // Berry Rose
] as const;

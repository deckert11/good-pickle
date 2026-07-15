export type PlayerStatus = 'queued' | 'playing';

export type Gender = 'M' | 'F';

/**
 * Account tier. `basic` is free and includes everything except Court
 * Availability. Enforced server-side — see the get_court_availability RPC and
 * the `or public.is_pro()` clause on the sessions RLS policies.
 */
export type AccountPlan = 'basic' | 'plus' | 'pro';

export const PAID_PLANS: AccountPlan[] = ['plus', 'pro'];

export function isPaidPlan(plan: AccountPlan | undefined): boolean {
  return plan === 'plus' || plan === 'pro';
}

export interface Profile {
  id: string;
  name: string;
  rating: number;
  gender?: Gender;
  plan: AccountPlan;
  /** True for anonymous walk-up sessions that have not linked an identity yet. */
  isGuest: boolean;
  email?: string;
  /** From the OAuth provider (Google). Absent for magic-link and guest accounts. */
  avatarUrl?: string;
}

/** Initials for the avatar fallback when there's no provider photo. */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export interface SessionPlayer {
  id: string;
  sessionId: string;
  profileId: string;
  name: string;
  rating: number;
  gender?: Gender;
  status: PlayerStatus;
  queuedAt: number;
}

export interface Team {
  playerIds: string[];
  playerNames: string[];
  ratings: number[];
}

export interface Game {
  id: string;
  sessionId: string;
  teams: [Team, Team];
  courtIndex: number;
  status: 'active' | 'finished';
  startedAt: number;
  endedAt?: number;
  winnerTeam?: 0 | 1;
}

export type PlayStyle =
  | 'open_play'
  | 'round_robin'
  | 'king_of_court'
  | 'ladder'
  | 'mlp_team'
  | 'mixed_random';

export const PLAY_STYLE_LABELS: Record<PlayStyle, string> = {
  open_play: 'Open Play',
  round_robin: 'Round Robin',
  king_of_court: 'King of the Court',
  ladder: 'Ladder / Challenge',
  mlp_team: 'MLP Team Play',
  mixed_random: 'Mixed Random',
};

export const HOME_COURTS = [
  'Sherillbrook',
  'Paris Town Park',
  'Chancellor Park',
] as const;

export type HomeCourt = (typeof HOME_COURTS)[number];

/**
 * `public` — listed to everyone, joinable by anyone.
 * `group`  — listed only to that group's members, and joinable only by them.
 *
 * Note the session code is a shortcut, not a permission: holding the code for a
 * group session does not get a non-member in.
 */
export type SessionVisibility = 'public' | 'group';

export type GroupRole = 'admin' | 'member';

export interface Session {
  id: string;
  code: string;
  title: string;
  description: string;
  organizerId: string;
  courtCount: number;
  location: string;
  playStyle: PlayStyle;
  visibility: SessionVisibility;
  groupId?: string | null;
  createdAt: number;
  releasedAt?: number;
}

// ── discovery directory (free) ────────────────────────────────────────────────

/**
 * What a session looks like in the free directory.
 *
 * `activeCourts` and `queuedPlayers` are `null` for accounts without Plus — the
 * server withholds them rather than the client hiding them. Treat null as "not
 * entitled", not "zero".
 */
export interface DirectorySession {
  sessionId: string;
  title: string;
  description: string;
  location: string;
  playStyle: PlayStyle;
  visibility: SessionVisibility;
  groupId: string | null;
  groupName: string | null;
  organizerName: string;
  createdAt: number;
  isMember: boolean;
  isOrganizer: boolean;
  activeCourts: number | null;
  queuedPlayers: number | null;
}

export interface DirectoryPark {
  location: string;
  physicalCourts: number;
  sessionCount: number;
  hasActivity: boolean;
}

export interface SessionDirectory {
  plan: AccountPlan;
  canSeeLiveStatus: boolean;
  parks: DirectoryPark[];
  sessions: DirectorySession[];
}

// ── groups ────────────────────────────────────────────────────────────────────

export interface GroupSummary {
  groupId: string;
  name: string;
  description: string;
  role: GroupRole;
  memberCount: number;
  sessionCount: number;
  joinedAt: number;
}

export interface GroupMember {
  profileId: string;
  name: string;
  rating: number;
  role: GroupRole;
  isMe: boolean;
  joinedAt: number;
}

export interface GroupInvite {
  inviteId: string;
  code: string;
  createdAt: number;
  expiresAt: number | null;
  maxUses: number | null;
  uses: number;
  isActive: boolean;
}

export interface GroupDetail {
  groupId: string;
  name: string;
  description: string;
  amAdmin: boolean;
  members: GroupMember[];
  /** Null for non-admins: invite codes are capabilities. */
  invites: GroupInvite[] | null;
}

export interface InvitePreview {
  valid: boolean;
  reason?: string;
  groupId?: string;
  name?: string;
  description?: string;
  memberCount?: number;
  alreadyMember?: boolean;
}

// ── MLP types ─────────────────────────────────────────────────────────────────

export type MlpMatchType = 'mixed_1' | 'mixed_2' | 'mens' | 'womens';

export const MLP_MATCH_LABELS: Record<MlpMatchType, string> = {
  mixed_1: 'Mixed Doubles #1',
  mixed_2: 'Mixed Doubles #2',
  mens: "Men's Doubles",
  womens: "Women's Doubles",
};

export interface MlpGame {
  type: MlpMatchType;
  teamAPlayerNames: [string, string];
  teamBPlayerNames: [string, string];
  teamAScore: number;
  teamBScore: number;
  timerSeconds: number;
  startedAt: number | null;
  endedAt: number | null;
  status: 'pending' | 'active' | 'finished';
}

export type MlpScoringMode = 'running' | 'match_wins';

export const MLP_SCORING_LABELS: Record<MlpScoringMode, { short: string; description: string }> = {
  running: {
    short: 'Running Score',
    description: 'Points accumulate across all matches. Scores carry forward when the next match starts.',
  },
  match_wins: {
    short: 'Match Wins',
    description: 'Each match played to 9. Teams earn 1 point per match win. Most wins takes the trophy.',
  },
};

export interface MlpState {
  teamAName: string;
  teamBName: string;
  timerPreset: number; // seconds
  scoringMode: MlpScoringMode;
  games: [MlpGame, MlpGame, MlpGame, MlpGame];
}

// ── court availability (Plus/Pro) ─────────────────────────────────────────────

export interface LocationSessionStatus {
  sessionId: string;
  title: string;
  playStyle: PlayStyle;
  courtCount: number;
  activeCourts: number;
  queuedPlayers: number;
  playingPlayers: number;
  lastActivityAt: number;
  isReleased: boolean;
}

export interface LocationStatus {
  location: string;
  /** How many courts physically exist here, from the `locations` table. */
  physicalCourts: number;
  /** Set even when locked — it is what makes the upsell worth reading. */
  hasActivity: boolean;
  /** Always empty for a basic account: the server does not send these. */
  sessions: LocationSessionStatus[];
}

export interface CourtAvailability {
  plan: AccountPlan;
  /** True when the caller's plan does not include this feature. */
  locked: boolean;
  locations: LocationStatus[];
}

export const AUTO_RELEASE_MS = 15 * 60 * 1000;

export interface CourtView {
  courtIndex: number;
  game: Game | null;
}

export interface SessionBoard {
  session: Session;
  organizerName: string;
  queue: SessionPlayer[];
  courts: CourtView[];
  recentGames: Game[];
  totalPlayers: number;
  gamesPlayed: number;
}

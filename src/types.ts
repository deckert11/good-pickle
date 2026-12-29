import { LIVE_AVAILABILITY } from './lib/features';

/**
 * waitlisted → signed_up → queued ⇄ playing. `queued` means checked in and ready
 * for a court; only queued players are ever picked for a game.
 */
export type PlayerStatus = 'waitlisted' | 'signed_up' | 'queued' | 'playing';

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
  /** Parks picked for the home page's "My courts", by location name. */
  myCourts?: string[];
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

/**
 * What kind of event a session is — the thing a player is looking for. Separate
 * from PlayStyle, which is how games rotate once you're there: a tournament and
 * a skills clinic can both run as a round robin.
 */
export type EventType =
  | 'open_play'
  | 'dupr'
  | 'tournament'
  | 'clinic'
  | 'league'
  | 'demo_day';

/** In the order the home page shows them. */
export const EVENT_TYPES: { type: EventType; label: string; icon: string; hint: string }[] = [
  { type: 'open_play', label: 'Open Play', icon: '🏓', hint: 'Casual games. Show up and play.' },
  { type: 'dupr', label: 'DUPR Event', icon: '📈', hint: 'Games meant to count toward DUPR ratings.' },
  { type: 'tournament', label: 'Tournament', icon: '🏆', hint: 'Competitive play for a winner.' },
  { type: 'clinic', label: 'Skills Clinic', icon: '🎯', hint: 'Coaching and drills to improve your game.' },
  { type: 'league', label: 'League', icon: '📅', hint: 'Part of a recurring season.' },
  { type: 'demo_day', label: 'Demo Day', icon: '🎒', hint: 'Try out paddles and gear.' },
];

export const HOME_COURTS = [
  'Sherillbrook',
  'Paris Town Park',
  'Chancellor Park',
] as const;

export type HomeCourt = (typeof HOME_COURTS)[number];

/** Which courts the home page lists: every park, or the player's picks. */
export type CourtScope = 'all' | 'mine';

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
  eventType?: EventType;
  visibility: SessionVisibility;
  groupId?: string | null;
  createdAt: number;
  startsAt: number;
  /** Null for open-ended sessions. */
  endsAt?: number | null;
  /** Null for no limit. */
  maxPlayers?: number | null;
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
  eventType: EventType;
  visibility: SessionVisibility;
  groupId: string | null;
  groupName: string | null;
  organizerName: string;
  createdAt: number;
  startsAt: number;
  /** Null for open-ended sessions. */
  endsAt: number | null;
  isMember: boolean;
  isWaitlisted: boolean;
  maxPlayers: number | null;
  isFull: boolean;
  /** Null once a session starts: from then on a head count is live status. */
  goingCount: number | null;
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
  /** Have a spot but haven't checked in. */
  signedUp: SessionPlayer[];
  waitlist: SessionPlayer[];
  courts: CourtView[];
  recentGames: Game[];
  totalPlayers: number;
  gamesPlayed: number;
}

// ── plans ─────────────────────────────────────────────────────────────────────

/**
 * What people see for each plan. The stored values (basic/plus/pro) are older
 * than these names, so always show `label`, never the raw value.
 */
export const PLANS: { plan: AccountPlan; label: string; tagline: string; features: string[] }[] = [
  {
    plan: 'basic',
    label: 'Player',
    tagline: 'Free',
    features: ['Find and join any public session', 'Join groups and group sessions', 'Save your courts'],
  },
  {
    plan: 'plus',
    label: 'Host',
    tagline: 'For people who run the games',
    features: ['Everything in Player', 'Set up open play', 'Set up DUPR events',
      ...(LIVE_AVAILABILITY ? ['Live court availability'] : [])],
  },
  {
    plan: 'pro',
    label: 'Pro',
    tagline: 'For organizers and court owners',
    features: [
      'Everything in Host',
      'Set up tournaments, skills clinics, leagues and demo days',
      'List your facility and court schedule',
    ],
  },
];

export function planLabel(plan: AccountPlan): string {
  return PLANS.find((p) => p.plan === plan)?.label ?? 'Player';
}

/** The cheapest plan that can set this up. Mirrors can_host() in Postgres. */
export function planToHost(type: EventType): AccountPlan {
  return type === 'open_play' || type === 'dupr' ? 'plus' : 'pro';
}

export function canHost(plan: AccountPlan, type: EventType): boolean {
  return plan === 'pro' || plan === planToHost(type);
}

// ── facilities (Pro businesses) ───────────────────────────────────────────────

export const WEEKDAYS = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
] as const;

export const AMENITIES = [
  'Restrooms', 'Parking', 'Lighting', 'Pro shop', 'Paddle rental', 'Lessons', 'Water', 'Food & drinks',
] as const;

export interface FacilityHours {
  /** 0 = Sunday. */
  day: number;
  /** 24-hour "HH:MM". */
  startsAt: string;
  endsAt: string;
  activity: string;
}

export interface FacilityDetails {
  name: string;
  address: string;
  phone: string;
  website: string;
  description: string;
  indoorCourts: number;
  outdoorCourts: number;
  amenities: string[];
  schedule: FacilityHours[];
}

export interface Facility extends FacilityDetails {
  facilityId: string;
  isMine: boolean;
}

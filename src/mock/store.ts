// DEMO ONLY. This is the original prototype store: module-level state, wiped on
// refresh, with no server and no enforceable permissions. It is kept so the app
// runs before a Supabase project exists. The real implementation is the RPC path
// in src/data/api.ts — see supabase/migrations/.
import type { Session, SessionPlayer, PlayerStatus, Game, Profile, SessionBoard, CourtView, Team, PlayStyle, EventType, Gender, MlpState, MlpGame, MlpScoringMode, LocationSessionStatus, GroupRole, GroupSummary, GroupDetail, InvitePreview, SessionVisibility } from '../types';

export { AUTO_RELEASE_MS } from '../types';
export type { LocationSessionStatus } from '../types';

/**
 * The demo store reports raw per-location sessions. src/data/api.ts is what
 * adds physicalCourts/hasActivity and applies the plan lock, so that both
 * backends hand the UI the identical CourtAvailability shape.
 */
export interface DemoLocationStatus {
  location: string;
  sessions: LocationSessionStatus[];
}

// ── utils ─────────────────────────────────────────────────────────────────────

function uuid(): string {
  return crypto.randomUUID();
}

const CODE_WORDS = ['PICKLE', 'DINK', 'SERVE', 'RALLY', 'SMASH', 'VOLLEY', 'ACE', 'DROP', 'SPIN', 'LOB'];

function generateCode(): string {
  return CODE_WORDS[Math.floor(Math.random() * CODE_WORDS.length)] + Math.floor(Math.random() * 900 + 100);
}

// ── state ─────────────────────────────────────────────────────────────────────

interface DemoGroup {
  id: string;
  name: string;
  description: string;
}
interface DemoGroupMember {
  groupId: string;
  profileId: string;
  role: GroupRole;
  joinedAt: number;
}
interface DemoInvite {
  id: string;
  groupId: string;
  code: string;
  createdAt: number;
  expiresAt: number | null;
  maxUses: number | null;
  uses: number;
  revoked: boolean;
}

interface StoreState {
  sessions: Record<string, Session>;
  players: Record<string, SessionPlayer>;
  games: Record<string, Game>;
  profiles: Record<string, Profile>;
  groups: Record<string, DemoGroup>;
  groupMembers: DemoGroupMember[];
  invites: Record<string, DemoInvite>;
  currentUserId: string | null;
}

const state: StoreState = {
  sessions: {},
  players: {},
  games: {},
  profiles: {},
  groups: {},
  groupMembers: [],
  invites: {},
  currentUserId: null,
};

type Listener = () => void;
const listeners = new Set<Listener>();

function notify() {
  listeners.forEach((l) => l());
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Lets src/data/api.ts re-render demo consumers after changing the preview plan. */
export function notifyDemo(): void {
  notify();
}

/** Everyone in demo mode is an unauthenticated stand-in on the free tier. */
function demoProfile(id: string, name: string, rating: number, gender?: Gender): Profile {
  return { id, name, rating, gender, plan: 'basic', isGuest: true };
}

// ── queries ───────────────────────────────────────────────────────────────────

export function getCurrentUser(): Profile | null {
  return state.currentUserId ? (state.profiles[state.currentUserId] ?? null) : null;
}

export function isOrganizer(sessionId: string): boolean {
  const session = state.sessions[sessionId];
  return !!session && state.currentUserId === session.organizerId;
}

/** Mirrors session_is_over() in Postgres. */
function isOver(s: Session): boolean {
  if (s.releasedAt) return true;
  return !!s.endsAt && s.endsAt < Date.now() && !Object.values(state.games).some(
    (g) => g.sessionId === s.id && g.status === 'active',
  );
}

export function getCurrentSessions(): Session[] {
  if (!state.currentUserId) return [];
  const sessionIds = new Set(
    Object.values(state.players)
      .filter((p) => p.profileId === state.currentUserId)
      .map((p) => p.sessionId),
  );
  return [...sessionIds]
    .map((id) => state.sessions[id])
    .filter((s) => s && !isOver(s))
    .sort((a, b) => a.startsAt - b.startsAt);
}

export function getCurrentPlayerInSession(sessionId: string): SessionPlayer | null {
  if (!state.currentUserId) return null;
  return (
    Object.values(state.players).find(
      (p) => p.sessionId === sessionId && p.profileId === state.currentUserId,
    ) ?? null
  );
}

export function getSessionBoard(sessionId: string): SessionBoard | null {
  const session = state.sessions[sessionId];
  if (!session) return null;

  const organizer = state.profiles[session.organizerId];
  const allPlayers = Object.values(state.players).filter((p) => p.sessionId === sessionId);

  const queue = allPlayers
    .filter((p) => p.status === 'queued')
    .sort((a, b) => a.queuedAt - b.queuedAt);

  const sessionGames = Object.values(state.games).filter((g) => g.sessionId === sessionId);
  const activeGames = sessionGames.filter((g) => g.status === 'active');
  const finishedGames = sessionGames
    .filter((g) => g.status === 'finished')
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));

  const courts: CourtView[] = Array.from({ length: session.courtCount }, (_, i) => ({
    courtIndex: i + 1,
    game: activeGames.find((g) => g.courtIndex === i + 1) ?? null,
  }));

  return {
    session,
    organizerName: organizer?.name ?? 'Unknown',
    queue,
    signedUp: allPlayers.filter((p) => p.status === 'signed_up'),
    waitlist: allPlayers.filter((p) => p.status === 'waitlisted'),
    courts,
    recentGames: finishedGames.slice(0, 10),
    totalPlayers: allPlayers.filter((p) => p.status !== 'waitlisted').length,
    gamesPlayed: finishedGames.length,
  };
}

export function getLocationAvailability(): DemoLocationStatus[] {
  return ['Sherillbrook', 'Paris Town Park', 'Chancellor Park'].map((location) => {
    const sessions = Object.values(state.sessions)
      .filter((s) => s.location === location && s.startsAt <= Date.now())
      .map((s): LocationSessionStatus => {
        const players = Object.values(state.players).filter((p) => p.sessionId === s.id);
        const activeCourts = Object.values(state.games).filter(
          (g) => g.sessionId === s.id && g.status === 'active',
        ).length;
        const lastGame = Object.values(state.games)
          .filter((g) => g.sessionId === s.id && g.status === 'finished')
          .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0];
        const lastActivityAt = lastGame?.endedAt ?? s.createdAt;
        const isReleased = isOver(s);
        // Released sessions only count courts that have an active game
        const effectiveCourtCount = isReleased ? activeCourts : s.courtCount;
        return {
          sessionId: s.id,
          title: s.title,
          playStyle: s.playStyle,
          courtCount: effectiveCourtCount,
          activeCourts,
          queuedPlayers: players.filter((p) => p.status === 'queued').length,
          playingPlayers: players.filter((p) => p.status === 'playing').length,
          lastActivityAt,
          isReleased,
        };
      })
      // Hide sessions that are fully released with no active courts
      .filter((s) => !(s.isReleased && s.courtCount === 0));
    return { location, sessions };
  });
}

export function autoReleaseSession(sessionId: string): void {
  const session = state.sessions[sessionId];
  if (!session || session.releasedAt) return;
  state.sessions[sessionId] = { ...session, releasedAt: Date.now() };
  notify();
}

// ── mutations ─────────────────────────────────────────────────────────────────

export function createSession(params: {
  title: string;
  description: string;
  courtCount: number;
  location: string;
  playStyle: PlayStyle;
  organizerName: string;
  organizerRating: number;
  organizerGender?: Gender;
  eventType?: EventType;
  visibility?: SessionVisibility;
  groupId?: string | null;
  startsAt?: number;
  durationMinutes?: number;
  repeatWeeks?: number;
  maxPlayers?: number;
}): { sessionId: string } {
  const organizerId = state.currentUserId ?? uuid();
  state.profiles[organizerId] = demoProfile(
    organizerId,
    params.organizerName,
    params.organizerRating,
    params.organizerGender,
  );
  state.currentUserId = organizerId;

  const firstStart = params.startsAt ?? Date.now();
  const ids = Array.from({ length: params.repeatWeeks ?? 1 }, (_, week) => {
    const start = new Date(firstStart);
    start.setDate(start.getDate() + week * 7); // local dates, so DST keeps the hour
    const startsAt = start.getTime();

    const sessionId = uuid();
    state.sessions[sessionId] = {
      id: sessionId,
      code: generateCode(),
      title: params.title,
      description: params.description,
      organizerId,
      courtCount: Math.max(1, params.courtCount),
      location: params.location,
      playStyle: params.playStyle,
      eventType: params.eventType ?? 'open_play',
      visibility: params.visibility ?? 'public',
      groupId: params.groupId ?? null,
      createdAt: Date.now(),
      startsAt,
      endsAt: params.durationMinutes ? startsAt + params.durationMinutes * 60_000 : null,
      maxPlayers: params.maxPlayers ?? null,
    };

    // Organizer auto-joins queue
    const playerId = uuid();
    state.players[playerId] = {
      id: playerId,
      sessionId,
      profileId: organizerId,
      name: params.organizerName,
      rating: params.organizerRating,
      gender: params.organizerGender,
      status: nextPlayerStatus(sessionId),
      queuedAt: Date.now(),
    };
    return sessionId;
  });

  notify();
  return { sessionId: ids[0] };
}

export function joinSession(params: {
  code: string;
  name: string;
  rating: number;
  gender?: Gender;
}): { success: true; sessionId: string } | { success: false; error: string } {
  const session = Object.values(state.sessions).find(
    (s) => s.code === params.code.toUpperCase().trim(),
  );
  if (!session) {
    return { success: false, error: 'Session not found — double-check the code.' };
  }

  if (!state.currentUserId) {
    const profileId = uuid();
    state.profiles[profileId] = demoProfile(profileId, params.name, params.rating, params.gender);
    state.currentUserId = profileId;
  } else {
    state.profiles[state.currentUserId] = {
      ...state.profiles[state.currentUserId],
      name: params.name,
      rating: params.rating,
      gender: params.gender,
    };
  }

  const profileId = state.currentUserId;

  const existing = Object.values(state.players).find(
    (p) => p.sessionId === session.id && p.profileId === profileId,
  );
  if (existing) {
    return { success: true, sessionId: session.id };
  }

  const playerId = uuid();
  state.players[playerId] = {
    id: playerId,
    sessionId: session.id,
    profileId,
    name: params.name,
    rating: params.rating,
    gender: params.gender,
    status: nextPlayerStatus(session.id),
    queuedAt: Date.now(),
  };

  notify();
  return { success: true, sessionId: session.id };
}

export function addPlayerToSession(
  sessionId: string,
  name: string,
  rating: number,
  gender?: Gender,
): { success: boolean; error?: string } {
  if (!isOrganizer(sessionId)) return { success: false, error: 'Not authorized' };

  const profileId = uuid();
  state.profiles[profileId] = demoProfile(profileId, name, rating, gender);

  const playerId = uuid();
  state.players[playerId] = {
    id: playerId,
    sessionId,
    profileId,
    name,
    rating,
    gender,
    status: 'queued',
    queuedAt: Date.now(),
  };

  notify();
  return { success: true };
}

// Sign-ups. These mirror next_player_status, promote_from_waitlist, check_in and
// admit_player in Postgres, which are the real rules.

function isFull(session: Session): boolean {
  return !!session.maxPlayers && Object.values(state.players).filter(
    (p) => p.sessionId === session.id && p.status !== 'waitlisted',
  ).length >= session.maxPlayers;
}

function nextPlayerStatus(sessionId: string): PlayerStatus {
  const session = state.sessions[sessionId];
  if (isFull(session)) return 'waitlisted';
  return session.startsAt > Date.now() ? 'signed_up' : 'queued';
}

export function removePlayer(playerId: string): void {
  const removed = state.players[playerId];
  delete state.players[playerId];
  const session = removed && state.sessions[removed.sessionId];
  if (session?.maxPlayers && removed.status !== 'waitlisted' && !isFull(session)) {
    const next = Object.values(state.players).find(
      (p) => p.sessionId === session.id && p.status === 'waitlisted',
    );
    if (next) state.players[next.id] = { ...next, status: 'signed_up' };
  }
  notify();
}

export function checkIn(playerId: string): { success: boolean; error?: string } {
  const player = state.players[playerId];
  if (!player) return { success: false, error: 'That player is no longer in this session.' };
  if (state.sessions[player.sessionId].startsAt > Date.now() + 60 * 60 * 1000) {
    return { success: false, error: 'Check-in opens an hour before the start.' };
  }
  if (player.status === 'signed_up') {
    state.players[playerId] = { ...player, status: 'queued', queuedAt: Date.now() };
  }
  notify();
  return { success: true };
}

export function admitPlayer(playerId: string): void {
  const player = state.players[playerId];
  if (player?.status === 'waitlisted') {
    state.players[playerId] = { ...player, status: 'signed_up' };
  }
  notify();
}

function pickMixedRandomTeams(
  queued: SessionPlayer[],
): { players: SessionPlayer[]; teams: [Team, Team] } | null {
  const males = queued.filter((p) => p.gender === 'M');
  const females = queued.filter((p) => p.gender === 'F');
  if (males.length < 2 || females.length < 2) return null;

  const [m1, m2] = males;
  const [f1, f2] = females;
  return {
    players: [m1, m2, f1, f2],
    teams: [
      { playerIds: [m1.profileId, f2.profileId], playerNames: [m1.name, f2.name], ratings: [m1.rating, f2.rating] },
      { playerIds: [m2.profileId, f1.profileId], playerNames: [m2.name, f1.name], ratings: [m2.rating, f1.rating] },
    ],
  };
}

function pickLadderTeams(candidates: SessionPlayer[], recentGames: Game[]): [Team, Team] {
  const [p1, p2, p3, p4] = candidates;
  const pairKey = (a: string, b: string) => [a, b].sort().join('|');

  const recentPartners = new Set<string>();
  recentGames.slice(0, 6).forEach((g) => {
    g.teams.forEach((t) => {
      if (t.playerIds.length === 2)
        recentPartners.add(pairKey(t.playerIds[0], t.playerIds[1]));
    });
  });

  const options: [SessionPlayer, SessionPlayer, SessionPlayer, SessionPlayer][] = [
    [p1, p2, p3, p4],
    [p1, p3, p2, p4],
    [p1, p4, p2, p3],
  ];

  const [a1, a2, b1, b2] = options
    .map((o) => ({
      o,
      repeats:
        (recentPartners.has(pairKey(o[0].profileId, o[1].profileId)) ? 1 : 0) +
        (recentPartners.has(pairKey(o[2].profileId, o[3].profileId)) ? 1 : 0),
    }))
    .sort((x, y) => x.repeats - y.repeats)[0].o;

  return [
    { playerIds: [a1.profileId, a2.profileId], playerNames: [a1.name, a2.name], ratings: [a1.rating, a2.rating] },
    { playerIds: [b1.profileId, b2.profileId], playerNames: [b1.name, b2.name], ratings: [b1.rating, b2.rating] },
  ];
}

export function startNextGame(sessionId: string): { success: boolean; error?: string } {
  if (!isOrganizer(sessionId)) return { success: false, error: 'Not authorized' };

  const session = state.sessions[sessionId];

  const activeGames = Object.values(state.games).filter(
    (g) => g.sessionId === sessionId && g.status === 'active',
  );
  const usedCourts = new Set(activeGames.map((g) => g.courtIndex));
  let courtIndex = -1;
  for (let i = 1; i <= session.courtCount; i++) {
    if (!usedCourts.has(i)) {
      courtIndex = i;
      break;
    }
  }
  if (courtIndex === -1) return { success: false, error: 'All courts are in use.' };

  const queued = Object.values(state.players)
    .filter((p) => p.sessionId === sessionId && p.status === 'queued')
    .sort((a, b) => a.queuedAt - b.queuedAt);

  if (queued.length < 4) {
    return {
      success: false,
      error: `Need 4 players in queue to start (have ${queued.length}).`,
    };
  }

  let gamePlayers: SessionPlayer[];
  let team0: Team;
  let team1: Team;

  if (session.playStyle === 'mixed_random') {
    const mixed = pickMixedRandomTeams(queued);
    if (mixed) {
      ({ players: gamePlayers, teams: [team0, team1] } = mixed);
    } else {
      const [p1, p2, p3, p4] = queued;
      gamePlayers = [p1, p2, p3, p4];
      team0 = { playerIds: [p1.profileId, p2.profileId], playerNames: [p1.name, p2.name], ratings: [p1.rating, p2.rating] };
      team1 = { playerIds: [p3.profileId, p4.profileId], playerNames: [p3.name, p4.name], ratings: [p3.rating, p4.rating] };
    }
  } else if (session.playStyle === 'ladder') {
    const [p1, p2, p3, p4] = queued;
    gamePlayers = [p1, p2, p3, p4];
    const recentFinished = Object.values(state.games)
      .filter((g) => g.sessionId === sessionId && g.status === 'finished')
      .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
    [team0, team1] = pickLadderTeams(gamePlayers, recentFinished);
  } else {
    const [p1, p2, p3, p4] = queued;
    gamePlayers = [p1, p2, p3, p4];
    team0 = { playerIds: [p1.profileId, p2.profileId], playerNames: [p1.name, p2.name], ratings: [p1.rating, p2.rating] };
    team1 = { playerIds: [p3.profileId, p4.profileId], playerNames: [p3.name, p4.name], ratings: [p3.rating, p4.rating] };
  }

  const game: Game = {
    id: uuid(),
    sessionId,
    teams: [team0, team1],
    courtIndex,
    status: 'active',
    startedAt: Date.now(),
  };
  state.games[game.id] = game;

  gamePlayers.forEach((p) => {
    state.players[p.id] = { ...p, status: 'playing' };
  });

  notify();
  return { success: true };
}

export function endGame(
  gameId: string,
  winnerTeam?: 0 | 1,
): { success: boolean; error?: string } {
  const game = state.games[gameId];
  if (!game || game.status !== 'active') return { success: false, error: 'Game not found' };
  if (!isOrganizer(game.sessionId)) return { success: false, error: 'Not authorized' };

  const now = Date.now();
  state.games[gameId] = { ...game, status: 'finished', endedAt: now, winnerTeam };

  const allPlayerIds = [...game.teams[0].playerIds, ...game.teams[1].playerIds];
  Object.values(state.players)
    .filter((p) => p.sessionId === game.sessionId && allPlayerIds.includes(p.profileId))
    .forEach((p) => {
      state.players[p.id] = { ...p, status: 'queued', queuedAt: now + 1 };
    });

  notify();
  return { success: true };
}

export function addCourt(sessionId: string): { success: boolean; error?: string } {
  if (!isOrganizer(sessionId)) return { success: false, error: 'Not authorized' };
  const session = state.sessions[sessionId];
  if (!session) return { success: false, error: 'Session not found' };
  state.sessions[sessionId] = { ...session, courtCount: session.courtCount + 1 };
  notify();
  return { success: true };
}

export function removeCourt(sessionId: string, courtIndex: number): { success: boolean; error?: string } {
  if (!isOrganizer(sessionId)) return { success: false, error: 'Not authorized' };
  const session = state.sessions[sessionId];
  if (!session) return { success: false, error: 'Session not found' };
  if (session.courtCount <= 1) return { success: false, error: 'Need at least 1 court.' };

  const hasActiveGame = Object.values(state.games).some(
    (g) => g.sessionId === sessionId && g.status === 'active' && g.courtIndex === courtIndex,
  );
  if (hasActiveGame) return { success: false, error: 'Finish the active game first.' };

  // Shift down any active games on higher-numbered courts so numbering stays contiguous
  Object.values(state.games)
    .filter((g) => g.sessionId === sessionId && g.courtIndex > courtIndex)
    .forEach((g) => {
      state.games[g.id] = { ...g, courtIndex: g.courtIndex - 1 };
    });

  state.sessions[sessionId] = { ...session, courtCount: session.courtCount - 1 };
  notify();
  return { success: true };
}

// ── groups (demo) ─────────────────────────────────────────────────────────────
//
// Mirrors the shape of the real RPCs closely enough to exercise the UI, but with
// none of the real enforcement: everything here is a local object a devtools user
// could rewrite. The authority is supabase/migrations/20260714120300_groups_rpc.sql.

function ensureDemoUser(): string {
  if (!state.currentUserId) {
    const id = uuid();
    state.profiles[id] = demoProfile(id, 'You', 3.5);
    state.currentUserId = id;
  }
  return state.currentUserId;
}

export function isDemoGroupMember(groupId: string | null | undefined): boolean {
  if (!groupId || !state.currentUserId) return false;
  return state.groupMembers.some(
    (m) => m.groupId === groupId && m.profileId === state.currentUserId,
  );
}

function demoGroupRole(groupId: string): GroupRole | null {
  return (
    state.groupMembers.find(
      (m) => m.groupId === groupId && m.profileId === state.currentUserId,
    )?.role ?? null
  );
}

export function createGroup(name: string, description: string): { groupId: string } {
  const uid = ensureDemoUser();
  const id = uuid();
  state.groups[id] = { id, name: name.trim(), description: description.trim() };
  state.groupMembers.push({ groupId: id, profileId: uid, role: 'admin', joinedAt: Date.now() });
  notify();
  return { groupId: id };
}

export function getMyGroups(): GroupSummary[] {
  if (!state.currentUserId) return [];
  return state.groupMembers
    .filter((m) => m.profileId === state.currentUserId)
    .map((m) => {
      const g = state.groups[m.groupId];
      if (!g) return null;
      return {
        groupId: g.id,
        name: g.name,
        description: g.description,
        role: m.role,
        memberCount: state.groupMembers.filter((x) => x.groupId === g.id).length,
        sessionCount: Object.values(state.sessions).filter(
          (s) => s.groupId === g.id && !s.releasedAt,
        ).length,
        joinedAt: m.joinedAt,
      } as GroupSummary;
    })
    .filter((g): g is GroupSummary => g !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function getGroup(groupId: string): GroupDetail | null {
  const g = state.groups[groupId];
  if (!g || !isDemoGroupMember(groupId)) return null;
  const amAdmin = demoGroupRole(groupId) === 'admin';
  return {
    groupId: g.id,
    name: g.name,
    description: g.description,
    amAdmin,
    members: state.groupMembers
      .filter((m) => m.groupId === groupId)
      .map((m) => {
        const p = state.profiles[m.profileId];
        return {
          profileId: m.profileId,
          name: p?.name ?? 'Player',
          rating: p?.rating ?? 3.5,
          role: m.role,
          isMe: m.profileId === state.currentUserId,
          joinedAt: m.joinedAt,
        };
      })
      .sort((a, b) => a.role.localeCompare(b.role) || a.name.localeCompare(b.name)),
    invites: amAdmin
      ? Object.values(state.invites)
          .filter((i) => i.groupId === groupId)
          .map((i) => ({
            inviteId: i.id,
            code: i.code,
            createdAt: i.createdAt,
            expiresAt: i.expiresAt,
            maxUses: i.maxUses,
            uses: i.uses,
            isActive:
              !i.revoked &&
              (i.expiresAt === null || i.expiresAt > Date.now()) &&
              (i.maxUses === null || i.uses < i.maxUses),
          }))
          .sort((a, b) => b.createdAt - a.createdAt)
      : null,
  };
}

export function createGroupInvite(
  groupId: string,
  expiresInHours: number | null,
  maxUses: number | null,
): { success: boolean; code?: string; error?: string } {
  if (demoGroupRole(groupId) !== 'admin') {
    return { success: false, error: 'Only group admins can create invite links.' };
  }
  const id = uuid();
  const code = uuid().replace(/-/g, '').slice(0, 22);
  state.invites[id] = {
    id,
    groupId,
    code,
    createdAt: Date.now(),
    expiresAt: expiresInHours ? Date.now() + expiresInHours * 3600_000 : null,
    maxUses,
    uses: 0,
    revoked: false,
  };
  notify();
  return { success: true, code };
}

export function revokeGroupInvite(inviteId: string): void {
  const inv = state.invites[inviteId];
  if (!inv || demoGroupRole(inv.groupId) !== 'admin') return;
  state.invites[inviteId] = { ...inv, revoked: true };
  notify();
}

function findInvite(code: string): DemoInvite | undefined {
  return Object.values(state.invites).find((i) => i.code === code.trim());
}

function inviteProblem(inv: DemoInvite | undefined): string | null {
  if (!inv) return 'That invite link is not valid.';
  if (inv.revoked) return 'That invite link was revoked.';
  if (inv.expiresAt !== null && inv.expiresAt <= Date.now()) return 'That invite link has expired.';
  if (inv.maxUses !== null && inv.uses >= inv.maxUses) return 'That invite link has been used up.';
  return null;
}

export function previewGroupInvite(code: string): InvitePreview {
  const inv = findInvite(code);
  const problem = inviteProblem(inv);
  if (problem || !inv) return { valid: false, reason: problem ?? 'Invalid link.' };
  const g = state.groups[inv.groupId];
  return {
    valid: true,
    groupId: g.id,
    name: g.name,
    description: g.description,
    memberCount: state.groupMembers.filter((m) => m.groupId === g.id).length,
    alreadyMember: isDemoGroupMember(g.id),
  };
}

export function joinGroupByCode(
  code: string,
): { success: boolean; groupId?: string; error?: string } {
  const inv = findInvite(code);
  const problem = inviteProblem(inv);
  if (problem || !inv) return { success: false, error: problem ?? 'Invalid link.' };

  const uid = ensureDemoUser();
  const already = isDemoGroupMember(inv.groupId);
  if (!already) {
    state.groupMembers.push({
      groupId: inv.groupId,
      profileId: uid,
      role: 'member',
      joinedAt: Date.now(),
    });
    state.invites[inv.id] = { ...inv, uses: inv.uses + 1 };
  }
  notify();
  return { success: true, groupId: inv.groupId };
}

export function setGroupMemberRole(
  groupId: string,
  profileId: string,
  role: GroupRole,
): { success: boolean; error?: string } {
  if (demoGroupRole(groupId) !== 'admin') {
    return { success: false, error: 'Only group admins can change roles.' };
  }
  const admins = state.groupMembers.filter((m) => m.groupId === groupId && m.role === 'admin');
  const target = state.groupMembers.find(
    (m) => m.groupId === groupId && m.profileId === profileId,
  );
  if (!target) return { success: false, error: 'Not a member.' };
  if (role === 'member' && target.role === 'admin' && admins.length <= 1) {
    return { success: false, error: 'A group needs at least one admin. Promote someone else first.' };
  }
  target.role = role;
  notify();
  return { success: true };
}

export function removeGroupMember(
  groupId: string,
  profileId: string,
): { success: boolean; error?: string } {
  const isAdmin = demoGroupRole(groupId) === 'admin';
  if (!isAdmin && profileId !== state.currentUserId) {
    return { success: false, error: 'Only group admins can remove members.' };
  }
  const admins = state.groupMembers.filter((m) => m.groupId === groupId && m.role === 'admin');
  const target = state.groupMembers.find(
    (m) => m.groupId === groupId && m.profileId === profileId,
  );
  if (target?.role === 'admin' && admins.length <= 1) {
    return { success: false, error: 'You are the only admin. Promote someone else before leaving.' };
  }
  state.groupMembers = state.groupMembers.filter(
    (m) => !(m.groupId === groupId && m.profileId === profileId),
  );
  notify();
  return { success: true };
}

/** Sessions the demo user is allowed to see listed: public, or from their groups. */
export function getVisibleSessions(): Session[] {
  return Object.values(state.sessions)
    .filter((s) => !isOver(s))
    .filter(
      (s) =>
        s.visibility === 'public' ||
        isDemoGroupMember(s.groupId) ||
        s.organizerId === state.currentUserId,
    )
    .sort((a, b) => a.startsAt - b.startsAt);
}

export function canJoinDemoSession(sessionId: string): boolean {
  const s = state.sessions[sessionId];
  if (!s || s.releasedAt) return false;
  return s.visibility === 'public' || isDemoGroupMember(s.groupId);
}

export function joinSessionById(
  sessionId: string,
): { success: boolean; sessionId?: string; error?: string } {
  const s = state.sessions[sessionId];
  if (!s) return { success: false, error: 'Session not found.' };
  if (isOver(s)) return { success: false, error: 'That session has already wrapped up.' };
  if (s.visibility === 'group' && !isDemoGroupMember(s.groupId)) {
    return { success: false, error: 'That session is private to its group.' };
  }
  const uid = ensureDemoUser();
  const me = state.profiles[uid];
  const existing = Object.values(state.players).find(
    (p) => p.sessionId === sessionId && p.profileId === uid,
  );
  if (!existing) {
    const playerId = uuid();
    state.players[playerId] = {
      id: playerId,
      sessionId,
      profileId: uid,
      name: me.name,
      rating: me.rating,
      gender: me.gender,
      status: nextPlayerStatus(sessionId),
      queuedAt: Date.now(),
    };
  }
  notify();
  return { success: true, sessionId };
}

export function getGroupName(groupId: string | null | undefined): string | null {
  return groupId ? (state.groups[groupId]?.name ?? null) : null;
}

// ── MLP ───────────────────────────────────────────────────────────────────────

const mlpSessions: Record<string, MlpState[]> = {};

export function getMlpCourts(sessionId: string): MlpState[] | null {
  return mlpSessions[sessionId] ?? null;
}

export function initMlpSession(sessionId: string, courts: MlpState[]): void {
  mlpSessions[sessionId] = courts;
  notify();
}

// Timer preset and scoring mode apply to all courts in the session
export function setMlpTimerPreset(sessionId: string, seconds: number): void {
  const courts = mlpSessions[sessionId];
  if (!courts || !isOrganizer(sessionId)) return;
  mlpSessions[sessionId] = courts.map((c) => ({ ...c, timerPreset: seconds }));
  notify();
}

export function setMlpScoringMode(sessionId: string, mode: MlpScoringMode): void {
  const courts = mlpSessions[sessionId];
  if (!courts || !isOrganizer(sessionId)) return;
  mlpSessions[sessionId] = courts.map((c) => ({ ...c, scoringMode: mode }));
  notify();
}

export function startMlpGame(sessionId: string, courtIndex: number, gameIndex: number): void {
  const courts = mlpSessions[sessionId];
  if (!courts || !isOrganizer(sessionId)) return;
  const s = courts[courtIndex];
  if (!s) return;

  let teamAScore = 0;
  let teamBScore = 0;
  if (s.scoringMode === 'running' && gameIndex > 0) {
    const lastFinished = s.games
      .slice(0, gameIndex)
      .filter((g) => g.status === 'finished')
      .at(-1);
    if (lastFinished) {
      teamAScore = lastFinished.teamAScore;
      teamBScore = lastFinished.teamBScore;
    }
  }

  const updated: MlpGame = {
    ...s.games[gameIndex],
    status: 'active',
    startedAt: Date.now(),
    timerSeconds: s.timerPreset,
    teamAScore,
    teamBScore,
  };
  const games = s.games.slice() as MlpState['games'];
  games[gameIndex] = updated;
  const updatedCourts = courts.slice();
  updatedCourts[courtIndex] = { ...s, games };
  mlpSessions[sessionId] = updatedCourts;
  notify();
}

export function updateMlpScore(
  sessionId: string,
  courtIndex: number,
  gameIndex: number,
  teamAScore: number,
  teamBScore: number,
): void {
  const courts = mlpSessions[sessionId];
  if (!courts || !isOrganizer(sessionId)) return;
  const s = courts[courtIndex];
  if (!s) return;
  const updated: MlpGame = { ...s.games[gameIndex], teamAScore, teamBScore };
  const games = s.games.slice() as MlpState['games'];
  games[gameIndex] = updated;
  const updatedCourts = courts.slice();
  updatedCourts[courtIndex] = { ...s, games };
  mlpSessions[sessionId] = updatedCourts;
  notify();
}

export function endMlpGame(sessionId: string, courtIndex: number, gameIndex: number): void {
  const courts = mlpSessions[sessionId];
  if (!courts || !isOrganizer(sessionId)) return;
  const s = courts[courtIndex];
  if (!s) return;
  const updated: MlpGame = { ...s.games[gameIndex], status: 'finished', endedAt: Date.now() };
  const games = s.games.slice() as MlpState['games'];
  games[gameIndex] = updated;
  const updatedCourts = courts.slice();
  updatedCourts[courtIndex] = { ...s, games };
  mlpSessions[sessionId] = updatedCourts;
  notify();
}

// ── demo seed ─────────────────────────────────────────────────────────────────

export function seedDemo(): { sessionId: string } {
  const { sessionId } = createSession({
    title: 'Thursday Evening Pickleball',
    description: 'Open play · All skill levels welcome',
    courtCount: 2,
    location: 'Chancellor Park',
    playStyle: 'open_play',
    organizerName: 'You (Organizer)',
    organizerRating: 3.5,
  });

  const demoPlayers = [
    { name: 'Marcus Williams', rating: 3.5 },
    { name: 'Sara Chen', rating: 4.0 },
    { name: 'Diego Reyes', rating: 2.5 },
    { name: 'Priya Patel', rating: 3.0 },
    { name: 'Tom Baker', rating: 4.5 },
    { name: 'Keiko Yamamoto', rating: 3.5 },
    { name: 'Carlos Mendez', rating: 2.0 },
    { name: 'Amara Johnson', rating: 4.0 },
  ];

  demoPlayers.forEach(({ name, rating }) => {
    addPlayerToSession(sessionId, name, rating);
  });

  return { sessionId };
}

export function seedDemoLadder(): { sessionId: string } {
  const { sessionId } = createSession({
    title: 'Saturday Ladder Challenge',
    description: 'Challenge players nearby in the standings to climb',
    courtCount: 2,
    location: 'Sherillbrook',
    playStyle: 'ladder',
    organizerName: 'You (Organizer)',
    organizerRating: 4.0,
  });

  // Players seeded highest-to-lowest rating so queue order = ladder rank
  const rankedPlayers = [
    { name: 'Tom Baker', rating: 4.5 },
    { name: 'Sara Chen', rating: 4.0 },
    { name: 'Amara Johnson', rating: 4.0 },
    { name: 'Marcus Williams', rating: 3.5 },
    { name: 'Keiko Yamamoto', rating: 3.5 },
    { name: 'Priya Patel', rating: 3.0 },
    { name: 'Diego Reyes', rating: 2.5 },
    { name: 'Carlos Mendez', rating: 2.0 },
  ];

  rankedPlayers.forEach(({ name, rating }) => {
    addPlayerToSession(sessionId, name, rating);
  });

  return { sessionId };
}

export function seedDemoRoundRobin(): { sessionId: string } {
  const { sessionId } = createSession({
    title: 'Sunday Round Robin',
    description: 'Everyone plays with and against everyone',
    courtCount: 3,
    location: 'Paris Town Park',
    playStyle: 'round_robin',
    organizerName: 'You (Organizer)',
    organizerRating: 3.5,
  });

  const players = [
    { name: 'Marcus Williams', rating: 3.5 },
    { name: 'Sara Chen', rating: 4.0 },
    { name: 'Diego Reyes', rating: 2.5 },
    { name: 'Priya Patel', rating: 3.0 },
    { name: 'Tom Baker', rating: 4.5 },
    { name: 'Keiko Yamamoto', rating: 3.5 },
    { name: 'Carlos Mendez', rating: 2.0 },
    { name: 'Amara Johnson', rating: 4.0 },
    { name: 'Ryan Scott', rating: 3.0 },
    { name: 'Zoe Morgan', rating: 3.5 },
    { name: 'Noah Kim', rating: 2.5 },
  ];

  players.forEach(({ name, rating }) => addPlayerToSession(sessionId, name, rating));
  return { sessionId };
}

export function seedDemoKingOfCourt(): { sessionId: string } {
  const { sessionId } = createSession({
    title: 'Wednesday King of the Court',
    description: 'Winners stay · Losers rotate out',
    courtCount: 2,
    location: 'Sherillbrook',
    playStyle: 'king_of_court',
    organizerName: 'You (Organizer)',
    organizerRating: 4.0,
  });

  const players = [
    { name: 'Tom Baker', rating: 4.5 },
    { name: 'Sara Chen', rating: 4.0 },
    { name: 'Amara Johnson', rating: 4.0 },
    { name: 'Marcus Williams', rating: 3.5 },
    { name: 'Keiko Yamamoto', rating: 3.5 },
    { name: 'Priya Patel', rating: 3.0 },
    { name: 'Diego Reyes', rating: 2.5 },
    { name: 'Carlos Mendez', rating: 2.0 },
  ];

  players.forEach(({ name, rating }) => addPlayerToSession(sessionId, name, rating));
  startNextGame(sessionId);
  startNextGame(sessionId);
  return { sessionId };
}

export function seedDemoMixedRandom(): { sessionId: string } {
  const { sessionId } = createSession({
    title: 'Friday Mixed Random',
    description: 'Randomly mixed partners each round',
    courtCount: 2,
    location: 'Chancellor Park',
    playStyle: 'mixed_random',
    organizerName: 'You (Organizer)',
    organizerRating: 3.0,
  });

  const players: { name: string; rating: number; gender: Gender }[] = [
    { name: 'Marcus Williams', rating: 3.5, gender: 'M' },
    { name: 'Sara Chen',       rating: 4.0, gender: 'F' },
    { name: 'Diego Reyes',     rating: 2.5, gender: 'M' },
    { name: 'Priya Patel',     rating: 3.0, gender: 'F' },
    { name: 'Tom Baker',       rating: 4.5, gender: 'M' },
    { name: 'Keiko Yamamoto',  rating: 3.5, gender: 'F' },
    { name: 'Carlos Mendez',   rating: 2.0, gender: 'M' },
    { name: 'Amara Johnson',   rating: 4.0, gender: 'F' },
    { name: 'Jake Torres',     rating: 3.0, gender: 'M' },
    { name: 'Chloe Davis',     rating: 3.5, gender: 'F' },
  ];

  const shuffled = players.slice().sort(() => Math.random() - 0.5);
  shuffled.forEach(({ name, rating, gender }) => addPlayerToSession(sessionId, name, rating, gender));
  startNextGame(sessionId);
  startNextGame(sessionId);
  return { sessionId };
}

export function seedDemoTeamPlay(): { sessionId: string } {
  const { sessionId } = createSession({
    title: 'Friday Night MLP',
    description: '2 courts · 16 players',
    courtCount: 2,
    location: 'Sherillbrook',
    playStyle: 'mlp_team',
    organizerName: 'You (Organizer)',
    organizerRating: 4.0,
  });

  const T = 15 * 60; // 15-minute timer preset

  const pendingGame = (
    type: MlpGame['type'],
    aN: [string, string],
    bN: [string, string],
  ): MlpGame => ({
    type, teamAPlayerNames: aN, teamBPlayerNames: bN,
    teamAScore: 0, teamBScore: 0,
    timerSeconds: T, startedAt: null, endedAt: null, status: 'pending',
  });

  initMlpSession(sessionId, [
    // Court 1 — Aces vs Dinks
    // Aces: Tom(M), Marcus(M), Sara(F), Priya(F)
    // Dinks: Diego(M), Carlos(M), Keiko(F), Amara(F)
    {
      teamAName: 'Aces', teamBName: 'Dinks',
      timerPreset: T, scoringMode: 'running',
      games: [
        pendingGame('mixed_1', ['Tom Baker', 'Sara Chen'], ['Diego Reyes', 'Keiko Yamamoto']),
        pendingGame('mixed_2', ['Marcus Williams', 'Priya Patel'], ['Carlos Mendez', 'Amara Johnson']),
        pendingGame('mens',    ['Tom Baker', 'Marcus Williams'], ['Diego Reyes', 'Carlos Mendez']),
        pendingGame('womens',  ['Sara Chen', 'Priya Patel'], ['Keiko Yamamoto', 'Amara Johnson']),
      ],
    },
    // Court 2 — Stacks vs Drops
    // Stacks: Ryan(M), Jake(M), Zoe(F), Chloe(F)
    // Drops:  Noah(M), Alex(M), Olivia(F), Ava(F)
    {
      teamAName: 'Stacks', teamBName: 'Drops',
      timerPreset: T, scoringMode: 'running',
      games: [
        pendingGame('mixed_1', ['Ryan Scott', 'Zoe Morgan'], ['Noah Kim', 'Olivia Bennett']),
        pendingGame('mixed_2', ['Jake Torres', 'Chloe Davis'], ['Alex Rivera', 'Ava Martinez']),
        pendingGame('mens',    ['Ryan Scott', 'Jake Torres'], ['Noah Kim', 'Alex Rivera']),
        pendingGame('womens',  ['Zoe Morgan', 'Chloe Davis'], ['Olivia Bennett', 'Ava Martinez']),
      ],
    },
  ]);

  return { sessionId };
}

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import * as demo from '../mock/store';
import type {
  Profile, Session, SessionBoard, SessionPlayer, MlpState, MlpScoringMode,
  Gender, PlayStyle, EventType, CourtAvailability, AccountPlan, SessionDirectory,
  SessionVisibility, GroupSummary, GroupDetail, GroupRole, InvitePreview,
  Facility, FacilityDetails,
} from '../types';
import { canHost, planLabel, planToHost } from '../types';

/**
 * The single seam between the UI and its data.
 *
 * Two implementations:
 *  - `supabaseApi` — the real one. Every mutation is an RPC that re-checks
 *    authorization server-side; every read respects RLS.
 *  - `demoApi` — the original in-memory prototype store, kept alive so the app
 *    still runs before a Supabase project exists. Nothing persists and the
 *    Plus/Pro lock is a local preview, not an entitlement.
 *
 * Reads are async and mutations return a Result rather than throwing, matching
 * the shape the prototype's components already handle.
 */

export type Result<T = void> =
  | ({ success: true } & (T extends void ? object : { data: T }))
  | { success: false; error: string };

function ok<T = void>(data?: T): Result<T> {
  return (data === undefined ? { success: true } : { success: true, data }) as Result<T>;
}
function fail<T = void>(error: string): Result<T> {
  return { success: false, error };
}

/** Postgres numerics arrive as strings; the TS types say number. */
function num(v: unknown, fallback = 0): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const parsed = parseFloat(v);
    return Number.isNaN(parsed) ? fallback : parsed;
  }
  return fallback;
}

/**
 * Turn a Postgres error into something a player standing on a court can read.
 * The RPCs raise human-readable messages already ("All courts are in use."), so
 * prefer those over Supabase's wrapper text.
 */
function readableError(err: { message: string; code?: string } | null, fallback: string): string {
  if (!err) return fallback;
  const m = err.message ?? '';
  if (m.includes('insufficient_privilege') || err.code === '42501') {
    return 'You are not authorized to do that.';
  }
  // plpgsql RAISE messages come through prefixed; strip the noise.
  const cleaned = m.replace(/^.*?(?:ERROR|error):\s*/i, '').trim();
  return cleaned || fallback;
}

export interface DataApi {
  readonly isDemo: boolean;
  getCurrentUser(): Promise<Profile | null>;
  getMySessions(): Promise<Session[]>;
  getSessionBoard(sessionId: string): Promise<SessionBoard | null>;
  getMlpCourts(sessionId: string): Promise<MlpState[] | null>;
  getCourtAvailability(): Promise<CourtAvailability>;
  isOrganizer(sessionId: string): Promise<boolean>;
  getCurrentPlayerInSession(sessionId: string): Promise<SessionPlayer | null>;

  subscribeToSession(sessionId: string, onChange: () => void): () => void;
  subscribeToAvailability(onChange: () => void): () => void;

  getSessionDirectory(): Promise<SessionDirectory>;
  joinSessionById(sessionId: string): Promise<Result<{ sessionId: string }>>;

  /** Whether this account may switch its own plan. Admins only until billing exists. */
  canChangePlan(): Promise<boolean>;
  changePlan(plan: AccountPlan): Promise<Result>;

  getFacilities(): Promise<Facility[]>;
  saveFacility(facility: FacilityDetails): Promise<Result>;
  deleteFacility(): Promise<Result>;

  getMyGroups(): Promise<GroupSummary[]>;
  getGroup(groupId: string): Promise<GroupDetail | null>;
  createGroup(name: string, description: string): Promise<Result<{ groupId: string }>>;
  createGroupInvite(
    groupId: string, expiresInHours: number | null, maxUses: number | null,
  ): Promise<Result<{ code: string }>>;
  revokeGroupInvite(inviteId: string): Promise<Result>;
  previewGroupInvite(code: string): Promise<InvitePreview>;
  joinGroupByCode(code: string): Promise<Result<{ groupId: string }>>;
  setGroupMemberRole(groupId: string, profileId: string, role: GroupRole): Promise<Result>;
  removeGroupMember(groupId: string, profileId: string): Promise<Result>;
  subscribeToGroups(onChange: () => void): () => void;

  createSession(params: {
    title: string; description: string; courtCount: number; location: string;
    playStyle: PlayStyle; organizerName: string; organizerRating: number; organizerGender?: Gender;
    eventType?: EventType; visibility?: SessionVisibility; groupId?: string | null;
    /** Epoch ms. Omit to start right now. */
    startsAt?: number; durationMinutes?: number;
    /** How many weekly sessions to create, counting the first. */
    repeatWeeks?: number;
    /** Omit for no limit. */
    maxPlayers?: number;
    /** Hold it at the caller's own facility instead of `location`. */
    facilityId?: string;
  }): Promise<Result<{ sessionId: string }>>;
  joinSession(params: {
    code: string; name: string; rating: number; gender?: Gender;
  }): Promise<Result<{ sessionId: string }>>;
  addPlayerToSession(sessionId: string, name: string, rating: number, gender?: Gender): Promise<Result>;
  removePlayer(playerId: string): Promise<Result>;
  /** Mark a signed-up player as here. The player themselves, or the organizer. */
  checkIn(playerId: string): Promise<Result>;
  /** Give a waitlisted player a spot, even over the limit. Organizer only. */
  admitPlayer(playerId: string): Promise<Result>;
  /** End a running session, or cancel one that hasn't started. Organizer only. */
  endSession(sessionId: string): Promise<Result>;
  startNextGame(sessionId: string): Promise<Result>;
  endGame(gameId: string, winnerTeam?: 0 | 1): Promise<Result>;
  addCourt(sessionId: string): Promise<Result>;
  removeCourt(sessionId: string, courtIndex: number): Promise<Result>;

  initMlpSession(sessionId: string, courts: MlpState[]): Promise<Result>;
  setMlpTimerPreset(sessionId: string, seconds: number): Promise<Result>;
  setMlpScoringMode(sessionId: string, mode: MlpScoringMode): Promise<Result>;
  startMlpGame(sessionId: string, courtIndex: number, gameIndex: number): Promise<Result>;
  updateMlpScore(sessionId: string, courtIndex: number, gameIndex: number, a: number, b: number): Promise<Result>;
  endMlpGame(sessionId: string, courtIndex: number, gameIndex: number): Promise<Result>;
}

// ── Supabase ──────────────────────────────────────────────────────────────────

/**
 * Guest join has to stay frictionless: someone standing at the net types a code
 * and expects to be in the queue, not to be sent to a sign-in screen. Every RPC
 * requires auth.uid(), so mint an anonymous session on demand.
 *
 * This is not a bypass — an anonymous user is a real auth.users row with a real
 * profile, and it can be upgraded to an email/Google identity later without
 * losing history.
 */
async function ensureSession(name?: string): Promise<void> {
  const sb = supabase!;
  const { data } = await sb.auth.getSession();
  if (data.session) return;
  const { error } = await sb.auth.signInAnonymously({
    options: name ? { data: { name } } : undefined,
  });
  if (error) throw new Error(`Could not start a guest session: ${error.message}`);
}

const supabaseApi: DataApi = {
  isDemo: false,

  async getCurrentUser() {
    const sb = supabase!;
    const { data: auth } = await sb.auth.getUser();
    if (!auth.user) return null;
    const { data } = await sb
      .from('profiles')
      .select('id, name, rating, gender, plan, is_guest')
      .eq('id', auth.user.id)
      .maybeSingle();
    if (!data) return null;
    return {
      id: data.id,
      name: data.name,
      rating: num(data.rating, 3.5),
      gender: data.gender ?? undefined,
      plan: data.plan as AccountPlan,
      isGuest: data.is_guest,
      email: auth.user.email ?? undefined,
    };
  },

  async getMySessions() {
    const { data, error } = await supabase!.rpc('get_my_sessions');
    if (error || !data) return [];
    return data as Session[];
  },

  async getSessionBoard(sessionId) {
    const { data, error } = await supabase!.rpc('get_session_board', { p_session: sessionId });
    if (error || !data) return null;
    const board = data as SessionBoard;
    // Same fallbacks as the directory, for a database without those migrations.
    return {
      ...board,
      signedUp: board.signedUp ?? [],
      waitlist: board.waitlist ?? [],
      session: { ...board.session, startsAt: board.session.startsAt ?? board.session.createdAt },
    };
  },

  async getMlpCourts(sessionId) {
    const { data, error } = await supabase!.rpc('get_mlp_courts', { p_session: sessionId });
    if (error || !data) return null;
    return data as MlpState[];
  },

  async getCourtAvailability() {
    const { data, error } = await supabase!.rpc('get_court_availability');
    if (error || !data) {
      return { plan: 'basic' as AccountPlan, locked: true, locations: [] };
    }
    return data as CourtAvailability;
  },

  async isOrganizer(sessionId) {
    const { data } = await supabase!.rpc('is_session_organizer', { p_session: sessionId });
    return data === true;
  },

  async getCurrentPlayerInSession(sessionId) {
    const sb = supabase!;
    const { data: auth } = await sb.auth.getUser();
    if (!auth.user) return null;
    const { data } = await sb
      .from('session_players')
      .select('id, session_id, profile_id, name, rating, gender, status, queued_at')
      .eq('session_id', sessionId)
      .eq('profile_id', auth.user.id)
      .maybeSingle();
    if (!data) return null;
    return {
      id: data.id,
      sessionId: data.session_id,
      profileId: data.profile_id ?? data.id,
      name: data.name,
      rating: num(data.rating, 3.5),
      gender: data.gender ?? undefined,
      status: data.status,
      queuedAt: new Date(data.queued_at).getTime(),
    };
  },

  subscribeToSession(sessionId, onChange) {
    const sb = supabase!;
    // One channel per session covering every table that feeds the board. RLS
    // applies to realtime too, so a non-member simply receives nothing.
    const channel = sb
      .channel(`session:${sessionId}`)
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'session_players', filter: `session_id=eq.${sessionId}` },
        onChange)
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'games', filter: `session_id=eq.${sessionId}` },
        onChange)
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'sessions', filter: `id=eq.${sessionId}` },
        onChange)
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'mlp_courts', filter: `session_id=eq.${sessionId}` },
        onChange)
      // game_players carries no session_id to filter on, so this one is unfiltered
      // and relies on RLS. It fires a refetch slightly more often than needed.
      .on('postgres_changes', { event: '*', schema: 'public', table: 'game_players' }, onChange)
      .subscribe();
    return () => {
      sb.removeChannel(channel);
    };
  },

  subscribeToAvailability(onChange) {
    const sb = supabase!;
    const channel = sb
      .channel('availability')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sessions' }, onChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'games' }, onChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'session_players' }, onChange)
      .subscribe();
    return () => {
      sb.removeChannel(channel);
    };
  },

  async getSessionDirectory() {
    // No ensureSession(): the directory is the first thing a walk-up player sees,
    // and it must work before they have any identity at all. Minting an anonymous
    // auth user just because someone opened the page would litter auth.users with
    // a row per visitor. They get an identity when they join, not when they look.
    const { data, error } = await supabase!.rpc('get_session_directory');
    if (error || !data) {
      return { plan: 'basic' as AccountPlan, canSeeLiveStatus: false, parks: [], sessions: [] };
    }
    const directory = data as SessionDirectory;
    return {
      ...directory,
      // Missing until the event_type, session_times and signups migrations
      // have run.
      // Everything before them was open play that started when it was created.
      sessions: directory.sessions.map((s) => ({
        ...s,
        eventType: s.eventType ?? 'open_play',
        startsAt: s.startsAt ?? s.createdAt,
        endsAt: s.endsAt ?? null,
        isWaitlisted: s.isWaitlisted ?? false,
        maxPlayers: s.maxPlayers ?? null,
        isFull: s.isFull ?? false,
        goingCount: s.goingCount ?? null,
      })),
    };
  },

  async joinSessionById(sessionId) {
    await ensureSession();
    const { data, error } = await supabase!.rpc('join_session_by_id', { p_session: sessionId });
    if (error) return fail(readableError(error, 'Could not join session.'));
    return ok({ sessionId: (data as { sessionId: string }).sessionId });
  },

  async canChangePlan() {
    const { data, error } = await supabase!.rpc('can_change_plan');
    return !error && data === true;
  },
  async changePlan(plan) {
    const { error } = await supabase!.rpc('set_my_plan', { p_plan: plan });
    return error ? fail(readableError(error, 'Could not change your plan.')) : ok();
  },

  async getFacilities() {
    const { data, error } = await supabase!.rpc('get_facilities');
    if (error || !data) return [];
    return data as Facility[];
  },
  async saveFacility(facility) {
    const { error } = await supabase!.rpc('save_facility', { p_facility: facility });
    return error ? fail(readableError(error, 'Could not save your facility.')) : ok();
  },
  async deleteFacility() {
    const { error } = await supabase!.rpc('delete_my_facility');
    return error ? fail(readableError(error, 'Could not remove your facility.')) : ok();
  },

  async getMyGroups() {
    const { data, error } = await supabase!.rpc('get_my_groups');
    if (error || !data) return [];
    return data as GroupSummary[];
  },

  async getGroup(groupId) {
    const { data, error } = await supabase!.rpc('get_group', { p_group: groupId });
    if (error || !data) return null;
    return data as GroupDetail;
  },

  async createGroup(name, description) {
    await ensureSession();
    const { data, error } = await supabase!.rpc('create_group', {
      p_name: name, p_description: description,
    });
    if (error) return fail(readableError(error, 'Could not create group.'));
    return ok({ groupId: (data as { groupId: string }).groupId });
  },

  async createGroupInvite(groupId, expiresInHours, maxUses) {
    const { data, error } = await supabase!.rpc('create_group_invite', {
      p_group: groupId, p_expires_in_hours: expiresInHours, p_max_uses: maxUses,
    });
    if (error) return fail(readableError(error, 'Could not create invite link.'));
    return ok({ code: (data as { code: string }).code });
  },

  async revokeGroupInvite(inviteId) {
    const { error } = await supabase!.rpc('revoke_group_invite', { p_invite: inviteId });
    return error ? fail(readableError(error, 'Could not revoke invite.')) : ok();
  },

  async previewGroupInvite(code) {
    // Also anon-callable: someone should be able to see what a link offers before
    // committing to an account.
    const { data, error } = await supabase!.rpc('preview_group_invite', { p_code: code });
    if (error || !data) return { valid: false, reason: 'That invite link is not valid.' };
    return data as InvitePreview;
  },

  async joinGroupByCode(code) {
    await ensureSession();
    const { data, error } = await supabase!.rpc('join_group_by_code', { p_code: code });
    if (error) return fail(readableError(error, 'Could not join group.'));
    return ok({ groupId: (data as { groupId: string }).groupId });
  },

  async setGroupMemberRole(groupId, profileId, role) {
    const { error } = await supabase!.rpc('set_group_member_role', {
      p_group: groupId, p_profile: profileId, p_role: role,
    });
    return error ? fail(readableError(error, 'Could not change role.')) : ok();
  },

  async removeGroupMember(groupId, profileId) {
    const { error } = await supabase!.rpc('remove_group_member', {
      p_group: groupId, p_profile: profileId,
    });
    return error ? fail(readableError(error, 'Could not remove member.')) : ok();
  },

  subscribeToGroups(onChange) {
    const sb = supabase!;
    const channel = sb
      .channel('groups')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'group_members' }, onChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'groups' }, onChange)
      .subscribe();
    return () => {
      sb.removeChannel(channel);
    };
  },

  async createSession(p) {
    await ensureSession(p.organizerName);
    const { data, error } = await supabase!.rpc('create_session', {
      p_title: p.title,
      p_description: p.description,
      p_court_count: p.courtCount,
      p_location: p.location,
      p_play_style: p.playStyle,
      p_organizer_name: p.organizerName,
      p_organizer_rating: p.organizerRating,
      p_organizer_gender: p.organizerGender ?? null,
      p_visibility: p.visibility ?? 'public',
      p_group: p.groupId ?? null,
      // Omitted for open play (the server default) so creating a session still
      // works against a database that hasn't had the event_type migration yet.
      ...(p.eventType && p.eventType !== 'open_play' ? { p_event_type: p.eventType } : {}),
      p_starts_at: p.startsAt ? new Date(p.startsAt).toISOString() : null,
      p_duration_minutes: p.durationMinutes ?? null,
      p_repeat_weeks: p.repeatWeeks ?? 1,
      // Omitted when unset, so this works before the signups migration has run.
      ...(p.maxPlayers ? { p_max_players: p.maxPlayers } : {}),
      ...(p.facilityId ? { p_facility: p.facilityId } : {}),
      p_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York',
    });
    if (error) return fail(readableError(error, 'Could not create session.'));
    return ok({ sessionId: (data as { sessionId: string }).sessionId });
  },

  async joinSession(p) {
    await ensureSession(p.name);
    const { data, error } = await supabase!.rpc('join_session', {
      p_code: p.code,
      p_name: p.name,
      p_rating: p.rating,
      p_gender: p.gender ?? null,
    });
    if (error) return fail(readableError(error, 'Could not join session.'));
    return ok({ sessionId: (data as { sessionId: string }).sessionId });
  },

  async addPlayerToSession(sessionId, name, rating, gender) {
    const { error } = await supabase!.rpc('add_player_to_session', {
      p_session: sessionId, p_name: name, p_rating: rating, p_gender: gender ?? null,
    });
    return error ? fail(readableError(error, 'Error adding player.')) : ok();
  },

  async removePlayer(playerId) {
    const { error } = await supabase!.rpc('remove_player', { p_player: playerId });
    return error ? fail(readableError(error, 'Could not remove player.')) : ok();
  },

  async checkIn(playerId) {
    const { error } = await supabase!.rpc('check_in', { p_player: playerId });
    return error ? fail(readableError(error, 'Could not check in.')) : ok();
  },
  async admitPlayer(playerId) {
    const { error } = await supabase!.rpc('admit_player', { p_player: playerId });
    return error ? fail(readableError(error, 'Could not give them a spot.')) : ok();
  },

  async endSession(sessionId) {
    const { error } = await supabase!.rpc('release_session', { p_session: sessionId });
    return error ? fail(readableError(error, 'Could not end the session.')) : ok();
  },

  async startNextGame(sessionId) {
    const { error } = await supabase!.rpc('start_next_game', { p_session: sessionId });
    return error ? fail(readableError(error, 'Could not start game.')) : ok();
  },

  async endGame(gameId, winnerTeam) {
    const { error } = await supabase!.rpc('end_game', {
      p_game: gameId, p_winner_team: winnerTeam ?? null,
    });
    return error ? fail(readableError(error, 'Could not end game.')) : ok();
  },

  async addCourt(sessionId) {
    const { error } = await supabase!.rpc('add_court', { p_session: sessionId });
    return error ? fail(readableError(error, 'Could not add court.')) : ok();
  },

  async removeCourt(sessionId, courtIndex) {
    const { error } = await supabase!.rpc('remove_court', {
      p_session: sessionId, p_court_index: courtIndex,
    });
    return error ? fail(readableError(error, 'Could not remove court.')) : ok();
  },

  async initMlpSession(sessionId, courts) {
    const { error } = await supabase!.rpc('init_mlp_session', {
      p_session: sessionId, p_courts: courts,
    });
    return error ? fail(readableError(error, 'Could not set up MLP courts.')) : ok();
  },

  async setMlpTimerPreset(sessionId, seconds) {
    const { error } = await supabase!.rpc('set_mlp_timer_preset', {
      p_session: sessionId, p_seconds: seconds,
    });
    return error ? fail(readableError(error, 'Could not set timer.')) : ok();
  },

  async setMlpScoringMode(sessionId, mode) {
    const { error } = await supabase!.rpc('set_mlp_scoring_mode', {
      p_session: sessionId, p_mode: mode,
    });
    return error ? fail(readableError(error, 'Could not set scoring mode.')) : ok();
  },

  async startMlpGame(sessionId, courtIndex, gameIndex) {
    // Running-score carry-forward is computed client-side, then written as a
    // patch. It reads the court's own prior game, which the caller already has.
    const courts = await supabaseApi.getMlpCourts(sessionId);
    const court = courts?.[courtIndex];
    let teamAScore = 0;
    let teamBScore = 0;
    if (court && court.scoringMode === 'running' && gameIndex > 0) {
      const lastFinished = court.games
        .slice(0, gameIndex)
        .filter((g) => g.status === 'finished')
        .at(-1);
      if (lastFinished) {
        teamAScore = lastFinished.teamAScore;
        teamBScore = lastFinished.teamBScore;
      }
    }
    const { error } = await supabase!.rpc('update_mlp_game', {
      p_session: sessionId,
      p_court_index: courtIndex,
      p_game_index: gameIndex,
      p_patch: {
        status: 'active',
        startedAt: Date.now(),
        timerSeconds: court?.timerPreset ?? 900,
        teamAScore,
        teamBScore,
      },
    });
    return error ? fail(readableError(error, 'Could not start match.')) : ok();
  },

  async updateMlpScore(sessionId, courtIndex, gameIndex, a, b) {
    const { error } = await supabase!.rpc('update_mlp_game', {
      p_session: sessionId, p_court_index: courtIndex, p_game_index: gameIndex,
      p_patch: { teamAScore: a, teamBScore: b },
    });
    return error ? fail(readableError(error, 'Could not update score.')) : ok();
  },

  async endMlpGame(sessionId, courtIndex, gameIndex) {
    const { error } = await supabase!.rpc('update_mlp_game', {
      p_session: sessionId, p_court_index: courtIndex, p_game_index: gameIndex,
      p_patch: { status: 'finished', endedAt: Date.now() },
    });
    return error ? fail(readableError(error, 'Could not end match.')) : ok();
  },
};

// ── Demo (in-memory) ──────────────────────────────────────────────────────────

/**
 * Demo-only entitlement. Lets you preview both sides of the paywall without a
 * backend. Deliberately a module-level variable and not persisted — it must be
 * impossible to mistake this for the real gate, which lives in Postgres.
 */
let demoPlan: AccountPlan = 'basic';
let demoFacility: Facility | null = null;
export function setDemoPlan(plan: AccountPlan) {
  demoPlan = plan;
  demo.notifyDemo();
}
export function getDemoPlan(): AccountPlan {
  return demoPlan;
}

const PHYSICAL_COURTS: Record<string, number> = {
  Sherillbrook: 6,
  'Paris Town Park': 6,
  'Chancellor Park': 4,
};

const demoApi: DataApi = {
  isDemo: true,

  async getCurrentUser() {
    const u = demo.getCurrentUser();
    return u ? { ...u, plan: demoPlan, isGuest: true } : null;
  },
  async getMySessions() {
    return demo.getCurrentSessions();
  },
  async getSessionBoard(sessionId) {
    return demo.getSessionBoard(sessionId);
  },
  async getMlpCourts(sessionId) {
    return demo.getMlpCourts(sessionId);
  },
  async getCourtAvailability() {
    const locations = demo.getLocationAvailability();
    const locked = demoPlan === 'basic';
    return {
      plan: demoPlan,
      locked,
      locations: locations.map((l) => ({
        location: l.location,
        physicalCourts: PHYSICAL_COURTS[l.location] ?? 0,
        hasActivity: l.sessions.length > 0,
        // Mirror the server: a locked caller receives no session detail at all.
        sessions: locked ? [] : l.sessions,
      })),
    };
  },
  async isOrganizer(sessionId) {
    return demo.isOrganizer(sessionId);
  },
  async getCurrentPlayerInSession(sessionId) {
    return demo.getCurrentPlayerInSession(sessionId);
  },
  subscribeToSession(_sessionId, onChange) {
    return demo.subscribe(onChange);
  },
  subscribeToAvailability(onChange) {
    return demo.subscribe(onChange);
  },
  subscribeToGroups(onChange) {
    return demo.subscribe(onChange);
  },

  async getSessionDirectory() {
    const live = demoPlan !== 'basic';
    const sessions = demo.getVisibleSessions();
    const parks = Object.keys(PHYSICAL_COURTS).map((location) => ({
      location,
      physicalCourts: PHYSICAL_COURTS[location],
      sessionCount: sessions.filter((s) => s.location === location).length,
      hasActivity: sessions.some((s) => s.location === location),
    }));
    return {
      plan: demoPlan,
      canSeeLiveStatus: live,
      parks,
      sessions: sessions.map((s) => {
        const board = demo.getSessionBoard(s.id);
        return {
          sessionId: s.id,
          title: s.title,
          description: s.description,
          location: s.location,
          playStyle: s.playStyle,
          eventType: s.eventType ?? 'open_play',
          visibility: s.visibility,
          groupId: s.groupId ?? null,
          groupName: demo.getGroupName(s.groupId),
          organizerName: board?.organizerName ?? 'Unknown',
          createdAt: s.createdAt,
          startsAt: s.startsAt,
          endsAt: s.endsAt ?? null,
          isWaitlisted: demo.getCurrentPlayerInSession(s.id)?.status === 'waitlisted',
          maxPlayers: s.maxPlayers ?? null,
          isFull: !!s.maxPlayers && (board?.totalPlayers ?? 0) >= s.maxPlayers,
          goingCount: s.startsAt > Date.now() ? (board?.totalPlayers ?? 0) : null,
          isMember: demo.getCurrentPlayerInSession(s.id) !== null,
          isOrganizer: demo.isOrganizer(s.id),
          // Mirror the server: withhold, don't zero.
          activeCourts: live ? (board?.courts.filter((c) => c.game).length ?? 0) : null,
          queuedPlayers: live ? (board?.queue.length ?? 0) : null,
        };
      }),
    };
  },
  async joinSessionById(sessionId) {
    const r = demo.joinSessionById(sessionId);
    return r.success ? ok({ sessionId: r.sessionId! }) : fail(r.error ?? 'Could not join.');
  },

  async canChangePlan() {
    return true;
  },
  async changePlan(plan) {
    setDemoPlan(plan);
    return ok();
  },
  async getFacilities() {
    // Same rule as the server: listed only while the owner is on Pro.
    return demoFacility && demoPlan === 'pro' ? [demoFacility] : [];
  },
  async saveFacility(facility) {
    if (demoPlan !== 'pro') return fail('Listing a facility needs the Pro plan.');
    demoFacility = { ...facility, facilityId: 'demo', isMine: true };
    demo.notifyDemo();
    return ok();
  },
  async deleteFacility() {
    demoFacility = null;
    demo.notifyDemo();
    return ok();
  },

  async getMyGroups() {
    return demo.getMyGroups();
  },
  async getGroup(groupId) {
    return demo.getGroup(groupId);
  },
  async createGroup(name, description) {
    return ok(demo.createGroup(name, description));
  },
  async createGroupInvite(groupId, expiresInHours, maxUses) {
    const r = demo.createGroupInvite(groupId, expiresInHours, maxUses);
    return r.success ? ok({ code: r.code! }) : fail(r.error ?? 'Could not create invite.');
  },
  async revokeGroupInvite(inviteId) {
    demo.revokeGroupInvite(inviteId);
    return ok();
  },
  async previewGroupInvite(code) {
    return demo.previewGroupInvite(code);
  },
  async joinGroupByCode(code) {
    const r = demo.joinGroupByCode(code);
    return r.success ? ok({ groupId: r.groupId! }) : fail(r.error ?? 'Could not join group.');
  },
  async setGroupMemberRole(groupId, profileId, role) {
    const r = demo.setGroupMemberRole(groupId, profileId, role);
    return r.success ? ok() : fail(r.error ?? 'Could not change role.');
  },
  async removeGroupMember(groupId, profileId) {
    const r = demo.removeGroupMember(groupId, profileId);
    return r.success ? ok() : fail(r.error ?? 'Could not remove member.');
  },

  async createSession(p) {
    const type = p.eventType ?? 'open_play';
    if (!canHost(demoPlan, type)) {
      return fail(`Setting this up needs the ${planLabel(planToHost(type))} plan.`);
    }
    return ok(demo.createSession(
      p.facilityId && demoFacility ? { ...p, location: demoFacility.name } : p,
    ));
  },
  async joinSession(p) {
    const r = demo.joinSession(p);
    return r.success ? ok({ sessionId: r.sessionId }) : fail(r.error);
  },
  async addPlayerToSession(sessionId, name, rating, gender) {
    const r = demo.addPlayerToSession(sessionId, name, rating, gender);
    return r.success ? ok() : fail(r.error ?? 'Error adding player.');
  },
  async removePlayer(playerId) {
    demo.removePlayer(playerId);
    return ok();
  },
  async checkIn(playerId) {
    const r = demo.checkIn(playerId);
    return r.success ? ok() : fail(r.error ?? 'Could not check in.');
  },
  async admitPlayer(playerId) {
    demo.admitPlayer(playerId);
    return ok();
  },
  async endSession(sessionId) {
    demo.autoReleaseSession(sessionId);
    return ok();
  },
  async startNextGame(sessionId) {
    const r = demo.startNextGame(sessionId);
    return r.success ? ok() : fail(r.error ?? 'Could not start game.');
  },
  async endGame(gameId, winnerTeam) {
    const r = demo.endGame(gameId, winnerTeam);
    return r.success ? ok() : fail(r.error ?? 'Could not end game.');
  },
  async addCourt(sessionId) {
    const r = demo.addCourt(sessionId);
    return r.success ? ok() : fail(r.error ?? 'Could not add court.');
  },
  async removeCourt(sessionId, courtIndex) {
    const r = demo.removeCourt(sessionId, courtIndex);
    return r.success ? ok() : fail(r.error ?? 'Could not remove court.');
  },
  async initMlpSession(sessionId, courts) {
    demo.initMlpSession(sessionId, courts);
    return ok();
  },
  async setMlpTimerPreset(sessionId, seconds) {
    demo.setMlpTimerPreset(sessionId, seconds);
    return ok();
  },
  async setMlpScoringMode(sessionId, mode) {
    demo.setMlpScoringMode(sessionId, mode);
    return ok();
  },
  async startMlpGame(sessionId, courtIndex, gameIndex) {
    demo.startMlpGame(sessionId, courtIndex, gameIndex);
    return ok();
  },
  async updateMlpScore(sessionId, courtIndex, gameIndex, a, b) {
    demo.updateMlpScore(sessionId, courtIndex, gameIndex, a, b);
    return ok();
  },
  async endMlpGame(sessionId, courtIndex, gameIndex) {
    demo.endMlpGame(sessionId, courtIndex, gameIndex);
    return ok();
  },
};

export const api: DataApi = isSupabaseConfigured ? supabaseApi : demoApi;
export const isDemoMode = !isSupabaseConfigured;

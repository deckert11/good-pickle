import { useEffect, useState, useReducer, useCallback } from 'react';
import { api, isDemoMode, getDemoPlan } from '../data/api';
import { useAuth } from '../lib/auth';
import type {
  SessionBoard, MlpState, Profile, SessionPlayer, Session, CourtAvailability,
  SessionDirectory, GroupSummary, GroupDetail, AccountPlan, Facility,
} from '../types';

/**
 * These hooks used to read the in-memory store synchronously. Now they fetch and
 * re-fetch on change notifications, so every one of them has a loading state.
 * The subscription source depends on the backend: Postgres realtime when
 * Supabase is configured, the demo store's listener set otherwise.
 */

/** Fetch on mount, and re-fetch whenever `subscribe` signals a change. */
function useLiveQuery<T>(
  fetcher: () => Promise<T>,
  subscribe: (onChange: () => void) => () => void,
  deps: unknown[],
): { data: T | null; loading: boolean; refetch: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [version, bump] = useReducer((x: number) => x + 1, 0);

  useEffect(() => {
    let cancelled = false;
    // Realtime can fire in bursts (four rows change when a game starts). Coalesce
    // so one refetch runs per tick rather than one per row.
    let pending = false;
    const run = () => {
      if (pending) return;
      pending = true;
      queueMicrotask(async () => {
        pending = false;
        const next = await fetcher();
        if (!cancelled) {
          setData(next);
          setLoading(false);
        }
      });
    };
    run();
    const unsubscribe = subscribe(run);
    return () => {
      cancelled = true;
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, version]);

  return { data, loading, refetch: bump };
}

export function useSessionBoard(sessionId: string) {
  const { data: board, loading } = useLiveQuery<SessionBoard | null>(
    () => api.getSessionBoard(sessionId),
    (cb) => api.subscribeToSession(sessionId, cb),
    [sessionId],
  );
  const { data: mlpCourts } = useLiveQuery<MlpState[] | null>(
    () => api.getMlpCourts(sessionId),
    (cb) => api.subscribeToSession(sessionId, cb),
    [sessionId],
  );
  const { data: amOrganizer } = useLiveQuery<boolean>(
    () => api.isOrganizer(sessionId),
    (cb) => api.subscribeToSession(sessionId, cb),
    [sessionId],
  );
  const { data: currentUser } = useLiveQuery<Profile | null>(
    () => api.getCurrentUser(),
    (cb) => api.subscribeToSession(sessionId, cb),
    [sessionId],
  );
  const { data: myPlayer } = useLiveQuery<SessionPlayer | null>(
    () => api.getCurrentPlayerInSession(sessionId),
    (cb) => api.subscribeToSession(sessionId, cb),
    [sessionId],
  );

  return {
    board,
    loading,
    mlpCourts: mlpCourts ?? null,
    amOrganizer: amOrganizer ?? false,
    currentUser: currentUser ?? null,
    myPlayer: myPlayer ?? null,
  };
}

export function useCurrentUser(): Profile | null {
  const { data } = useLiveQuery<Profile | null>(
    () => api.getCurrentUser(),
    (cb) => api.subscribeToAvailability(cb),
    [],
  );
  return data ?? null;
}

export function useCourtAvailability(): { availability: CourtAvailability | null; loading: boolean } {
  const { data, loading } = useLiveQuery<CourtAvailability>(
    () => api.getCourtAvailability(),
    (cb) => api.subscribeToAvailability(cb),
    [],
  );
  return { availability: data, loading };
}

export function useSessionDirectory(): { directory: SessionDirectory | null; loading: boolean } {
  const { data, loading } = useLiveQuery<SessionDirectory>(
    () => api.getSessionDirectory(),
    (cb) => api.subscribeToAvailability(cb),
    [],
  );
  return { directory: data, loading };
}

/** The current plan, from the profile or (in demo mode) the preview switch. */
export function usePlan(): AccountPlan {
  const { plan } = useAuth();
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => (isDemoMode ? api.subscribeToAvailability(bump) : undefined), []);
  return isDemoMode ? getDemoPlan() : plan;
}

export function useFacilities(): { facilities: Facility[]; loading: boolean; refetch: () => void } {
  const { data, loading, refetch } = useLiveQuery<Facility[]>(
    () => api.getFacilities(),
    (cb) => api.subscribeToAvailability(cb),
    [],
  );
  return { facilities: data ?? [], loading, refetch };
}

export function useMyGroups(): { groups: GroupSummary[]; loading: boolean } {
  const { data, loading } = useLiveQuery<GroupSummary[]>(
    () => api.getMyGroups(),
    (cb) => api.subscribeToGroups(cb),
    [],
  );
  return { groups: data ?? [], loading };
}

export function useGroup(groupId: string): { group: GroupDetail | null; loading: boolean } {
  const { data, loading } = useLiveQuery<GroupDetail | null>(
    () => api.getGroup(groupId),
    (cb) => api.subscribeToGroups(cb),
    [groupId],
  );
  return { group: data, loading };
}

export function useCurrentSessions(): Session[] {
  const { data } = useLiveQuery<Session[]>(
    () => api.getMySessions(),
    (cb) => api.subscribeToAvailability(cb),
    [],
  );
  return data ?? [];
}

export function useTick(intervalMs: number) {
  const [tick, setTick] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    const id = setInterval(() => setTick(), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return tick;
}

/** Wraps an async mutation with local error state, for form buttons. */
export function useAction() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const run = useCallback(
    async (fn: () => Promise<{ success: boolean; error?: string }>, fallback: string) => {
      setError('');
      setBusy(true);
      try {
        const result = await fn();
        if (!result.success) {
          setError(result.error ?? fallback);
          return false;
        }
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : fallback);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  return { error, setError, busy, run };
}

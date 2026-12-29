import { useEffect, useRef, useState } from 'react';
import { useFacilities, useSessionDirectory, useTick } from '../hooks/useStore';
import { useAuth } from '../lib/auth';
import { dayLabel, timeRange, untilLabel } from '../lib/time';
import { EVENT_TYPES, PLAY_STYLE_LABELS } from '../types';
import type { DirectorySession, DirectoryPark, CourtScope, EventType } from '../types';
import { api, isDemoMode } from '../data/api';
import { LIVE_AVAILABILITY } from '../lib/features';

/**
 * The signed-in home: what's on, where, and can I join it.
 *
 * The free/paid line runs right through this screen. Everything here is the free
 * directory — what exists. `activeCourts` / `queuedPlayers` arrive as null unless
 * the account has Plus, because the server withholds them. Null means "not
 * entitled", never "zero", so don't render it as a count.
 */
interface DiscoverViewProps {
  courtScope: CourtScope;
  onCourtScopeChange: (scope: CourtScope) => void;
  /** Open the profile page, where "My courts" is chosen. */
  onPickCourts: () => void;
  onManageFacility: () => void;
  onAddFacilityEvent: () => void;
  onEnterSession: (sessionId: string) => void;
  onViewCourts: () => void;
  onCreateSession: (eventType?: EventType) => void;
  onJoinByCode: () => void;
}

export default function DiscoverView({
  courtScope, onCourtScopeChange, onPickCourts, onManageFacility, onAddFacilityEvent,
  onEnterSession, onViewCourts, onCreateSession, onJoinByCode,
}: DiscoverViewProps) {
  const { directory, loading } = useSessionDirectory();
  const { myCourts } = useAuth();
  const myFacility = useFacilities().facilities.find((f) => f.isMine);
  useTick(30_000); // moves sessions into "On now" as they start
  const [park, setPark] = useState<string | null>(null);
  const [eventType, setEventType] = useState<EventType | null>(null);
  const resultsRef = useRef<HTMLElement>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const canSeeLive = directory?.canSeeLiveStatus ?? false;

  const sessions = directory?.sessions ?? [];
  const mineOnly = courtScope === 'mine';
  const needsCourts = mineOnly && myCourts.length === 0;
  const scopeParks = (directory?.parks ?? []).filter(
    (p) => !mineOnly || myCourts.includes(p.location),
  );

  // Event type and courts combine, so each one's counts respect the other: a
  // number on a button is always how many sessions tapping it will show.
  const inScope = mineOnly ? sessions.filter((s) => myCourts.includes(s.location)) : sessions;
  const inPark = park ? inScope.filter((s) => s.location === park) : inScope;
  const ofType = eventType ? sessions.filter((s) => s.eventType === eventType) : sessions;
  const shown = eventType ? inPark.filter((s) => s.eventType === eventType) : inPark;
  const selectedType = EVENT_TYPES.find((t) => t.type === eventType);

  const where = park ? ` at ${park}` : mineOnly ? ' at your courts' : '';

  function pickScope(scope: CourtScope) {
    setPark(null);
    onCourtScopeChange(scope);
  }

  // On a phone the list starts below the fold, so picking a type would otherwise
  // look like it did nothing.
  useEffect(() => {
    if (eventType) resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [eventType]);

  async function handleJoin(s: DirectorySession) {
    setError('');
    setBusyId(s.sessionId);
    // Already in it? Don't re-join, just open it — re-joining a session you're
    // playing in would be a confusing no-op at best.
    const result = s.isMember
      ? { success: true as const, data: { sessionId: s.sessionId } }
      : await api.joinSessionById(s.sessionId);
    setBusyId(null);
    if (!result.success) return setError(result.error);
    onEnterSession(result.data.sessionId);
  }

  return (
    <div className="page-shell">
      {myFacility && (
        <section className="panel my-facility" aria-label="Your facility">
          <div>
            <h2 className="my-facility-name">{myFacility.name}</h2>
            <p className="my-courts-hint">
              {loading ? 'Your facility' : `You have ${eventCount(sessions.filter((s) => s.isOrganizer).length)} coming up`}
            </p>
          </div>
          <div className="organizer-actions">
            <button className="btn-primary btn-small" onClick={onAddFacilityEvent}>+ Add event</button>
            <button className="btn-ghost btn-small" onClick={onManageFacility}>Manage facility</button>
          </div>
        </section>
      )}

      <section className="event-type-section" aria-labelledby="event-type-heading">
        <h2 id="event-type-heading">Find your kind of play</h2>
        <div className="event-type-grid">
          {EVENT_TYPES.map((t) => (
            <button
              key={t.type}
              className={`event-type-btn${eventType === t.type ? ' active' : ''}`}
              aria-pressed={eventType === t.type}
              onClick={() => setEventType(eventType === t.type ? null : t.type)}
            >
              <span className="event-type-icon" aria-hidden="true">{t.icon}</span>
              <span className="event-type-label">{t.label}</span>
              <span className="event-type-count">
                {loading ? '…' : sessionCount(inPark.filter((s) => s.eventType === t.type).length)}
              </span>
            </button>
          ))}
        </div>
      </section>

      <div className="page-intro">
        <h1 className="page-title">What's on near me</h1>
        <p className="page-sub">On now and coming up.</p>
      </div>

      <div className="court-scope-grid" role="group" aria-label="Which courts to show">
        <button
          className={`event-type-btn${mineOnly ? '' : ' active'}`}
          aria-pressed={!mineOnly}
          onClick={() => pickScope('all')}
        >
          <span className="event-type-label">All courts</span>
          <span className="event-type-count">{loading ? '…' : sessionCount(ofType.length)}</span>
        </button>
        <button
          className={`event-type-btn${mineOnly ? ' active' : ''}`}
          aria-pressed={mineOnly}
          onClick={() => pickScope('mine')}
        >
          <span className="event-type-label">My courts</span>
          <span className="event-type-count">
            {myCourts.length === 0
              ? 'Not set up yet'
              : loading ? '…' : sessionCount(ofType.filter((s) => myCourts.includes(s.location)).length)}
          </span>
        </button>
      </div>

      <div className="discover-actions">
        <button className="btn-primary" onClick={() => onCreateSession(eventType ?? undefined)}>+ Create Session</button>
        <button className="btn-ghost" onClick={onJoinByCode}>Join with a code</button>
      </div>

      {/* Narrows to one park. Pointless with fewer than two to choose from. */}
      {scopeParks.length > 1 && (
        <section className="park-strip">
          {scopeParks.map((p) => (
            <ParkChip key={p.location} park={p} active={park === p.location}
                      count={ofType.filter((s) => s.location === p.location).length}
                      onClick={() => setPark(park === p.location ? null : p.location)} />
          ))}
        </section>
      )}

      {error && <p className="form-error">{error}</p>}

      <section className="panel discover-panel" ref={resultsRef}>
        <h2>
          {selectedType ? selectedType.label : 'Sessions'}
          <span className="count-badge">{shown.length}</span>
          {selectedType && (
            <button className="btn-link" onClick={() => setEventType(null)}>All types</button>
          )}
        </h2>

        {loading ? (
          <p className="empty-state">Loading sessions…</p>
        ) : needsCourts ? (
          <div className="empty-state discover-empty">
            <p>Pick the courts you play at and they'll show up here.</p>
            <button className="btn-primary btn-small" onClick={onPickCourts}>
              Choose my courts →
            </button>
          </div>
        ) : shown.length === 0 ? (
          <div className="empty-state discover-empty">
            <p>
              {selectedType
                ? `No ${selectedType.label} sessions${where} coming up.`
                : where ? `Nothing coming up${where}.` : 'No sessions coming up.'}
            </p>
            <button
              className="btn-primary btn-small"
              onClick={() => onCreateSession(eventType ?? undefined)}
            >
              Start one →
            </button>
          </div>
        ) : (
          byDay(shown).map(([day, list]) => (
            <div className="day-group" key={day}>
              <h3 className="day-heading">{day}</h3>
              <ul className="discover-list">
                {list.map((s) => (
                  <DirectoryRow
                    key={s.sessionId}
                    session={s}
                    canSeeLive={canSeeLive}
                    busy={busyId === s.sessionId}
                    onJoin={() => handleJoin(s)}
                  />
                ))}
              </ul>
            </div>
          ))
        )}

        {LIVE_AVAILABILITY && !canSeeLive && shown.length > 0 && (
          <button className="discover-upsell" onClick={onViewCourts}>
            🔒 See live queue depth and free courts with <strong>Host</strong> →
          </button>
        )}
      </section>
    </div>
  );
}

/** Sessions under "On now", "Today", "Tomorrow", then each date, soonest first. */
function byDay(sessions: DirectorySession[]): [string, DirectorySession[]][] {
  const now = Date.now();
  const groups = new Map<string, DirectorySession[]>();
  for (const s of [...sessions].sort((a, b) => a.startsAt - b.startsAt)) {
    const day = s.startsAt <= now ? 'On now' : dayLabel(s.startsAt, now);
    groups.set(day, [...(groups.get(day) ?? []), s]);
  }
  return [...groups];
}

function eventCount(n: number): string {
  return n === 0 ? 'no events' : `${n} ${n === 1 ? 'event' : 'events'}`;
}

function sessionCount(n: number): string {
  return `${n} ${n === 1 ? 'session' : 'sessions'}`;
}

function ParkChip({ park, count, active, onClick }: {
  park: DirectoryPark; count: number; active: boolean; onClick: () => void;
}) {
  return (
    <button className={`park-chip${active ? ' active' : ''}`} onClick={onClick}>
      <span className={`park-chip-dot ${count > 0 ? 'on' : 'off'}`} />
      {park.location}
      <span className="park-chip-count">{count}</span>
    </button>
  );
}

function DirectoryRow({
  session, canSeeLive, busy, onJoin,
}: {
  session: DirectorySession;
  canSeeLive: boolean;
  busy: boolean;
  onJoin: () => void;
}) {
  const { title, location, playStyle, eventType, visibility, groupName, organizerName,
          isMember, isOrganizer, isWaitlisted, isFull, goingCount, maxPlayers,
          activeCourts, queuedPlayers } = session;

  // Open play is the default; labelling it would just repeat the play style.
  const event = eventType === 'open_play' ? null : EVENT_TYPES.find((t) => t.type === eventType);

  const when = session.startsAt > Date.now()
    ? timeRange(session.startsAt, session.endsAt)
    : untilLabel(session.endsAt);

  return (
    <li className="discover-row">
      <div className="discover-row-main">
        <div className="discover-row-title">
          <span className="discover-title">{title}</span>
          {visibility === 'group' && groupName && (
            <span className="visibility-badge" title="Private to this group">
              🔒 {groupName}
            </span>
          )}
          {isOrganizer && <span className="you-badge">yours</span>}
          {!isOrganizer && isMember && (
            <span className="you-badge">{isWaitlisted ? 'waitlisted' : 'joined'}</span>
          )}
        </div>
        <div className="discover-row-meta">
          {when && <span className="discover-when">{when}</span>}
          {goingCount !== null ? (
            <span>👥 {maxPlayers ? `${goingCount} of ${maxPlayers}` : goingCount} going</span>
          ) : isFull && <span>👥 Full</span>}
          {event && <span>{event.icon} {event.label}</span>}
          <span>📍 {location}</span>
          <span>🎮 {PLAY_STYLE_LABELS[playStyle]}</span>
          <span>by {organizerName}</span>
        </div>
      </div>

      {LIVE_AVAILABILITY && <div className="discover-row-stats">
        {canSeeLive ? (
          <>
            <span className="avail-stat">
              <span className={`court-dot ${(activeCourts ?? 0) > 0 ? 'dot-active' : 'dot-free'}`} />
              {(activeCourts ?? 0) > 0 ? `${activeCourts} on court` : 'Not started'}
            </span>
            {(queuedPlayers ?? 0) > 0 && (
              <span className="avail-stat">{queuedPlayers} in queue</span>
            )}
          </>
        ) : (
          // Free tier: no counts exist to show. Say why, don't render a fake zero.
          <span className="discover-locked-stat" title="Court Availability comes with the Host plan">
            🔒 live status
          </span>
        )}
      </div>}

      <button className="btn-primary btn-small" onClick={onJoin} disabled={busy}>
        {busy ? '…' : isMember ? 'Open →' : isFull ? 'Join waitlist →' : 'Join →'}
      </button>
    </li>
  );
}

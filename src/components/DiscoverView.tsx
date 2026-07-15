import { useState } from 'react';
import { useSessionDirectory } from '../hooks/useStore';
import { PLAY_STYLE_LABELS } from '../types';
import type { DirectorySession, DirectoryPark } from '../types';
import { api, isDemoMode } from '../data/api';

/**
 * The signed-in home: what's on, where, and can I join it.
 *
 * The free/paid line runs right through this screen. Everything here is the free
 * directory — what exists. `activeCourts` / `queuedPlayers` arrive as null unless
 * the account has Plus, because the server withholds them. Null means "not
 * entitled", never "zero", so don't render it as a count.
 */
interface DiscoverViewProps {
  onEnterSession: (sessionId: string) => void;
  onViewCourts: () => void;
  onCreateSession: () => void;
  onJoinByCode: () => void;
}

export default function DiscoverView({
  onEnterSession, onViewCourts, onCreateSession, onJoinByCode,
}: DiscoverViewProps) {
  const { directory, loading } = useSessionDirectory();
  const [park, setPark] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const canSeeLive = directory?.canSeeLiveStatus ?? false;

  const sessions = directory?.sessions ?? [];
  const shown = park ? sessions.filter((s) => s.location === park) : sessions;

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
      <div className="page-intro">
        <h1 className="page-title">What's on right now</h1>
        <p className="page-sub">Sessions you can join at your home courts.</p>
      </div>

      <div className="discover-actions">
        <button className="btn-primary" onClick={onCreateSession}>+ Create Session</button>
        <button className="btn-ghost" onClick={onJoinByCode}>Join with a code</button>
      </div>

      {/* Parks double as the filter — a location list and a way to narrow the
          session list, rather than two separate controls. */}
      <section className="park-strip">
        <button
          className={`park-chip${park === null ? ' active' : ''}`}
          onClick={() => setPark(null)}
        >
          All parks
          <span className="park-chip-count">{sessions.length}</span>
        </button>
        {(directory?.parks ?? []).map((p) => (
          <ParkChip key={p.location} park={p} active={park === p.location}
                    onClick={() => setPark(park === p.location ? null : p.location)} />
        ))}
      </section>

      {error && <p className="form-error">{error}</p>}

      <section className="panel discover-panel">
        <h2>
          Sessions
          <span className="count-badge">{shown.length}</span>
        </h2>

        {loading ? (
          <p className="empty-state">Loading sessions…</p>
        ) : shown.length === 0 ? (
          <div className="empty-state discover-empty">
            <p>{park ? `Nothing on at ${park} right now.` : 'No sessions running right now.'}</p>
            <button className="btn-primary btn-small" onClick={onCreateSession}>
              Start one →
            </button>
          </div>
        ) : (
          <ul className="discover-list">
            {shown.map((s) => (
              <DirectoryRow
                key={s.sessionId}
                session={s}
                canSeeLive={canSeeLive}
                busy={busyId === s.sessionId}
                onJoin={() => handleJoin(s)}
              />
            ))}
          </ul>
        )}

        {!canSeeLive && shown.length > 0 && (
          <button className="discover-upsell" onClick={onViewCourts}>
            🔒 See live queue depth and free courts with <strong>Plus</strong> →
          </button>
        )}
      </section>
    </div>
  );
}

function ParkChip({ park, active, onClick }: { park: DirectoryPark; active: boolean; onClick: () => void }) {
  return (
    <button className={`park-chip${active ? ' active' : ''}`} onClick={onClick}>
      <span className={`park-chip-dot ${park.hasActivity ? 'on' : 'off'}`} />
      {park.location}
      <span className="park-chip-count">{park.sessionCount}</span>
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
  const { title, location, playStyle, visibility, groupName, organizerName,
          isMember, isOrganizer, activeCourts, queuedPlayers } = session;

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
          {!isOrganizer && isMember && <span className="you-badge">joined</span>}
        </div>
        <div className="discover-row-meta">
          <span>📍 {location}</span>
          <span>🎮 {PLAY_STYLE_LABELS[playStyle]}</span>
          <span>by {organizerName}</span>
        </div>
      </div>

      <div className="discover-row-stats">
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
          <span className="discover-locked-stat" title="Court Availability is a Plus feature">
            🔒 live status
          </span>
        )}
      </div>

      <button className="btn-primary btn-small" onClick={onJoin} disabled={busy}>
        {busy ? '…' : isMember ? 'Open →' : 'Join →'}
      </button>
    </li>
  );
}

import { useState } from 'react';
import { useCourtAvailability, useTick } from '../hooks/useStore';
import { PLAY_STYLE_LABELS, AUTO_RELEASE_MS } from '../types';
import type { LocationSessionStatus, LocationStatus } from '../types';
import { isDemoMode } from '../data/api';
import SherillbrookMap from './SherillbrookMap';
import ParisTownParkMap from './ParisTownParkMap';
import UpgradePrompt from './UpgradePrompt';
import FacilityList from './FacilityList';

interface CourtAvailabilityViewProps {
  onBack: () => void;
  onEnterSession: (sessionId: string) => void;
  onViewPlans: () => void;
  onEditFacility: () => void;
}

function formatElapsed(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins === 0) return `${secs}s`;
  return `${mins}m ${secs < 10 ? '0' : ''}${secs}s`;
}

export default function CourtAvailabilityView({
  onBack, onEnterSession, onViewPlans, onEditFacility,
}: CourtAvailabilityViewProps) {
  const { availability, loading } = useCourtAvailability();
  const [mapLocation, setMapLocation] = useState<string | null>(null);
  useTick(1000); // keep the idle timers ticking

  // Auto-release used to run from a setInterval right here, which meant idle
  // courts were only ever reclaimed while somebody had this screen open. It is
  // now the auto_release_idle_sessions() job on the server — see README.

  const locations = availability?.locations ?? [];
  const locked = availability?.locked ?? true;

  const sessionsFor = (loc: string) =>
    locations.find((l) => l.location === loc)?.sessions ?? [];

  if (loading) {
    return (
      <div className="page-shell">
        <div className="session-header">
          <button className="btn-back" onClick={onBack}>← Back</button>
          <div className="session-title-block">
            <h1 className="session-title">Court Availability</h1>
          </div>
        </div>
        <p className="avail-empty">Loading court status…</p>
      </div>
    );
  }

  return (
    <div className="page-shell">
      {!locked && mapLocation === 'Sherillbrook' && (
        <SherillbrookMap sessions={sessionsFor('Sherillbrook')} onClose={() => setMapLocation(null)} />
      )}
      {!locked && mapLocation === 'Paris Town Park' && (
        <ParisTownParkMap sessions={sessionsFor('Paris Town Park')} onClose={() => setMapLocation(null)} />
      )}

      <div className="session-header">
        <button className="btn-back" onClick={onBack}>← Back</button>
        <div className="session-title-block">
          <h1 className="session-title">
            Court Availability
            {/* Only badge the tier to people who don't have it — to a subscriber
                it's just noise on a feature they already paid for. */}
            {locked && <span className="plan-badge plan-badge-pro">HOST</span>}
          </h1>
          <p className="session-desc">
            {locked
              ? 'See who is playing where, right now, before you drive over.'
              : 'Live status across all home courts'}
          </p>
        </div>
      </div>

      {locked && <UpgradePrompt onViewPlans={onViewPlans} />}

      <div className={`availability-grid${locked ? ' is-locked' : ''}`}>
        {locations.map((loc) => (
          <LocationCard
            key={loc.location}
            loc={loc}
            locked={locked}
            onShowMap={() => setMapLocation(loc.location)}
            onEnterSession={onEnterSession}
          />
        ))}
      </div>

      <FacilityList onEdit={onEditFacility} />

      {isDemoMode && (
        <p className="demo-note">
          Demo mode: this lock is a local preview. With Supabase configured, a basic
          account never receives this data from the server at all.
        </p>
      )}
    </div>
  );
}

function LocationCard({
  loc, locked, onShowMap, onEnterSession,
}: {
  loc: LocationStatus;
  locked: boolean;
  onShowMap: () => void;
  onEnterSession: (id: string) => void;
}) {
  const { location, sessions, physicalCourts, hasActivity } = loc;

  // Locked callers get `hasActivity` and nothing else — the server withholds the
  // session list, so there is nothing here to count.
  if (locked) {
    return (
      <div className={`panel availability-card availability-locked${hasActivity ? ' has-activity' : ''}`}>
        <div className="avail-location-header">
          <div className="avail-location-title-row">
            <h2 className="avail-location-name">{location}</h2>
            <span className="court-free-badge cfb-locked" title="Upgrade to see live court counts">
              <span className="cfb-count">🔒</span>
            </span>
          </div>
          <span className={`avail-status-badge ${hasActivity ? 'badge-active' : 'badge-free'}`}>
            {hasActivity ? 'Players are here now' : 'No active sessions'}
          </span>
        </div>
        <p className="avail-empty avail-locked-hint">
          {hasActivity
            ? `${physicalCourts} courts here. Upgrade to see how many are free, who's playing, and queue depth.`
            : 'All courts available.'}
        </p>
      </div>
    );
  }

  const totalActiveCourts = sessions.reduce((sum, s) => sum + s.activeCourts, 0);
  const reservedCourts = sessions.reduce((sum, s) => sum + s.courtCount, 0);
  const freeCourts = Math.max(0, physicalCourts - reservedCourts);

  return (
    <div className={`panel availability-card${hasActivity ? ' has-activity' : ''}`}>
      <div className="avail-location-header">
        <div className="avail-location-title-row">
          <h2 className="avail-location-name">{location}</h2>
          <span className={`court-free-badge ${freeCourts > 0 ? 'cfb-free' : 'cfb-none'}`}>
            <span className="cfb-count">{freeCourts}</span>
            <span className="cfb-label">free</span>
          </span>
          {(location === 'Sherillbrook' || location === 'Paris Town Park') && (
            <button className="btn-ghost btn-small" onClick={onShowMap}>🗺 Map</button>
          )}
        </div>
        <span className={`avail-status-badge ${hasActivity ? (totalActiveCourts > 0 ? 'badge-active' : 'badge-idle') : 'badge-free'}`}>
          {hasActivity
            ? totalActiveCourts > 0
              ? `${totalActiveCourts}/${physicalCourts} courts in use`
              : 'Session open · no games yet'
            : 'No active sessions'}
        </span>
      </div>

      {sessions.length === 0 ? (
        <p className="avail-empty">All courts available.</p>
      ) : (
        <ul className="avail-session-list">
          {sessions.map((s) => (
            <SessionRow key={s.sessionId} session={s} onEnter={() => onEnterSession(s.sessionId)} />
          ))}
        </ul>
      )}
    </div>
  );
}

function SessionRow({ session, onEnter }: { session: LocationSessionStatus; onEnter: () => void }) {
  const { title, playStyle, courtCount, activeCourts, queuedPlayers, playingPlayers, lastActivityAt, isReleased } = session;
  const idleCourts = courtCount - activeCourts;
  const isIdle = idleCourts > 0 && !isReleased;

  const idleMs = isIdle ? Date.now() - lastActivityAt : 0;
  const urgency = idleMs > AUTO_RELEASE_MS * 0.75 ? 'urgent' : idleMs > AUTO_RELEASE_MS * 0.4 ? 'warn' : 'ok';

  return (
    <li className="avail-session-row">
      <div className="avail-session-info">
        <span className="avail-session-title">{title}</span>
        <span className="avail-session-style">{PLAY_STYLE_LABELS[playStyle]}</span>
      </div>
      <div className="avail-session-stats">
        <span className="avail-stat">
          <span className={`court-dot ${activeCourts > 0 ? 'dot-active' : 'dot-free'}`} />
          {activeCourts > 0 ? `${activeCourts} playing` : 'Waiting to start'}
        </span>
        {idleCourts > 0 && <span className="avail-stat">{idleCourts} court{idleCourts !== 1 ? 's' : ''} free</span>}
        {queuedPlayers > 0 && <span className="avail-stat">{queuedPlayers} in queue</span>}
        {playingPlayers > 0 && <span className="avail-stat">{playingPlayers} playing</span>}
        {isIdle && (
          <span className={`avail-idle-timer idle-${urgency}`}>
            ⏱ idle {formatElapsed(idleMs)}
            {urgency === 'urgent' && ' · releasing soon'}
          </span>
        )}
      </div>
      <button className="btn-ghost btn-small" onClick={onEnter}>View →</button>
    </li>
  );
}

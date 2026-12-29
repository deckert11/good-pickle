import { useState } from 'react';
import { useAction, useSessionBoard, useTick } from '../hooks/useStore';
import { api } from '../data/api';
import { dayLabel, timeRange } from '../lib/time';
import QueuePanel from './QueuePanel';
import RosterPanel from './RosterPanel';
import CourtsPanel from './CourtsPanel';
import OrganizerPanel from './OrganizerPanel';
import MlpBoard from './MlpBoard';
import type { Game } from '../types';
import { EVENT_TYPES, PLAY_STYLE_LABELS } from '../types';
import { ratingTier } from './QueuePanel';

/** Check-in and court controls open this long before the start, for setting up. */
const SETUP_MS = 60 * 60 * 1000;

interface SessionBoardProps {
  sessionId: string;
  onLeave: () => void;
}

export default function SessionBoard({ sessionId, onLeave }: SessionBoardProps) {
  const { board, loading, mlpCourts, amOrganizer, myPlayer } = useSessionBoard(sessionId);
  const [copied, setCopied] = useState(false);
  const [ending, setEnding] = useState(false);
  const { error, busy, run } = useAction();
  useTick(30_000); // opens the courts when it's time

  if (loading) {
    return (
      <div className="page-shell">
        <p>Loading session…</p>
      </div>
    );
  }

  if (!board) {
    return (
      <div className="page-shell">
        <p>Session not found.</p>
        <button className="btn-ghost" onClick={onLeave}>← Back</button>
      </div>
    );
  }

  const { session, queue, signedUp, waitlist, courts, recentGames, totalPlayers, gamesPlayed } = board;
  const activeCourts = courts.filter((c) => c.game !== null).length;
  const isMlp = session.playStyle === 'mlp_team';

  const upcoming = session.startsAt > Date.now();
  const cancelled = !!session.releasedAt && session.releasedAt < session.startsAt;
  const showCourts = !cancelled && session.startsAt - Date.now() <= SETUP_MS;
  const event = EVENT_TYPES.find((t) => t.type === session.eventType && t.type !== 'open_play');

  const myStatus = myPlayer?.status;
  const waitlistPlace = waitlist.findIndex((p) => p.id === myPlayer?.id) + 1;

  async function checkIn() {
    if (myPlayer) await run(() => api.checkIn(myPlayer.id), 'Could not check in.');
  }
  async function endSession() {
    if (await run(() => api.endSession(sessionId), 'Could not end the session.')) onLeave();
  }
  async function leaveSession() {
    if (myPlayer && await run(() => api.removePlayer(myPlayer.id), 'Could not leave.')) onLeave();
  }

  function copyCode() {
    navigator.clipboard.writeText(session.code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <div className="page-shell">
      <div className="session-header">
        <button className="btn-back" onClick={onLeave}>← Back</button>
        <div className="session-title-block">
          <h1 className="session-title">{session.title}</h1>
          {session.description && <p className="session-desc">{session.description}</p>}
        </div>
        <div className="session-meta">
          <button className="code-chip" onClick={copyCode} title="Click to copy">
            {session.code}
            <span className="code-copy">{copied ? '✓' : '⎘'}</span>
          </button>
          <div className="stat-chips">
            <span className="stat-chip">
              🕒 {dayLabel(session.startsAt)}, {timeRange(session.startsAt, session.endsAt)}
            </span>
            {event && <span className="stat-chip">{event.icon} {event.label}</span>}
            <span className="stat-chip">📍 {session.location}</span>
            <span className="stat-chip">🎮 {PLAY_STYLE_LABELS[session.playStyle]}</span>
            {(!isMlp || session.maxPlayers) && (
              <span className="stat-chip">
                {totalPlayers}{session.maxPlayers ? ` of ${session.maxPlayers}` : ''}{' '}
                {totalPlayers === 1 && !session.maxPlayers ? 'player' : 'players'}
              </span>
            )}
            {!isMlp && !upcoming && <span className="stat-chip">{gamesPlayed} games played</span>}
            {amOrganizer && <span className="stat-chip organizer-chip">Organizer</span>}
          </div>
        </div>
      </div>

      {session.releasedAt ? (
        <div className="panel">
          <p>{cancelled ? 'The organizer cancelled this session.' : 'This session has ended.'}</p>
        </div>
      ) : (upcoming || myStatus === 'signed_up' || myStatus === 'waitlisted') && (
        <div className="panel">
          <h2>
            {myStatus === 'waitlisted' ? `You're #${waitlistPlace} on the waitlist`
              : amOrganizer && upcoming ? 'Scheduled' : myPlayer ? "You're in" : 'Coming up'}
          </h2>
          <p>
            {dayLabel(session.startsAt)}, {timeRange(session.startsAt, session.endsAt)} at{' '}
            {session.location}.
          </p>
          <p className="my-courts-hint status-note">
            {myStatus === 'waitlisted'
              ? "You move up when someone with a spot leaves. Check back here, as we can't notify you yet."
              : myStatus === 'queued' ? "You're checked in."
              : !showCourts ? `Check-in${amOrganizer ? ' and court controls open' : ' opens'} an hour before.`
              : myStatus === 'signed_up' ? "Check in when you arrive to join the queue." : ''}
          </p>
          {myStatus === 'signed_up' && showCourts && (
            <button className="btn-primary" disabled={busy} onClick={checkIn}>I'm here</button>
          )}
        </div>
      )}

      {!showCourts ? null : isMlp ? (
        <MlpBoard sessionId={sessionId} amOrganizer={amOrganizer} courts={mlpCourts} />
      ) : (
        <>
          {amOrganizer && (
            <OrganizerPanel
              sessionId={sessionId}
              queueCount={queue.length}
              activeCourts={activeCourts}
              totalCourts={session.courtCount}
            />
          )}
          <CourtsPanel sessionId={sessionId} courts={courts} amOrganizer={amOrganizer} />
          <QueuePanel queue={queue} amOrganizer={amOrganizer} myPlayerId={myPlayer?.id} />
          {recentGames.length > 0 && (
            <div className="panel recent-panel">
              <h2>Recent Games</h2>
              <ul className="recent-list">
                {recentGames.map((game) => (
                  <RecentGame key={game.id} game={game} />
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      {!session.releasedAt && (!showCourts || signedUp.length > 0) && (
        <RosterPanel
          title={showCourts ? 'Not here yet' : 'Signed up'}
          players={signedUp}
          amOrganizer={amOrganizer}
          myPlayerId={myPlayer?.id}
          action={showCourts ? 'check-in' : undefined}
        />
      )}
      {!session.releasedAt && waitlist.length > 0 && (
        <RosterPanel title="Waitlist" players={waitlist} amOrganizer={amOrganizer}
                     myPlayerId={myPlayer?.id} action="admit" />
      )}

      {error && <p className="form-error facility-error">{error}</p>}
      {!session.releasedAt && amOrganizer && (
        <div className="organizer-actions session-exit">
          {ending ? (
            <>
              <button className="btn-danger" disabled={busy} onClick={endSession}>
                {upcoming ? 'Yes, cancel it' : 'Yes, end it'}
              </button>
              <button className="btn-ghost" onClick={() => setEnding(false)}>Keep it</button>
            </>
          ) : (
            <button className="btn-ghost" onClick={() => setEnding(true)}>
              {upcoming ? 'Cancel session' : 'End session'}
            </button>
          )}
        </div>
      )}
      {/* Not mid-game: leaving then would strand the other three players. */}
      {!session.releasedAt && !amOrganizer && myPlayer && myStatus !== 'playing' && (
        <div className="organizer-actions session-exit">
          <button className="btn-ghost" disabled={busy} onClick={leaveSession}>Leave session</button>
        </div>
      )}
    </div>
  );
}

function RecentGame({ game }: { game: Game }) {
  const [t0, t1] = game.teams;
  const duration = game.endedAt ? Math.round((game.endedAt - game.startedAt) / 60000) : 0;

  return (
    <li className="recent-item">
      <span className={`recent-team${game.winnerTeam === 0 ? ' winner' : ''}`}>
        {t0.playerNames.join(' & ')}
        {t0.playerNames.map((_, i) => (
          <span key={i} className={`rating-badge rating-${ratingTier(t0.ratings[i])} badge-xs`}>
            {t0.ratings[i].toFixed(1)}
          </span>
        ))}
      </span>
      <span className="recent-vs">vs</span>
      <span className={`recent-team${game.winnerTeam === 1 ? ' winner' : ''}`}>
        {t1.playerNames.join(' & ')}
        {t1.playerNames.map((_, i) => (
          <span key={i} className={`rating-badge rating-${ratingTier(t1.ratings[i])} badge-xs`}>
            {t1.ratings[i].toFixed(1)}
          </span>
        ))}
      </span>
      <span className="recent-meta">Court {game.courtIndex} · {duration}m</span>
    </li>
  );
}

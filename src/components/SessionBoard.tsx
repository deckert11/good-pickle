import { useState } from 'react';
import { useSessionBoard } from '../hooks/useStore';
import QueuePanel from './QueuePanel';
import CourtsPanel from './CourtsPanel';
import OrganizerPanel from './OrganizerPanel';
import MlpBoard from './MlpBoard';
import type { Game } from '../types';
import { PLAY_STYLE_LABELS } from '../types';
import { ratingTier } from './QueuePanel';

interface SessionBoardProps {
  sessionId: string;
  onLeave: () => void;
}

export default function SessionBoard({ sessionId, onLeave }: SessionBoardProps) {
  const { board, loading, mlpCourts, amOrganizer, myPlayer } = useSessionBoard(sessionId);
  const [copied, setCopied] = useState(false);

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

  const { session, queue, courts, recentGames, totalPlayers, gamesPlayed } = board;
  const activeCourts = courts.filter((c) => c.game !== null).length;
  const isMlp = session.playStyle === 'mlp_team';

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
            <span className="stat-chip">📍 {session.location}</span>
            <span className="stat-chip">🎮 {PLAY_STYLE_LABELS[session.playStyle]}</span>
            {!isMlp && <span className="stat-chip">{totalPlayers} players</span>}
            {!isMlp && <span className="stat-chip">{gamesPlayed} games played</span>}
            {amOrganizer && <span className="stat-chip organizer-chip">Organizer</span>}
          </div>
        </div>
      </div>

      {isMlp ? (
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

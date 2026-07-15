import { useState } from 'react';
import { api } from '../data/api';
import type { CourtView, Game } from '../types';
import { ratingTier } from './QueuePanel';

interface CourtsPanelProps {
  sessionId: string;
  courts: CourtView[];
  amOrganizer: boolean;
}

export default function CourtsPanel({ sessionId, courts, amOrganizer }: CourtsPanelProps) {
  const activeCourts = courts.filter((c) => c.game !== null).length;

  return (
    <div className="courts-section">
      <div className="courts-header">
        <h2 className="section-title">
          Courts
          <span className="count-badge">{activeCourts}/{courts.length} active</span>
        </h2>
        {amOrganizer && (
          <button
            className="btn-add-court"
            onClick={() => { void api.addCourt(sessionId); }}
            title="Add a court"
          >
            +
          </button>
        )}
      </div>
      <div className="courts-grid">
        {courts.map((court) => (
          <CourtCard
            key={court.courtIndex}
            court={court}
            sessionId={sessionId}
            amOrganizer={amOrganizer}
          />
        ))}
      </div>
    </div>
  );
}

function CourtCard({
  court,
  sessionId,
  amOrganizer,
}: {
  court: CourtView;
  sessionId: string;
  amOrganizer: boolean;
}) {
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState('');

  async function handleEnd(winnerTeam?: 0 | 1) {
    if (!court.game) return;
    const result = await api.endGame(court.game.id, winnerTeam);
    if (!result.success) setError(result.error);
    else setEnding(false);
  }

  async function handleRemove() {
    const result = await api.removeCourt(sessionId, court.courtIndex);
    if (!result.success) setError(result.error);
  }

  if (!court.game) {
    return (
      <div className="court-card court-empty">
        <div className="court-header">
          <span className="court-label">Court {court.courtIndex}</span>
          <span className="court-status-dot idle" />
          {amOrganizer && (
            <button
              className="btn-remove-court"
              onClick={handleRemove}
              title="Remove this court"
            >
              −
            </button>
          )}
        </div>
        {error && <p className="form-error court-error">{error}</p>}
        <p className="court-idle-msg">Waiting for players</p>
      </div>
    );
  }

  const game = court.game;
  const duration = formatDuration(Date.now() - game.startedAt);

  return (
    <div className="court-card court-active">
      <div className="court-header">
        <span className="court-label">Court {court.courtIndex}</span>
        <span className="court-status-dot active" />
        <span className="court-duration">{duration}</span>
      </div>

      <div className="matchup">
        <TeamDisplay team={game} teamIndex={0} winner={game.winnerTeam} />
        <div className="vs-divider">vs</div>
        <TeamDisplay team={game} teamIndex={1} winner={game.winnerTeam} />
      </div>

      {amOrganizer && !ending && (
        <button className="btn-end-game" onClick={() => setEnding(true)}>
          End game
        </button>
      )}

      {amOrganizer && ending && (
        <div className="end-game-controls">
          <p className="end-game-prompt">Who won?</p>
          <div className="end-game-btns">
            <button className="btn-winner" onClick={() => handleEnd(0)}>
              {game.teams[0].playerNames.join(' & ')} won
            </button>
            <button className="btn-winner" onClick={() => handleEnd(1)}>
              {game.teams[1].playerNames.join(' & ')} won
            </button>
            <button className="btn-ghost btn-small" onClick={() => handleEnd(undefined)}>
              No winner
            </button>
          </div>
          {error && <p className="form-error">{error}</p>}
          <button
            className="btn-ghost btn-small"
            onClick={() => { setEnding(false); setError(''); }}
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

function TeamDisplay({ team, teamIndex, winner }: { team: Game; teamIndex: 0 | 1; winner?: 0 | 1 }) {
  const t = team.teams[teamIndex];
  const avgRating = t.ratings.reduce((s, r) => s + r, 0) / t.ratings.length;
  const isWinner = winner === teamIndex;

  return (
    <div className={`team-display${isWinner ? ' team-winner' : ''}`}>
      {t.playerNames.map((name, i) => (
        <div key={i} className="team-player">
          <span className="player-name">{name}</span>
          <span className={`rating-badge rating-${ratingTier(t.ratings[i])}`}>
            {t.ratings[i].toFixed(1)}
          </span>
        </div>
      ))}
      <div className="team-avg">avg {avgRating.toFixed(1)}</div>
      {isWinner && <div className="winner-crown">👑 Winners</div>}
    </div>
  );
}

function formatDuration(ms: number): string {
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

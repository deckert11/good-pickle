import { useEffect, useReducer, useState } from 'react';
import { api } from '../data/api';
import { MLP_MATCH_LABELS, MLP_SCORING_LABELS } from '../types';
import type { MlpGame, MlpState, MlpScoringMode } from '../types';

interface MlpBoardProps {
  sessionId: string;
  amOrganizer: boolean;
  courts: MlpState[] | null;
}

export default function MlpBoard({ sessionId, amOrganizer, courts }: MlpBoardProps) {
  const [, tick] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  const [activeCourt, setActiveCourt] = useState(0);

  if (!courts || courts.length === 0) return null;

  const mlp = courts[Math.min(activeCourt, courts.length - 1)];

  return (
    <div className="mlp-board">
      {/* Court tabs — only shown when multiple courts */}
      {courts.length > 1 && (
        <div className="mlp-court-tabs">
          {courts.map((c, i) => (
            <button
              key={i}
              className={`mlp-court-tab${activeCourt === i ? ' active' : ''}`}
              onClick={() => setActiveCourt(i)}
            >
              Court {i + 1} · <span className="mlp-tab-teams">{c.teamAName} vs {c.teamBName}</span>
            </button>
          ))}
        </div>
      )}

      <CourtView
        key={activeCourt}
        courtIndex={activeCourt}
        mlp={mlp}
        sessionId={sessionId}
        amOrganizer={amOrganizer}
      />
    </div>
  );
}

// ── Single court view ──────────────────────────────────────────────────────────

interface CourtViewProps {
  courtIndex: number;
  mlp: MlpState;
  sessionId: string;
  amOrganizer: boolean;
}

function CourtView({ courtIndex, mlp, sessionId, amOrganizer }: CourtViewProps) {
  const finished = mlp.games.filter((g) => g.status === 'finished').length;
  const matchDone = finished === 4;

  let displayA: number;
  let displayB: number;
  let bannerLabel: string;

  if (mlp.scoringMode === 'match_wins') {
    displayA = mlp.games.filter((g) => g.status === 'finished' && g.teamAScore > g.teamBScore).length;
    displayB = mlp.games.filter((g) => g.status === 'finished' && g.teamBScore > g.teamAScore).length;
    bannerLabel = 'match wins';
  } else {
    const latest = [...mlp.games].reverse().find((g) => g.status !== 'pending');
    displayA = latest ? latest.teamAScore : 0;
    displayB = latest ? latest.teamBScore : 0;
    bannerLabel = 'points';
  }

  return (
    <>
      {/* Score banner */}
      <div className={`mlp-score-banner${matchDone ? ' match-done' : ''}`}>
        <div className="mlp-team-score">
          <span className="mlp-team-name">{mlp.teamAName}</span>
          <span className={`mlp-total${displayA > displayB ? ' leading' : ''}`}>{displayA}</span>
        </div>
        <div className="mlp-banner-center">
          {matchDone ? (
            <span className="mlp-final-label">Final</span>
          ) : (
            <span className="mlp-vs">—</span>
          )}
          <span className="mlp-progress">{finished}/4 · {bannerLabel}</span>
        </div>
        <div className="mlp-team-score mlp-team-right">
          <span className={`mlp-total${displayB > displayA ? ' leading' : ''}`}>{displayB}</span>
          <span className="mlp-team-name">{mlp.teamBName}</span>
        </div>
      </div>

      {/* Timer + scoring controls — organizer only */}
      {amOrganizer && <TimerPresetControl sessionId={sessionId} mlp={mlp} />}

      {/* Match cards */}
      <div className="mlp-matches-grid">
        {mlp.games.map((game, i) => (
          <MlpMatchCard
            key={game.type}
            game={game}
            gameIndex={i}
            courtIndex={courtIndex}
            sessionId={sessionId}
            teamAName={mlp.teamAName}
            teamBName={mlp.teamBName}
            scoringMode={mlp.scoringMode}
            amOrganizer={amOrganizer}
          />
        ))}
      </div>
    </>
  );
}

// ── Timer preset control ───────────────────────────────────────────────────────

const PRESET_MINUTES = [5, 10, 15, 20, 25];

function TimerPresetControl({ sessionId, mlp }: { sessionId: string; mlp: MlpState }) {
  const currentMinutes = Math.round(mlp.timerPreset / 60);
  const isCustom = !PRESET_MINUTES.includes(currentMinutes);
  const [customInput, setCustomInput] = useState(String(currentMinutes));

  function commitCustom() {
    const mins = parseFloat(customInput);
    if (!isNaN(mins) && mins > 0) {
      void api.setMlpTimerPreset(sessionId, Math.round(mins * 60));
    } else {
      setCustomInput(String(currentMinutes));
    }
  }

  return (
    <div className="mlp-controls panel">
      <div className="mlp-control-row">
        <span className="mlp-preset-label">Scoring</span>
        <div className="mlp-preset-chips">
          <button
            className={`mlp-preset-chip${mlp.scoringMode === 'running' ? ' active' : ''}`}
            onClick={() => void api.setMlpScoringMode(sessionId, 'running')}
          >
            <TrendIcon /> {MLP_SCORING_LABELS.running.short}
          </button>
          <button
            className={`mlp-preset-chip${mlp.scoringMode === 'match_wins' ? ' active' : ''}`}
            onClick={() => void api.setMlpScoringMode(sessionId, 'match_wins')}
          >
            <TrophyIcon /> {MLP_SCORING_LABELS.match_wins.short}
          </button>
        </div>
        <span className="mlp-mode-hint">{MLP_SCORING_LABELS[mlp.scoringMode].description}</span>
      </div>

      <div className={`mlp-control-row${mlp.scoringMode === 'match_wins' ? ' mlp-row-disabled' : ''}`}>
        <span className="mlp-preset-label">Match timer</span>
        <div className="mlp-preset-chips">
          {PRESET_MINUTES.map((m) => (
            <button
              key={m}
              className={`mlp-preset-chip${mlp.timerPreset === m * 60 ? ' active' : ''}`}
              onClick={() => {
                setCustomInput(String(m));
                void api.setMlpTimerPreset(sessionId, m * 60);
              }}
              disabled={mlp.scoringMode === 'match_wins'}
            >
              <ClockIcon minutes={m} /> {m}m
            </button>
          ))}
        </div>
        <div className="mlp-custom-timer">
          <input
            type="number"
            className={`mlp-minutes-input${isCustom ? ' custom-active' : ''}`}
            value={customInput}
            min="1"
            onChange={(e) => setCustomInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && commitCustom()}
            placeholder="min"
            title="Custom minutes"
            disabled={mlp.scoringMode === 'match_wins'}
          />
          <span className="mlp-preset-unit">min</span>
          <button
            className={`mlp-preset-chip${isCustom ? ' active' : ''}`}
            onClick={commitCustom}
            disabled={mlp.scoringMode === 'match_wins'}
          >
            Set
          </button>
        </div>
        {mlp.scoringMode === 'match_wins' && (
          <span className="mlp-unavailable-hint">Not used in Match Wins mode</span>
        )}
      </div>
    </div>
  );
}

// ── Match card ─────────────────────────────────────────────────────────────────

interface MlpMatchCardProps {
  game: MlpGame;
  gameIndex: number;
  courtIndex: number;
  sessionId: string;
  teamAName: string;
  teamBName: string;
  scoringMode: MlpScoringMode;
  amOrganizer: boolean;
}

function MlpMatchCard({ game, gameIndex, courtIndex, sessionId, teamAName, teamBName, scoringMode, amOrganizer }: MlpMatchCardProps) {
  const isPending = game.status === 'pending';
  const isActive = game.status === 'active';
  const isFinished = game.status === 'finished';

  const timeLeft = calcTimeLeft(game);
  const timedOut = isActive && timeLeft === 0;

  return (
    <div className={`mlp-match-card mlp-${game.status}${timedOut ? ' timed-out' : ''}`}>
      <div className="mlp-match-header">
        <span className="mlp-match-label">{MLP_MATCH_LABELS[game.type]}</span>
        <span className={`mlp-status-badge mlp-status-${game.status}`}>
          {isFinished ? 'Done' : isActive ? 'Live' : 'Upcoming'}
        </span>
      </div>

      {/* Players */}
      <div className="mlp-matchup-row">
        <div className="mlp-side">
          <span className="mlp-side-team">{teamAName}</span>
          {game.teamAPlayerNames.map((n) => (
            <span key={n} className="mlp-player">{n}</span>
          ))}
        </div>
        <span className="mlp-match-vs">vs</span>
        <div className="mlp-side mlp-side-right">
          <span className="mlp-side-team">{teamBName}</span>
          {game.teamBPlayerNames.map((n) => (
            <span key={n} className="mlp-player">{n}</span>
          ))}
        </div>
      </div>

      {/* Timer — active */}
      {isActive && (
        <div className={`mlp-timer${timedOut ? ' timer-done' : ''}`}>
          <span className="mlp-timer-value">{formatTime(timeLeft)}</span>
          <span className="mlp-timer-label">{timedOut ? 'Time\'s up!' : 'remaining'}</span>
        </div>
      )}

      {/* Duration — finished */}
      {isFinished && game.startedAt && game.endedAt && (
        <div className="mlp-duration">
          {formatTime(Math.round((game.endedAt - game.startedAt) / 1000))} played
        </div>
      )}

      {/* Score — active or finished */}
      {(isActive || isFinished) && (
        <>
          <div className="mlp-score-row">
            <ScoreControl
              label={teamAName}
              score={game.teamAScore}
              disabled={!amOrganizer}
              onChange={(v) => void api.updateMlpScore(sessionId, courtIndex, gameIndex, v, game.teamBScore)}
            />
            <div className="mlp-score-center">
              <span className="mlp-score-sep">—</span>
              {scoringMode === 'match_wins' && !isFinished && (
                <span className="mlp-to-label">to 9</span>
              )}
            </div>
            <ScoreControl
              label={teamBName}
              score={game.teamBScore}
              disabled={!amOrganizer}
              onChange={(v) => void api.updateMlpScore(sessionId, courtIndex, gameIndex, game.teamAScore, v)}
            />
          </div>
          {isFinished && scoringMode === 'match_wins' && (
            <div className={`mlp-match-result ${game.teamAScore === game.teamBScore ? 'tie' : game.teamAScore > game.teamBScore ? 'team-a' : 'team-b'}`}>
              {game.teamAScore === game.teamBScore
                ? 'Tie — no match point awarded'
                : `${game.teamAScore > game.teamBScore ? teamAName : teamBName} win (+1 match point)`}
            </div>
          )}
          {isFinished && scoringMode === 'running' && (
            <div className="mlp-running-note">Running total</div>
          )}
        </>
      )}

      {/* Organizer actions */}
      {amOrganizer && isPending && (
        <button className="btn-primary btn-small mlp-action-btn" onClick={() => void api.startMlpGame(sessionId, courtIndex, gameIndex)}>
          ▶ Start match
        </button>
      )}
      {amOrganizer && isActive && (
        <button className="btn-end-game mlp-action-btn" onClick={() => void api.endMlpGame(sessionId, courtIndex, gameIndex)}>
          End match
        </button>
      )}
    </div>
  );
}

// ── Score control (tap +/− or type) ───────────────────────────────────────────

function ScoreControl({
  label,
  score,
  disabled,
  onChange,
}: {
  label: string;
  score: number;
  disabled: boolean;
  onChange: (v: number) => void;
}) {
  return (
    <div className="score-ctrl">
      <span className="score-ctrl-label">{label}</span>
      <div className="score-ctrl-row">
        {!disabled && (
          <button className="score-btn" onClick={() => onChange(Math.max(0, score - 1))}>−</button>
        )}
        <span className="score-ctrl-value">{score}</span>
        {!disabled && (
          <button className="score-btn" onClick={() => onChange(score + 1)}>+</button>
        )}
      </div>
    </div>
  );
}

// ── icons ─────────────────────────────────────────────────────────────────────

function TrendIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <polyline points="1,11 4.5,6.5 7.5,8.5 13,2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
      <polyline points="10,2 13,2 13,5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}

function TrophyIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M4 1h6v5a3 3 0 0 1-6 0V1Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"/>
      <path d="M4 3.5H2a1.5 1.5 0 0 0 0 3h2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"/>
      <path d="M10 3.5h2a1.5 1.5 0 0 1 0 3h-2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"/>
      <path d="M7 9v2.5M5 13h4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"/>
    </svg>
  );
}

function ClockIcon({ minutes }: { minutes: number }) {
  const angle = (minutes / 60) * 2 * Math.PI - Math.PI / 2;
  const cx = 6;
  const cy = 6;
  const r = 3.5;
  const hx = +(cx + r * Math.cos(angle)).toFixed(2);
  const hy = +(cy + r * Math.sin(angle)).toFixed(2);
  return (
    <svg width="13" height="13" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <circle cx={cx} cy={cy} r="5" stroke="currentColor" strokeWidth="1.2"/>
      <line x1={cx} y1={cy} x2={hx} y2={hy} stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"/>
      <line x1={cx} y1={cy} x2={cx} y2={cy - 2.5} stroke="currentColor" strokeWidth="1.1" strokeLinecap="round"/>
    </svg>
  );
}

// ── helpers ────────────────────────────────────────────────────────────────────

function calcTimeLeft(game: MlpGame): number {
  if (game.status !== 'active' || !game.startedAt) return game.timerSeconds;
  const elapsed = Math.floor((Date.now() - game.startedAt) / 1000);
  return Math.max(0, game.timerSeconds - elapsed);
}

function formatTime(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

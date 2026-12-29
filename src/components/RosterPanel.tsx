import { useAction } from '../hooks/useStore';
import { api } from '../data/api';
import type { SessionPlayer } from '../types';
import { ratingTier } from './QueuePanel';

/** Players who have signed up but aren't in the queue: not here yet, or waiting for a spot. */
export default function RosterPanel({
  title, players, amOrganizer, myPlayerId, action,
}: {
  title: string;
  players: SessionPlayer[];
  amOrganizer: boolean;
  myPlayerId?: string;
  /** The organizer's button on each row. */
  action?: 'check-in' | 'admit';
}) {
  const { error, busy, run } = useAction();

  return (
    <div className="panel queue-panel">
      <h2>{title} <span className="count-badge">{players.length}</span></h2>
      {players.length === 0 && <p className="empty-state">Nobody has signed up yet.</p>}
      <ol className="queue-list">
        {players.map((p, i) => (
          <li key={p.id} className={`queue-item${p.id === myPlayerId ? ' is-me' : ''}`}>
            <span className="queue-pos">{i + 1}</span>
            <span className="player-name">
              {p.name}
              {p.id === myPlayerId && <span className="you-badge">you</span>}
            </span>
            <span className={`rating-badge rating-${ratingTier(p.rating)}`}>{p.rating.toFixed(1)}</span>
            {amOrganizer && action && (
              <button
                className="btn-ghost btn-small"
                disabled={busy}
                onClick={() => run(
                  () => (action === 'admit' ? api.admitPlayer(p.id) : api.checkIn(p.id)),
                  'Could not update that player.',
                )}
              >
                {action === 'admit' ? 'Give a spot' : 'Check in'}
              </button>
            )}
            {amOrganizer && (
              <button className="btn-icon" disabled={busy} aria-label={`Remove ${p.name}`}
                      onClick={() => run(() => api.removePlayer(p.id), 'Could not remove that player.')}>
                ✕
              </button>
            )}
          </li>
        ))}
      </ol>
      {error && <p className="form-error facility-error">{error}</p>}
    </div>
  );
}

import { api } from '../data/api';
import type { SessionPlayer } from '../types';

interface QueuePanelProps {
  queue: SessionPlayer[];
  amOrganizer: boolean;
  myPlayerId?: string;
  /** "Players" before a session starts, when nobody is queueing yet. */
  title?: string;
}

export default function QueuePanel({ queue, amOrganizer, myPlayerId, title = 'Queue' }: QueuePanelProps) {
  if (queue.length === 0) {
    return (
      <div className="panel queue-panel">
        <h2>{title} <span className="count-badge">0</span></h2>
        <p className="empty-state">{title === 'Queue' ? 'No players in queue.' : 'Nobody has joined yet.'}</p>
      </div>
    );
  }

  return (
    <div className="panel queue-panel">
      <h2>{title} <span className="count-badge">{queue.length}</span></h2>
      <ol className="queue-list">
        {queue.map((player, i) => (
          <li key={player.id} className={`queue-item${player.id === myPlayerId ? ' is-me' : ''}`}>
            <span className="queue-pos">{i + 1}</span>
            <span className="player-name">
              {player.name}
              {player.id === myPlayerId && <span className="you-badge">you</span>}
            </span>
            <span className={`rating-badge rating-${ratingTier(player.rating)}`}>
              {player.rating.toFixed(1)}
            </span>
            {amOrganizer && (
              <button
                className="btn-icon"
                onClick={() => { void api.removePlayer(player.id); }}
                title="Remove from queue"
              >
                ✕
              </button>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function ratingTier(rating: number): string {
  if (rating <= 2.0) return 'beg';
  if (rating <= 3.0) return 'low';
  if (rating <= 3.5) return 'mid';
  if (rating <= 4.5) return 'high';
  return 'pro';
}

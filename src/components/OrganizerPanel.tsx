import { useState } from 'react';
import { api } from '../data/api';
import type { Gender } from '../types';

interface OrganizerPanelProps {
  sessionId: string;
  queueCount: number;
  activeCourts: number;
  totalCourts: number;
}

const RATINGS = ['1.0','1.5','2.0','2.5','3.0','3.5','4.0','4.5','5.0','5.5'];

export default function OrganizerPanel({ sessionId, queueCount, activeCourts, totalCourts }: OrganizerPanelProps) {
  const [startError, setStartError] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [addName, setAddName] = useState('');
  const [addRating, setAddRating] = useState('3.5');
  const [addGender, setAddGender] = useState<Gender | ''>('');
  const [addError, setAddError] = useState('');
  const [busy, setBusy] = useState(false);

  const freeCourts = totalCourts - activeCourts;
  const canStart = queueCount >= 4 && freeCourts > 0;

  async function handleStartGame() {
    setStartError('');
    setBusy(true);
    const result = await api.startNextGame(sessionId);
    setBusy(false);
    if (!result.success) setStartError(result.error);
  }

  async function handleAddPlayer() {
    setAddError('');
    if (!addName.trim()) return setAddError('Enter a name.');
    setBusy(true);
    const result = await api.addPlayerToSession(
      sessionId, addName.trim(), parseFloat(addRating), addGender || undefined,
    );
    setBusy(false);
    if (!result.success) return setAddError(result.error);
    setAddName('');
    setAddRating('3.5');
    setAddGender('');
    setShowAddForm(false);
  }

  return (
    <div className="panel organizer-panel">
      <h2>Organizer Controls</h2>

      <div className="organizer-status">
        <span className="stat-chip">{queueCount} in queue</span>
        <span className="stat-chip">{activeCourts}/{totalCourts} courts active</span>
        <span className="stat-chip">{freeCourts} court{freeCourts !== 1 ? 's' : ''} free</span>
      </div>

      <div className="organizer-actions">
        <button
          className="btn-primary"
          onClick={handleStartGame}
          disabled={!canStart || busy}
          title={!canStart ? (queueCount < 4 ? 'Need 4+ players in queue' : 'No free courts') : undefined}
        >
          ▶ Start Next Game
        </button>

        <button className="btn-ghost" onClick={() => { setShowAddForm(!showAddForm); setAddError(''); }}>
          {showAddForm ? 'Cancel' : '+ Add Player'}
        </button>
      </div>

      {startError && <p className="form-error">{startError}</p>}

      {showAddForm && (
        <div className="add-player-form">
          <div className="form-row">
            <label>
              Name
              <input
                value={addName}
                onChange={(e) => setAddName(e.target.value)}
                placeholder="Player name"
                onKeyDown={(e) => e.key === 'Enter' && handleAddPlayer()}
                autoFocus
              />
            </label>
            <label>
              Rating
              <select value={addRating} onChange={(e) => setAddRating(e.target.value)} className="rating-select">
                {RATINGS.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </label>
            <label>
              Gender <span className="label-hint">(opt)</span>
              <select value={addGender} onChange={(e) => setAddGender(e.target.value as Gender | '')} className="rating-select">
                <option value="">—</option>
                <option value="M">M</option>
                <option value="F">F</option>
              </select>
            </label>
          </div>
          {addError && <p className="form-error">{addError}</p>}
          <button className="btn-primary btn-small" onClick={handleAddPlayer}>Add to Queue</button>
        </div>
      )}
    </div>
  );
}

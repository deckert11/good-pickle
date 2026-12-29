import { useSessionDirectory } from '../hooks/useStore';
import FacilityList from './FacilityList';

/** Where to play: the home parks and any listed clubs. No live status. */
export default function CourtsView({ onBack, onEditFacility }: {
  onBack: () => void;
  onEditFacility: () => void;
}) {
  const { directory, loading } = useSessionDirectory();

  return (
    <div className="page-shell">
      <div className="session-header">
        <button className="btn-back" onClick={onBack}>← Back</button>
        <div className="session-title-block">
          <h1 className="session-title">Courts</h1>
          <p className="session-desc">Places to play near you.</p>
        </div>
      </div>

      <section className="panel">
        <h2>Parks</h2>
        {loading ? (
          <p className="empty-state">Loading…</p>
        ) : (
          <ul className="discover-list">
            {(directory?.parks ?? []).map((p) => (
              <li key={p.location} className="discover-row">
                <span className="discover-row-main discover-title">📍 {p.location}</span>
                <span className="event-type-count">
                  {p.sessionCount === 0
                    ? 'Nothing coming up'
                    : `${p.sessionCount} ${p.sessionCount === 1 ? 'session' : 'sessions'}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <FacilityList onEdit={onEditFacility} />
    </div>
  );
}

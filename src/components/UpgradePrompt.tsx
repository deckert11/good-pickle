/** Shown when a Player account opens Court Availability. */
export default function UpgradePrompt({ onViewPlans }: { onViewPlans: () => void }) {
  return (
    <section className="panel upgrade-panel">
      <div className="upgrade-header">
        <span className="upgrade-icon">🔒</span>
        <div>
          <h2 className="upgrade-title">Court Availability comes with Host and Pro</h2>
          <p className="upgrade-sub">Finding and joining sessions is always free.</p>
        </div>
      </div>

      <ul className="upgrade-list">
        <li>See how many courts are actually free at each park before you drive over</li>
        <li>Live queue depth, so you know if you'll be waiting three rounds</li>
        <li>Jump straight into any open session without hunting for a code</li>
        <li>Court maps for Sherillbrook and Paris Town Park</li>
      </ul>

      <div className="upgrade-actions">
        <button className="btn-primary" onClick={onViewPlans}>See plans</button>
      </div>
    </section>
  );
}

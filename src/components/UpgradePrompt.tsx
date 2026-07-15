import type { AccountPlan } from '../types';
import { isDemoMode, setDemoPlan } from '../data/api';
import { useAuth } from '../lib/auth';

/**
 * Shown when a basic account opens a Plus/Pro feature.
 *
 * There is no "Upgrade" button yet on purpose: billing is not wired up, and the
 * plan is granted by hand (see README). This screen's job for now is to explain
 * the value and let us find out whether anyone actually wants it before building
 * checkout.
 */
export default function UpgradePrompt({ plan }: { plan: AccountPlan }) {
  const { status, signOut } = useAuth();
  const isGuest = status === 'guest';

  return (
    <section className="panel upgrade-panel">
      <div className="upgrade-header">
        <span className="upgrade-icon">🔒</span>
        <div>
          <h2 className="upgrade-title">Court Availability is a Plus feature</h2>
          <p className="upgrade-sub">
            Everything else in Good Pickle stays free — sessions, queues, all six play
            styles, and MLP scoring.
          </p>
        </div>
      </div>

      <ul className="upgrade-list">
        <li>See how many courts are actually free at each park before you drive over</li>
        <li>Live queue depth, so you know if you'll be waiting three rounds</li>
        <li>Jump straight into any open session without hunting for a code</li>
        <li>Court maps for Sherillbrook and Paris Town Park</li>
      </ul>

      {isGuest ? (
        <p className="upgrade-note">
          You're playing as a guest. Sign in with your email to add a plan and keep your
          history across visits.
        </p>
      ) : (
        <p className="upgrade-note">
          Your account is on the <strong>{plan}</strong> plan.
          {' '}Checkout isn't live yet — reach out and we'll switch you on.
        </p>
      )}

      <div className="upgrade-actions">
        {isGuest && (
          <button className="btn-primary" onClick={signOut}>
            Sign in to upgrade
          </button>
        )}
        {isDemoMode && (
          // Demo-only affordance so the locked and unlocked states are both
          // reviewable without a backend. This button cannot exist against a real
          // server: `plan` is not writable from a client session.
          <button className="btn-ghost" onClick={() => setDemoPlan('pro')}>
            Preview unlocked (demo only)
          </button>
        )}
      </div>
    </section>
  );
}

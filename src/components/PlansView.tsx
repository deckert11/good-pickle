import { useEffect, useState } from 'react';
import { usePlan } from '../hooks/useStore';
import { useAuth } from '../lib/auth';
import { api } from '../data/api';
import { PLANS, planLabel } from '../types';
import type { AccountPlan } from '../types';

/**
 * Compare plans, and switch if this account is allowed to. Until billing exists
 * that's admins only, and the server decides: hiding the button is just manners.
 */
export default function PlansView({ onBack, onSignIn, onEditFacility }: {
  onBack: () => void;
  onSignIn: () => void;
  onEditFacility: () => void;
}) {
  const current = usePlan();
  const { status, refreshProfile } = useAuth();
  const [canChange, setCanChange] = useState<boolean | null>(null);
  const [saving, setSaving] = useState<AccountPlan | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api.canChangePlan().then((v) => !cancelled && setCanChange(v));
    return () => { cancelled = true; };
  }, []);

  async function choose(plan: AccountPlan) {
    setError('');
    setSaving(plan);
    const result = await api.changePlan(plan);
    if (result.success) await refreshProfile();
    else setError(result.error);
    setSaving(null);
  }

  return (
    <div className="page-shell">
      <div className="session-header">
        <button className="btn-back" onClick={onBack}>← Back</button>
        <div className="session-title-block">
          <h1 className="session-title">Plans</h1>
          <p className="session-desc">You're on the {planLabel(current)} plan.</p>
        </div>
      </div>

      {error && <p className="form-error">{error}</p>}

      <div className="plan-grid">
        {PLANS.map((p) => {
          const isCurrent = p.plan === current;
          return (
            <section key={p.plan} className={`panel plan-card${isCurrent ? ' active' : ''}`}>
              <h2 className="plan-name">{p.label}</h2>
              <p className="plan-tagline">{p.tagline}</p>
              <ul className="plan-features">
                {p.features.map((f) => <li key={f}>{f}</li>)}
              </ul>
              {isCurrent ? (
                <span className="plan-current">✓ Your plan</span>
              ) : canChange ? (
                <button
                  className="btn-primary btn-small"
                  disabled={saving !== null}
                  onClick={() => choose(p.plan)}
                >
                  {saving === p.plan ? 'Switching…' : `Switch to ${p.label}`}
                </button>
              ) : null}
              {isCurrent && p.plan === 'pro' && (
                <button className="btn-ghost btn-small" onClick={onEditFacility}>
                  Your facility listing →
                </button>
              )}
            </section>
          );
        })}
      </div>

      {canChange === false && (
        <div className="upgrade-note">
          Upgrades aren't open yet. {status === 'guest' && "You're playing as a guest, so sign in first to keep a plan. "}
          {status === 'guest' && <button className="btn-link" onClick={onSignIn}>Sign in</button>}
        </div>
      )}
    </div>
  );
}

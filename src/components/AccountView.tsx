import { useState } from 'react';
import { useAuth } from '../lib/auth';
import { isDemoMode, getDemoPlan, setDemoPlan } from '../data/api';
import { isPaidPlan, type Gender } from '../types';

const SKILL_RATINGS = ['1.0','1.5','2.0','2.5','3.0','3.5','4.0','4.5','5.0','5.5'];

/** Profile + plan. The plan is display-only: it is not client-writable. */
export default function AccountView({ onBack, onSignIn }: { onBack: () => void; onSignIn: () => void }) {
  const { profile, status, signOut, updateProfile, configured } = useAuth();
  const demoPlan = getDemoPlan();

  const effectivePlan = isDemoMode ? demoPlan : (profile?.plan ?? 'basic');
  const [name, setName] = useState(profile?.name ?? '');
  const [rating, setRating] = useState(String(profile?.rating ?? 3.5));
  const [gender, setGender] = useState<Gender | ''>(profile?.gender ?? '');
  const [saved, setSaved] = useState(false);
  const [leaving, setLeaving] = useState(false);

  async function handleSave() {
    await updateProfile({
      name: name.trim() || undefined,
      rating: parseFloat(rating),
      gender: gender || null,
    });
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  return (
    <div className="page-shell">
      <div className="session-header">
        <button className="btn-back" onClick={onBack}>← Back</button>
        <div className="session-title-block">
          <h1 className="session-title">Your Account</h1>
        </div>
      </div>

      <section className="panel">
        <div className="account-plan-row">
          <div>
            <h2 className="account-plan-title">
              Plan
              <span className={`plan-badge ${isPaidPlan(effectivePlan) ? 'plan-badge-pro' : 'plan-badge-basic'}`}>
                {effectivePlan.toUpperCase()}
              </span>
            </h2>
            <p className="account-plan-sub">
              {isPaidPlan(effectivePlan)
                ? 'Court Availability is unlocked.'
                : 'Everything except Court Availability. Free forever.'}
            </p>
          </div>
        </div>

        {isDemoMode && (
          <div className="demo-plan-toggle">
            <p className="demo-note">
              Demo mode — switch tiers to preview both states. Against a real backend the
              plan is server-owned and cannot be set from the client.
            </p>
            <div className="organizer-actions">
              <button
                className={`btn-ghost btn-small${effectivePlan === 'basic' ? ' active' : ''}`}
                onClick={() => setDemoPlan('basic')}
              >
                Basic
              </button>
              <button
                className={`btn-ghost btn-small${effectivePlan === 'pro' ? ' active' : ''}`}
                onClick={() => setDemoPlan('pro')}
              >
                Pro
              </button>
            </div>
          </div>
        )}
      </section>

      {!configured ? null : status === 'signed-out' ? (
        <section className="panel">
          <p>You're not signed in.</p>
          <button className="btn-primary" onClick={onSignIn}>Sign in</button>
        </section>
      ) : (
        <section className="panel">
          <h2>Profile</h2>
          {status === 'guest' && (
            <p className="upgrade-note">
              You're playing as a guest. Sign in with an email to keep this profile across
              devices and visits.
            </p>
          )}

          <label>
            Display name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" />
          </label>

          <div className="form-row">
            <label>
              Skill rating
              <select value={rating} onChange={(e) => setRating(e.target.value)} className="rating-select">
                {SKILL_RATINGS.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
            <label>
              Gender <span className="label-hint">(optional)</span>
              <select
                value={gender}
                onChange={(e) => setGender(e.target.value as Gender | '')}
                className="rating-select"
              >
                <option value="">—</option>
                <option value="M">Male</option>
                <option value="F">Female</option>
              </select>
            </label>
          </div>

          {profile?.email && <p className="auth-hint">Signed in as {profile.email}</p>}

          {leaving && (
            <div className="leave-confirm">
              <p>
                Leave this guest session? A guest account has no email or password, so
                there's no way back into it — anything tied to it stays behind.
              </p>
              <div className="organizer-actions">
                <button className="btn-ghost btn-small" onClick={() => setLeaving(false)}>
                  Cancel
                </button>
                <button className="btn-danger btn-small" onClick={signOut}>
                  Leave guest session
                </button>
              </div>
            </div>
          )}

          <div className="organizer-actions">
            <button className="btn-primary" onClick={handleSave}>
              {saved ? '✓ Saved' : 'Save profile'}
            </button>
            {status === 'guest' ? (
              <>
                <button className="btn-ghost" onClick={onSignIn}>Sign in to keep history</button>
                <button className="btn-danger" onClick={() => setLeaving(true)}>
                  Leave guest session
                </button>
              </>
            ) : (
              <button className="btn-ghost" onClick={signOut}>Sign out</button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

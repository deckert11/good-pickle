import { useState } from 'react';
import { useAuth } from '../lib/auth';
import { usePlan } from '../hooks/useStore';
import { HOME_COURTS, isPaidPlan, planLabel, type Gender } from '../types';

const SKILL_RATINGS = ['1.0','1.5','2.0','2.5','3.0','3.5','4.0','4.5','5.0','5.5'];

/** Profile + plan. The plan is display-only: it is not client-writable. */
export default function AccountView({ onBack, onSignIn, onViewPlans, onEditFacility }: {
  onBack: () => void;
  onSignIn: () => void;
  onViewPlans: () => void;
  onEditFacility: () => void;
}) {
  const { profile, status, signOut, updateProfile, configured } = useAuth();
  const plan = usePlan();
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

      <button className="panel plan-row-btn" onClick={onViewPlans}>
        <span>
          <span className="account-plan-title">
            Plan
            <span className={`plan-badge ${isPaidPlan(plan) ? 'plan-badge-pro' : 'plan-badge-basic'}`}>
              {planLabel(plan).toUpperCase()}
            </span>
          </span>
          <span className="account-plan-sub">See what each plan includes</span>
        </span>
        <span aria-hidden="true">›</span>
      </button>

      {plan === 'pro' && (
        <button className="panel plan-row-btn" onClick={onEditFacility}>
          <span>
            <span className="account-plan-title">Your facility</span>
            <span className="account-plan-sub">List your courts, schedule and contact details</span>
          </span>
          <span aria-hidden="true">›</span>
        </button>
      )}

      {status === 'signed-out' && configured ? null : <MyCourtsPanel />}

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

/** Each tap saves on its own, so there's no Save button to forget. */
function MyCourtsPanel() {
  const { myCourts, setMyCourts } = useAuth();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function toggle(court: string) {
    setError('');
    setSaving(true);
    const result = await setMyCourts(
      myCourts.includes(court) ? myCourts.filter((c) => c !== court) : [...myCourts, court],
    );
    setSaving(false);
    if (!result.ok) setError(result.error ?? 'Could not save your courts.');
  }

  return (
    <section className="panel">
      <h2>My courts</h2>
      <p className="my-courts-hint">
        Pick where you play. "My courts" on the home page shows only these.
      </p>
      <div className="park-strip my-courts-strip">
        {HOME_COURTS.map((court) => {
          const on = myCourts.includes(court);
          return (
            <button
              key={court}
              className={`park-chip${on ? ' active' : ''}`}
              aria-pressed={on}
              disabled={saving}
              onClick={() => toggle(court)}
            >
              <span aria-hidden="true">{on ? '✓' : '+'}</span>
              {court}
            </button>
          );
        })}
      </div>
      {error && <p className="form-error">{error}</p>}
    </section>
  );
}

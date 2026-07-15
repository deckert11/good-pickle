import { useState } from 'react';
import { useAuth } from '../lib/auth';

/**
 * Sign-in screen, and the app's front door when signed out.
 *
 * Never blocks play: guest access is a first-class path, since the whole point of
 * a pickup game is that someone can walk up, scan a code, and be in the queue
 * before the next rotation. As the front door there is nothing behind it, so the
 * back button is hidden — `isFrontDoor` is what distinguishes "this is the app"
 * from "you navigated here from the account menu".
 */
export default function AuthView({
  onBack, isFrontDoor,
}: {
  onBack?: () => void;
  isFrontDoor?: boolean;
}) {
  const { signInWithEmail, signInWithGoogle, signInAsGuest, configured } = useAuth();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleMagicLink() {
    setError('');
    if (!email.trim() || !email.includes('@')) {
      setError('Enter a valid email address.');
      return;
    }
    setBusy(true);
    const result = await signInWithEmail(email);
    setBusy(false);
    if (!result.ok) return setError(result.error ?? 'Could not send the link.');
    setSent(true);
  }

  async function handleGoogle() {
    setError('');
    setBusy(true);
    const result = await signInWithGoogle();
    setBusy(false);
    if (!result.ok) setError(result.error ?? 'Google sign-in failed.');
  }

  async function handleGuest() {
    setError('');
    setBusy(true);
    const result = await signInAsGuest();
    setBusy(false);
    if (!result.ok) setError(result.error ?? 'Could not continue as guest.');
    else onBack?.();  // as the front door, the auth state change re-routes us
  }

  if (!configured) {
    return (
      <div className="page-shell auth-shell">
        {onBack && <button className="btn-back" onClick={onBack}>← Back</button>}
      <div className="auth-brand">
        <img src="/logo-mark.png" alt="" className="logo-img" />
        <h1>Good Pickle</h1>
        <p>Real-time pickleball session &amp; queue manager</p>
      </div>

        <section className="panel">
          <p>
            Accounts need a Supabase project. Copy <code>.env.example</code> to{' '}
            <code>.env</code>, fill in your project URL and anon key, and restart the dev
            server. See the README for the full setup.
          </p>
          <p className="upgrade-note">
            Until then the app runs in demo mode: nothing persists and there are no accounts.
          </p>
        </section>
      </div>
    );
  }

  if (sent) {
    return (
      <div className="page-shell auth-shell">
        {onBack && <button className="btn-back" onClick={onBack}>← Back</button>}
      <div className="auth-brand">
        <img src="/logo-mark.png" alt="" className="logo-img" />
        <h1>Good Pickle</h1>
        <p>Real-time pickleball session &amp; queue manager</p>
      </div>

        <section className="panel auth-panel">
          <h2>Check your email</h2>
          <p>
            We sent a sign-in link to <strong>{email}</strong>. Open it on this device and
            you'll be signed in.
          </p>
          <button className="btn-ghost" onClick={() => { setSent(false); setEmail(''); }}>
            Use a different email
          </button>
        </section>
      </div>
    );
  }

  return (
    <div className="page-shell auth-shell">
      {onBack && <button className="btn-back" onClick={onBack}>← Back</button>}
      <div className="auth-brand">
        <img src="/logo-mark.png" alt="" className="logo-img" />
        <h1>Good Pickle</h1>
        <p>Real-time pickleball session &amp; queue manager</p>
      </div>

      <section className="panel auth-panel">
        <p className="auth-lead">
          {isFrontDoor
            ? 'Sign in to keep your name, rating, and session history across visits.'
            : 'Keep your name, rating, and session history across visits.'}
        </p>

        <button className="btn-google" onClick={handleGoogle} disabled={busy}>
          <span className="google-mark">G</span> Continue with Google
        </button>

        <div className="auth-divider"><span>or</span></div>

        <label>
          Email
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
            onKeyDown={(e) => e.key === 'Enter' && handleMagicLink()}
          />
        </label>
        <button className="btn-primary" onClick={handleMagicLink} disabled={busy}>
          {busy ? 'Sending…' : 'Email me a sign-in link'}
        </button>

        {error && <p className="form-error">{error}</p>}

        <div className="auth-divider"><span>or</span></div>

        <button className="btn-ghost" onClick={handleGuest} disabled={busy}>
          Continue as a guest →
        </button>
        <p className="auth-hint">
          {isFrontDoor
            ? "Just here to play? Guests can browse public sessions, join, and organise \u2014 no account needed. Sign in later and you won't lose anything."
            : "Guests can join and run sessions. Sign in later to keep your history \u2014 you won't lose anything."}
        </p>
      </section>
    </div>
  );
}

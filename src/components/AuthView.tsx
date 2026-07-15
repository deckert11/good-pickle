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
 *
 * Four ways in, deliberately: password (familiar), Google (one tap), magic link
 * (no password to forget), guest (no account at all).
 */
type Mode = 'signin' | 'signup' | 'forgot';

const MIN_PASSWORD = 8;

export default function AuthView({
  onBack, isFrontDoor,
}: {
  onBack?: () => void;
  isFrontDoor?: boolean;
}) {
  const {
    signInWithEmail, signInWithGoogle, signInAsGuest, configured,
    signInWithPassword, signUpWithPassword, sendPasswordReset, updatePassword,
    recoveryMode,
  } = useAuth();

  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [notice, setNotice] = useState<{ title: string; body: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function go(next: Mode) {
    setMode(next);
    setError('');
    setPassword('');
  }

  async function run(fn: () => Promise<{ ok: boolean; error?: string }>, fallback: string) {
    setError('');
    setBusy(true);
    const r = await fn();
    setBusy(false);
    if (!r.ok) setError(r.error ?? fallback);
    return r;
  }

  async function handleSignIn() {
    if (!email.trim() || !email.includes('@')) return setError('Enter a valid email address.');
    if (!password) return setError('Enter your password.');
    // On success the auth state change re-routes us; nothing to do here.
    await run(() => signInWithPassword(email, password), 'Could not sign in.');
  }

  async function handleSignUp() {
    if (!name.trim()) return setError('Enter your name — it shows on the session board.');
    if (!email.trim() || !email.includes('@')) return setError('Enter a valid email address.');
    if (password.length < MIN_PASSWORD) {
      return setError(`Use at least ${MIN_PASSWORD} characters for your password.`);
    }
    const r = await run(
      () => signUpWithPassword(email, password, name),
      'Could not create your account.',
    );
    if (r.ok && (r as { needsConfirmation?: boolean }).needsConfirmation) {
      setNotice({
        title: 'Confirm your email',
        body: `We sent a confirmation link to ${email.trim()}. Click it, then come back and sign in.`,
      });
    }
  }

  async function handleForgot() {
    if (!email.trim() || !email.includes('@')) return setError('Enter a valid email address.');
    const r = await run(() => sendPasswordReset(email), 'Could not send the reset link.');
    if (r.ok) {
      // Deliberately vague about whether the account exists — otherwise this form
      // becomes a way to check who has an account here.
      setNotice({
        title: 'Check your email',
        body: `If an account exists for ${email.trim()}, we've sent it a link to set a new password.`,
      });
    }
  }

  async function handleMagicLink() {
    if (!email.trim() || !email.includes('@')) return setError('Enter a valid email address.');
    const r = await run(
      () => signInWithEmail(email).then((x) => ({ ok: x.ok, error: x.error })),
      'Could not send the link.',
    );
    if (r.ok) {
      setNotice({
        title: 'Check your email',
        body: `We sent a sign-in link to ${email.trim()}. Open it on this device and you'll be signed in.`,
      });
    }
  }

  async function handleSetNewPassword() {
    if (password.length < MIN_PASSWORD) {
      return setError(`Use at least ${MIN_PASSWORD} characters for your password.`);
    }
    const r = await run(() => updatePassword(password), 'Could not update your password.');
    if (r.ok) setNotice({ title: 'Password updated', body: "You're signed in and good to go." });
  }

  const brand = (
    <div className="auth-brand">
      <img src="/logo-mark.png" alt="" className="logo-img" />
      <h1>Good Pickle</h1>
      <p>Real-time pickleball session &amp; queue manager</p>
    </div>
  );

  if (!configured) {
    return (
      <div className="page-shell auth-shell">
        {onBack && <button className="btn-back" onClick={onBack}>← Back</button>}
        {brand}
        <section className="panel">
          <p>
            Accounts need a Supabase project. Copy <code>.env.example</code> to{' '}
            <code>.env</code>, fill in your project URL and anon key, and restart the dev
            server. See SETUP.md for the full walkthrough.
          </p>
          <p className="upgrade-note">
            Until then the app runs in demo mode: nothing persists and there are no accounts.
          </p>
        </section>
      </div>
    );
  }

  // Arrived via a password-reset link. They're technically signed in already, but
  // they got here because they forgot the password — collect a new one first.
  if (recoveryMode) {
    return (
      <div className="page-shell auth-shell">
        {brand}
        <section className="panel auth-panel">
          {notice ? <Notice {...notice} /> : (
            <>
              <h2>Set a new password</h2>
              <label>
                New password
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={`At least ${MIN_PASSWORD} characters`}
                  autoComplete="new-password"
                  autoFocus
                  onKeyDown={(e) => e.key === 'Enter' && handleSetNewPassword()}
                />
              </label>
              {error && <p className="form-error">{error}</p>}
              <button className="btn-primary" onClick={handleSetNewPassword} disabled={busy}>
                {busy ? 'Saving…' : 'Save password'}
              </button>
            </>
          )}
        </section>
      </div>
    );
  }

  if (notice) {
    return (
      <div className="page-shell auth-shell">
        {onBack && <button className="btn-back" onClick={onBack}>← Back</button>}
        {brand}
        <section className="panel auth-panel">
          <Notice {...notice} />
          <button className="btn-ghost" onClick={() => { setNotice(null); go('signin'); }}>
            ← Back to sign in
          </button>
        </section>
      </div>
    );
  }

  if (mode === 'forgot') {
    return (
      <div className="page-shell auth-shell">
        {onBack && <button className="btn-back" onClick={onBack}>← Back</button>}
        {brand}
        <section className="panel auth-panel">
          <h2>Reset your password</h2>
          <p className="auth-lead">Enter your email and we'll send a link to set a new one.</p>
          <label>
            Email
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              autoFocus
              onKeyDown={(e) => e.key === 'Enter' && handleForgot()}
            />
          </label>
          {error && <p className="form-error">{error}</p>}
          <button className="btn-primary" onClick={handleForgot} disabled={busy}>
            {busy ? 'Sending…' : 'Send reset link'}
          </button>
          <button className="btn-link" onClick={() => go('signin')}>← Back to sign in</button>
        </section>
      </div>
    );
  }

  const signingUp = mode === 'signup';

  return (
    <div className="page-shell auth-shell">
      {onBack && <button className="btn-back" onClick={onBack}>← Back</button>}
      {brand}

      <section className="panel auth-panel">
        <div className="auth-tabs">
          <button className={`auth-tab${!signingUp ? ' active' : ''}`} onClick={() => go('signin')}>
            Sign in
          </button>
          <button className={`auth-tab${signingUp ? ' active' : ''}`} onClick={() => go('signup')}>
            Create account
          </button>
        </div>

        <button
          className="btn-google"
          disabled={busy}
          onClick={() => run(
            () => signInWithGoogle().then((x) => ({ ok: x.ok, error: x.error })),
            'Google sign-in failed.',
          )}
        >
          <span className="google-mark">G</span> Continue with Google
        </button>

        <div className="auth-divider"><span>or</span></div>

        {signingUp && (
          <label>
            Your name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name"
              autoComplete="name"
            />
          </label>
        )}

        <label>
          Email
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
            onKeyDown={(e) => e.key === 'Enter' && (signingUp ? handleSignUp() : handleSignIn())}
          />
        </label>

        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={signingUp ? `At least ${MIN_PASSWORD} characters` : 'Your password'}
            // Tells password managers whether to offer saving or filling.
            autoComplete={signingUp ? 'new-password' : 'current-password'}
            onKeyDown={(e) => e.key === 'Enter' && (signingUp ? handleSignUp() : handleSignIn())}
          />
        </label>

        {error && <p className="form-error">{error}</p>}

        <button
          className="btn-primary"
          onClick={signingUp ? handleSignUp : handleSignIn}
          disabled={busy}
        >
          {busy
            ? (signingUp ? 'Creating…' : 'Signing in…')
            : (signingUp ? 'Create account' : 'Sign in')}
        </button>

        {!signingUp && (
          <div className="auth-links">
            <button className="btn-link" onClick={() => go('forgot')}>Forgot password?</button>
            <button className="btn-link" onClick={handleMagicLink} disabled={busy}>
              Email me a link instead
            </button>
          </div>
        )}

        <div className="auth-divider"><span>or</span></div>

        <button
          className="btn-ghost"
          disabled={busy}
          onClick={() => run(
            () => signInAsGuest().then((x) => {
              if (x.ok) onBack?.();
              return { ok: x.ok, error: x.error };
            }),
            'Could not continue as guest.',
          )}
        >
          Continue as a guest →
        </button>
        <p className="auth-hint">
          {isFrontDoor
            ? "Just here to play? Guests can browse public sessions, join, and organise — no account needed. Sign in later and you won't lose anything."
            : "Guests can join and run sessions. Sign in later to keep your history — you won't lose anything."}
        </p>
      </section>
    </div>
  );
}

function Notice({ title, body }: { title: string; body: string }) {
  return (
    <div className="auth-notice">
      <h2>{title}</h2>
      <p>{body}</p>
    </div>
  );
}

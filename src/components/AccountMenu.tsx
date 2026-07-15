import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../lib/auth';
import { isDemoMode, getDemoPlan } from '../data/api';
import { isPaidPlan, initialsOf } from '../types';

/**
 * The account icon in the top right, and the panel it opens.
 *
 * Shows who you actually are: your photo or initials, name, email, skill rating,
 * and plan. Nothing here is editable — this is identity at a glance, with a link
 * through to the account screen for changes.
 */
export default function AccountMenu({
  onViewAccount, onSignIn, active,
}: {
  onViewAccount: () => void;
  onSignIn: () => void;
  active?: boolean;
}) {
  const { status, profile, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  // A menu you can't dismiss by clicking away or pressing Escape is a trap.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!isDemoMode && status === 'signed-out') {
    return <button className="btn-primary btn-small" onClick={onSignIn}>Sign in</button>;
  }

  const plan = isDemoMode ? getDemoPlan() : (profile?.plan ?? 'basic');
  const paid = isPaidPlan(plan);
  const name = isDemoMode ? 'Demo mode' : (profile?.name ?? 'Player');
  const isGuest = status === 'guest';

  const subtitle = isDemoMode
    ? 'No backend configured'
    : profile?.email ?? (isGuest ? 'Guest — not signed in' : 'Signed in');

  return (
    <div className="account-menu-wrap" ref={wrapRef}>
      <button
        className={`avatar-btn${open || active ? ' active' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Your account"
        title={name}
      >
        <Avatar profile={profile} demo={isDemoMode} />
        {paid && <span className="avatar-plan-dot" title={plan.toUpperCase()} />}
      </button>

      {open && (
        <div className="account-menu" role="menu">
          <div className="account-menu-head">
            <Avatar profile={profile} demo={isDemoMode} large />
            <div className="account-menu-id">
              <span className="account-menu-name">{name}</span>
              <span className="account-menu-sub">{subtitle}</span>
            </div>
          </div>

          <div className="account-menu-facts">
            <div className="fact">
              <span className="fact-label">Plan</span>
              <span className={`plan-badge ${paid ? 'plan-badge-pro' : 'plan-badge-basic'}`}>
                {plan.toUpperCase()}
              </span>
            </div>
            {!isDemoMode && profile && (
              <div className="fact">
                <span className="fact-label">Skill rating</span>
                <span className="fact-value">{profile.rating.toFixed(1)}</span>
              </div>
            )}
            {!paid && (
              <p className="account-menu-note">
                Court Availability needs Plus. Everything else is free.
              </p>
            )}
            {isGuest && !isDemoMode && (
              <p className="account-menu-note">
                You're a guest. Sign in to keep your history across devices.
              </p>
            )}
          </div>

          <div className="account-menu-actions">
            <button
              className="menu-item"
              role="menuitem"
              onClick={() => { setOpen(false); onViewAccount(); }}
            >
              ⚙︎ Account settings
            </button>
            {isDemoMode ? null : isGuest ? (
              <button className="menu-item" role="menuitem"
                      onClick={() => { setOpen(false); onSignIn(); }}>
                ↪ Sign in to keep history
              </button>
            ) : (
              <button className="menu-item danger" role="menuitem"
                      onClick={() => { setOpen(false); void signOut(); }}>
                ⏻ Sign out
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Avatar({
  profile, demo, large,
}: {
  profile: { name: string; avatarUrl?: string } | null;
  demo: boolean;
  large?: boolean;
}) {
  const cls = `avatar${large ? ' avatar-lg' : ''}`;
  if (demo) return <span className={`${cls} avatar-demo`}>◐</span>;
  if (profile?.avatarUrl) {
    return <img className={cls} src={profile.avatarUrl} alt="" referrerPolicy="no-referrer" />;
  }
  return <span className={cls}>{initialsOf(profile?.name ?? 'Player')}</span>;
}

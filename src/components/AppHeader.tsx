import { useMyGroups, usePlan } from '../hooks/useStore';
import { isPaidPlan } from '../types';
import { LIVE_AVAILABILITY } from '../lib/features';
import AccountMenu from './AccountMenu';

/**
 * The persistent app chrome. Rendered on every screen except the sign-in page,
 * which keeps the big centred wordmark as its own moment.
 *
 * What earns a slot here: the things you need from anywhere in the app —
 * getting home, the two places sessions come from (Courts, Groups), and your
 * account. Create/Join live on the home screen instead: they're the point of
 * that screen, not persistent chrome.
 */
export interface AppHeaderProps {
  onHome: () => void;
  onViewCourts: () => void;
  onViewGroups: () => void;
  onViewAccount: () => void;
  onViewPlans: () => void;
  onSignIn: () => void;
  /** Highlights the current section. */
  active?: 'home' | 'courts' | 'groups' | 'account';
}

export default function AppHeader({
  onHome, onViewCourts, onViewGroups, onViewAccount, onViewPlans, onSignIn, active,
}: AppHeaderProps) {
  const { groups } = useMyGroups();
  const paid = isPaidPlan(usePlan());

  return (
    <header className="app-header">
      <div className="app-header-inner">
        <button className="brand" onClick={onHome} aria-label="Good Pickle home">
          <img src="/logo-mark.png" alt="" className="brand-mark" />
          <span className="brand-name">Good Pickle</span>
        </button>

        <nav className="app-nav">
          <button
            className={`nav-link${active === 'courts' ? ' active' : ''}`}
            onClick={onViewCourts}
          >
            <span className="nav-icon">🏟</span>
            <span className="nav-label">Courts</span>
            {LIVE_AVAILABILITY && !paid && <span className="plan-badge plan-badge-pro badge-inline">HOST</span>}
          </button>

          <button
            className={`nav-link${active === 'groups' ? ' active' : ''}`}
            onClick={onViewGroups}
          >
            <span className="nav-icon">👥</span>
            <span className="nav-label">Groups</span>
            {groups.length > 0 && <span className="count-badge">{groups.length}</span>}
          </button>
        </nav>

        <AccountMenu
          onViewAccount={onViewAccount}
          onViewPlans={onViewPlans}
          onSignIn={onSignIn}
          active={active === 'account'}
        />
      </div>
    </header>
  );
}

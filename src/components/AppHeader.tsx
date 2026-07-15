import { useMyGroups } from '../hooks/useStore';
import { isDemoMode, getDemoPlan } from '../data/api';
import { useAuth } from '../lib/auth';
import { isPaidPlan } from '../types';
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
  onSignIn: () => void;
  /** Highlights the current section. */
  active?: 'home' | 'courts' | 'groups' | 'account';
}

export default function AppHeader({
  onHome, onViewCourts, onViewGroups, onViewAccount, onSignIn, active,
}: AppHeaderProps) {
  const { groups } = useMyGroups();
  const { profile } = useAuth();
  const plan = isDemoMode ? getDemoPlan() : (profile?.plan ?? 'basic');
  const paid = isPaidPlan(plan);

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
            {!paid && <span className="plan-badge plan-badge-pro badge-inline">PLUS</span>}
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
          onSignIn={onSignIn}
          active={active === 'account'}
        />
      </div>
    </header>
  );
}

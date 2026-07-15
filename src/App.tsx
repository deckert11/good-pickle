import { useState, useEffect } from 'react';
import HomeView from './components/HomeView';
import DiscoverView from './components/DiscoverView';
import SessionBoard from './components/SessionBoard';
import CourtAvailabilityView from './components/CourtAvailabilityView';
import AuthView from './components/AuthView';
import AccountView from './components/AccountView';
import GroupsView from './components/GroupsView';
import GroupDetailView from './components/GroupDetailView';
import AppHeader from './components/AppHeader';
import { AuthProvider, useAuth } from './lib/auth';
import { isDemoMode } from './data/api';

type View =
  | { type: 'discover' }
  | { type: 'session'; sessionId: string }
  | { type: 'courts' }
  | { type: 'auth' }
  | { type: 'account' }
  | { type: 'groups' }
  | { type: 'group'; groupId: string }
  | { type: 'classic'; tab: 'join' | 'create' };

/** Which nav item the current view should highlight. */
function sectionOf(view: View): 'home' | 'courts' | 'groups' | 'account' | undefined {
  switch (view.type) {
    case 'courts': return 'courts';
    case 'groups':
    case 'group': return 'groups';
    case 'account': return 'account';
    case 'discover': return 'home';
    default: return undefined;
  }
}

function Router() {
  const { status } = useAuth();
  const [stack, setStack] = useState<View[]>([{ type: 'discover' }]);
  const current = stack[stack.length - 1];

  // Someone opening an invite link lands on the app root with ?invite=... — send
  // them to Groups so the link means something instead of silently dropping.
  useEffect(() => {
    const invite = new URLSearchParams(window.location.search).get('invite');
    if (invite) setStack([{ type: 'discover' }, { type: 'groups' }]);
  }, []);

  function push(view: View) {
    setStack((s) => [...s, view]);
  }
  function goBack() {
    setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
  }
  function goHome() {
    setStack([{ type: 'discover' }]);
  }
  // Header jumps replace the stack rather than pile onto it, so Back doesn't
  // have to walk back through a trail of header clicks.
  function goTo(view: View) {
    setStack([{ type: 'discover' }, view]);
  }

  // Wait for Supabase to restore the session before deciding what to show —
  // otherwise a returning user gets a flash of the sign-in page on every load.
  if (status === 'loading') {
    return (
      <div className="page-shell auth-shell">
        <p className="empty-state">Loading…</p>
      </div>
    );
  }

  // The front door. Signed out (with a real backend) means the sign-in page IS
  // the app: no header, no back button, nothing behind it to go back to.
  // "Continue as guest" is still one tap, so a walk-up player is never blocked —
  // they just meet the door before the courts.
  //
  // Demo mode has no auth at all, so it skips straight to discovery; a sign-in
  // page there could only ever be a dead end.
  if (!isDemoMode && status === 'signed-out') {
    return <AuthView isFrontDoor />;
  }

  // Reached deliberately from the account menu (e.g. a guest upgrading).
  if (current.type === 'auth') {
    return <AuthView onBack={goBack} />;
  }

  const body = (() => {
    switch (current.type) {
      case 'session':
        return <SessionBoard sessionId={current.sessionId} onLeave={goBack} />;
      case 'courts':
        return (
          <CourtAvailabilityView
            onBack={goBack}
            onEnterSession={(id) => push({ type: 'session', sessionId: id })}
          />
        );
      case 'account':
        return <AccountView onBack={goBack} onSignIn={() => push({ type: 'auth' })} />;
      case 'groups':
        return (
          <GroupsView onBack={goBack} onOpenGroup={(id) => push({ type: 'group', groupId: id })} />
        );
      case 'group':
        return <GroupDetailView groupId={current.groupId} onBack={goBack} />;
      case 'classic':
        return (
          <HomeView
            initialTab={current.tab}
            onEnterSession={(id) => push({ type: 'session', sessionId: id })}
            onBack={goBack}
          />
        );
      default:
        // Discovery is the home for everyone, signed in or not: get_session_directory
        // is anon-callable, so a walk-up visitor sees public sessions immediately and
        // only gets an identity when they actually join one.
        return (
          <DiscoverView
            onEnterSession={(id) => push({ type: 'session', sessionId: id })}
            onViewCourts={() => goTo({ type: 'courts' })}
            onCreateSession={() => push({ type: 'classic', tab: 'create' })}
            onJoinByCode={() => push({ type: 'classic', tab: 'join' })}
          />
        );
    }
  })();

  return (
    <>
      <AppHeader
        onHome={goHome}
        onViewCourts={() => goTo({ type: 'courts' })}
        onViewGroups={() => goTo({ type: 'groups' })}
        onViewAccount={() => goTo({ type: 'account' })}
        onSignIn={() => push({ type: 'auth' })}
        active={sectionOf(current)}
      />
      {body}
    </>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <Router />
    </AuthProvider>
  );
}

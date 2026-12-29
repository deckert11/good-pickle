import { useState } from 'react';
import { seedDemo, seedDemoLadder, seedDemoRoundRobin, seedDemoKingOfCourt, seedDemoMixedRandom, seedDemoTeamPlay } from '../mock/store';
import { canHost, EVENT_TYPES, HOME_COURTS, PLAY_STYLE_LABELS, planLabel, planToHost } from '../types';
import type { EventType, PlayStyle, Gender, SessionVisibility } from '../types';
import { useCurrentSessions, useFacilities, useMyGroups, usePlan } from '../hooks/useStore';
import { api, isDemoMode } from '../data/api';
import { dayLabel, timeRange } from '../lib/time';

interface HomeViewProps {
  onEnterSession: (sessionId: string) => void;
  onBack?: () => void;
  onViewPlans: () => void;
  initialTab?: 'join' | 'create';
  initialEventType?: EventType;
  /** Start with the organizer's own facility picked as the location. */
  atFacility?: boolean;
}

export default function HomeView({
  onEnterSession, onBack, onViewPlans, initialTab = 'join', initialEventType = 'open_play', atFacility = false,
}: HomeViewProps) {
  const currentSessions = useCurrentSessions();
  const { groups } = useMyGroups();
  const plan = usePlan();
  const myFacility = useFacilities().facilities.find((f) => f.isMine);
  const [tab, setTab] = useState<'join' | 'create'>(initialTab);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [joinCode, setJoinCode] = useState('');
  const [joinName, setJoinName] = useState('');
  const [joinRating, setJoinRating] = useState('3.5');
  const [joinGender, setJoinGender] = useState<Gender | ''>('');

  const [createTitle, setCreateTitle] = useState('');
  const [createDesc, setCreateDesc] = useState('');
  const [createCourts, setCreateCourts] = useState('2');
  const [createLocation, setCreateLocation] = useState<string>(
    atFacility ? MY_FACILITY : HOME_COURTS[0],
  );
  const [createEventType, setCreateEventType] = useState<EventType>(initialEventType);
  // Open play often starts on the spot; everything else is planned ahead.
  const [createWhen, setCreateWhen] = useState<'now' | 'later'>(
    initialEventType === 'open_play' && !atFacility ? 'now' : 'later',
  );
  const [createDate, setCreateDate] = useState('');
  const [createTime, setCreateTime] = useState('18:00');
  const [createMinutes, setCreateMinutes] = useState('120');
  const [createMax, setCreateMax] = useState('');
  const [createWeeks, setCreateWeeks] = useState('1');
  const [createPlayStyle, setCreatePlayStyle] = useState<PlayStyle>('open_play');
  const [createName, setCreateName] = useState('');
  const [createRating, setCreateRating] = useState('3.5');
  const [createGender, setCreateGender] = useState<Gender | ''>('');
  const [createVisibility, setCreateVisibility] = useState<SessionVisibility>('public');
  const [createGroup, setCreateGroup] = useState<string>('');

  async function handleJoin() {
    setError('');
    if (!joinCode.trim()) return setError('Enter a session code.');
    if (!joinName.trim()) return setError('Enter your name.');
    setBusy(true);
    try {
      const result = await api.joinSession({
        code: joinCode,
        name: joinName.trim(),
        rating: parseFloat(joinRating) || 3.5,
        gender: joinGender || undefined,
      });
      if (!result.success) return setError(result.error);
      onEnterSession(result.data.sessionId);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not join session.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreate() {
    setError('');
    if (!createTitle.trim()) return setError('Give your session a title.');
    if (!createName.trim()) return setError('Enter your name.');
    if (createVisibility === 'group' && !createGroup) {
      return setError('Pick a group for a group-only session.');
    }
    const facilityId = createLocation === MY_FACILITY ? myFacility?.facilityId : undefined;
    if (createLocation === MY_FACILITY && !facilityId) {
      return setError('Your facility listing could not be found. Pick another location.');
    }
    const maxPlayers = createMax.trim() ? Number(createMax) : undefined;
    if (maxPlayers !== undefined
        && !(Number.isInteger(maxPlayers) && maxPlayers >= 2 && maxPlayers <= 200)) {
      return setError('A player limit can be from 2 to 200.');
    }
    // No zone suffix, so this reads as the organizer's local time.
    const startsAt = createWhen === 'later'
      ? new Date(`${createDate}T${createTime}`).getTime()
      : undefined;
    if (startsAt !== undefined) {
      if (Number.isNaN(startsAt)) return setError('Pick a date and start time.');
      if (startsAt < Date.now()) return setError('That start time has already passed.');
    }
    setBusy(true);
    try {
      const result = await api.createSession({
        title: createTitle.trim(),
        description: createDesc.trim(),
        courtCount: parseInt(createCourts) || 2,
        location: createLocation,
        facilityId,
        playStyle: createPlayStyle,
        eventType: createEventType,
        startsAt,
        durationMinutes: parseInt(createMinutes),
        maxPlayers,
        repeatWeeks: createWhen === 'later' ? parseInt(createWeeks) : 1,
        organizerName: createName.trim(),
        organizerRating: parseFloat(createRating) || 3.5,
        organizerGender: createGender || undefined,
        visibility: createVisibility,
        groupId: createVisibility === 'group' ? createGroup : null,
      });
      if (!result.success) return setError(result.error);
      onEnterSession(result.data.sessionId);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create session.');
    } finally {
      setBusy(false);
    }
  }

  function handleDemo() {
    const { sessionId } = seedDemo();
    onEnterSession(sessionId);
  }

  return (
    <div className="page-shell home-shell">
      <div className="page-intro">
        <h1 className="page-title">{tab === 'create' ? 'Create a session' : 'Join a session'}</h1>
        <p className="page-sub">
          {tab === 'create'
            ? 'Set it up, share the code, and run your queue.'
            : 'Got a code? Drop it in below.'}
        </p>
      </div>

      {currentSessions.length > 0 && (
        <div className="active-sessions-banner">
          {currentSessions.map((s) => (
            <button
              key={s.id}
              className="active-session-chip"
              onClick={() => onEnterSession(s.id)}
            >
              <span className="active-session-dot" />
              <span className="active-session-info">
                <span className="active-session-title">{s.title}</span>
                <span className="active-session-meta">
                  {s.location} · {s.startsAt > Date.now()
                    ? `${dayLabel(s.startsAt)}, ${timeRange(s.startsAt)}`
                    : PLAY_STYLE_LABELS[s.playStyle]}
                </span>
              </span>
              <span className="active-session-arrow">{s.startsAt > Date.now() ? 'Open →' : '↩ Rejoin'}</span>
            </button>
          ))}
        </div>
      )}

      <div className="tab-bar">
        <button
          className={`tab-btn${tab === 'join' ? ' active' : ''}`}
          onClick={() => { setTab('join'); setError(''); }}
        >
          Join Session
        </button>
        <button
          className={`tab-btn${tab === 'create' ? ' active' : ''}`}
          onClick={() => { setTab('create'); setError(''); }}
        >
          Create Session
        </button>
      </div>

      {tab === 'join' && (
        <section className="panel">
          <h2>Join a Session</h2>
          <label>
            Session code
            <input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              placeholder="e.g. PICKLE123"
              autoCapitalize="characters"
            />
          </label>
          <label>
            Your name
            <input value={joinName} onChange={(e) => setJoinName(e.target.value)} placeholder="Player name" />
          </label>
          <div className="form-row">
            <label>
              Skill rating
              <select value={joinRating} onChange={(e) => setJoinRating(e.target.value)} className="rating-select">
                {SKILL_RATINGS.map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </select>
            </label>
            <label>
              Gender <span className="label-hint">(optional)</span>
              <select value={joinGender} onChange={(e) => setJoinGender(e.target.value as Gender | '')} className="rating-select">
                <option value="">—</option>
                <option value="M">Male</option>
                <option value="F">Female</option>
              </select>
            </label>
          </div>
          {error && <p className="form-error">{error}</p>}
          <button className="btn-primary" onClick={handleJoin} disabled={busy}>
            {busy ? 'Joining…' : 'Join Session'}
          </button>
        </section>
      )}

      {tab === 'create' && plan === 'basic' && (
        <section className="panel">
          <h2>Set up your own sessions</h2>
          <p className="my-courts-hint">
            Host lets you set up open play and DUPR events. Pro adds tournaments, skills
            clinics, leagues and demo days. Joining is always free.
          </p>
          <button className="btn-primary" onClick={onViewPlans}>See plans</button>
        </section>
      )}

      {tab === 'create' && plan !== 'basic' && (
        <section className="panel">
          <h2>Create a Session</h2>
          <label>
            Session title
            <input value={createTitle} onChange={(e) => setCreateTitle(e.target.value)} placeholder="Thursday Evening Pickleball" />
          </label>
          <label>
            Description <span className="label-hint">(optional)</span>
            <input value={createDesc} onChange={(e) => setCreateDesc(e.target.value)} placeholder="Open play · All skill levels" />
          </label>

          <div className="form-row">
            <label>
              Court location
              <select value={createLocation} onChange={(e) => setCreateLocation(e.target.value)} className="rating-select">
                {myFacility && <option value={MY_FACILITY}>{myFacility.name} (yours)</option>}
                {HOME_COURTS.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>
            <label>
              # of courts
              <input type="number" value={createCourts} onChange={(e) => setCreateCourts(e.target.value)} min="1" max="10" />
            </label>
          </div>

          <label>
            Type of event
            <select
              value={createEventType}
              onChange={(e) => setCreateEventType(e.target.value as EventType)}
              className="rating-select"
            >
              {EVENT_TYPES.map((t) => (
                <option key={t.type} value={t.type}>
                  {t.label}{canHost(plan, t.type) ? '' : ` (${planLabel(planToHost(t.type))} plan)`}
                </option>
              ))}
            </select>
          </label>

          <div className="play-style-hint">
            {canHost(plan, createEventType) ? (
              EVENT_TYPES.find((t) => t.type === createEventType)?.hint
            ) : (
              <>
                This type of event needs the {planLabel(planToHost(createEventType))} plan.{' '}
                <button className="btn-link" onClick={onViewPlans}>See plans</button>
              </>
            )}
          </div>

          <div className="form-row">
            <label>
              When
              <select
                value={createWhen}
                onChange={(e) => setCreateWhen(e.target.value as 'now' | 'later')}
                className="rating-select"
              >
                <option value="now">Right now</option>
                <option value="later">Pick a date and time</option>
              </select>
            </label>
            <label>
              How long
              <select value={createMinutes} onChange={(e) => setCreateMinutes(e.target.value)} className="rating-select">
                {DURATIONS.map((d) => <option key={d.minutes} value={d.minutes}>{d.label}</option>)}
              </select>
            </label>
          </div>

          {createWhen === 'later' && (
            <>
              <div className="form-row">
                <label>
                  Date
                  <input type="date" value={createDate} min={todayInput()}
                         onChange={(e) => setCreateDate(e.target.value)} />
                </label>
                <label>
                  Start time
                  <input type="time" value={createTime} onChange={(e) => setCreateTime(e.target.value)} />
                </label>
              </div>
              <label>
                Repeat
                <select value={createWeeks} onChange={(e) => setCreateWeeks(e.target.value)} className="rating-select">
                  <option value="1">Just once</option>
                  {[2, 3, 4, 6, 8, 10, 12].map((n) => (
                    <option key={n} value={n}>Every week for {n} weeks</option>
                  ))}
                </select>
              </label>
              {createWeeks !== '1' && (
                <div className="play-style-hint">
                  Creates {createWeeks} separate sessions. Players join each week they can make.
                </div>
              )}
            </>
          )}

          <label>
            Player limit <span className="label-hint">(optional, includes you)</span>
            <input type="number" min="2" max="200" value={createMax}
                   onChange={(e) => setCreateMax(e.target.value)} placeholder="No limit" />
          </label>
          {createMax.trim() && (
            <div className="play-style-hint">
              Once it's full, players join a waitlist and move up when someone leaves.
            </div>
          )}

          <label>
            Style of play
            <select
              value={createPlayStyle}
              onChange={(e) => setCreatePlayStyle(e.target.value as PlayStyle)}
              className="rating-select"
            >
              {(Object.entries(PLAY_STYLE_LABELS) as [PlayStyle, string][]).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </label>

          <div className="play-style-hint">{PLAY_STYLE_HINTS[createPlayStyle]}</div>

          <label>
            Who can see and join this?
            <select
              value={createVisibility}
              onChange={(e) => setCreateVisibility(e.target.value as SessionVisibility)}
              className="rating-select"
            >
              <option value="public">Public — listed for anyone to join</option>
              <option value="group" disabled={groups.length === 0}>
                {groups.length === 0
                  ? 'Group only — (you have no groups yet)'
                  : 'Group only — listed to one group'}
              </option>
            </select>
          </label>

          {createVisibility === 'group' && (
            <label>
              Group
              <select
                value={createGroup}
                onChange={(e) => setCreateGroup(e.target.value)}
                className="rating-select"
              >
                <option value="">Pick a group…</option>
                {groups.map((g) => (
                  <option key={g.groupId} value={g.groupId}>{g.name}</option>
                ))}
              </select>
            </label>
          )}

          <div className="play-style-hint">
            {createVisibility === 'public'
              ? 'Anyone can find this on the home page and join.'
              : 'Only members of that group will see it. The session code will not let anyone else in.'}
          </div>

          <div className="form-row">
            <label>
              Your name
              <input value={createName} onChange={(e) => setCreateName(e.target.value)} placeholder="Organizer name" />
            </label>
            <label>
              Your rating
              <select value={createRating} onChange={(e) => setCreateRating(e.target.value)} className="rating-select">
                {SKILL_RATINGS.map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </select>
            </label>
            <label>
              Gender <span className="label-hint">(optional)</span>
              <select value={createGender} onChange={(e) => setCreateGender(e.target.value as Gender | '')} className="rating-select">
                <option value="">—</option>
                <option value="M">Male</option>
                <option value="F">Female</option>
              </select>
            </label>
          </div>

          {error && <p className="form-error">{error}</p>}
          <button className="btn-primary" onClick={handleCreate}
                  disabled={busy || !canHost(plan, createEventType)}>
            {busy ? 'Creating…' : 'Create Session'}
          </button>
        </section>
      )}

      {isDemoMode && (
      <div className="demo-row">
        <button className="btn-ghost" onClick={handleDemo}>
          Open Play demo →
        </button>
        <button className="btn-ghost" onClick={() => onEnterSession(seedDemoRoundRobin().sessionId)}>
          Round Robin demo →
        </button>
        <button className="btn-ghost" onClick={() => onEnterSession(seedDemoKingOfCourt().sessionId)}>
          King of the Court demo →
        </button>
        <button className="btn-ghost" onClick={() => onEnterSession(seedDemoLadder().sessionId)}>
          Ladder demo →
        </button>
        <button className="btn-ghost" onClick={() => onEnterSession(seedDemoMixedRandom().sessionId)}>
          Mixed Random demo →
        </button>
        <button className="btn-ghost" onClick={() => onEnterSession(seedDemoTeamPlay().sessionId)}>
          MLP Team Play demo →
        </button>
      </div>
      )}
    </div>
  );
}

/** Location value standing for the organizer's own facility. */
const MY_FACILITY = 'my-facility';

const DURATIONS = [
  { minutes: 60, label: '1 hour' },
  { minutes: 90, label: '1½ hours' },
  { minutes: 120, label: '2 hours' },
  { minutes: 180, label: '3 hours' },
  { minutes: 240, label: '4 hours' },
  { minutes: 360, label: '6 hours' },
  { minutes: 480, label: '8 hours' },
];

/** Today as a date input value, in local time (toISOString would be UTC). */
function todayInput(): string {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n) => String(n).padStart(2, '0')).join('-');
}

const SKILL_RATINGS = [
  { value: '1.0', label: '1.0 — Complete beginner' },
  { value: '1.5', label: '1.5 — Very new to the game' },
  { value: '2.0', label: '2.0 — Learning basics' },
  { value: '2.5', label: '2.5 — Some experience' },
  { value: '3.0', label: '3.0 — Developing consistency' },
  { value: '3.5', label: '3.5 — Intermediate' },
  { value: '4.0', label: '4.0 — Solid competitor' },
  { value: '4.5', label: '4.5 — Advanced' },
  { value: '5.0', label: '5.0 — Expert' },
  { value: '5.5', label: '5.5 — Professional' },
];

const PLAY_STYLE_HINTS: Record<PlayStyle, string> = {
  open_play: 'Players rotate through a queue — first in, first on court.',
  round_robin: 'Structured rotation so everyone plays with and against each other.',
  king_of_court: 'Winners stay on court; losers move to the back of the queue.',
  ladder: 'Players challenge others near their ranking to climb the standings.',
  mlp_team: 'Major League Pickleball format — team-based singles and doubles.',
  mixed_random: 'Partners are randomly mixed each round for variety.',
};

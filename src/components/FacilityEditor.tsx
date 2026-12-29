import { useState } from 'react';
import { useFacilities, usePlan, useSessionDirectory } from '../hooks/useStore';
import { api } from '../data/api';
import { dayLabel, timeRange } from '../lib/time';
import { AMENITIES, EVENT_TYPES, WEEKDAYS } from '../types';
import type { Facility, FacilityDetails, FacilityHours } from '../types';

const EMPTY: FacilityDetails = {
  name: '', address: '', phone: '', website: '', description: '',
  indoorCourts: 0, outdoorCourts: 0, amenities: [], schedule: [],
};

/** A Pro business's admin page: its events, its details, and its weekly schedule. */
export default function FacilityEditor({ onBack, onViewPlans, onAddEvent, onEnterSession }: {
  onBack: () => void;
  onViewPlans: () => void;
  onAddEvent: () => void;
  onEnterSession: (sessionId: string) => void;
}) {
  const plan = usePlan();
  const { facilities, loading, refetch } = useFacilities();
  const mine = facilities.find((f) => f.isMine);

  return (
    <div className="page-shell">
      <div className="session-header">
        <button className="btn-back" onClick={onBack}>← Back</button>
        <div className="session-title-block">
          <h1 className="session-title">{mine?.name ?? 'Your facility'}</h1>
          <p className="session-desc">{mine ? 'Your events, details and court schedule.' : 'Players see this on the Courts page.'}</p>
        </div>
      </div>
      {plan !== 'pro' ? (
        <section className="panel">
          <p className="my-courts-hint">Listing a facility is part of the Pro plan.</p>
          <button className="btn-primary" onClick={onViewPlans}>See plans</button>
        </section>
      ) : loading ? (
        <p className="empty-state">Loading…</p>
      ) : (
        // Mounted only once loaded, so the form starts from the saved listing and
        // a background refresh can't overwrite half-typed edits.
        <>
          {mine && <MyEvents onAddEvent={onAddEvent} onEnterSession={onEnterSession} />}
          <FacilityForm existing={mine} onSaved={refetch} onRemoved={onBack} />
        </>
      )}
    </div>
  );
}

/** Everything this account is running, wherever it is. */
function MyEvents({ onAddEvent, onEnterSession }: {
  onAddEvent: () => void;
  onEnterSession: (sessionId: string) => void;
}) {
  const { directory, loading } = useSessionDirectory();
  const events = (directory?.sessions ?? [])
    .filter((s) => s.isOrganizer)
    .sort((a, b) => a.startsAt - b.startsAt);

  return (
    <section className="panel">
      <h2>Your events <span className="count-badge">{events.length}</span></h2>
      {loading ? (
        <p className="empty-state">Loading…</p>
      ) : events.length === 0 ? (
        <p className="my-courts-hint">Nothing coming up yet.</p>
      ) : (
        <ul className="discover-list my-events">
          {events.map((s) => (
            <li key={s.sessionId} className="discover-row">
              <div className="discover-row-main">
                <span className="discover-title">{s.title}</span>
                <div className="discover-row-meta">
                  <span className="discover-when">
                    {s.startsAt <= Date.now()
                      ? 'On now' : `${dayLabel(s.startsAt)}, ${timeRange(s.startsAt, s.endsAt)}`}
                  </span>
                  <span>{EVENT_TYPES.find((t) => t.type === s.eventType)?.label}</span>
                  <span>📍 {s.location}</span>
                  {s.goingCount !== null && (
                    <span>👥 {s.maxPlayers ? `${s.goingCount} of ${s.maxPlayers}` : s.goingCount} going</span>
                  )}
                </div>
              </div>
              <button className="btn-ghost btn-small" onClick={() => onEnterSession(s.sessionId)}>Open →</button>
            </li>
          ))}
        </ul>
      )}
      <button className="btn-primary" onClick={onAddEvent}>+ Add event</button>
    </section>
  );
}

function FacilityForm({ existing, onSaved, onRemoved }: {
  existing?: Facility;
  onSaved: () => void;
  onRemoved: () => void;
}) {
  const [form, setForm] = useState<FacilityDetails>(() => {
    if (!existing) return EMPTY;
    const { facilityId: _id, isMine: _mine, ...details } = existing;
    return details;
  });
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  // Any edit after saving means there's something unsaved again.
  function set<K extends keyof FacilityDetails>(key: K, value: FacilityDetails[K]) {
    setSaved(false);
    setForm((f) => ({ ...f, [key]: value }));
  }
  function setRow(index: number, patch: Partial<FacilityHours>) {
    set('schedule', form.schedule.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  }
  function addRow() {
    // Start from the last row, one day on: most schedules repeat across the week.
    const last = form.schedule[form.schedule.length - 1];
    set('schedule', [...form.schedule, last
      ? { ...last, day: (last.day + 1) % 7 }
      : { day: 1, startsAt: '09:00', endsAt: '17:00', activity: 'Open play' }]);
  }

  async function run(action: () => ReturnType<typeof api.saveFacility>, onDone: () => void) {
    setError('');
    setBusy(true);
    const result = await action();
    setBusy(false);
    if (!result.success) return setError(result.error);
    onDone();
  }

  function save() {
    if (!form.name.trim()) return setError('Give your facility a name.');
    if (form.schedule.some((r) => !r.startsAt || !r.endsAt || r.endsAt <= r.startsAt)) {
      return setError('Each schedule entry needs an end time after its start time.');
    }
    const site = form.website.trim();
    const website = site && !/^https?:\/\//i.test(site) ? `https://${site}` : site;
    void run(() => api.saveFacility({ ...form, website }), () => {
      setSaved(true);
      onSaved();
    });
  }

  return (
    <>
      <section className="panel">
        <h2>Facility information</h2>
        <label>
          Name
          <input value={form.name} maxLength={100} onChange={(e) => set('name', e.target.value)} placeholder="Facility name" />
        </label>
        <label>
          Address
          <input value={form.address} maxLength={200} onChange={(e) => set('address', e.target.value)} placeholder="Street, city" />
        </label>
        <div className="form-row">
          <label>
            Phone <span className="label-hint">(optional)</span>
            <input type="tel" value={form.phone} maxLength={40} onChange={(e) => set('phone', e.target.value)} />
          </label>
          <label>
            Website <span className="label-hint">(optional)</span>
            <input value={form.website} maxLength={290} onChange={(e) => set('website', e.target.value)} placeholder="example.com" />
          </label>
        </div>
        <div className="form-row">
          <label>
            Indoor courts
            <input type="number" min="0" max="100" value={form.indoorCourts}
                   onChange={(e) => set('indoorCourts', courts(e.target.value))} />
          </label>
          <label>
            Outdoor courts
            <input type="number" min="0" max="100" value={form.outdoorCourts}
                   onChange={(e) => set('outdoorCourts', courts(e.target.value))} />
          </label>
        </div>
        <label>
          About <span className="label-hint">(optional)</span>
          <textarea rows={3} value={form.description} maxLength={1000}
                    onChange={(e) => set('description', e.target.value)}
                    placeholder="Fees, how to book, what to bring" />
        </label>
        <p className="my-courts-hint">Amenities</p>
        <div className="park-strip my-courts-strip">
          {AMENITIES.map((a) => {
            const on = form.amenities.includes(a);
            return (
              <button key={a} className={`park-chip${on ? ' active' : ''}`} aria-pressed={on}
                      onClick={() => set('amenities', on
                        ? form.amenities.filter((x) => x !== a) : [...form.amenities, a])}>
                <span aria-hidden="true">{on ? '✓' : '+'}</span>{a}
              </button>
            );
          })}
        </div>
      </section>

      <section className="panel">
        <h2>Weekly court schedule</h2>
        {form.schedule.length === 0 && (
          <p className="my-courts-hint">Add the times your courts are open and what's on.</p>
        )}
        {form.schedule.map((row, i) => (
          <div className="schedule-row" key={i}>
            <select aria-label="Day" value={row.day} onChange={(e) => setRow(i, { day: Number(e.target.value) })}>
              {WEEKDAYS.map((d, n) => <option key={d} value={n}>{d}</option>)}
            </select>
            <input aria-label="Starts" type="time" value={row.startsAt} onChange={(e) => setRow(i, { startsAt: e.target.value })} />
            <input aria-label="Ends" type="time" value={row.endsAt} onChange={(e) => setRow(i, { endsAt: e.target.value })} />
            <input aria-label="What's on" value={row.activity} maxLength={80} placeholder="What's on"
                   onChange={(e) => setRow(i, { activity: e.target.value })} />
            <button className="btn-icon" aria-label="Remove this time"
                    onClick={() => set('schedule', form.schedule.filter((_, n) => n !== i))}>✕</button>
          </div>
        ))}
        <button className="btn-ghost btn-small" disabled={form.schedule.length >= 100} onClick={addRow}>
          + Add a time
        </button>
      </section>

      {error && <p className="form-error facility-error">{error}</p>}
      <div className="organizer-actions">
        <button className="btn-primary" disabled={busy} onClick={save}>
          {busy ? 'Saving…' : saved ? '✓ Saved' : existing ? 'Save changes' : 'Publish listing'}
        </button>
        {existing && !removing && (
          <button className="btn-ghost" onClick={() => setRemoving(true)}>Remove listing</button>
        )}
        {existing && removing && (
          <>
            <button className="btn-danger" disabled={busy} onClick={() => run(() => api.deleteFacility(), onRemoved)}>
              Yes, remove it
            </button>
            <button className="btn-ghost" onClick={() => setRemoving(false)}>Keep it</button>
          </>
        )}
      </div>
    </>
  );
}

function courts(value: string): number {
  return Math.min(100, Math.max(0, parseInt(value) || 0));
}

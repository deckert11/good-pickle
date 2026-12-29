import { useState } from 'react';
import { useFacilities, usePlan } from '../hooks/useStore';
import { api } from '../data/api';
import { AMENITIES, WEEKDAYS } from '../types';
import type { Facility, FacilityDetails, FacilityHours } from '../types';

const EMPTY: FacilityDetails = {
  name: '', address: '', phone: '', website: '', description: '',
  indoorCourts: 0, outdoorCourts: 0, amenities: [], schedule: [],
};

/** A Pro business's own listing: facility information plus a weekly schedule. */
export default function FacilityEditor({ onBack, onViewPlans }: {
  onBack: () => void;
  onViewPlans: () => void;
}) {
  const plan = usePlan();
  const { facilities, loading } = useFacilities();

  return (
    <div className="page-shell">
      <div className="session-header">
        <button className="btn-back" onClick={onBack}>← Back</button>
        <div className="session-title-block">
          <h1 className="session-title">Your facility</h1>
          <p className="session-desc">Players see this on the Courts page.</p>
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
        <FacilityForm existing={facilities.find((f) => f.isMine)} onDone={onBack} />
      )}
    </div>
  );
}

function FacilityForm({ existing, onDone }: { existing?: Facility; onDone: () => void }) {
  const [form, setForm] = useState<FacilityDetails>(() => {
    if (!existing) return EMPTY;
    const { facilityId: _id, isMine: _mine, ...details } = existing;
    return details;
  });
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');

  function set<K extends keyof FacilityDetails>(key: K, value: FacilityDetails[K]) {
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

  async function run(action: () => ReturnType<typeof api.saveFacility>) {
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
    void run(() => api.saveFacility({ ...form, website }));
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
          {busy ? 'Saving…' : existing ? 'Save changes' : 'Publish listing'}
        </button>
        {existing && !removing && (
          <button className="btn-ghost" onClick={() => setRemoving(true)}>Remove listing</button>
        )}
        {existing && removing && (
          <>
            <button className="btn-danger" disabled={busy} onClick={() => run(() => api.deleteFacility())}>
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

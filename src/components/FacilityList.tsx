import { useFacilities } from '../hooks/useStore';
import { WEEKDAYS } from '../types';
import type { Facility } from '../types';

/** Listings from Pro businesses. Free for everyone to see. */
export default function FacilityList({ onEdit }: { onEdit: () => void }) {
  const { facilities } = useFacilities();
  if (facilities.length === 0) return null;
  return (
    <section className="facility-section">
      <h2 className="facility-heading">Clubs and facilities</h2>
      {facilities.map((f) => <FacilityCard key={f.facilityId} facility={f} onEdit={onEdit} />)}
    </section>
  );
}

function FacilityCard({ facility: f, onEdit }: { facility: Facility; onEdit: () => void }) {
  const courts = [
    f.indoorCourts > 0 && `${f.indoorCourts} indoor`,
    f.outdoorCourts > 0 && `${f.outdoorCourts} outdoor`,
  ].filter(Boolean).join(', ');
  // The database only accepts http(s); checked again because this becomes an href.
  const website = /^https?:\/\//i.test(f.website) ? f.website : null;

  return (
    <article className="panel facility-card">
      <div className="facility-title-row">
        <h3>{f.name}</h3>
        {f.isMine && <button className="btn-ghost btn-small" onClick={onEdit}>Edit</button>}
      </div>
      <div className="facility-facts">
        {f.address && <span>📍 {f.address}</span>}
        {courts && <span>🏓 {courts} courts</span>}
        {f.phone && <a href={`tel:${f.phone.replace(/[^\d+]/g, '')}`}>{f.phone}</a>}
        {website && <a href={website} target="_blank" rel="noopener noreferrer nofollow">Website</a>}
      </div>
      {f.description && <p className="facility-about">{f.description}</p>}
      {f.amenities.length > 0 && <p className="facility-facts">{f.amenities.join(' · ')}</p>}
      {f.schedule.length > 0 && (
        <dl className="facility-schedule">
          {WEEKDAYS.map((day, n) => {
            const rows = f.schedule.filter((r) => r.day === n)
              .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
            return rows.length === 0 ? null : (
              <div key={day}>
                <dt>{day}</dt>
                <dd>
                  {rows.map((r, i) => (
                    <span key={i}>{clock(r.startsAt)} to {clock(r.endsAt)}{r.activity && `, ${r.activity}`}</span>
                  ))}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </article>
  );
}

function clock(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

/** Session times, always shown in the viewer's own time zone. */

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

const dayStart = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

/** "Today", "Tomorrow", or "Sat, Jan 3". */
export function dayLabel(ms: number, now = Date.now()): string {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (dayStart(ms) === dayStart(now)) return 'Today';
  if (dayStart(ms) === dayStart(tomorrow.getTime())) return 'Tomorrow';
  return new Date(ms).toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric',
    ...(new Date(ms).getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** "6:00 PM to 8:00 PM", or just the start when there's no set end. */
export function timeRange(startsAt: number, endsAt?: number | null): string {
  return endsAt ? `${clock(startsAt)} to ${clock(endsAt)}` : clock(startsAt);
}

/** For a session that has started: "Until 8:00 PM", or null if open-ended. */
export function untilLabel(endsAt?: number | null): string | null {
  return endsAt && endsAt > Date.now() ? `Until ${clock(endsAt)}` : null;
}

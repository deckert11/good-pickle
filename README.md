# Good Pickle

Real-time pickleball session & queue manager. React + Vite + Supabase.

> **Live court availability is hidden for now.** `LIVE_AVAILABILITY` in
> `src/lib/features.ts` turns the whole feature back on. While it's off, the
> Courts page lists parks and clubs without live status. The server rules below
> are unchanged.

## Where the free/paid line runs

This is the most important thing to understand before changing anything.

| | Player (`basic`, free) | Host (`plus`) / Pro (`pro`) |
|---|---|---|
| **What exists** — parks, session titles, play style, organizer, groups | ✅ | ✅ |
| Joining sessions and groups | ✅ | ✅ |
| Setting up open play and DUPR events | ❌ | ✅ |
| Setting up tournaments, clinics, leagues, demo days | ❌ | Pro only |
| A public facility listing with a weekly schedule | ❌ | Pro only |
| **What's happening now** — courts in use, queue depth, free courts, idle timers | ❌ | ✅ |
| Court Availability screen, park maps | ❌ | ✅ |

The home page is a **free directory**: it answers *what exists*. Court Availability
answers *should I drive over right now*, and that's the paid half.

**Adding a field to `get_session_directory()` is a pricing decision.** In
particular, never expose `sessions.court_count` there — summed per park it reveals
how many courts are free, which is exactly what Plus sells. That's why discovery
is a narrow RPC projection instead of just opening the `sessions` table.

---

## Running it

```bash
npm install
npm run dev
```

With no `.env`, the app boots in **demo mode**: the original in-memory prototype
store, no accounts, nothing persists across a refresh, and the Plus/Pro lock is a
local preview toggle. Useful for UI work; not a way to run the app for real.

Demo mode also **skips the sign-in front door** and lands straight on discovery —
there is no auth to sign into, so that page could only be a dead end there.

## The front door

With a real backend, signed-out visitors get the sign-in page as the whole app:
no header, no back button, nothing behind it. `AuthView isFrontDoor` renders that;
the same component with `onBack` is the pushed page a guest reaches from the
account menu.

Router waits for `status !== 'loading'` before choosing, so a returning user with
a stored session doesn't get a flash of the sign-in page on every load.

Guest access stays one tap from the door — walk-up players are never blocked, they
just meet the door before the courts.

## Connecting a real backend

See **[SETUP.md](SETUP.md)** — a one-time, ~15-minute checklist: create the
project, paste `supabase/setup-all.sql`, set `.env`, enable Anonymous sign-ins,
set redirect URLs, and wire up Google OAuth. It also covers **deploying to
Vercel**, where the one real trap is that Vite inlines `VITE_*` at build time —
a deploy without env vars is stuck in demo mode until you redeploy.

Two things there are easy to miss and break the app quietly:

- **Anonymous sign-ins must be enabled**, or guest join and "Continue as a guest"
  fail. It's how walk-up players get an identity.
- **`locations.physical_courts` seeds Chancellor Park at 4 — a guess.** Fix it:
  ```sql
  update public.locations set physical_courts = <real count> where name = 'Chancellor Park';
  ```

`supabase/setup-all.sql` is generated from `supabase/migrations/` by
`npm run build:setup-sql`. The migrations are the source of truth; regenerate
after adding one.

---

## Plan names and hosting

The database still says `basic` / `plus` / `pro`; people see **Player / Host /
Pro**. Use `planLabel()` in the UI. `can_host()` in Postgres decides who can set
up what, and `create_session` enforces it; `canHost()` in `src/types.ts` mirrors
it for display.

Accounts in `app_admins` can switch their own plan on the Plans page. Everyone
else can only compare plans there, because without billing a self-serve switch
would give Pro away.

## Granting Host/Pro

Billing is not wired up. Plans are granted by hand from the SQL editor:

```sql
select public.set_account_plan('<profile-uuid>', 'pro');   -- or 'plus' / 'basic'
```

Find a profile by email:

```sql
select p.id, p.name, p.plan, u.email
from public.profiles p join auth.users u on u.id = p.id
where u.email = 'someone@example.com';
```

### Why users can't just grant themselves Pro

The paywall is not a client-side `if`. Four things enforce it, and you'd have to
break all of them:

1. **Column grant** — `authenticated` holds `UPDATE` on `profiles(name, rating,
   gender)` only. An update touching `plan` is rejected by Postgres before RLS is
   consulted.
2. **`guard_profile_plan` trigger** — independently rejects any `plan` change made
   while a client JWT is present, even if the grant above is loosened later.
3. **RLS on `sessions` / `session_players` / `games`** — a basic account can only
   read sessions it has actually joined. It cannot enumerate the tables and
   recompute availability itself.
4. **`get_court_availability()`** — returns park names and a `hasActivity` flag to
   a basic caller and nothing else. The paid data never leaves the server.

`set_account_plan` is `service_role` / SQL-editor only; it is deliberately not
granted to `authenticated`.

When you add Stripe: have the webhook call `set_account_plan` with the
service_role key. No client code needs to change.

---

## Theme

Light mode, driven entirely by the custom properties in `:root` at the top of
`src/styles.css`. Nothing below that block should hardcode a colour — use a token
so a dark mode stays a matter of overriding one block.

Accent tokens are deliberately darker than they look: `#7cc1ff` on white measures
about 1.6:1 and is unreadable. Every accent here clears WCAG AA (4.5:1) both as
text on `--surface` and as white text on an accent fill — `--accent-green` started
at `#17914b`, measured 4.05, and was darkened to `#12803c`. If you change one,
measure it.

`--overlay-*` exist because the dark theme used translucent *white* veils for
raised surfaces. A white veil over a light background does nothing, so those
became translucent dark.

### The logo

Use `public/logo-mark.png` — the navy (`#16336b`) mark, with real alpha, so it
works on any background.

To recolour it, re-derive from the source SVG rather than editing the PNG: read
`public/Untitled design-5.svg` into a canvas, take `alpha = max(r,g,b)` (the art
is a glow on black, so the brightest channel is the coverage), normalise that
alpha against the image's peak channel so the stroke lands fully opaque, then
write your colour into RGB. Keep `--brand` in `styles.css` in sync.

The source `public/Untitled design-5.svg` is the original **green** mark with an
**opaque black background** baked in, which the dark theme hid with
`mix-blend-mode: screen`. That trick makes the logo *invisible* on a light
background — which is why the asset exists at all. Keep the SVG: it's the master
the PNG is derived from.

`public/Good Pickle Logo.png` is not a logo — it's a screenshot of a Canva editor
window, toolbars included. Nothing references it; delete it.

## Architecture

```
src/
  components/AppHeader ← persistent chrome: brand, Courts, Groups, account.
                         Rendered for every view except the sign-in page, which
                         keeps the big centred wordmark.
  data/api.ts        ← the only seam between UI and data. Two implementations:
                        supabaseApi (real) and demoApi (in-memory fallback).
  lib/auth.tsx       ← AuthProvider: magic link, Google, anonymous guests
  lib/supabaseClient ← null when unconfigured; never throws at import time
  hooks/useStore.ts  ← live queries: fetch + refetch on realtime/demo change
  mock/store.ts      ← DEMO ONLY. The original prototype store.
supabase/migrations/ ← the authoritative schema
```

**Guests and members are the same thing.** A guest is an anonymous `auth.users`
row with a real profile (`is_guest = true`). That's what lets someone walk up,
join with a code, and later attach an email without losing their history —
instead of "guest mode" being a dead-end branch.

**Nothing writes to a table directly.** Every mutation is a security-definer RPC
that re-checks authorization server-side. The prototype's `isOrganizer()` check
lived in React, where any player could skip it with devtools.

## Session times

A session has `starts_at` and usually `ends_at` (null means open-ended).
`session_is_over()` is the single definition of finished: released, or past its
end with no game in progress. It's computed on read, so lists stay right without a
scheduled job.

Weekly repeats create separate sessions, one per week, each joined and cancelled
on its own. Repeats are worked out in the organizer's time zone, so 6 PM stays
6 PM when the clocks change.

## Sign-ups and check-in

`session_players.status` runs **waitlisted → signed_up → queued ⇄ playing**. Only
`queued` players get courts, so someone who signed up but hasn't arrived is never
picked. Check-in opens an hour before the start and sets the queue order.

With `max_players` set, `next_player_status()` locks the session so two people
can't take the last spot. When someone with a spot leaves, a trigger moves the
first waitlisted player up. Organizers can go over the limit on purpose.

`goingCount` in the free directory is null once a session starts, because from
then on a head count is live status.

## Event types

`event_type` is what a player is looking for (open play, DUPR event, tournament,
skills clinic, league, demo day) and drives the buttons on the home page.
`play_style` is how games rotate once they're there. They're independent: a
tournament can run as a round robin. The labels live in `EVENT_TYPES` in
`src/types.ts`; adding one also needs a migration to extend the enum.

An event type is only a label so far. A "DUPR Event" doesn't report to DUPR, and
a tournament has no bracket.

## My courts

Players pick their parks on the account page (`profiles.my_courts`), and the home
page's **My courts** button filters to them. "Near me" means those picks; the app
doesn't use the device's location.

## Events at a facility

`sessions.location` is a display name. With `facility_id` set it's the owner's
facility, kept in step when they rename it; otherwise `create_session` checks that
it's one of the parks in `locations`. Owners get a card on the home page linking
to their admin page (`FacilityEditor`), which lists every session they're running.

## Groups and visibility

A session is either **public** (listed to everyone) or **group-only** (listed to
one group's members). There is no unlisted state — every session is discoverable
by somebody.

**A session code is a shortcut, not a permission.** Handing a non-member the code
for a group-only session does *not* get them in; `join_session` re-checks group
membership even when the code is correct. If you want someone in, add them to the
group.

Admins add people with **shareable invite links**. A link carries 160 bits of
entropy (unlike the guessable `PICKLE123` session codes, since a link exposes a
whole roster), and can be limited by expiry, by number of uses, or both, and
revoked at any time. `preview_group_invite` lets someone see the group's name and
size before joining, and never returns the roster.

Whoever creates a group administers it. A group can't be left without an admin —
the last one can't demote or remove themselves until they promote someone.

`get_session_directory` and `preview_group_invite` are callable by `anon`. That's
deliberate: requiring a session to browse would mint an anonymous `auth.users` row
for every visitor who merely opened the page. Guests get an identity when they
act, not when they look.

## Testing the backend

There is no Docker here, so `supabase start` isn't available. The migrations run
against a plain Postgres 17 with a small shim for `auth.uid()`, the `anon` /
`authenticated` roles, and the realtime publication. That harness verified the
paywall (a basic account reads 0 sessions), both plan-tamper defenses, the
organizer checks, and the ported team-picking algorithms.

## Known gaps

- **No billing.** Plans are set by hand. Deliberate — see above.
- **No trial.** Basic accounts see the upsell immediately.
- **Walk-in players have no account.** Organizer-added players get a
  `session_players` row with `profile_id = null`, so their game history isn't
  linked to anyone. Claiming a walk-in record after signup isn't built yet.
- **No unlisted sessions.** Public/group-only only. If someone wants a session
  nobody can find, they need a throwaway group.
- **Invite links have no approval step.** Anyone holding an active link joins
  immediately. Revoke or use max-uses if that's a problem.
- **No group-level roles beyond admin/member**, and no way to rename or delete a
  group from the UI yet.
- **`game_players` realtime is unfiltered**, so a board refetch fires slightly
  more often than strictly necessary.
- **Guest → member linking isn't wired up.** The schema supports it
  (`supabase.auth.linkIdentity`), but the UI signs out instead.

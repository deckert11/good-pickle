-- Good Pickle — authoritative schema
--
-- Replaces the original 00000000000000_init.sql, which was written before the
-- prototype's behavior settled and never ran against a real project. It had no
-- location / play_style / gender / released_at, could not represent two teams
-- per game, had no MLP concept, and its start_next_game seated 2 players on a
-- hardcoded court. This file models what src/mock/store.ts actually does.
--
-- Design rules enforced here:
--   1. Clients never write to game tables directly. Every mutation goes through
--      a security-definer RPC that re-checks authorization server-side. The
--      prototype's isOrganizer() check lives in React and is trivially bypassed.
--   2. `profiles.plan` is not writable from a client session. See guard_profile_plan.
--   3. Reading sessions you are not a member of is the Plus/Pro entitlement.
--      This is why the paywall cannot be bypassed with devtools and the anon key.

create extension if not exists pgcrypto;

-- ── enums ─────────────────────────────────────────────────────────────────────

create type public.play_style as enum (
  'open_play', 'round_robin', 'king_of_court', 'ladder', 'mlp_team', 'mixed_random'
);
create type public.player_status as enum ('queued', 'playing');
create type public.game_status as enum ('active', 'finished');
create type public.gender as enum ('M', 'F');
create type public.account_plan as enum ('basic', 'plus', 'pro');
create type public.mlp_scoring_mode as enum ('running', 'match_wins');

-- ── tables ────────────────────────────────────────────────────────────────────

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null default 'Player' check (length(trim(name)) > 0),
  rating numeric(2,1) not null default 3.5 check (rating between 1.0 and 5.5),
  gender public.gender,
  is_guest boolean not null default true,
  plan public.account_plan not null default 'basic',
  plan_updated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Home courts. The prototype hardcoded these in three places that had already
-- drifted apart: HOME_COURTS in types.ts, a string array in store.ts, and
-- PHYSICAL_COURTS in CourtAvailabilityView.tsx — which omitted Chancellor Park
-- entirely, so its "free courts" badge always computed to zero.
create table public.locations (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  -- How many courts physically exist here, independent of what any organizer
  -- reserves. Used to compute how many courts are actually free.
  physical_courts int not null check (physical_courts > 0),
  sort_order int not null default 0
);

insert into public.locations (name, physical_courts, sort_order) values
  ('Sherillbrook', 6, 1),
  ('Paris Town Park', 6, 2),
  ('Chancellor Park', 4, 3);  -- FIXME: confirm real court count at Chancellor Park

create table public.sessions (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  title text not null check (length(trim(title)) > 0),
  description text not null default '',
  organizer_id uuid not null references public.profiles(id) on delete cascade,
  court_count int not null default 2 check (court_count between 1 and 20),
  location text not null references public.locations(name) on update cascade,
  play_style public.play_style not null default 'open_play',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  released_at timestamptz
);
create index sessions_location_idx on public.sessions (location);
create index sessions_organizer_idx on public.sessions (organizer_id);

-- profile_id is nullable: organizers can add walk-in players who have no account.
-- The prototype invented a fake profile row for these people; that is impossible
-- here because profiles.id must reference a real auth.users row.
create table public.session_players (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  profile_id uuid references public.profiles(id) on delete set null,
  name text not null check (length(trim(name)) > 0),
  rating numeric(2,1) not null default 3.5 check (rating between 1.0 and 5.5),
  gender public.gender,
  status public.player_status not null default 'queued',
  queued_at timestamptz not null default now(),
  joined_at timestamptz not null default now(),
  last_active_at timestamptz not null default now()
);
-- Partial unique: one row per real account per session, but many walk-ins allowed.
create unique index session_players_one_per_account
  on public.session_players (session_id, profile_id)
  where profile_id is not null;
create index session_players_session_idx on public.session_players (session_id, status, queued_at);

create table public.games (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  court_index int not null check (court_index >= 1),
  status public.game_status not null default 'active',
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  winner_team smallint check (winner_team in (0, 1)),
  constraint games_finished_has_ended_at
    check ((status = 'finished') = (ended_at is not null))
);
-- Integrity the prototype cannot express: two games can never occupy one court.
create unique index games_one_active_per_court
  on public.games (session_id, court_index)
  where status = 'active';
create index games_session_idx on public.games (session_id, status);

create table public.game_players (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.games(id) on delete cascade,
  session_player_id uuid references public.session_players(id) on delete set null,
  profile_id uuid references public.profiles(id) on delete set null,
  team_index smallint not null check (team_index in (0, 1)),
  slot smallint not null check (slot in (0, 1)),
  -- name/rating are snapshots: a player's rating may change later, but the
  -- record of who played this game at what rating should not.
  name text not null,
  rating numeric(2,1) not null,
  unique (game_id, team_index, slot)
);
create index game_players_profile_idx on public.game_players (profile_id);

create table public.mlp_courts (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  court_index int not null check (court_index >= 0),
  team_a_name text not null,
  team_b_name text not null,
  timer_preset int not null default 900 check (timer_preset > 0),
  scoring_mode public.mlp_scoring_mode not null default 'running',
  games jsonb not null default '[]'::jsonb,
  unique (session_id, court_index)
);

-- ── updated_at ────────────────────────────────────────────────────────────────

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();
create trigger sessions_touch before update on public.sessions
  for each row execute function public.touch_updated_at();

-- ── plan tamper protection ────────────────────────────────────────────────────
--
-- THIS IS THE PAYWALL. Everything else about Plus/Pro is presentation.
--
-- Two independent defenses, either of which is sufficient:
--   1. Column-level grant below: `authenticated` has UPDATE on (name, rating,
--      gender) only, so an UPDATE touching `plan` is rejected by Postgres before
--      RLS is even consulted.
--   2. This trigger: rejects any plan change made while a client JWT is present.
--
-- auth.uid() is NULL for the SQL editor, psql, and the service_role key, so
-- admin/webhook paths still work. It is non-NULL for anyone holding the anon key
-- in a browser — which is exactly the person we are stopping.
create or replace function public.guard_profile_plan() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.plan is distinct from old.plan then
    if auth.uid() is not null
       and coalesce(current_setting('app.allow_plan_change', true), 'off') <> 'on' then
      raise exception 'plan cannot be changed from a client session'
        using errcode = 'insufficient_privilege';
    end if;
    new.plan_updated_at := now();
  end if;
  -- is_guest is likewise server-owned: it flips when a guest links a real identity.
  if new.is_guest is distinct from old.is_guest and auth.uid() is not null
     and coalesce(current_setting('app.allow_plan_change', true), 'off') <> 'on' then
    new.is_guest := old.is_guest;
  end if;
  return new;
end;
$$;

create trigger profiles_guard_plan before update on public.profiles
  for each row execute function public.guard_profile_plan();

-- Controlled admin path for granting/revoking a plan. Callable by service_role
-- (and from the SQL editor); the flag it sets is transaction-local.
create or replace function public.set_account_plan(p_profile uuid, p_plan public.account_plan)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  updated public.profiles;
begin
  if auth.uid() is not null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'not authorized to set account plans'
      using errcode = 'insufficient_privilege';
  end if;
  perform set_config('app.allow_plan_change', 'on', true);
  update public.profiles set plan = p_plan where id = p_profile returning * into updated;
  if not found then
    raise exception 'profile % not found', p_profile;
  end if;
  perform set_config('app.allow_plan_change', 'off', true);
  return updated;
end;
$$;

revoke all on function public.set_account_plan(uuid, public.account_plan) from public, anon, authenticated;

-- ── profile bootstrap ─────────────────────────────────────────────────────────
--
-- Every auth.users row gets a profile, including anonymous guests. This is what
-- unifies "guest joined with a name" and "member signed in with Google" into one
-- identity model — and it is why a guest can later link an email and keep their
-- history instead of starting over.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, name, is_guest)
  values (
    new.id,
    coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
      nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
      -- nullif is load-bearing: split_part returns '' (not null) for a user with
      -- no email, which coalesce would happily accept, and profiles_name_check
      -- rejects the empty string. That path is every anonymous guest.
      nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
      'Player'
    ),
    coalesce(new.is_anonymous, false)
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ── authorization helpers ─────────────────────────────────────────────────────
--
-- All security definer so that RLS policies calling them do not recurse into the
-- very table whose policy is being evaluated.

create or replace function public.current_plan() returns public.account_plan
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select plan from public.profiles where id = auth.uid()),
    'basic'::public.account_plan
  );
$$;

create or replace function public.is_pro() returns boolean
language sql stable security definer set search_path = public as $$
  select public.current_plan() in ('plus', 'pro');
$$;

create or replace function public.is_session_member(p_session uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.session_players sp
    where sp.session_id = p_session and sp.profile_id = auth.uid()
  ) or exists (
    select 1 from public.sessions s
    where s.id = p_session and s.organizer_id = auth.uid()
  );
$$;

create or replace function public.is_session_organizer(p_session uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.sessions s
    where s.id = p_session and s.organizer_id = auth.uid()
  );
$$;

create or replace function public.game_session_id(p_game uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select session_id from public.games where id = p_game;
$$;

-- ── row level security ────────────────────────────────────────────────────────

alter table public.locations enable row level security;
alter table public.profiles enable row level security;
alter table public.sessions enable row level security;
alter table public.session_players enable row level security;
alter table public.games enable row level security;
alter table public.game_players enable row level security;
alter table public.mlp_courts enable row level security;

-- Locations are public: the names of local parks are not a paid feature, and the
-- locked teaser shown to basic accounts is built from this table alone.
create policy locations_read on public.locations
  for select using (true);

-- Profiles: you can see and edit only yourself. Other players' names and ratings
-- reach you as snapshots on session_players, so no cross-profile read is needed.
create policy profiles_self_select on public.profiles
  for select using (id = auth.uid());
create policy profiles_self_update on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

-- Sessions and their children: visible if you are in them, OR if you are Plus/Pro.
--
-- The `or public.is_pro()` clause IS the entitlement. A basic account can only
-- read sessions it has joined, so it cannot enumerate sessions table-wide and
-- reconstruct court availability client-side. Pro accounts can browse everything.
create policy sessions_read on public.sessions
  for select using (public.is_session_member(id) or public.is_pro());

create policy session_players_read on public.session_players
  for select using (public.is_session_member(session_id) or public.is_pro());

create policy games_read on public.games
  for select using (public.is_session_member(session_id) or public.is_pro());

create policy game_players_read on public.game_players
  for select using (
    public.is_session_member(public.game_session_id(game_id)) or public.is_pro()
  );

create policy mlp_courts_read on public.mlp_courts
  for select using (public.is_session_member(session_id) or public.is_pro());

-- ── grants ────────────────────────────────────────────────────────────────────
--
-- No client-side INSERT/UPDATE/DELETE on game state at all — mutations are RPC
-- only, so organizer authorization cannot be skipped by calling the table.

revoke all on all tables in schema public from anon, authenticated;

grant select on public.locations to anon, authenticated;

grant select on public.profiles to authenticated;
grant update (name, rating, gender) on public.profiles to authenticated;  -- note: NOT plan

grant select on public.sessions to authenticated;
grant select on public.session_players to authenticated;
grant select on public.games to authenticated;
grant select on public.game_players to authenticated;
grant select on public.mlp_courts to authenticated;

-- ── realtime ──────────────────────────────────────────────────────────────────
-- Realtime respects RLS, so subscribers only receive rows they could select.

alter publication supabase_realtime add table public.sessions;
alter publication supabase_realtime add table public.session_players;
alter publication supabase_realtime add table public.games;
alter publication supabase_realtime add table public.game_players;
alter publication supabase_realtime add table public.mlp_courts;

-- ============================================================================
-- Good Pickle — one-paste setup
--
-- GENERATED FILE. Do not edit; your changes will be overwritten.
-- Regenerate with:  npm run build:setup-sql
--
-- This is every file in supabase/migrations/ concatenated in order, so the whole
-- schema goes in with a single paste into the Supabase SQL editor.
-- supabase/migrations/ remains the source of truth — if you use the CLI
-- (`supabase db push`), use those files and ignore this one.
--
-- Safe to run once on a brand-new project. It is NOT idempotent: re-running it
-- on a populated project will fail on the CREATE TYPE statements.
-- ============================================================================

-- ─── 20260714120000_init.sql ─────────────────────────────────────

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


-- ─── 20260714120100_rpc.sql ──────────────────────────────────────

-- Good Pickle — server-authoritative RPCs
--
-- Every function here is `security definer`, meaning it runs with the owner's
-- privileges and bypasses RLS. That is deliberate and safe ONLY because each one
-- re-checks authorization itself, in the first few lines, before touching data.
-- The pattern to preserve: no early return before the permission check.
--
-- Shapes returned here are camelCase JSON matching src/types.ts exactly, so the
-- client can cast without a translation layer.

-- ── shared helpers ────────────────────────────────────────────────────────────

-- Epoch millis. The TS types model every timestamp as `number`, not ISO string.
create or replace function public.ts_ms(t timestamptz) returns bigint
language sql immutable as $$
  select case when t is null then null else (extract(epoch from t) * 1000)::bigint end;
$$;

create or replace function public.pair_key(a uuid, b uuid) returns text
language sql immutable as $$
  select least(a::text, b::text) || '|' || greatest(a::text, b::text);
$$;

-- A player's stable id for the UI. Walk-ins added by an organizer have no
-- account, so fall back to their session_players row id.
create or replace function public.player_key(p_profile uuid, p_session_player uuid) returns text
language sql immutable as $$
  select coalesce(p_profile::text, p_session_player::text);
$$;

create or replace function public.session_player_json(sp public.session_players) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'id', sp.id,
    'sessionId', sp.session_id,
    'profileId', public.player_key(sp.profile_id, sp.id),
    'name', sp.name,
    'rating', sp.rating,
    'gender', sp.gender,
    'status', sp.status,
    'queuedAt', public.ts_ms(sp.queued_at)
  );
$$;

create or replace function public.game_json(g public.games) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', g.id,
    'sessionId', g.session_id,
    'courtIndex', g.court_index,
    'status', g.status,
    'startedAt', public.ts_ms(g.started_at),
    'endedAt', public.ts_ms(g.ended_at),
    'winnerTeam', g.winner_team,
    'teams', coalesce((
      select jsonb_agg(t.team order by t.team_index)
      from (
        select
          gp.team_index,
          jsonb_build_object(
            'playerIds',   jsonb_agg(public.player_key(gp.profile_id, gp.session_player_id) order by gp.slot),
            'playerNames', jsonb_agg(gp.name order by gp.slot),
            'ratings',     jsonb_agg(gp.rating order by gp.slot)
          ) as team
        from public.game_players gp
        where gp.game_id = g.id
        group by gp.team_index
      ) t
    ), '[]'::jsonb)
  );
$$;

-- ── reads ─────────────────────────────────────────────────────────────────────

-- THE PAYWALL, user-facing half.
--
-- Basic accounts get park names and a yes/no "something is happening here" flag —
-- enough to make the upgrade meaningful, but no court counts, session titles, or
-- queue depth. Those never leave the server for a basic caller, so the lock is
-- not a client-side `if`.
--
-- The other half of the paywall is the `or public.is_pro()` clause on the
-- sessions/session_players/games RLS policies, which stops a basic account from
-- reading the tables directly and recomputing this itself.
create or replace function public.get_court_availability() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  caller_plan public.account_plan := public.current_plan();
  result jsonb;
begin
  if caller_plan not in ('plus', 'pro') then
    select jsonb_build_object(
      'plan', caller_plan,
      'locked', true,
      'locations', coalesce(jsonb_agg(
        jsonb_build_object(
          'location', l.name,
          'physicalCourts', l.physical_courts,
          'hasActivity', exists (
            select 1 from public.sessions s
            where s.location = l.name and s.released_at is null
          ),
          'sessions', '[]'::jsonb
        ) order by l.sort_order
      ), '[]'::jsonb)
    ) into result
    from public.locations l;
    return result;
  end if;

  with stats as (
    select
      s.id, s.location, s.title, s.play_style, s.court_count, s.created_at, s.released_at,
      (select count(*) from public.games g
        where g.session_id = s.id and g.status = 'active')::int as active_courts,
      (select count(*) from public.session_players sp
        where sp.session_id = s.id and sp.status = 'queued')::int as queued_players,
      (select count(*) from public.session_players sp
        where sp.session_id = s.id and sp.status = 'playing')::int as playing_players,
      coalesce(
        (select max(g.ended_at) from public.games g
          where g.session_id = s.id and g.status = 'finished'),
        s.created_at
      ) as last_activity_at
    from public.sessions s
  ),
  shaped as (
    select
      stats.*,
      (released_at is not null) as is_released,
      -- A released session only still "holds" the courts it is actively playing on.
      case when released_at is not null then active_courts else court_count end
        as effective_court_count
    from stats
  ),
  visible as (
    -- Fully released with nothing in progress: the session is over, hide it.
    select * from shaped where not (is_released and effective_court_count = 0)
  )
  select jsonb_build_object(
    'plan', caller_plan,
    'locked', false,
    'locations', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'location', l.name,
          'physicalCourts', l.physical_courts,
          'hasActivity', exists (select 1 from visible v where v.location = l.name),
          'sessions', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'sessionId', v.id,
                'title', v.title,
                'playStyle', v.play_style,
                'courtCount', v.effective_court_count,
                'activeCourts', v.active_courts,
                'queuedPlayers', v.queued_players,
                'playingPlayers', v.playing_players,
                'lastActivityAt', public.ts_ms(v.last_activity_at),
                'isReleased', v.is_released
              ) order by v.created_at
            )
            from visible v where v.location = l.name
          ), '[]'::jsonb)
        ) order by l.sort_order
      )
      from public.locations l
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

create or replace function public.get_session_board(p_session uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s public.sessions;
  result jsonb;
begin
  select * into s from public.sessions where id = p_session;
  if not found then
    return null;
  end if;

  -- Members always. Non-members only if Plus/Pro — this is what makes the
  -- "View →" button on the availability screen work for subscribers.
  if not (public.is_session_member(p_session) or public.is_pro()) then
    raise exception 'not authorized to view this session'
      using errcode = 'insufficient_privilege';
  end if;

  select jsonb_build_object(
    'session', jsonb_build_object(
      'id', s.id,
      'code', s.code,
      'title', s.title,
      'description', s.description,
      'organizerId', s.organizer_id,
      'courtCount', s.court_count,
      'location', s.location,
      'playStyle', s.play_style,
      'createdAt', public.ts_ms(s.created_at),
      'releasedAt', public.ts_ms(s.released_at)
    ),
    'organizerName', coalesce(
      (select p.name from public.profiles p where p.id = s.organizer_id), 'Unknown'
    ),
    'queue', coalesce((
      select jsonb_agg(public.session_player_json(sp) order by sp.queued_at)
      from public.session_players sp
      where sp.session_id = p_session and sp.status = 'queued'
    ), '[]'::jsonb),
    'courts', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'courtIndex', c.i,
          'game', (
            select public.game_json(g) from public.games g
            where g.session_id = p_session and g.status = 'active' and g.court_index = c.i
          )
        ) order by c.i
      )
      from generate_series(1, s.court_count) as c(i)
    ), '[]'::jsonb),
    'recentGames', coalesce((
      select jsonb_agg(public.game_json(g) order by g.ended_at desc)
      from (
        select * from public.games
        where session_id = p_session and status = 'finished'
        order by ended_at desc nulls last
        limit 10
      ) g
    ), '[]'::jsonb),
    'totalPlayers', (
      select count(*)::int from public.session_players where session_id = p_session
    ),
    'gamesPlayed', (
      select count(*)::int from public.games
      where session_id = p_session and status = 'finished'
    )
  ) into result;

  return result;
end;
$$;

create or replace function public.get_my_sessions() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', s.id,
      'code', s.code,
      'title', s.title,
      'description', s.description,
      'organizerId', s.organizer_id,
      'courtCount', s.court_count,
      'location', s.location,
      'playStyle', s.play_style,
      'createdAt', public.ts_ms(s.created_at),
      'releasedAt', public.ts_ms(s.released_at)
    ) order by s.created_at desc
  ), '[]'::jsonb)
  from public.sessions s
  where s.organizer_id = auth.uid()
     or exists (
       select 1 from public.session_players sp
       where sp.session_id = s.id and sp.profile_id = auth.uid()
     );
$$;

create or replace function public.get_mlp_courts(p_session uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_session_member(p_session) or public.is_pro()) then
    raise exception 'not authorized to view this session'
      using errcode = 'insufficient_privilege';
  end if;
  return (
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'teamAName', m.team_a_name,
        'teamBName', m.team_b_name,
        'timerPreset', m.timer_preset,
        'scoringMode', m.scoring_mode,
        'games', m.games
      ) order by m.court_index
    ), null)
    from public.mlp_courts m
    where m.session_id = p_session
  );
end;
$$;

-- ── session lifecycle ─────────────────────────────────────────────────────────

create or replace function public.generate_session_code() returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  words text[] := array['PICKLE','DINK','SERVE','RALLY','SMASH','VOLLEY','ACE','DROP','SPIN','LOB'];
  candidate text;
  tries int := 0;
begin
  loop
    candidate := words[1 + floor(random() * array_length(words, 1))::int]
              || lpad(floor(random() * 900 + 100)::text, 3, '0');
    exit when not exists (select 1 from public.sessions where code = candidate);
    tries := tries + 1;
    if tries > 50 then
      -- Word list exhausted in practice; fall back to something always unique.
      candidate := 'GP' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
      exit;
    end if;
  end loop;
  return candidate;
end;
$$;

create or replace function public.create_session(
  p_title text,
  p_description text,
  p_court_count int,
  p_location text,
  p_play_style public.play_style,
  p_organizer_name text,
  p_organizer_rating numeric,
  p_organizer_gender public.gender default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  new_session public.sessions;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  -- Creating a session is also an implicit profile update: the organizer typed
  -- their name and rating into the form.
  update public.profiles
  set name = coalesce(nullif(trim(p_organizer_name), ''), name),
      rating = coalesce(p_organizer_rating, rating),
      gender = coalesce(p_organizer_gender, gender)
  where id = uid;

  insert into public.sessions (code, title, description, organizer_id, court_count, location, play_style)
  values (
    public.generate_session_code(),
    trim(p_title),
    coalesce(trim(p_description), ''),
    uid,
    greatest(1, coalesce(p_court_count, 2)),
    p_location,
    coalesce(p_play_style, 'open_play')
  )
  returning * into new_session;

  -- Organizer auto-joins the queue, same as the prototype.
  insert into public.session_players (session_id, profile_id, name, rating, gender, status)
  values (new_session.id, uid, trim(p_organizer_name), p_organizer_rating, p_organizer_gender, 'queued');

  return jsonb_build_object('sessionId', new_session.id, 'code', new_session.code);
end;
$$;

create or replace function public.join_session(
  p_code text,
  p_name text,
  p_rating numeric,
  p_gender public.gender default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  target public.sessions;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  select * into target from public.sessions where code = upper(trim(p_code));
  if not found then
    raise exception 'Session not found — double-check the code.'
      using errcode = 'no_data_found';
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_name), ''), name),
      rating = coalesce(p_rating, rating),
      gender = coalesce(p_gender, gender)
  where id = uid;

  -- Re-joining a session you are already in must not bounce you to the back of
  -- the queue or yank you off a court mid-game, so only insert if absent.
  insert into public.session_players (session_id, profile_id, name, rating, gender, status)
  values (target.id, uid, trim(p_name), p_rating, p_gender, 'queued')
  on conflict (session_id, profile_id) where profile_id is not null
  do update set
    name = excluded.name,
    rating = excluded.rating,
    gender = coalesce(excluded.gender, public.session_players.gender),
    last_active_at = now();

  return jsonb_build_object('sessionId', target.id);
end;
$$;

create or replace function public.add_player_to_session(
  p_session uuid,
  p_name text,
  p_rating numeric,
  p_gender public.gender default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  new_player public.session_players;
begin
  if not public.is_session_organizer(p_session) then
    raise exception 'Not authorized' using errcode = 'insufficient_privilege';
  end if;

  -- profile_id stays null: this is a walk-in the organizer typed in, who has no
  -- account. They can claim their history later by signing up and being linked.
  insert into public.session_players (session_id, profile_id, name, rating, gender, status)
  values (p_session, null, trim(p_name), p_rating, p_gender, 'queued')
  returning * into new_player;

  return public.session_player_json(new_player);
end;
$$;

create or replace function public.remove_player(p_player uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  sess uuid;
begin
  select session_id into sess from public.session_players where id = p_player;
  if not found then
    return;
  end if;
  -- An organizer can remove anyone; a player can always remove themselves.
  if not (
    public.is_session_organizer(sess)
    or exists (select 1 from public.session_players where id = p_player and profile_id = auth.uid())
  ) then
    raise exception 'Not authorized' using errcode = 'insufficient_privilege';
  end if;
  delete from public.session_players where id = p_player;
end;
$$;

create or replace function public.release_session(p_session uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_session_organizer(p_session) then
    raise exception 'Not authorized' using errcode = 'insufficient_privilege';
  end if;
  update public.sessions set released_at = now()
  where id = p_session and released_at is null;
end;
$$;

-- Auto-release is a housekeeping job, not a user action. The prototype ran it
-- from a setInterval in whichever browser happened to have the availability
-- screen open, which meant idle courts were only ever reclaimed if someone was
-- watching. Schedule this with pg_cron instead (see README).
create or replace function public.auto_release_idle_sessions(p_idle_minutes int default 15)
returns int
language plpgsql security definer set search_path = public as $$
declare
  released int;
begin
  with idle as (
    select s.id
    from public.sessions s
    where s.released_at is null
      and not exists (
        select 1 from public.games g
        where g.session_id = s.id and g.status = 'active'
      )
      and coalesce(
        (select max(g.ended_at) from public.games g
          where g.session_id = s.id and g.status = 'finished'),
        s.created_at
      ) < now() - make_interval(mins => p_idle_minutes)
  )
  update public.sessions set released_at = now()
  where id in (select id from idle);
  get diagnostics released = row_count;
  return released;
end;
$$;

-- ── courts ────────────────────────────────────────────────────────────────────

create or replace function public.add_court(p_session uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_session_organizer(p_session) then
    raise exception 'Not authorized' using errcode = 'insufficient_privilege';
  end if;
  update public.sessions set court_count = court_count + 1 where id = p_session;
end;
$$;

create or replace function public.remove_court(p_session uuid, p_court_index int) returns void
language plpgsql security definer set search_path = public as $$
declare
  s public.sessions;
begin
  if not public.is_session_organizer(p_session) then
    raise exception 'Not authorized' using errcode = 'insufficient_privilege';
  end if;

  select * into s from public.sessions where id = p_session for update;
  if s.court_count <= 1 then
    raise exception 'Need at least 1 court.';
  end if;
  if exists (
    select 1 from public.games
    where session_id = p_session and status = 'active' and court_index = p_court_index
  ) then
    raise exception 'Finish the active game first.';
  end if;

  -- Renumber higher courts down so numbering stays contiguous. Done in two hops
  -- through a high offset because games_one_active_per_court is a non-deferrable
  -- unique index: a single `court_index - 1` UPDATE can transiently collide
  -- depending on the order Postgres happens to visit rows.
  update public.games set court_index = court_index + 1000
  where session_id = p_session and status = 'active' and court_index > p_court_index;

  update public.games set court_index = court_index - 1001
  where session_id = p_session and status = 'active' and court_index > 1000;

  update public.sessions set court_count = court_count - 1 where id = p_session;
end;
$$;

-- ── games ─────────────────────────────────────────────────────────────────────

create or replace function public.recent_partner_pairs(p_session uuid, p_limit int default 6)
returns setof text
language sql stable security definer set search_path = public as $$
  with recent as (
    select g.id from public.games g
    where g.session_id = p_session and g.status = 'finished'
    order by g.ended_at desc nulls last
    limit p_limit
  )
  select public.pair_key(a.session_player_id, b.session_player_id)
  from recent r
  join public.game_players a on a.game_id = r.id
  join public.game_players b on b.game_id = r.id
    and a.team_index = b.team_index and a.slot < b.slot
  where a.session_player_id is not null and b.session_player_id is not null;
$$;

create or replace function public.start_next_game(p_session uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s public.sessions;
  court int;
  queued public.session_players[];
  males public.session_players[];
  females public.session_players[];
  chosen public.session_players[];
  a1 public.session_players; a2 public.session_players;
  b1 public.session_players; b2 public.session_players;
  t0 public.session_players[];
  t1 public.session_players[];
  pairs text[];
  opt int; repeats int; best int;
  new_game public.games;
begin
  if not public.is_session_organizer(p_session) then
    raise exception 'Not authorized' using errcode = 'insufficient_privilege';
  end if;

  -- Serialize concurrent starts. Two organizers tapping "start" at once used to
  -- be able to seat the same four players on two courts.
  select * into s from public.sessions where id = p_session for update;

  select gs into court
  from generate_series(1, s.court_count) gs
  where not exists (
    select 1 from public.games g
    where g.session_id = p_session and g.status = 'active' and g.court_index = gs
  )
  order by gs limit 1;

  if court is null then
    raise exception 'All courts are in use.';
  end if;

  select array_agg(sp order by sp.queued_at) into queued
  from public.session_players sp
  where sp.session_id = p_session and sp.status = 'queued';

  if coalesce(array_length(queued, 1), 0) < 4 then
    raise exception 'Need 4 players in queue to start (have %).',
      coalesce(array_length(queued, 1), 0);
  end if;

  if s.play_style = 'mixed_random' then
    select array_agg(x order by x.queued_at) into males
      from unnest(queued) x where x.gender = 'M';
    select array_agg(x order by x.queued_at) into females
      from unnest(queued) x where x.gender = 'F';

    if coalesce(array_length(males, 1), 0) >= 2 and coalesce(array_length(females, 1), 0) >= 2 then
      chosen := array[males[1], males[2], females[1], females[2]];
      t0 := array[males[1], females[2]];
      t1 := array[males[2], females[1]];
    else
      -- Not enough of each gender to mix; fall back to plain queue order.
      chosen := queued[1:4];
      t0 := array[chosen[1], chosen[2]];
      t1 := array[chosen[3], chosen[4]];
    end if;

  elsif s.play_style = 'ladder' then
    chosen := queued[1:4];
    pairs := coalesce(
      (select array_agg(x) from public.recent_partner_pairs(p_session, 6) x), '{}'::text[]
    );
    -- Of the three ways to split four players into pairs, take the one that
    -- repeats the fewest recent partnerships. Ties keep the first option, which
    -- is queue order.
    best := 99;
    for opt in 1..3 loop
      if opt = 1 then
        a1 := chosen[1]; a2 := chosen[2]; b1 := chosen[3]; b2 := chosen[4];
      elsif opt = 2 then
        a1 := chosen[1]; a2 := chosen[3]; b1 := chosen[2]; b2 := chosen[4];
      else
        a1 := chosen[1]; a2 := chosen[4]; b1 := chosen[2]; b2 := chosen[3];
      end if;
      repeats := (case when public.pair_key(a1.id, a2.id) = any(pairs) then 1 else 0 end)
               + (case when public.pair_key(b1.id, b2.id) = any(pairs) then 1 else 0 end);
      if repeats < best then
        best := repeats;
        t0 := array[a1, a2];
        t1 := array[b1, b2];
      end if;
    end loop;

  else
    chosen := queued[1:4];
    t0 := array[chosen[1], chosen[2]];
    t1 := array[chosen[3], chosen[4]];
  end if;

  insert into public.games (session_id, court_index, status)
  values (p_session, court, 'active')
  returning * into new_game;

  -- No alias column list here: unnest() over an array of session_players rows
  -- already expands into that table's columns, so `u` exposes u.id/u.name/etc.
  -- plus u.ordinality. Supplying `as u(p, ord)` would instead *rename* the first
  -- two real columns, silently binding p to session_players.id.
  insert into public.game_players (game_id, session_player_id, profile_id, team_index, slot, name, rating)
  select new_game.id, u.id, u.profile_id, 0, (u.ordinality - 1)::smallint, u.name, u.rating
  from unnest(t0) with ordinality as u
  union all
  select new_game.id, u.id, u.profile_id, 1, (u.ordinality - 1)::smallint, u.name, u.rating
  from unnest(t1) with ordinality as u;

  update public.session_players
  set status = 'playing', last_active_at = now()
  where id in (select c.id from unnest(chosen) as c);

  return public.game_json(new_game);
end;
$$;

create or replace function public.end_game(p_game uuid, p_winner_team smallint default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  g public.games;
begin
  select * into g from public.games where id = p_game for update;
  if not found or g.status <> 'active' then
    raise exception 'Game not found' using errcode = 'no_data_found';
  end if;
  if not public.is_session_organizer(g.session_id) then
    raise exception 'Not authorized' using errcode = 'insufficient_privilege';
  end if;
  if p_winner_team is not null and p_winner_team not in (0, 1) then
    raise exception 'winner team must be 0 or 1';
  end if;

  update public.games
  set status = 'finished', ended_at = now(), winner_team = p_winner_team
  where id = p_game
  returning * into g;

  -- Everyone who just played goes to the back of the queue.
  update public.session_players
  set status = 'queued', queued_at = now(), last_active_at = now()
  where session_id = g.session_id
    and id in (select gp.session_player_id from public.game_players gp where gp.game_id = p_game);

  return public.game_json(g);
end;
$$;

-- ── MLP ───────────────────────────────────────────────────────────────────────

create or replace function public.init_mlp_session(p_session uuid, p_courts jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_session_organizer(p_session) then
    raise exception 'Not authorized' using errcode = 'insufficient_privilege';
  end if;
  delete from public.mlp_courts where session_id = p_session;
  insert into public.mlp_courts (session_id, court_index, team_a_name, team_b_name, timer_preset, scoring_mode, games)
  select
    p_session,
    (ord - 1)::int,
    c ->> 'teamAName',
    c ->> 'teamBName',
    coalesce((c ->> 'timerPreset')::int, 900),
    coalesce((c ->> 'scoringMode')::public.mlp_scoring_mode, 'running'),
    coalesce(c -> 'games', '[]'::jsonb)
  from jsonb_array_elements(p_courts) with ordinality as t(c, ord);
end;
$$;

-- Timer preset and scoring mode are session-wide, matching the prototype.
create or replace function public.set_mlp_timer_preset(p_session uuid, p_seconds int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_session_organizer(p_session) then
    raise exception 'Not authorized' using errcode = 'insufficient_privilege';
  end if;
  update public.mlp_courts set timer_preset = p_seconds where session_id = p_session;
end;
$$;

create or replace function public.set_mlp_scoring_mode(p_session uuid, p_mode public.mlp_scoring_mode)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_session_organizer(p_session) then
    raise exception 'Not authorized' using errcode = 'insufficient_privilege';
  end if;
  update public.mlp_courts set scoring_mode = p_mode where session_id = p_session;
end;
$$;

create or replace function public.update_mlp_game(
  p_session uuid,
  p_court_index int,
  p_game_index int,
  p_patch jsonb
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_session_organizer(p_session) then
    raise exception 'Not authorized' using errcode = 'insufficient_privilege';
  end if;
  update public.mlp_courts
  set games = jsonb_set(
    games,
    array[p_game_index::text],
    coalesce(games -> p_game_index, '{}'::jsonb) || p_patch
  )
  where session_id = p_session and court_index = p_court_index;
end;
$$;

-- ── grants ────────────────────────────────────────────────────────────────────
--
-- Default-deny, then hand back exactly the callable surface. set_account_plan is
-- intentionally absent: it stays service_role / SQL-editor only.

revoke all on all functions in schema public from public, anon, authenticated;

-- The RLS policies in the schema migration call these. A policy is evaluated as
-- the *calling* role, not the definer, so `authenticated` must hold EXECUTE or
-- every table read fails with "permission denied for function is_session_member".
-- Safe to expose: each one answers a question about the caller's own access, and
-- reads nothing the caller could not already infer.
grant execute on function public.is_session_member(uuid) to authenticated;
grant execute on function public.is_session_organizer(uuid) to authenticated;
grant execute on function public.is_pro() to authenticated;
grant execute on function public.current_plan() to authenticated;
grant execute on function public.game_session_id(uuid) to authenticated;

-- Purely internal helpers (ts_ms, pair_key, player_key, session_player_json,
-- game_json, generate_session_code, recent_partner_pairs) are deliberately NOT
-- granted: they are only ever called from inside security-definer functions,
-- where the effective user is the owner.

grant execute on function public.get_court_availability() to authenticated;
grant execute on function public.get_session_board(uuid) to authenticated;
grant execute on function public.get_my_sessions() to authenticated;
grant execute on function public.get_mlp_courts(uuid) to authenticated;
grant execute on function public.create_session(text, text, int, text, public.play_style, text, numeric, public.gender) to authenticated;
grant execute on function public.join_session(text, text, numeric, public.gender) to authenticated;
grant execute on function public.add_player_to_session(uuid, text, numeric, public.gender) to authenticated;
grant execute on function public.remove_player(uuid) to authenticated;
grant execute on function public.release_session(uuid) to authenticated;
grant execute on function public.add_court(uuid) to authenticated;
grant execute on function public.remove_court(uuid, int) to authenticated;
grant execute on function public.start_next_game(uuid) to authenticated;
grant execute on function public.end_game(uuid, smallint) to authenticated;
grant execute on function public.init_mlp_session(uuid, jsonb) to authenticated;
grant execute on function public.set_mlp_timer_preset(uuid, int) to authenticated;
grant execute on function public.set_mlp_scoring_mode(uuid, public.mlp_scoring_mode) to authenticated;
grant execute on function public.update_mlp_game(uuid, int, int, jsonb) to authenticated;


-- ─── 20260714120200_groups.sql ───────────────────────────────────

-- Good Pickle — groups, session visibility, and the free session directory
--
-- Adds two things:
--   1. Groups, so a session can be private to a roster instead of public.
--   2. A free directory of joinable sessions, without weakening the Plus gate.
--
-- HOW THIS DOES NOT BREAK THE PAYWALL
-- -----------------------------------
-- The RLS on sessions / session_players / games is deliberately UNCHANGED:
-- still `is_session_member(id) or is_pro()`. A free account still cannot read
-- those tables for a session it hasn't joined.
--
-- Discovery instead goes through get_session_directory(), a security-definer
-- projection that returns only directory fields — title, park, play style, who
-- runs it. It deliberately does NOT return court_count, queue depth, or active
-- courts. That matters: court_count summed per park yields "how many courts are
-- free", which is the headline Plus feature. Opening the sessions table to free
-- accounts would have given that away by accident.
--
--   Free  = what exists.        (this file)
--   Plus  = what's happening.   (get_court_availability, the session board)

-- ── enums ─────────────────────────────────────────────────────────────────────

create type public.group_role as enum ('admin', 'member');
create type public.session_visibility as enum ('public', 'group');

-- ── tables ────────────────────────────────────────────────────────────────────

create table public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  description text not null default '',
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.group_members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  role public.group_role not null default 'member',
  joined_at timestamptz not null default now(),
  unique (group_id, profile_id)
);
create index group_members_profile_idx on public.group_members (profile_id);

-- Shareable invite links. The code IS the capability, so it must be unguessable
-- (not the short word+digits format session codes use — those are brute-forceable
-- and only expose a session, not a whole roster).
create table public.group_invites (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  code text not null unique,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz,          -- null = never expires
  max_uses int check (max_uses is null or max_uses > 0),  -- null = unlimited
  uses int not null default 0,
  revoked_at timestamptz
);
create index group_invites_group_idx on public.group_invites (group_id);

create trigger groups_touch before update on public.groups
  for each row execute function public.touch_updated_at();

-- ── sessions gain a group and a visibility ────────────────────────────────────

alter table public.sessions
  add column group_id uuid references public.groups(id) on delete set null,
  add column visibility public.session_visibility not null default 'public';

-- A group-only session must actually name its group. A public session may still
-- belong to a group (a club running an open night), it just isn't restricted.
alter table public.sessions
  add constraint sessions_group_required
  check (visibility <> 'group' or group_id is not null);

create index sessions_visibility_idx on public.sessions (visibility, location);
create index sessions_group_idx on public.sessions (group_id);

-- ── helpers ───────────────────────────────────────────────────────────────────
-- security definer so RLS policies on group_members don't recurse into themselves.

create or replace function public.is_group_member(p_group uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.group_members gm
    where gm.group_id = p_group and gm.profile_id = auth.uid()
  );
$$;

create or replace function public.is_group_admin(p_group uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.group_members gm
    where gm.group_id = p_group and gm.profile_id = auth.uid() and gm.role = 'admin'
  );
$$;

-- Can the caller join this session at all? Public: yes. Group-only: members only.
-- Note a session code does NOT bypass this — the code is a shortcut, group
-- membership is the authorization.
create or replace function public.can_join_session(p_session uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.sessions s
    where s.id = p_session
      and s.released_at is null
      and (s.visibility = 'public' or public.is_group_member(s.group_id))
  );
$$;

-- ── row level security ────────────────────────────────────────────────────────

alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.group_invites enable row level security;

-- You can see a group if you're in it. Non-members reach group names only via
-- get_session_directory / preview_group_invite, which are definer functions.
create policy groups_read on public.groups
  for select using (public.is_group_member(id));

create policy group_members_read on public.group_members
  for select using (public.is_group_member(group_id));

-- Invite codes are capabilities: only admins may list them. Redemption happens
-- through join_group_by_code(), which never needs a client-side select.
create policy group_invites_read on public.group_invites
  for select using (public.is_group_admin(group_id));

-- ── grants ────────────────────────────────────────────────────────────────────
-- Reads only; every write goes through an RPC that re-checks admin rights.

grant select on public.groups to authenticated;
grant select on public.group_members to authenticated;
grant select on public.group_invites to authenticated;

grant execute on function public.is_group_member(uuid) to authenticated;
grant execute on function public.is_group_admin(uuid) to authenticated;
grant execute on function public.can_join_session(uuid) to authenticated;

-- ── realtime ──────────────────────────────────────────────────────────────────

alter publication supabase_realtime add table public.groups;
alter publication supabase_realtime add table public.group_members;


-- ─── 20260714120300_groups_rpc.sql ───────────────────────────────

-- Good Pickle — directory + group RPCs

-- ── the free directory ────────────────────────────────────────────────────────
--
-- Every field returned here is intentional. Before adding one, ask whether it
-- answers "what exists" (free) or "should I drive over right now" (Plus).
--
-- Deliberately absent for free callers: court_count, activeCourts, queuedPlayers,
-- playingPlayers, lastActivityAt. court_count is the subtle one — summed per
-- park it reveals how many courts are free, which is exactly what Plus sells.
--
-- Plus/Pro callers DO get live counts here, so the directory gets better with a
-- subscription rather than being a separate screen.
create or replace function public.get_session_directory() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  caller_plan public.account_plan := public.current_plan();
  live boolean := caller_plan in ('plus', 'pro');
  result jsonb;
begin
  with visible as (
    select s.*
    from public.sessions s
    where s.released_at is null
      and (
        s.visibility = 'public'
        or public.is_group_member(s.group_id)
        or s.organizer_id = uid
      )
  ),
  enriched as (
    select
      v.*,
      g.name as group_name,
      coalesce((select p.name from public.profiles p where p.id = v.organizer_id), 'Unknown')
        as organizer_name,
      exists (
        select 1 from public.session_players sp
        where sp.session_id = v.id and sp.profile_id = uid
      ) as is_member,
      (select count(*) from public.games gm
        where gm.session_id = v.id and gm.status = 'active')::int as active_courts,
      (select count(*) from public.session_players sp
        where sp.session_id = v.id and sp.status = 'queued')::int as queued_players
    from visible v
    left join public.groups g on g.id = v.group_id
  )
  select jsonb_build_object(
    'plan', caller_plan,
    'canSeeLiveStatus', live,
    'parks', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'location', l.name,
          'physicalCourts', l.physical_courts,
          'sessionCount', (select count(*) from enriched e where e.location = l.name),
          'hasActivity', exists (select 1 from enriched e where e.location = l.name)
        ) order by l.sort_order
      )
      from public.locations l
    ), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'sessionId', e.id,
          'title', e.title,
          'description', e.description,
          'location', e.location,
          'playStyle', e.play_style,
          'visibility', e.visibility,
          'groupId', e.group_id,
          'groupName', e.group_name,
          'organizerName', e.organizer_name,
          'createdAt', public.ts_ms(e.created_at),
          'isMember', e.is_member,
          'isOrganizer', e.organizer_id = uid,
          -- Live counts are the paid half. Null for free accounts, and the UI
          -- renders that as a "See live status with Plus" hint.
          'activeCourts', case when live then e.active_courts else null end,
          'queuedPlayers', case when live then e.queued_players else null end
        ) order by e.created_at desc
      )
      from enriched e
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

-- Join straight from the directory, without a code.
create or replace function public.join_session_by_id(
  p_session uuid,
  p_name text default null,
  p_rating numeric default null,
  p_gender public.gender default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  target public.sessions;
  me public.profiles;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  select * into target from public.sessions where id = p_session;
  if not found then
    raise exception 'Session not found.' using errcode = 'no_data_found';
  end if;
  if target.released_at is not null then
    raise exception 'That session has already wrapped up.';
  end if;
  -- Group-only sessions require membership. A shared session code does not
  -- substitute for it.
  if target.visibility = 'group' and not public.is_group_member(target.group_id) then
    raise exception 'That session is private to its group.'
      using errcode = 'insufficient_privilege';
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_name), ''), name),
      rating = coalesce(p_rating, rating),
      gender = coalesce(p_gender, gender)
  where id = uid
  returning * into me;

  -- Fall back to the stored profile: joining from the directory has no form.
  insert into public.session_players (session_id, profile_id, name, rating, gender, status)
  values (target.id, uid, me.name, me.rating, me.gender, 'queued')
  on conflict (session_id, profile_id) where profile_id is not null
  do update set last_active_at = now();

  return jsonb_build_object('sessionId', target.id);
end;
$$;

-- ── groups ────────────────────────────────────────────────────────────────────

create or replace function public.create_group(p_name text, p_description text default '')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  g public.groups;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  insert into public.groups (name, description, created_by)
  values (trim(p_name), coalesce(trim(p_description), ''), uid)
  returning * into g;

  -- Whoever creates a group administers it.
  insert into public.group_members (group_id, profile_id, role)
  values (g.id, uid, 'admin');

  return jsonb_build_object('groupId', g.id, 'name', g.name);
end;
$$;

create or replace function public.get_my_groups() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'groupId', g.id,
      'name', g.name,
      'description', g.description,
      'role', gm.role,
      'memberCount', (select count(*) from public.group_members x where x.group_id = g.id),
      'sessionCount', (
        select count(*) from public.sessions s
        where s.group_id = g.id and s.released_at is null
      ),
      'joinedAt', public.ts_ms(gm.joined_at)
    ) order by g.name
  ), '[]'::jsonb)
  from public.group_members gm
  join public.groups g on g.id = gm.group_id
  where gm.profile_id = auth.uid();
$$;

create or replace function public.get_group(p_group uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  result jsonb;
begin
  if not public.is_group_member(p_group) then
    raise exception 'Not a member of that group.' using errcode = 'insufficient_privilege';
  end if;

  select jsonb_build_object(
    'groupId', g.id,
    'name', g.name,
    'description', g.description,
    'amAdmin', public.is_group_admin(p_group),
    'members', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'profileId', gm.profile_id,
          'name', coalesce(p.name, 'Player'),
          'rating', p.rating,
          'role', gm.role,
          'isMe', gm.profile_id = auth.uid(),
          'joinedAt', public.ts_ms(gm.joined_at)
        ) order by gm.role, p.name
      )
      from public.group_members gm
      left join public.profiles p on p.id = gm.profile_id
      where gm.group_id = p_group
    ), '[]'::jsonb),
    -- Admin-only: invite codes are capabilities.
    'invites', case when public.is_group_admin(p_group) then coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'inviteId', i.id,
          'code', i.code,
          'createdAt', public.ts_ms(i.created_at),
          'expiresAt', public.ts_ms(i.expires_at),
          'maxUses', i.max_uses,
          'uses', i.uses,
          'isActive', i.revoked_at is null
                      and (i.expires_at is null or i.expires_at > now())
                      and (i.max_uses is null or i.uses < i.max_uses)
        ) order by i.created_at desc
      )
      from public.group_invites i
      where i.group_id = p_group
    ), '[]'::jsonb) else null end
  ) into result
  from public.groups g
  where g.id = p_group;

  return result;
end;
$$;

-- ── invite links ──────────────────────────────────────────────────────────────

create or replace function public.create_group_invite(
  p_group uuid,
  p_expires_in_hours int default null,
  p_max_uses int default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  new_code text;
  inv public.group_invites;
begin
  if not public.is_group_admin(p_group) then
    raise exception 'Only group admins can create invite links.'
      using errcode = 'insufficient_privilege';
  end if;

  -- 160 bits of entropy from gen_random_bytes, base64 made URL-safe. The code is
  -- the only thing standing between a stranger and a group roster, so it must not
  -- be guessable the way session codes (PICKLE123) are.
  loop
    new_code := replace(replace(replace(
      encode(gen_random_bytes(20), 'base64'), '+', '-'), '/', '_'), '=', '');
    exit when not exists (select 1 from public.group_invites where code = new_code);
  end loop;

  insert into public.group_invites (group_id, code, created_by, expires_at, max_uses)
  values (
    p_group,
    new_code,
    auth.uid(),
    case when p_expires_in_hours is null then null
         else now() + make_interval(hours => p_expires_in_hours) end,
    p_max_uses
  )
  returning * into inv;

  return jsonb_build_object('inviteId', inv.id, 'code', inv.code);
end;
$$;

create or replace function public.revoke_group_invite(p_invite uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  g uuid;
begin
  select group_id into g from public.group_invites where id = p_invite;
  if not found then
    return;
  end if;
  if not public.is_group_admin(g) then
    raise exception 'Only group admins can revoke invite links.'
      using errcode = 'insufficient_privilege';
  end if;
  update public.group_invites set revoked_at = now() where id = p_invite;
end;
$$;

-- Lets someone opening an invite link see what they're joining before committing.
-- Returns the group name only — never the roster.
create or replace function public.preview_group_invite(p_code text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  inv public.group_invites;
  g public.groups;
begin
  select * into inv from public.group_invites where code = p_code;
  if not found then
    return jsonb_build_object('valid', false, 'reason', 'That invite link is not valid.');
  end if;
  if inv.revoked_at is not null then
    return jsonb_build_object('valid', false, 'reason', 'That invite link was revoked.');
  end if;
  if inv.expires_at is not null and inv.expires_at <= now() then
    return jsonb_build_object('valid', false, 'reason', 'That invite link has expired.');
  end if;
  if inv.max_uses is not null and inv.uses >= inv.max_uses then
    return jsonb_build_object('valid', false, 'reason', 'That invite link has been used up.');
  end if;

  select * into g from public.groups where id = inv.group_id;
  return jsonb_build_object(
    'valid', true,
    'groupId', g.id,
    'name', g.name,
    'description', g.description,
    'memberCount', (select count(*) from public.group_members where group_id = g.id),
    'alreadyMember', public.is_group_member(g.id)
  );
end;
$$;

create or replace function public.join_group_by_code(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  inv public.group_invites;
  already boolean;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  -- Lock the invite row: without this, two people redeeming a max_uses = 1 link
  -- at the same moment both read uses = 0 and both get in.
  select * into inv from public.group_invites where code = p_code for update;
  if not found then
    raise exception 'That invite link is not valid.' using errcode = 'no_data_found';
  end if;
  if inv.revoked_at is not null then
    raise exception 'That invite link was revoked.';
  end if;
  if inv.expires_at is not null and inv.expires_at <= now() then
    raise exception 'That invite link has expired.';
  end if;
  if inv.max_uses is not null and inv.uses >= inv.max_uses then
    raise exception 'That invite link has been used up.';
  end if;

  already := public.is_group_member(inv.group_id);

  insert into public.group_members (group_id, profile_id, role)
  values (inv.group_id, uid, 'member')
  on conflict (group_id, profile_id) do nothing;

  -- Re-joining a group you're already in shouldn't burn a use off the link.
  if not already then
    update public.group_invites set uses = uses + 1 where id = inv.id;
  end if;

  return jsonb_build_object('groupId', inv.group_id, 'alreadyMember', already);
end;
$$;

-- ── roster management ─────────────────────────────────────────────────────────

create or replace function public.set_group_member_role(
  p_group uuid,
  p_profile uuid,
  p_role public.group_role
) returns void
language plpgsql security definer set search_path = public as $$
declare
  admin_count int;
begin
  if not public.is_group_admin(p_group) then
    raise exception 'Only group admins can change roles.'
      using errcode = 'insufficient_privilege';
  end if;

  -- Don't let a group strand itself with nobody who can administer it.
  if p_role = 'member' then
    select count(*) into admin_count
    from public.group_members
    where group_id = p_group and role = 'admin';
    if admin_count <= 1 and exists (
      select 1 from public.group_members
      where group_id = p_group and profile_id = p_profile and role = 'admin'
    ) then
      raise exception 'A group needs at least one admin. Promote someone else first.';
    end if;
  end if;

  update public.group_members
  set role = p_role
  where group_id = p_group and profile_id = p_profile;
end;
$$;

create or replace function public.remove_group_member(p_group uuid, p_profile uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  admin_count int;
begin
  -- Admins can remove anyone; anyone can remove themselves (leave).
  if not (public.is_group_admin(p_group) or p_profile = auth.uid()) then
    raise exception 'Only group admins can remove members.'
      using errcode = 'insufficient_privilege';
  end if;

  select count(*) into admin_count
  from public.group_members where group_id = p_group and role = 'admin';

  if admin_count <= 1 and exists (
    select 1 from public.group_members
    where group_id = p_group and profile_id = p_profile and role = 'admin'
  ) then
    raise exception 'You are the only admin. Promote someone else before leaving.';
  end if;

  delete from public.group_members
  where group_id = p_group and profile_id = p_profile;
end;
$$;

-- ── create_session gains group + visibility ───────────────────────────────────

create or replace function public.create_session(
  p_title text,
  p_description text,
  p_court_count int,
  p_location text,
  p_play_style public.play_style,
  p_organizer_name text,
  p_organizer_rating numeric,
  p_organizer_gender public.gender default null,
  p_visibility public.session_visibility default 'public',
  p_group uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  new_session public.sessions;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  -- You can only point a session at a group you actually belong to, otherwise a
  -- stranger could park a session inside someone else's roster.
  if p_group is not null and not public.is_group_member(p_group) then
    raise exception 'You are not a member of that group.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_visibility = 'group' and p_group is null then
    raise exception 'Pick a group for a group-only session.';
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_organizer_name), ''), name),
      rating = coalesce(p_organizer_rating, rating),
      gender = coalesce(p_organizer_gender, gender)
  where id = uid;

  insert into public.sessions (
    code, title, description, organizer_id, court_count, location, play_style,
    visibility, group_id
  )
  values (
    public.generate_session_code(),
    trim(p_title),
    coalesce(trim(p_description), ''),
    uid,
    greatest(1, coalesce(p_court_count, 2)),
    p_location,
    coalesce(p_play_style, 'open_play'),
    coalesce(p_visibility, 'public'),
    p_group
  )
  returning * into new_session;

  insert into public.session_players (session_id, profile_id, name, rating, gender, status)
  values (new_session.id, uid, trim(p_organizer_name), p_organizer_rating, p_organizer_gender, 'queued');

  return jsonb_build_object('sessionId', new_session.id, 'code', new_session.code);
end;
$$;

-- The 8-argument version is now ambiguous with the 10-argument default form.
drop function if exists public.create_session(text, text, int, text, public.play_style, text, numeric, public.gender);

-- join_session by code must also respect group membership.
create or replace function public.join_session(
  p_code text,
  p_name text,
  p_rating numeric,
  p_gender public.gender default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  target public.sessions;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  select * into target from public.sessions where code = upper(trim(p_code));
  if not found then
    raise exception 'Session not found — double-check the code.'
      using errcode = 'no_data_found';
  end if;

  -- Knowing the code is not the same as being allowed in. Group-only sessions
  -- check membership even when the code is correct.
  if target.visibility = 'group' and not public.is_group_member(target.group_id) then
    raise exception 'That session is private to its group.'
      using errcode = 'insufficient_privilege';
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_name), ''), name),
      rating = coalesce(p_rating, rating),
      gender = coalesce(p_gender, gender)
  where id = uid;

  insert into public.session_players (session_id, profile_id, name, rating, gender, status)
  values (target.id, uid, trim(p_name), p_rating, p_gender, 'queued')
  on conflict (session_id, profile_id) where profile_id is not null
  do update set
    name = excluded.name,
    rating = excluded.rating,
    gender = coalesce(excluded.gender, public.session_players.gender),
    last_active_at = now();

  return jsonb_build_object('sessionId', target.id);
end;
$$;

-- ── grants ────────────────────────────────────────────────────────────────────

-- The directory is public data and is granted to `anon` as well as
-- `authenticated`. That is deliberate: requiring a session to browse would mean
-- minting an anonymous auth.users row for every visitor who merely opens the
-- page. Guests get an identity when they act (join/create), not when they look.
--
-- With auth.uid() null this still behaves: is_group_member(null) is false, so a
-- signed-out visitor sees public sessions only, and current_plan() falls back to
-- 'basic', so live counts stay withheld.
grant execute on function public.get_session_directory() to anon, authenticated;
grant execute on function public.preview_group_invite(text) to anon, authenticated;
grant execute on function public.current_plan() to anon;
grant execute on function public.is_group_member(uuid) to anon;

grant execute on function public.join_session_by_id(uuid, text, numeric, public.gender) to authenticated;
grant execute on function public.create_group(text, text) to authenticated;
grant execute on function public.get_my_groups() to authenticated;
grant execute on function public.get_group(uuid) to authenticated;
grant execute on function public.create_group_invite(uuid, int, int) to authenticated;
grant execute on function public.revoke_group_invite(uuid) to authenticated;
grant execute on function public.preview_group_invite(text) to authenticated;
grant execute on function public.join_group_by_code(text) to authenticated;
grant execute on function public.set_group_member_role(uuid, uuid, public.group_role) to authenticated;
grant execute on function public.remove_group_member(uuid, uuid) to authenticated;
grant execute on function public.create_session(text, text, int, text, public.play_style, text, numeric, public.gender, public.session_visibility, uuid) to authenticated;
grant execute on function public.join_session(text, text, numeric, public.gender) to authenticated;


-- ─── 20261229120000_event_types.sql ──────────────────────────────

-- Good Pickle — event types
--
-- What kind of event a session is (what a player is looking for), as opposed to
-- play_style, which is how games rotate once they're there. Drives the buttons
-- at the top of the home page.
--
-- Existing sessions become open play.

create type public.event_type as enum (
  'open_play', 'dupr', 'tournament', 'clinic', 'league', 'demo_day'
);

alter table public.sessions
  add column event_type public.event_type not null default 'open_play';

-- ── directory reports the event type ──────────────────────────────────────────
--
-- Free-tier safe: it says what exists, not how busy it is. Otherwise unchanged
-- from 20260714120300_groups_rpc.sql, including what it withholds and why.
create or replace function public.get_session_directory() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  caller_plan public.account_plan := public.current_plan();
  live boolean := caller_plan in ('plus', 'pro');
  result jsonb;
begin
  with visible as (
    select s.*
    from public.sessions s
    where s.released_at is null
      and (
        s.visibility = 'public'
        or public.is_group_member(s.group_id)
        or s.organizer_id = uid
      )
  ),
  enriched as (
    select
      v.*,
      g.name as group_name,
      coalesce((select p.name from public.profiles p where p.id = v.organizer_id), 'Unknown')
        as organizer_name,
      exists (
        select 1 from public.session_players sp
        where sp.session_id = v.id and sp.profile_id = uid
      ) as is_member,
      (select count(*) from public.games gm
        where gm.session_id = v.id and gm.status = 'active')::int as active_courts,
      (select count(*) from public.session_players sp
        where sp.session_id = v.id and sp.status = 'queued')::int as queued_players
    from visible v
    left join public.groups g on g.id = v.group_id
  )
  select jsonb_build_object(
    'plan', caller_plan,
    'canSeeLiveStatus', live,
    'parks', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'location', l.name,
          'physicalCourts', l.physical_courts,
          'sessionCount', (select count(*) from enriched e where e.location = l.name),
          'hasActivity', exists (select 1 from enriched e where e.location = l.name)
        ) order by l.sort_order
      )
      from public.locations l
    ), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'sessionId', e.id,
          'title', e.title,
          'description', e.description,
          'location', e.location,
          'playStyle', e.play_style,
          'eventType', e.event_type,
          'visibility', e.visibility,
          'groupId', e.group_id,
          'groupName', e.group_name,
          'organizerName', e.organizer_name,
          'createdAt', public.ts_ms(e.created_at),
          'isMember', e.is_member,
          'isOrganizer', e.organizer_id = uid,
          -- Live counts are the paid half. Null for free accounts, and the UI
          -- renders that as a "See live status with Plus" hint.
          'activeCourts', case when live then e.active_courts else null end,
          'queuedPlayers', case when live then e.queued_players else null end
        ) order by e.created_at desc
      )
      from enriched e
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

-- ── create_session accepts one ────────────────────────────────────────────────

-- Drop first: adding a defaulted argument creates an overload rather than
-- replacing, and calls without p_event_type would then be ambiguous.
drop function public.create_session(text, text, int, text, public.play_style, text, numeric, public.gender, public.session_visibility, uuid);

create or replace function public.create_session(
  p_title text,
  p_description text,
  p_court_count int,
  p_location text,
  p_play_style public.play_style,
  p_organizer_name text,
  p_organizer_rating numeric,
  p_organizer_gender public.gender default null,
  p_visibility public.session_visibility default 'public',
  p_group uuid default null,
  p_event_type public.event_type default 'open_play'
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  new_session public.sessions;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  -- You can only point a session at a group you actually belong to, otherwise a
  -- stranger could park a session inside someone else's roster.
  if p_group is not null and not public.is_group_member(p_group) then
    raise exception 'You are not a member of that group.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_visibility = 'group' and p_group is null then
    raise exception 'Pick a group for a group-only session.';
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_organizer_name), ''), name),
      rating = coalesce(p_organizer_rating, rating),
      gender = coalesce(p_organizer_gender, gender)
  where id = uid;

  insert into public.sessions (
    code, title, description, organizer_id, court_count, location, play_style,
    visibility, group_id, event_type
  )
  values (
    public.generate_session_code(),
    trim(p_title),
    coalesce(trim(p_description), ''),
    uid,
    greatest(1, coalesce(p_court_count, 2)),
    p_location,
    coalesce(p_play_style, 'open_play'),
    coalesce(p_visibility, 'public'),
    p_group,
    coalesce(p_event_type, 'open_play')
  )
  returning * into new_session;

  insert into public.session_players (session_id, profile_id, name, rating, gender, status)
  values (new_session.id, uid, trim(p_organizer_name), p_organizer_rating, p_organizer_gender, 'queued');

  return jsonb_build_object('sessionId', new_session.id, 'code', new_session.code);
end;
$$;

grant execute on function public.create_session(text, text, int, text, public.play_style, text, numeric, public.gender, public.session_visibility, uuid, public.event_type) to authenticated;


-- ─── 20261229130000_my_courts.sql ────────────────────────────────

-- Good Pickle — my courts
--
-- The parks a player picked in their profile, by locations.name. Drives the
-- "My courts" button on the home page.
--
-- A preference, not a permission: it only filters what the player already sees.

alter table public.profiles
  add column my_courts text[] not null default '{}'
    check (cardinality(my_courts) <= 50);

-- profiles is updatable column by column (see the paywall note in init.sql), so
-- a new column stays read-only to players until it is granted.
grant update (my_courts) on public.profiles to authenticated;


-- ─── 20261229140000_plans_and_facilities.sql ─────────────────────

-- Good Pickle — Player / Host / Pro, and business facility listings
--
-- The account_plan enum keeps its values; only the names people see changed:
--   basic = Player (free)  — find and join
--   plus  = Host           — also set up open play and DUPR events
--   pro   = Pro            — also tournaments, clinics, leagues, demo days, and
--                            a public listing for a business that owns courts

-- ── who may switch plans ──────────────────────────────────────────────────────
--
-- There is no billing yet, so a self-serve switch would hand Pro to everyone.
-- Accounts in app_admins can change their OWN plan from the app; everyone else's
-- is still granted with set_account_plan. Add an admin from the SQL editor (see
-- SETUP.md). No policies and no grants: clients cannot read or write this table.
create table public.app_admins (
  profile_id uuid primary key references public.profiles(id) on delete cascade
);
alter table public.app_admins enable row level security;
revoke all on public.app_admins from anon, authenticated;

create or replace function public.can_change_plan() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_admins where profile_id = auth.uid());
$$;

create or replace function public.set_my_plan(p_plan public.account_plan) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_plan is null or not public.can_change_plan() then
    raise exception 'Plan changes aren''t open yet.';
  end if;
  -- Transaction-local pass through guard_profile_plan().
  perform set_config('app.allow_plan_change', 'on', true);
  update public.profiles set plan = p_plan where id = auth.uid();
  perform set_config('app.allow_plan_change', 'off', true);
end;
$$;

-- ── who may host what ─────────────────────────────────────────────────────────

create or replace function public.can_host(p_event_type public.event_type) returns boolean
language sql stable security definer set search_path = public as $$
  select case public.current_plan()
    when 'pro' then true
    when 'plus' then p_event_type in ('open_play', 'dupr')
    else false
  end;
$$;

-- Unchanged from 20261229120000_event_types.sql apart from the can_host check.
-- Plan errors use the default errcode on purpose: the client swaps
-- insufficient_privilege messages for a generic one, hiding which plan is needed.
create or replace function public.create_session(
  p_title text,
  p_description text,
  p_court_count int,
  p_location text,
  p_play_style public.play_style,
  p_organizer_name text,
  p_organizer_rating numeric,
  p_organizer_gender public.gender default null,
  p_visibility public.session_visibility default 'public',
  p_group uuid default null,
  p_event_type public.event_type default 'open_play'
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  new_session public.sessions;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  if not public.can_host(coalesce(p_event_type, 'open_play')) then
    if coalesce(p_event_type, 'open_play') in ('open_play', 'dupr') then
      raise exception 'Setting up sessions needs the Host plan.';
    end if;
    raise exception 'Setting up this type of event needs the Pro plan.';
  end if;

  -- You can only point a session at a group you actually belong to, otherwise a
  -- stranger could park a session inside someone else's roster.
  if p_group is not null and not public.is_group_member(p_group) then
    raise exception 'You are not a member of that group.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_visibility = 'group' and p_group is null then
    raise exception 'Pick a group for a group-only session.';
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_organizer_name), ''), name),
      rating = coalesce(p_organizer_rating, rating),
      gender = coalesce(p_organizer_gender, gender)
  where id = uid;

  insert into public.sessions (
    code, title, description, organizer_id, court_count, location, play_style,
    visibility, group_id, event_type
  )
  values (
    public.generate_session_code(),
    trim(p_title),
    coalesce(trim(p_description), ''),
    uid,
    greatest(1, coalesce(p_court_count, 2)),
    p_location,
    coalesce(p_play_style, 'open_play'),
    coalesce(p_visibility, 'public'),
    p_group,
    coalesce(p_event_type, 'open_play')
  )
  returning * into new_session;

  insert into public.session_players (session_id, profile_id, name, rating, gender, status)
  values (new_session.id, uid, trim(p_organizer_name), p_organizer_rating, p_organizer_gender, 'queued');

  return jsonb_build_object('sessionId', new_session.id, 'code', new_session.code);
end;
$$;

-- ── facilities ────────────────────────────────────────────────────────────────
--
-- One listing per Pro account. Reached only through the RPCs below.

create table public.facilities (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique references public.profiles(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 100),
  address text not null default '' check (length(address) <= 200),
  phone text not null default '' check (length(phone) <= 40),
  -- Rendered as a link, so only real web addresses: never javascript: or data:.
  website text not null default ''
    check (website = '' or (website ~* '^https?://' and length(website) <= 300)),
  description text not null default '' check (length(description) <= 1000),
  indoor_courts int not null default 0 check (indoor_courts between 0 and 100),
  outdoor_courts int not null default 0 check (outdoor_courts between 0 and 100),
  amenities text[] not null default '{}' check (cardinality(amenities) <= 20),
  updated_at timestamptz not null default now()
);

create table public.facility_hours (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facilities(id) on delete cascade,
  day int not null check (day between 0 and 6),  -- 0 = Sunday
  starts_at time not null,
  ends_at time not null,
  activity text not null default '' check (length(activity) <= 80),
  check (ends_at > starts_at)
);
create index facility_hours_facility_idx on public.facility_hours (facility_id);

alter table public.facilities enable row level security;
alter table public.facility_hours enable row level security;
revoke all on public.facilities, public.facility_hours from anon, authenticated;

-- Public: a listing is advertising. It is hidden, not deleted, while its owner
-- is off the Pro plan.
create or replace function public.get_facilities() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'facilityId', f.id,
    'name', f.name,
    'address', f.address,
    'phone', f.phone,
    'website', f.website,
    'description', f.description,
    'indoorCourts', f.indoor_courts,
    'outdoorCourts', f.outdoor_courts,
    'amenities', f.amenities,
    'isMine', f.owner_id is not distinct from auth.uid(),
    'schedule', coalesce((
      select jsonb_agg(jsonb_build_object(
        'day', h.day,
        'startsAt', to_char(h.starts_at, 'HH24:MI'),
        'endsAt', to_char(h.ends_at, 'HH24:MI'),
        'activity', h.activity
      ) order by h.day, h.starts_at)
      from public.facility_hours h where h.facility_id = f.id
    ), '[]'::jsonb)
  ) order by f.name), '[]'::jsonb)
  from public.facilities f
  join public.profiles p on p.id = f.owner_id
  where p.plan = 'pro';
$$;

create or replace function public.save_facility(p_facility jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  fid uuid;
begin
  if auth.uid() is null or public.current_plan() <> 'pro' then
    raise exception 'Listing a facility needs the Pro plan.';
  end if;
  if jsonb_array_length(coalesce(p_facility -> 'schedule', '[]')) > 100 then
    raise exception 'That schedule is too long.';
  end if;

  insert into public.facilities as f (
    owner_id, name, address, phone, website, description,
    indoor_courts, outdoor_courts, amenities
  )
  values (
    auth.uid(),
    trim(p_facility ->> 'name'),
    coalesce(trim(p_facility ->> 'address'), ''),
    coalesce(trim(p_facility ->> 'phone'), ''),
    coalesce(trim(p_facility ->> 'website'), ''),
    coalesce(trim(p_facility ->> 'description'), ''),
    coalesce((p_facility ->> 'indoorCourts')::int, 0),
    coalesce((p_facility ->> 'outdoorCourts')::int, 0),
    array(select jsonb_array_elements_text(coalesce(p_facility -> 'amenities', '[]')))
  )
  on conflict (owner_id) do update set
    name = excluded.name, address = excluded.address, phone = excluded.phone,
    website = excluded.website, description = excluded.description,
    indoor_courts = excluded.indoor_courts, outdoor_courts = excluded.outdoor_courts,
    amenities = excluded.amenities, updated_at = now()
  returning f.id into fid;

  delete from public.facility_hours where facility_id = fid;
  insert into public.facility_hours (facility_id, day, starts_at, ends_at, activity)
  select fid, (h ->> 'day')::int, (h ->> 'startsAt')::time, (h ->> 'endsAt')::time,
         coalesce(trim(h ->> 'activity'), '')
  from jsonb_array_elements(coalesce(p_facility -> 'schedule', '[]')) h;
end;
$$;

create or replace function public.delete_my_facility() returns void
language sql security definer set search_path = public as $$
  delete from public.facilities where owner_id = auth.uid();
$$;

grant execute on function public.get_facilities() to anon, authenticated;
grant execute on function public.can_change_plan() to authenticated;
grant execute on function public.set_my_plan(public.account_plan) to authenticated;
grant execute on function public.save_facility(jsonb) to authenticated;
grant execute on function public.delete_my_facility() to authenticated;


-- ─── 20261229150000_session_times.sql ────────────────────────────

-- Good Pickle — session dates and times
--
-- Until now a session existed from the moment it was created until someone (or
-- the idle job) released it, so nothing could be planned ahead. Sessions now have
-- a start and, usually, an end.

alter table public.sessions add column starts_at timestamptz;
update public.sessions set starts_at = created_at;
alter table public.sessions
  alter column starts_at set not null,
  alter column starts_at set default now(),
  -- Null on sessions from before this migration: open-ended, as they always were.
  add column ends_at timestamptz,
  add constraint sessions_ends_after_start check (ends_at is null or ends_at > starts_at);
create index sessions_starts_at_idx on public.sessions (starts_at);

-- The one definition of "finished": released, or past its end with nobody still
-- mid-game. Computed rather than swept, so it needs no scheduled job.
create or replace function public.session_is_over(s public.sessions) returns boolean
language sql stable security definer set search_path = public as $$
  select s.released_at is not null
    or (
      coalesce(s.ends_at < now(), false)
      and not exists (
        select 1 from public.games g where g.session_id = s.id and g.status = 'active'
      )
    );
$$;
-- Only used inside the functions below.
revoke all on function public.session_is_over(public.sessions) from public, anon, authenticated;

-- ── create_session: when, how long, and weekly repeats ────────────────────────

-- Dropped first for the same reason as in 20261229120000: a new defaulted
-- argument would otherwise create an ambiguous overload.
drop function public.create_session(text, text, int, text, public.play_style, text, numeric, public.gender, public.session_visibility, uuid, public.event_type);

create or replace function public.create_session(
  p_title text,
  p_description text,
  p_court_count int,
  p_location text,
  p_play_style public.play_style,
  p_organizer_name text,
  p_organizer_rating numeric,
  p_organizer_gender public.gender default null,
  p_visibility public.session_visibility default 'public',
  p_group uuid default null,
  p_event_type public.event_type default 'open_play',
  p_starts_at timestamptz default null,      -- null = right now
  p_duration_minutes int default null,       -- null = open-ended
  p_repeat_weeks int default 1,              -- how many weekly sessions to create
  p_timezone text default 'America/New_York' -- so 6 PM stays 6 PM across DST
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  new_session public.sessions;
  first_start timestamptz := coalesce(p_starts_at, now());
  this_start timestamptz;
  first_result jsonb;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  if not public.can_host(coalesce(p_event_type, 'open_play')) then
    if coalesce(p_event_type, 'open_play') in ('open_play', 'dupr') then
      raise exception 'Setting up sessions needs the Host plan.';
    end if;
    raise exception 'Setting up this type of event needs the Pro plan.';
  end if;

  -- You can only point a session at a group you actually belong to, otherwise a
  -- stranger could park a session inside someone else's roster.
  if p_group is not null and not public.is_group_member(p_group) then
    raise exception 'You are not a member of that group.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_visibility = 'group' and p_group is null then
    raise exception 'Pick a group for a group-only session.';
  end if;

  if first_start < now() - interval '15 minutes' then
    raise exception 'That start time has already passed.';
  end if;
  if first_start > now() + interval '1 year' then
    raise exception 'Sessions can be scheduled up to a year ahead.';
  end if;
  if p_duration_minutes is not null and p_duration_minutes not between 15 and 1440 then
    raise exception 'A session can last from 15 minutes to 24 hours.';
  end if;
  if coalesce(p_repeat_weeks, 1) not between 1 and 12 then
    raise exception 'Weekly sessions can repeat for up to 12 weeks.';
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_organizer_name), ''), name),
      rating = coalesce(p_organizer_rating, rating),
      gender = coalesce(p_organizer_gender, gender)
  where id = uid;

  for week in 0 .. coalesce(p_repeat_weeks, 1) - 1 loop
    this_start := ((first_start at time zone p_timezone) + make_interval(weeks => week))
      at time zone p_timezone;

    insert into public.sessions (
      code, title, description, organizer_id, court_count, location, play_style,
      visibility, group_id, event_type, starts_at, ends_at
    )
    values (
      public.generate_session_code(),
      trim(p_title),
      coalesce(trim(p_description), ''),
      uid,
      greatest(1, coalesce(p_court_count, 2)),
      p_location,
      coalesce(p_play_style, 'open_play'),
      coalesce(p_visibility, 'public'),
      p_group,
      coalesce(p_event_type, 'open_play'),
      this_start,
      this_start + make_interval(mins => p_duration_minutes)
    )
    returning * into new_session;

    insert into public.session_players (session_id, profile_id, name, rating, gender, status)
    values (new_session.id, uid, trim(p_organizer_name), p_organizer_rating, p_organizer_gender, 'queued');

    first_result := coalesce(
      first_result, jsonb_build_object('sessionId', new_session.id, 'code', new_session.code)
    );
  end loop;

  return first_result;
end;
$$;

grant execute on function public.create_session(text, text, int, text, public.play_style, text, numeric, public.gender, public.session_visibility, uuid, public.event_type, timestamptz, int, int, text) to authenticated;

-- ── existing functions, now aware of time ─────────────────────────────────────
--
-- Each is otherwise unchanged from its previous version.

create or replace function public.get_session_directory() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  caller_plan public.account_plan := public.current_plan();
  live boolean := caller_plan in ('plus', 'pro');
  result jsonb;
begin
  with visible as (
    select s.*
    from public.sessions s
    where not public.session_is_over(s)
      and (
        s.visibility = 'public'
        or public.is_group_member(s.group_id)
        or s.organizer_id = uid
      )
  ),
  enriched as (
    select
      v.*,
      g.name as group_name,
      coalesce((select p.name from public.profiles p where p.id = v.organizer_id), 'Unknown')
        as organizer_name,
      exists (
        select 1 from public.session_players sp
        where sp.session_id = v.id and sp.profile_id = uid
      ) as is_member,
      (select count(*) from public.games gm
        where gm.session_id = v.id and gm.status = 'active')::int as active_courts,
      (select count(*) from public.session_players sp
        where sp.session_id = v.id and sp.status = 'queued')::int as queued_players
    from visible v
    left join public.groups g on g.id = v.group_id
  )
  select jsonb_build_object(
    'plan', caller_plan,
    'canSeeLiveStatus', live,
    'parks', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'location', l.name,
          'physicalCourts', l.physical_courts,
          'sessionCount', (select count(*) from enriched e where e.location = l.name),
          'hasActivity', exists (select 1 from enriched e where e.location = l.name)
        ) order by l.sort_order
      )
      from public.locations l
    ), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'sessionId', e.id,
          'title', e.title,
          'description', e.description,
          'location', e.location,
          'playStyle', e.play_style,
          'eventType', e.event_type,
          'visibility', e.visibility,
          'groupId', e.group_id,
          'groupName', e.group_name,
          'organizerName', e.organizer_name,
          'createdAt', public.ts_ms(e.created_at),
          'startsAt', public.ts_ms(e.starts_at),
          'endsAt', public.ts_ms(e.ends_at),
          'isMember', e.is_member,
          'isOrganizer', e.organizer_id = uid,
          -- Live counts are the paid half. Null for free accounts, and the UI
          -- renders that as a "See live status with Plus" hint.
          'activeCourts', case when live then e.active_courts else null end,
          'queuedPlayers', case when live then e.queued_players else null end
        ) order by e.starts_at, e.created_at
      )
      from enriched e
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

create or replace function public.join_session_by_id(
  p_session uuid,
  p_name text default null,
  p_rating numeric default null,
  p_gender public.gender default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  target public.sessions;
  me public.profiles;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  select * into target from public.sessions where id = p_session;
  if not found then
    raise exception 'Session not found.' using errcode = 'no_data_found';
  end if;
  if public.session_is_over(target) then
    raise exception 'That session has already wrapped up.';
  end if;
  -- Group-only sessions require membership. A shared session code does not
  -- substitute for it.
  if target.visibility = 'group' and not public.is_group_member(target.group_id) then
    raise exception 'That session is private to its group.'
      using errcode = 'insufficient_privilege';
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_name), ''), name),
      rating = coalesce(p_rating, rating),
      gender = coalesce(p_gender, gender)
  where id = uid
  returning * into me;

  -- Fall back to the stored profile: joining from the directory has no form.
  insert into public.session_players (session_id, profile_id, name, rating, gender, status)
  values (target.id, uid, me.name, me.rating, me.gender, 'queued')
  on conflict (session_id, profile_id) where profile_id is not null
  do update set last_active_at = now();

  return jsonb_build_object('sessionId', target.id);
end;
$$;

create or replace function public.get_session_board(p_session uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s public.sessions;
  result jsonb;
begin
  select * into s from public.sessions where id = p_session;
  if not found then
    return null;
  end if;

  -- Members always. Non-members only if Plus/Pro — this is what makes the
  -- "View →" button on the availability screen work for subscribers.
  if not (public.is_session_member(p_session) or public.is_pro()) then
    raise exception 'not authorized to view this session'
      using errcode = 'insufficient_privilege';
  end if;

  select jsonb_build_object(
    'session', jsonb_build_object(
      'id', s.id,
      'code', s.code,
      'title', s.title,
      'description', s.description,
      'organizerId', s.organizer_id,
      'courtCount', s.court_count,
      'location', s.location,
      'playStyle', s.play_style,
      'eventType', s.event_type,
      'startsAt', public.ts_ms(s.starts_at),
      'endsAt', public.ts_ms(s.ends_at),
      'createdAt', public.ts_ms(s.created_at),
      'releasedAt', public.ts_ms(s.released_at)
    ),
    'organizerName', coalesce(
      (select p.name from public.profiles p where p.id = s.organizer_id), 'Unknown'
    ),
    'queue', coalesce((
      select jsonb_agg(public.session_player_json(sp) order by sp.queued_at)
      from public.session_players sp
      where sp.session_id = p_session and sp.status = 'queued'
    ), '[]'::jsonb),
    'courts', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'courtIndex', c.i,
          'game', (
            select public.game_json(g) from public.games g
            where g.session_id = p_session and g.status = 'active' and g.court_index = c.i
          )
        ) order by c.i
      )
      from generate_series(1, s.court_count) as c(i)
    ), '[]'::jsonb),
    'recentGames', coalesce((
      select jsonb_agg(public.game_json(g) order by g.ended_at desc)
      from (
        select * from public.games
        where session_id = p_session and status = 'finished'
        order by ended_at desc nulls last
        limit 10
      ) g
    ), '[]'::jsonb),
    'totalPlayers', (
      select count(*)::int from public.session_players where session_id = p_session
    ),
    'gamesPlayed', (
      select count(*)::int from public.games
      where session_id = p_session and status = 'finished'
    )
  ) into result;

  return result;
end;
$$;

create or replace function public.get_my_sessions() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', s.id,
      'code', s.code,
      'title', s.title,
      'description', s.description,
      'organizerId', s.organizer_id,
      'courtCount', s.court_count,
      'location', s.location,
      'playStyle', s.play_style,
      'eventType', s.event_type,
      'startsAt', public.ts_ms(s.starts_at),
      'endsAt', public.ts_ms(s.ends_at),
      'createdAt', public.ts_ms(s.created_at),
      'releasedAt', public.ts_ms(s.released_at)
    ) order by s.starts_at
  ), '[]'::jsonb)
  from public.sessions s
  where not public.session_is_over(s)
    and (
      s.organizer_id = auth.uid()
      or exists (
        select 1 from public.session_players sp
        where sp.session_id = s.id and sp.profile_id = auth.uid()
      )
    );
$$;

create or replace function public.get_my_groups() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'groupId', g.id,
      'name', g.name,
      'description', g.description,
      'role', gm.role,
      'memberCount', (select count(*) from public.group_members x where x.group_id = g.id),
      'sessionCount', (
        select count(*) from public.sessions s
        where s.group_id = g.id and not public.session_is_over(s)
      ),
      'joinedAt', public.ts_ms(gm.joined_at)
    ) order by g.name
  ), '[]'::jsonb)
  from public.group_members gm
  join public.groups g on g.id = gm.group_id
  where gm.profile_id = auth.uid();
$$;

create or replace function public.get_court_availability() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  caller_plan public.account_plan := public.current_plan();
  result jsonb;
begin
  if caller_plan not in ('plus', 'pro') then
    select jsonb_build_object(
      'plan', caller_plan,
      'locked', true,
      'locations', coalesce(jsonb_agg(
        jsonb_build_object(
          'location', l.name,
          'physicalCourts', l.physical_courts,
          'hasActivity', exists (
            select 1 from public.sessions s
            where s.location = l.name and s.starts_at <= now()
              and not public.session_is_over(s)
          ),
          'sessions', '[]'::jsonb
        ) order by l.sort_order
      ), '[]'::jsonb)
    ) into result
    from public.locations l;
    return result;
  end if;

  with stats as (
    select
      s.id, s.location, s.title, s.play_style, s.court_count, s.created_at,
      public.session_is_over(s) as is_released,
      (select count(*) from public.games g
        where g.session_id = s.id and g.status = 'active')::int as active_courts,
      (select count(*) from public.session_players sp
        where sp.session_id = s.id and sp.status = 'queued')::int as queued_players,
      (select count(*) from public.session_players sp
        where sp.session_id = s.id and sp.status = 'playing')::int as playing_players,
      coalesce(
        (select max(g.ended_at) from public.games g
          where g.session_id = s.id and g.status = 'finished'),
        greatest(s.created_at, s.starts_at)
      ) as last_activity_at
    from public.sessions s
    where s.starts_at <= now()  -- a future booking isn't using courts yet
  ),
  shaped as (
    select
      stats.*,
      -- A released session only still "holds" the courts it is actively playing on.
      case when is_released then active_courts else court_count end
        as effective_court_count
    from stats
  ),
  visible as (
    -- Fully released with nothing in progress: the session is over, hide it.
    select * from shaped where not (is_released and effective_court_count = 0)
  )
  select jsonb_build_object(
    'plan', caller_plan,
    'locked', false,
    'locations', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'location', l.name,
          'physicalCourts', l.physical_courts,
          'hasActivity', exists (select 1 from visible v where v.location = l.name),
          'sessions', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'sessionId', v.id,
                'title', v.title,
                'playStyle', v.play_style,
                'courtCount', v.effective_court_count,
                'activeCourts', v.active_courts,
                'queuedPlayers', v.queued_players,
                'playingPlayers', v.playing_players,
                'lastActivityAt', public.ts_ms(v.last_activity_at),
                'isReleased', v.is_released
              ) order by v.created_at
            )
            from visible v where v.location = l.name
          ), '[]'::jsonb)
        ) order by l.sort_order
      )
      from public.locations l
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

-- The idle job used to count from created_at, which would have closed Saturday's
-- tournament fifteen minutes after it was posted on Tuesday.
create or replace function public.auto_release_idle_sessions(p_idle_minutes int default 15)
returns int
language plpgsql security definer set search_path = public as $$
declare
  released int;
begin
  with idle as (
    select s.id
    from public.sessions s
    where s.released_at is null
      -- Never before the advertised end: clinics and demo days play no games, so
      -- quiet courts don't mean it's over.
      and coalesce(s.ends_at, s.starts_at) < now()
      and not exists (
        select 1 from public.games g
        where g.session_id = s.id and g.status = 'active'
      )
      and coalesce(
        (select max(g.ended_at) from public.games g
          where g.session_id = s.id and g.status = 'finished'),
        greatest(s.created_at, s.starts_at)
      ) < now() - make_interval(mins => p_idle_minutes)
  )
  update public.sessions set released_at = now()
  where id in (select id from idle);
  get diagnostics released = row_count;
  return released;
end;
$$;


-- ─── 20261229160000_signups.sql ──────────────────────────────────

-- Good Pickle — sign-ups: player limits, waitlist, and check-in
--
-- A player's status now covers the whole visit:
--   waitlisted → signed_up → queued ⇄ playing
-- 'queued' still means "here and ready for a court", so everything that picks
-- players for a game works unchanged and never seats someone who hasn't arrived.

-- ── statuses ──────────────────────────────────────────────────────────────────
--
-- Swapped for a new type rather than ALTER TYPE ... ADD VALUE, whose new values
-- can't be used until commit. That would break running this file, or
-- setup-all.sql, as one transaction, which is how the SQL editor runs them.
create type public.player_status_new as enum ('waitlisted', 'signed_up', 'queued', 'playing');
alter table public.session_players
  alter column status drop default,
  alter column status type public.player_status_new
    using status::text::public.player_status_new,
  alter column status set default 'queued';
drop type public.player_status;
alter type public.player_status_new rename to player_status;

-- Anyone who joined a session that hasn't started was put straight in the queue.
update public.session_players sp set status = 'signed_up'
from public.sessions s
where s.id = sp.session_id and s.starts_at > now() and sp.status = 'queued';

alter table public.sessions
  add column max_players int check (max_players between 2 and 200);

-- ── placing players ───────────────────────────────────────────────────────────

-- Where someone joining right now belongs. Locks the session until commit, so two
-- people can't both take the last spot.
create or replace function public.next_player_status(p_session uuid) returns public.player_status
language plpgsql security definer set search_path = public as $$
declare
  s public.sessions;
begin
  select * into s from public.sessions where id = p_session for update;
  if s.max_players is not null and s.max_players <= (
    select count(*) from public.session_players
    where session_id = p_session and status <> 'waitlisted'
  ) then
    return 'waitlisted';
  end if;
  if s.starts_at > now() then
    return 'signed_up';
  end if;
  return 'queued';
end;
$$;

-- When someone with a spot goes, the longest-waiting person gets it. A trigger, so
-- it holds however the row was removed. They still check in like anyone else.
create or replace function public.promote_from_waitlist() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  s public.sessions;
begin
  if old.status = 'waitlisted' then
    return null;
  end if;
  select * into s from public.sessions where id = old.session_id for update;
  if not found or s.max_players is null or s.max_players <= (
    select count(*) from public.session_players
    where session_id = s.id and status <> 'waitlisted'
  ) then
    return null;
  end if;
  update public.session_players set status = 'signed_up'
  where id = (
    select id from public.session_players
    where session_id = s.id and status = 'waitlisted'
    order by joined_at, id limit 1
  );
  return null;
end;
$$;
create trigger session_players_promote after delete on public.session_players
  for each row execute function public.promote_from_waitlist();

revoke all on function public.next_player_status(uuid) from public, anon, authenticated;
revoke all on function public.promote_from_waitlist() from public, anon, authenticated;

-- ── check-in ──────────────────────────────────────────────────────────────────

-- Queue order is arrival order, so signing up early doesn't jump the line.
create or replace function public.check_in(p_player uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  sp public.session_players;
  s public.sessions;
begin
  select * into sp from public.session_players where id = p_player;
  if not found then
    raise exception 'That player is no longer in this session.';
  end if;
  if not (public.is_session_organizer(sp.session_id) or sp.profile_id is not distinct from auth.uid())
     or auth.uid() is null then
    raise exception 'Not authorized' using errcode = 'insufficient_privilege';
  end if;
  select * into s from public.sessions where id = sp.session_id;
  if public.session_is_over(s) then
    raise exception 'That session has already wrapped up.';
  end if;
  if sp.status = 'waitlisted' then
    raise exception 'Waitlisted players need a spot before they can check in.';
  end if;
  if s.starts_at > now() + interval '1 hour' then
    raise exception 'Check-in opens an hour before the start.';
  end if;
  update public.session_players
  set status = 'queued', queued_at = now(), last_active_at = now()
  where id = p_player and status = 'signed_up';
end;
$$;

-- The organizer can take someone off the waitlist even when that goes over the limit.
create or replace function public.admit_player(p_player uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  sess uuid;
begin
  select session_id into sess from public.session_players where id = p_player;
  if not found or not public.is_session_organizer(sess) then
    raise exception 'Not authorized' using errcode = 'insufficient_privilege';
  end if;
  perform 1 from public.sessions where id = sess for update;
  update public.session_players set status = 'signed_up'
  where id = p_player and status = 'waitlisted';
end;
$$;

grant execute on function public.check_in(uuid) to authenticated;
grant execute on function public.admit_player(uuid) to authenticated;

-- ── create_session takes a player limit ───────────────────────────────────────

-- Every earlier version goes, whichever exist: running the plans migration after
-- the session times one leaves both behind, and calls become ambiguous.
drop function if exists public.create_session(text, text, int, text, public.play_style, text, numeric, public.gender, public.session_visibility, uuid, public.event_type);
drop function if exists public.create_session(text, text, int, text, public.play_style, text, numeric, public.gender, public.session_visibility, uuid, public.event_type, timestamptz, int, int, text);

create or replace function public.create_session(
  p_title text,
  p_description text,
  p_court_count int,
  p_location text,
  p_play_style public.play_style,
  p_organizer_name text,
  p_organizer_rating numeric,
  p_organizer_gender public.gender default null,
  p_visibility public.session_visibility default 'public',
  p_group uuid default null,
  p_event_type public.event_type default 'open_play',
  p_starts_at timestamptz default null,      -- null = right now
  p_duration_minutes int default null,       -- null = open-ended
  p_repeat_weeks int default 1,              -- how many weekly sessions to create
  p_timezone text default 'America/New_York', -- so 6 PM stays 6 PM across DST
  p_max_players int default null             -- null = no limit
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  new_session public.sessions;
  first_start timestamptz := coalesce(p_starts_at, now());
  this_start timestamptz;
  first_result jsonb;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  if not public.can_host(coalesce(p_event_type, 'open_play')) then
    if coalesce(p_event_type, 'open_play') in ('open_play', 'dupr') then
      raise exception 'Setting up sessions needs the Host plan.';
    end if;
    raise exception 'Setting up this type of event needs the Pro plan.';
  end if;

  -- You can only point a session at a group you actually belong to, otherwise a
  -- stranger could park a session inside someone else's roster.
  if p_group is not null and not public.is_group_member(p_group) then
    raise exception 'You are not a member of that group.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_visibility = 'group' and p_group is null then
    raise exception 'Pick a group for a group-only session.';
  end if;

  if first_start < now() - interval '15 minutes' then
    raise exception 'That start time has already passed.';
  end if;
  if first_start > now() + interval '1 year' then
    raise exception 'Sessions can be scheduled up to a year ahead.';
  end if;
  if p_duration_minutes is not null and p_duration_minutes not between 15 and 1440 then
    raise exception 'A session can last from 15 minutes to 24 hours.';
  end if;
  if coalesce(p_repeat_weeks, 1) not between 1 and 12 then
    raise exception 'Weekly sessions can repeat for up to 12 weeks.';
  end if;

  if p_max_players is not null and p_max_players not between 2 and 200 then
    raise exception 'A player limit can be from 2 to 200.';
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_organizer_name), ''), name),
      rating = coalesce(p_organizer_rating, rating),
      gender = coalesce(p_organizer_gender, gender)
  where id = uid;

  for week in 0 .. coalesce(p_repeat_weeks, 1) - 1 loop
    this_start := ((first_start at time zone p_timezone) + make_interval(weeks => week))
      at time zone p_timezone;

    insert into public.sessions (
      code, title, description, organizer_id, court_count, location, play_style,
      visibility, group_id, event_type, starts_at, ends_at, max_players
    )
    values (
      public.generate_session_code(),
      trim(p_title),
      coalesce(trim(p_description), ''),
      uid,
      greatest(1, coalesce(p_court_count, 2)),
      p_location,
      coalesce(p_play_style, 'open_play'),
      coalesce(p_visibility, 'public'),
      p_group,
      coalesce(p_event_type, 'open_play'),
      this_start,
      this_start + make_interval(mins => p_duration_minutes),
      p_max_players
    )
    returning * into new_session;

    insert into public.session_players (session_id, profile_id, name, rating, gender, status)
    values (new_session.id, uid, trim(p_organizer_name), p_organizer_rating, p_organizer_gender,
            public.next_player_status(new_session.id));

    first_result := coalesce(
      first_result, jsonb_build_object('sessionId', new_session.id, 'code', new_session.code)
    );
  end loop;

  return first_result;
end;
$$;

grant execute on function public.create_session(text, text, int, text, public.play_style, text, numeric, public.gender, public.session_visibility, uuid, public.event_type, timestamptz, int, int, text, int) to authenticated;

-- ── existing functions, now aware of sign-ups ─────────────────────────────────

create or replace function public.join_session_by_id(
  p_session uuid,
  p_name text default null,
  p_rating numeric default null,
  p_gender public.gender default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  target public.sessions;
  me public.profiles;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  select * into target from public.sessions where id = p_session;
  if not found then
    raise exception 'Session not found.' using errcode = 'no_data_found';
  end if;
  if public.session_is_over(target) then
    raise exception 'That session has already wrapped up.';
  end if;
  -- Group-only sessions require membership. A shared session code does not
  -- substitute for it.
  if target.visibility = 'group' and not public.is_group_member(target.group_id) then
    raise exception 'That session is private to its group.'
      using errcode = 'insufficient_privilege';
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_name), ''), name),
      rating = coalesce(p_rating, rating),
      gender = coalesce(p_gender, gender)
  where id = uid
  returning * into me;

  -- Fall back to the stored profile: joining from the directory has no form.
  insert into public.session_players (session_id, profile_id, name, rating, gender, status)
  values (target.id, uid, me.name, me.rating, me.gender,
          public.next_player_status(target.id))
  on conflict (session_id, profile_id) where profile_id is not null
  do update set last_active_at = now();

  return jsonb_build_object('sessionId', target.id);
end;
$$;

create or replace function public.join_session(
  p_code text,
  p_name text,
  p_rating numeric,
  p_gender public.gender default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  target public.sessions;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  select * into target from public.sessions where code = upper(trim(p_code));
  if not found then
    raise exception 'Session not found — double-check the code.'
      using errcode = 'no_data_found';
  end if;

  if public.session_is_over(target) then
    raise exception 'That session has already wrapped up.';
  end if;

  -- Knowing the code is not the same as being allowed in. Group-only sessions
  -- check membership even when the code is correct.
  if target.visibility = 'group' and not public.is_group_member(target.group_id) then
    raise exception 'That session is private to its group.'
      using errcode = 'insufficient_privilege';
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_name), ''), name),
      rating = coalesce(p_rating, rating),
      gender = coalesce(p_gender, gender)
  where id = uid;

  insert into public.session_players (session_id, profile_id, name, rating, gender, status)
  values (target.id, uid, trim(p_name), p_rating, p_gender,
          public.next_player_status(target.id))
  on conflict (session_id, profile_id) where profile_id is not null
  do update set
    name = excluded.name,
    rating = excluded.rating,
    gender = coalesce(excluded.gender, public.session_players.gender),
    last_active_at = now();

  return jsonb_build_object('sessionId', target.id);
end;
$$;

create or replace function public.get_session_directory() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  caller_plan public.account_plan := public.current_plan();
  live boolean := caller_plan in ('plus', 'pro');
  result jsonb;
begin
  with visible as (
    select s.*
    from public.sessions s
    where not public.session_is_over(s)
      and (
        s.visibility = 'public'
        or public.is_group_member(s.group_id)
        or s.organizer_id = uid
      )
  ),
  enriched as (
    select
      v.*,
      g.name as group_name,
      coalesce((select p.name from public.profiles p where p.id = v.organizer_id), 'Unknown')
        as organizer_name,
      exists (
        select 1 from public.session_players sp
        where sp.session_id = v.id and sp.profile_id = uid
      ) as is_member,
      exists (
        select 1 from public.session_players sp
        where sp.session_id = v.id and sp.profile_id = uid and sp.status = 'waitlisted'
      ) as is_waitlisted,
      (select count(*) from public.session_players sp
        where sp.session_id = v.id and sp.status <> 'waitlisted')::int as going,
      (select count(*) from public.games gm
        where gm.session_id = v.id and gm.status = 'active')::int as active_courts,
      (select count(*) from public.session_players sp
        where sp.session_id = v.id and sp.status = 'queued')::int as queued_players
    from visible v
    left join public.groups g on g.id = v.group_id
  )
  select jsonb_build_object(
    'plan', caller_plan,
    'canSeeLiveStatus', live,
    'parks', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'location', l.name,
          'physicalCourts', l.physical_courts,
          'sessionCount', (select count(*) from enriched e where e.location = l.name),
          'hasActivity', exists (select 1 from enriched e where e.location = l.name)
        ) order by l.sort_order
      )
      from public.locations l
    ), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'sessionId', e.id,
          'title', e.title,
          'description', e.description,
          'location', e.location,
          'playStyle', e.play_style,
          'eventType', e.event_type,
          'visibility', e.visibility,
          'groupId', e.group_id,
          'groupName', e.group_name,
          'organizerName', e.organizer_name,
          'createdAt', public.ts_ms(e.created_at),
          'startsAt', public.ts_ms(e.starts_at),
          'endsAt', public.ts_ms(e.ends_at),
          'isMember', e.is_member,
          'isWaitlisted', e.is_waitlisted,
          'maxPlayers', e.max_players,
          'isFull', coalesce(e.going >= e.max_players, false),
          -- Free before the start, when it's about planning. Once play begins a
          -- head count is live status, which is the paid half.
          'goingCount', case when e.starts_at > now() then e.going else null end,
          'isOrganizer', e.organizer_id = uid,
          -- Live counts are the paid half. Null for free accounts, and the UI
          -- renders that as a "See live status with Plus" hint.
          'activeCourts', case when live then e.active_courts else null end,
          'queuedPlayers', case when live then e.queued_players else null end
        ) order by e.starts_at, e.created_at
      )
      from enriched e
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

create or replace function public.get_session_board(p_session uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s public.sessions;
  result jsonb;
begin
  select * into s from public.sessions where id = p_session;
  if not found then
    return null;
  end if;

  -- Members always. Non-members only if Plus/Pro — this is what makes the
  -- "View →" button on the availability screen work for subscribers.
  if not (public.is_session_member(p_session) or public.is_pro()) then
    raise exception 'not authorized to view this session'
      using errcode = 'insufficient_privilege';
  end if;

  select jsonb_build_object(
    'session', jsonb_build_object(
      'id', s.id,
      'code', s.code,
      'title', s.title,
      'description', s.description,
      'organizerId', s.organizer_id,
      'courtCount', s.court_count,
      'location', s.location,
      'playStyle', s.play_style,
      'eventType', s.event_type,
      'startsAt', public.ts_ms(s.starts_at),
      'endsAt', public.ts_ms(s.ends_at),
      'maxPlayers', s.max_players,
      'createdAt', public.ts_ms(s.created_at),
      'releasedAt', public.ts_ms(s.released_at)
    ),
    'organizerName', coalesce(
      (select p.name from public.profiles p where p.id = s.organizer_id), 'Unknown'
    ),
    'queue', coalesce((
      select jsonb_agg(public.session_player_json(sp) order by sp.queued_at)
      from public.session_players sp
      where sp.session_id = p_session and sp.status = 'queued'
    ), '[]'::jsonb),
    'signedUp', coalesce((
      select jsonb_agg(public.session_player_json(sp) order by sp.joined_at)
      from public.session_players sp
      where sp.session_id = p_session and sp.status = 'signed_up'
    ), '[]'::jsonb),
    'waitlist', coalesce((
      select jsonb_agg(public.session_player_json(sp) order by sp.joined_at)
      from public.session_players sp
      where sp.session_id = p_session and sp.status = 'waitlisted'
    ), '[]'::jsonb),
    'courts', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'courtIndex', c.i,
          'game', (
            select public.game_json(g) from public.games g
            where g.session_id = p_session and g.status = 'active' and g.court_index = c.i
          )
        ) order by c.i
      )
      from generate_series(1, s.court_count) as c(i)
    ), '[]'::jsonb),
    'recentGames', coalesce((
      select jsonb_agg(public.game_json(g) order by g.ended_at desc)
      from (
        select * from public.games
        where session_id = p_session and status = 'finished'
        order by ended_at desc nulls last
        limit 10
      ) g
    ), '[]'::jsonb),
    'totalPlayers', (
      select count(*)::int from public.session_players
      where session_id = p_session and status <> 'waitlisted'
    ),
    'gamesPlayed', (
      select count(*)::int from public.games
      where session_id = p_session and status = 'finished'
    )
  ) into result;

  return result;
end;
$$;


-- ─── 20261229170000_facility_events.sql ──────────────────────────

-- Good Pickle — events at a business's own facility
--
-- sessions.location was a foreign key to the public parks. It is now the display
-- name of wherever the session is: a park (checked in create_session) or, when
-- facility_id is set, that facility. Note that renaming a park no longer renames
-- its sessions; update both.

alter table public.sessions
  drop constraint sessions_location_fkey,
  -- Removing a listing keeps its sessions, under the name they were created with.
  add column facility_id uuid references public.facilities(id) on delete set null;
create index sessions_facility_idx on public.sessions (facility_id);

drop function public.create_session(text, text, int, text, public.play_style, text, numeric, public.gender, public.session_visibility, uuid, public.event_type, timestamptz, int, int, text, int);

create or replace function public.create_session(
  p_title text,
  p_description text,
  p_court_count int,
  p_location text,
  p_play_style public.play_style,
  p_organizer_name text,
  p_organizer_rating numeric,
  p_organizer_gender public.gender default null,
  p_visibility public.session_visibility default 'public',
  p_group uuid default null,
  p_event_type public.event_type default 'open_play',
  p_starts_at timestamptz default null,      -- null = right now
  p_duration_minutes int default null,       -- null = open-ended
  p_repeat_weeks int default 1,              -- how many weekly sessions to create
  p_timezone text default 'America/New_York', -- so 6 PM stays 6 PM across DST
  p_max_players int default null,            -- null = no limit
  p_facility uuid default null               -- the caller's own; replaces p_location
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  new_session public.sessions;
  first_start timestamptz := coalesce(p_starts_at, now());
  this_start timestamptz;
  first_result jsonb;
  place text := p_location;
begin
  if uid is null then
    raise exception 'sign in required' using errcode = 'insufficient_privilege';
  end if;

  if not public.can_host(coalesce(p_event_type, 'open_play')) then
    if coalesce(p_event_type, 'open_play') in ('open_play', 'dupr') then
      raise exception 'Setting up sessions needs the Host plan.';
    end if;
    raise exception 'Setting up this type of event needs the Pro plan.';
  end if;

  -- You can only point a session at a group you actually belong to, otherwise a
  -- stranger could park a session inside someone else's roster.
  if p_group is not null and not public.is_group_member(p_group) then
    raise exception 'You are not a member of that group.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_visibility = 'group' and p_group is null then
    raise exception 'Pick a group for a group-only session.';
  end if;

  if p_facility is not null then
    select f.name into place from public.facilities f
    where f.id = p_facility and f.owner_id = uid and public.current_plan() = 'pro';
    if not found then
      raise exception 'You can only add events at your own facility.';
    end if;
  elsif not exists (select 1 from public.locations l where l.name = p_location) then
    raise exception 'Pick a court location.';
  end if;

  if first_start < now() - interval '15 minutes' then
    raise exception 'That start time has already passed.';
  end if;
  if first_start > now() + interval '1 year' then
    raise exception 'Sessions can be scheduled up to a year ahead.';
  end if;
  if p_duration_minutes is not null and p_duration_minutes not between 15 and 1440 then
    raise exception 'A session can last from 15 minutes to 24 hours.';
  end if;
  if coalesce(p_repeat_weeks, 1) not between 1 and 12 then
    raise exception 'Weekly sessions can repeat for up to 12 weeks.';
  end if;

  if p_max_players is not null and p_max_players not between 2 and 200 then
    raise exception 'A player limit can be from 2 to 200.';
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_organizer_name), ''), name),
      rating = coalesce(p_organizer_rating, rating),
      gender = coalesce(p_organizer_gender, gender)
  where id = uid;

  for week in 0 .. coalesce(p_repeat_weeks, 1) - 1 loop
    this_start := ((first_start at time zone p_timezone) + make_interval(weeks => week))
      at time zone p_timezone;

    insert into public.sessions (
      code, title, description, organizer_id, court_count, location, play_style,
      visibility, group_id, event_type, starts_at, ends_at, max_players, facility_id
    )
    values (
      public.generate_session_code(),
      trim(p_title),
      coalesce(trim(p_description), ''),
      uid,
      greatest(1, coalesce(p_court_count, 2)),
      place,
      coalesce(p_play_style, 'open_play'),
      coalesce(p_visibility, 'public'),
      p_group,
      coalesce(p_event_type, 'open_play'),
      this_start,
      this_start + make_interval(mins => p_duration_minutes),
      p_max_players,
      p_facility
    )
    returning * into new_session;

    insert into public.session_players (session_id, profile_id, name, rating, gender, status)
    values (new_session.id, uid, trim(p_organizer_name), p_organizer_rating, p_organizer_gender,
            public.next_player_status(new_session.id));

    first_result := coalesce(
      first_result, jsonb_build_object('sessionId', new_session.id, 'code', new_session.code)
    );
  end loop;

  return first_result;
end;
$$;

grant execute on function public.create_session(text, text, int, text, public.play_style, text, numeric, public.gender, public.session_visibility, uuid, public.event_type, timestamptz, int, int, text, int, uuid) to authenticated;

-- Renaming a facility renames its sessions too.
create or replace function public.save_facility(p_facility jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  fid uuid;
begin
  if auth.uid() is null or public.current_plan() <> 'pro' then
    raise exception 'Listing a facility needs the Pro plan.';
  end if;
  if jsonb_array_length(coalesce(p_facility -> 'schedule', '[]')) > 100 then
    raise exception 'That schedule is too long.';
  end if;

  -- Sessions are matched to parks by name, so a listing can't borrow one.
  if exists (
    select 1 from public.locations l where lower(l.name) = lower(trim(p_facility ->> 'name'))
  ) then
    raise exception 'That name belongs to a public park. Please use another.';
  end if;

  insert into public.facilities as f (
    owner_id, name, address, phone, website, description,
    indoor_courts, outdoor_courts, amenities
  )
  values (
    auth.uid(),
    trim(p_facility ->> 'name'),
    coalesce(trim(p_facility ->> 'address'), ''),
    coalesce(trim(p_facility ->> 'phone'), ''),
    coalesce(trim(p_facility ->> 'website'), ''),
    coalesce(trim(p_facility ->> 'description'), ''),
    coalesce((p_facility ->> 'indoorCourts')::int, 0),
    coalesce((p_facility ->> 'outdoorCourts')::int, 0),
    array(select jsonb_array_elements_text(coalesce(p_facility -> 'amenities', '[]')))
  )
  on conflict (owner_id) do update set
    name = excluded.name, address = excluded.address, phone = excluded.phone,
    website = excluded.website, description = excluded.description,
    indoor_courts = excluded.indoor_courts, outdoor_courts = excluded.outdoor_courts,
    amenities = excluded.amenities, updated_at = now()
  returning f.id into fid;

  update public.sessions set location = trim(p_facility ->> 'name')
  where facility_id = fid and location <> trim(p_facility ->> 'name');

  delete from public.facility_hours where facility_id = fid;
  insert into public.facility_hours (facility_id, day, starts_at, ends_at, activity)
  select fid, (h ->> 'day')::int, (h ->> 'startsAt')::time, (h ->> 'endsAt')::time,
         coalesce(trim(h ->> 'activity'), '')
  from jsonb_array_elements(coalesce(p_facility -> 'schedule', '[]')) h;
end;
$$;


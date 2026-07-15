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

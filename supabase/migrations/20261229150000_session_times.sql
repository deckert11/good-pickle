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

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

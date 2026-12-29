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

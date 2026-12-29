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

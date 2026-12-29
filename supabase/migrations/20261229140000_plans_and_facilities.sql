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

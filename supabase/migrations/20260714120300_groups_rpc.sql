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

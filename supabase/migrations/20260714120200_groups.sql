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

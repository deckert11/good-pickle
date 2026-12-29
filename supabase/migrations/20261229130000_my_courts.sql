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

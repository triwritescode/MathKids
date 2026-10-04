-- LabMatematika — profiles schema + RLS.
-- Run this in the Supabase SQL Editor (see SETUP.md).

-- 1. Profile table: one row per auth user.
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  first_name text not null default '',
  last_name text not null default '',
  -- Nullable so the signup trigger can create the row before onboarding. The
  -- check below makes birth_date mandatory *once onboarding_complete flips true*.
  birth_date date,
  onboarding_complete boolean not null default false,
  constraint birth_date_required_when_onboarded
    check (not onboarding_complete or birth_date is not null),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Row Level Security: a user can only see/edit their own row.
alter table public.profiles enable row level security;

drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
  on public.profiles for select
  using (auth.uid() = id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  with check (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- 3. Auto-create an empty profile row when a new auth user signs up.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, first_name, last_name)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'given_name', ''),
    coalesce(new.raw_user_meta_data ->> 'family_name', '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 4. Keep updated_at fresh on every update.
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_touch_updated_at on public.profiles;
create trigger profiles_touch_updated_at
  before update on public.profiles
  for each row execute function public.touch_updated_at();

-- ============================================================================
-- 5. Progress sync (offline-first outbox, src/state/sync.ts).
--
-- Design: row-level last-write-wins keyed by a DETERMINISTIC text `id`, so the
-- same fact on two devices maps to the same row (converges, idempotent). Additive
-- data (tiers passed, practiced days) is modeled as SEPARATE rows so the merge is
-- a natural UNION and nothing is ever lost. Every table carries updated_at +
-- deleted for change-tracking, plus own-rows RLS. See src/state/sync.ts.
-- ============================================================================

-- Helper: apply the shared own-rows RLS + updated_at trigger to a progress table.
-- (Written inline per table below — no dynamic SQL, to stay copy-paste friendly.)

-- 5a. Per-(user, skill) mastery.  id = '<uid>:<skillId>'
create table if not exists public.skill_mastery (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  lab text not null,
  skill_id text not null,
  mastery int not null default 0,
  attempts int not null default 0,
  last_practiced_at timestamptz,
  due_for_review timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted boolean not null default false
);

-- 5b. Per-(user, lab) meta: rank + placement.  id = '<uid>:<lab>'
create table if not exists public.lab_meta (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  lab text not null,
  rank text not null default '',
  placement_done boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted boolean not null default false
);

-- 5c. Tiers passed — one row per level so the merge is a union.  id = '<uid>:<lab>:<level>'
create table if not exists public.levels_passed (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  lab text not null,
  level int not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted boolean not null default false
);

-- 5d. Practiced days — one row per day so the merge is a union.  id = '<uid>:<day>'
-- Streak is derived locally from this union (computeStreak), never stored.
create table if not exists public.active_days (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted boolean not null default false
);

-- 5e. Per-user scalar stats (diamonds).  id = '<uid>'
create table if not exists public.user_stats (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  diamonds int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted boolean not null default false
);

-- 5f. Owned stickers — one row per sticker so the merge is a union.  id = '<uid>:<stickerId>'
-- Stickers are bought in Toko with diamonds; ownership syncs additively.
create table if not exists public.owned_stickers (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  sticker_id text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted boolean not null default false
);

-- RLS + updated_at trigger + realtime, for every progress table.
do $$
declare
  t text;
begin
  foreach t in array array['skill_mastery', 'lab_meta', 'levels_passed', 'active_days', 'user_stats', 'owned_stickers']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "%s_own_rows" on public.%I', t, t);
    execute format(
      'create policy "%s_own_rows" on public.%I for all using (auth.uid() = user_id) with check (auth.uid() = user_id)',
      t, t
    );
    execute format('create index if not exists %I on public.%I (user_id)', t || '_user_id_idx', t);
    execute format('drop trigger if exists %I on public.%I', t || '_touch_updated_at', t);
    execute format(
      'create trigger %I before update on public.%I for each row execute function public.touch_updated_at()',
      t || '_touch_updated_at', t
    );
  end loop;
end;
$$;

-- Enable realtime so a second device receives changes live. Guarded so re-running
-- the whole file doesn't error if a table is already in the publication.
do $$
declare
  t text;
begin
  foreach t in array array['skill_mastery', 'lab_meta', 'levels_passed', 'active_days', 'user_stats', 'owned_stickers']
  loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end;
$$;

-- ============================================================================
-- 5g. Question bank (shared, read-only content).
--
-- The curriculum is re-keyed from the authored CSV bank (curriculum/*.csv →
-- src/curriculum/bank.data.ts, the offline bundle). This table lets the bank be
-- UPDATED without an app release: clients pull rows changed since their last
-- watermark (updated_at) into an AsyncStorage cache that overlays the bundle
-- (src/curriculum/bank.ts). Content is global (not per-user): every signed-in or
-- anonymous client may READ it; writes go only through the service-role seed
-- script (scripts/seed-questions.mjs), never the app.
-- ============================================================================
create table if not exists public.questions (
  code text primary key,          -- stable CSV id, e.g. 'ADD0000000000001'
  skill_id text not null,         -- matches Skill.id in the app
  lab text not null,              -- 'add' | 'sub' | 'mul' | 'div'
  level int not null default 1,
  skill text not null,            -- CSV SKILL (the skill's display label)
  ordinal int not null default 1,
  prompt text not null,           -- display text, e.g. '0 ÷ 1'
  answer int not null,
  difficulty text not null check (difficulty in ('mudah', 'sedang', 'sulit')),
  explanation text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted boolean not null default false
);

create index if not exists questions_skill_id_idx on public.questions (skill_id);
create index if not exists questions_updated_at_idx on public.questions (updated_at);

drop trigger if exists questions_touch_updated_at on public.questions;
create trigger questions_touch_updated_at
  before update on public.questions
  for each row execute function public.touch_updated_at();

-- RLS: read-only to everyone (anon + authenticated); no client write policy, so
-- inserts/updates require the service role (the seed script).
alter table public.questions enable row level security;

drop policy if exists "questions_read_all" on public.questions;
create policy "questions_read_all"
  on public.questions for select
  using (true);

-- ============================================================================
-- 6. Friends (Add Friend feature).
--
-- Social/online feature — the first place a user reads *another* user's data.
-- Design principle: the own-rows RLS on `profiles`/`user_stats` stays untouched;
-- every cross-user read is funneled through a SECURITY DEFINER RPC that leaks
-- only whitelisted columns to a confirmed or pending friend. Friendship writes
-- go through RPCs too (no direct insert/update/delete grant on `friendships`),
-- so the request/accept consent rules are enforced server-side.
-- ============================================================================

-- 6a. Friend code on profiles — the shareable, privacy-safe identifier (no
-- searchable directory of children). 6 chars from an unambiguous alphabet
-- (no 0/O/1/I), e.g. 'K7QX9M'.
alter table public.profiles add column if not exists friend_code text unique;

create or replace function public.gen_friend_code()
returns text
language plpgsql
as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  code text;
  i int;
begin
  loop
    code := '';
    for i in 1..6 loop
      code := code || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    -- Collision is astronomically unlikely, but loop until the code is free.
    exit when not exists (select 1 from public.profiles where friend_code = code);
  end loop;
  return code;
end;
$$;

-- Assign a code to any existing profile that lacks one (one-time backfill).
update public.profiles set friend_code = public.gen_friend_code() where friend_code is null;

-- New users get a code at signup. Extends handle_new_user (§3) — kept as a
-- separate trigger so §3 stays copy-paste intact.
create or replace function public.assign_friend_code()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if new.friend_code is null then
    new.friend_code := public.gen_friend_code();
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_assign_friend_code on public.profiles;
create trigger profiles_assign_friend_code
  before insert on public.profiles
  for each row execute function public.assign_friend_code();

-- 6b. Friendships — one direction-bearing row per relationship.
create table if not exists public.friendships (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references auth.users (id) on delete cascade,
  addressee_id uuid not null references auth.users (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint no_self_friend check (requester_id <> addressee_id),
  constraint uniq_pair unique (requester_id, addressee_id)
);

create index if not exists friendships_addressee_idx on public.friendships (addressee_id, status);
create index if not exists friendships_requester_idx on public.friendships (requester_id, status);

drop trigger if exists friendships_touch_updated_at on public.friendships;
create trigger friendships_touch_updated_at
  before update on public.friendships
  for each row execute function public.touch_updated_at();

-- RLS: a user may SELECT rows they're part of. All writes go through the RPCs
-- below (SECURITY DEFINER), so no insert/update/delete policy is granted.
alter table public.friendships enable row level security;

drop policy if exists "friendships_select_involved" on public.friendships;
create policy "friendships_select_involved"
  on public.friendships for select
  using (auth.uid() = requester_id or auth.uid() = addressee_id);

-- 6c. RPCs. SECURITY DEFINER so they can resolve another user's code / read a
-- friend's whitelisted columns without opening `profiles` RLS.

-- Send a request by the target's friend code. Rejects self, unknown code, and
-- any pre-existing relationship in either direction. Returns the new row.
create or replace function public.send_friend_request(code text)
returns public.friendships
language plpgsql
security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  target uuid;
  existing public.friendships;
  created public.friendships;
begin
  if me is null then
    raise exception 'not_authenticated';
  end if;

  select id into target from public.profiles
    where friend_code = upper(trim(code));
  if target is null then
    raise exception 'code_not_found';
  end if;
  if target = me then
    raise exception 'cannot_add_self';
  end if;

  select * into existing from public.friendships
    where (requester_id = me and addressee_id = target)
       or (requester_id = target and addressee_id = me)
    limit 1;
  if existing.id is not null then
    if existing.status = 'accepted' then
      raise exception 'already_friends';
    else
      raise exception 'request_exists';
    end if;
  end if;

  insert into public.friendships (requester_id, addressee_id, status)
    values (me, target, 'pending')
    returning * into created;
  return created;
end;
$$;

-- Accept or reject an incoming request. Only the addressee of a pending row may
-- respond. Accept flips status; reject deletes the row.
create or replace function public.respond_friend_request(friendship_id uuid, accept boolean)
returns void
language plpgsql
security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  fr public.friendships;
begin
  select * into fr from public.friendships where id = friendship_id;
  if fr.id is null then
    raise exception 'not_found';
  end if;
  if fr.addressee_id <> me then
    raise exception 'not_addressee';
  end if;
  if fr.status <> 'pending' then
    raise exception 'not_pending';
  end if;

  if accept then
    update public.friendships set status = 'accepted' where id = friendship_id;
  else
    delete from public.friendships where id = friendship_id;
  end if;
end;
$$;

-- Remove a friend or cancel a pending request. Either party may call it.
create or replace function public.remove_friend(friendship_id uuid)
returns void
language plpgsql
security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  fr public.friendships;
begin
  select * into fr from public.friendships where id = friendship_id;
  if fr.id is null then
    return; -- idempotent: already gone
  end if;
  if fr.requester_id <> me and fr.addressee_id <> me then
    raise exception 'not_involved';
  end if;
  delete from public.friendships where id = friendship_id;
end;
$$;

-- Accepted friends with the minimal profile a friend may see + social stats.
-- The ONLY cross-user profile read path. Future leaderboard reuses this shape.
create or replace function public.list_friends()
returns table (
  friendship_id uuid,
  friend_id uuid,
  first_name text,
  last_name text,
  friend_code text,
  diamonds int,
  since timestamptz
)
language sql
security definer set search_path = public
as $$
  select
    f.id,
    p.id,
    p.first_name,
    p.last_name,
    p.friend_code,
    coalesce(s.diamonds, 0),
    f.updated_at
  from public.friendships f
  join public.profiles p
    on p.id = case when f.requester_id = auth.uid() then f.addressee_id else f.requester_id end
  left join public.user_stats s on s.user_id = p.id
  where f.status = 'accepted'
    and (f.requester_id = auth.uid() or f.addressee_id = auth.uid())
  order by p.first_name;
$$;

-- Pending requests, both directions, with the other party's name. `direction`
-- is 'incoming' (I must respond) or 'outgoing' (awaiting their response).
create or replace function public.list_pending()
returns table (
  friendship_id uuid,
  user_id uuid,
  first_name text,
  last_name text,
  friend_code text,
  direction text,
  created_at timestamptz
)
language sql
security definer set search_path = public
as $$
  select
    f.id,
    p.id,
    p.first_name,
    p.last_name,
    p.friend_code,
    case when f.addressee_id = auth.uid() then 'incoming' else 'outgoing' end,
    f.created_at
  from public.friendships f
  join public.profiles p
    on p.id = case when f.requester_id = auth.uid() then f.addressee_id else f.requester_id end
  where f.status = 'pending'
    and (f.requester_id = auth.uid() or f.addressee_id = auth.uid())
  order by f.created_at desc;
$$;

-- Realtime on friendships so a second device sees a request / acceptance live.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'friendships'
  ) then
    alter publication supabase_realtime add table public.friendships;
  end if;
end;
$$;

-- ============================================================================
-- 7. Runtunan Teman (shared Friend Streak, Duolingo-style).
--
-- No new tables: a friend streak is DERIVED, exactly like the solo streak
-- (progress.ts computeStreak derives from active_days, never stores a counter).
-- The shared streak is the intersection of two friends' active_days — the run
-- of consecutive days BOTH practiced, ending today or yesterday (UTC, matching
-- the solo-streak grace rule).
--
-- Computed on demand in a SECURITY DEFINER RPC so a user may read only the
-- intersection with an *accepted* friend (own-rows RLS on active_days stays
-- intact — the RPC never exposes a friend's non-shared days).
-- ============================================================================

create or replace function public.friend_streaks()
returns table (
  friend_id uuid,
  streak int,
  shared_today boolean
)
language plpgsql
security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  today date := (now() at time zone 'utc')::date;
begin
  return query
  with my_friends as (
    select case when f.requester_id = me then f.addressee_id else f.requester_id end as fid
    from public.friendships f
    where f.status = 'accepted'
      and (f.requester_id = me or f.addressee_id = me)
  ),
  -- Days both parties were active (intersection).
  shared as (
    select fr.fid, a.day
    from my_friends fr
    join public.active_days a on a.user_id = me and not a.deleted
    join public.active_days b
      on b.user_id = fr.fid and b.day = a.day and not b.deleted
  ),
  -- Gaps-and-islands: consecutive days share (day - row_number) as a group key.
  islands as (
    select fid, day,
           day - (row_number() over (partition by fid order by day))::int as grp
    from shared
  ),
  runs as (
    select fid, count(*)::int as len, max(day) as last_day
    from islands
    group by fid, grp
  )
  select
    fr.fid,
    -- The run ending today or yesterday, else 0.
    coalesce((
      select r.len from runs r
      where r.fid = fr.fid and r.last_day in (today, today - 1)
      order by r.last_day desc
      limit 1
    ), 0) as streak,
    exists (select 1 from shared s where s.fid = fr.fid and s.day = today) as shared_today
  from my_friends fr;
end;
$$;

-- ============================================================================
-- 8. Security hardening — verbatim copy of
-- migrations/20261004120000_security_hardening.sql (keep the two in sync).
-- ============================================================================

-- Security hardening (2026-10 audit). Idempotent: safe to re-run, and mirrored
-- verbatim at the end of supabase/schema.sql (§8).
--
--  1. Progress row ids must belong to their owner. Ids are client-chosen text
--     ('<uid>:<fact>') and RLS only checked user_id, so a user who learned
--     another user's uid could pre-insert '<victimUid>:<fact>' under their own
--     user_id; the victim's later upsert then hit an RLS-blocked UPDATE and
--     their sync stalled. A CHECK ties the id prefix to user_id.
--  2. Sanity CHECKs on client-written values (mastery 0..100, counts >= 0).
--  3. Diamonds: monotonic `diamonds_earned` (the balance is derived client-side
--     as earned − price of owned stickers, so spending converges across
--     devices). Server keeps earned monotonic and mastery last-write-wins so a
--     stale outbox replay can never roll a row back.
--  4. Friend RPCs: explicit NULL-auth checks (`<>` against NULL never raised),
--     EXECUTE revoked from anon/public, outgoing requests no longer reveal the
--     addressee's name or uid before they accept, and request attempts are
--     rate limited (friend codes are guessable by brute force otherwise).
--  5. friend_code is server-assigned only: clients may no longer write it.
--  6. Friend codes come from a CSPRNG (gen_random_uuid) instead of random().
--  7. Progress tables leave the realtime publication (nothing subscribes, and
--     DELETE events are broadcast without RLS filtering).
--  8. delete_my_account(): in-app account + data deletion (Play Store policy,
--     children's personal data).

-- ── 1 + 2. Ownership + sanity constraints on progress tables ────────────────
-- NOT VALID first so the constraint applies to new writes immediately, then
-- repair/remove existing offenders, then VALIDATE.
do $$
declare
  t text;
begin
  foreach t in array array['skill_mastery', 'lab_meta', 'levels_passed', 'active_days', 'user_stats', 'owned_stickers']
  loop
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_id_owner');
    execute format(
      'alter table public.%I add constraint %I check (split_part(id, '':'', 1) = user_id::text) not valid',
      t, t || '_id_owner'
    );
    -- Squatted rows (id prefix ≠ owner) are never legitimate: drop them.
    execute format('delete from public.%I where split_part(id, '':'', 1) <> user_id::text', t);
    execute format('alter table public.%I validate constraint %I', t, t || '_id_owner');
  end loop;
end;
$$;

update public.skill_mastery
  set mastery = least(greatest(mastery, 0), 100), attempts = greatest(attempts, 0)
  where mastery not between 0 and 100 or attempts < 0;
alter table public.skill_mastery drop constraint if exists skill_mastery_mastery_range;
alter table public.skill_mastery add constraint skill_mastery_mastery_range check (mastery between 0 and 100);
alter table public.skill_mastery drop constraint if exists skill_mastery_attempts_nonneg;
alter table public.skill_mastery add constraint skill_mastery_attempts_nonneg check (attempts >= 0);

delete from public.levels_passed where level < 1;
alter table public.levels_passed drop constraint if exists levels_passed_level_positive;
alter table public.levels_passed add constraint levels_passed_level_positive check (level >= 1);

-- ── 3. Diamonds: monotonic earned counter + server-side merge guards ────────
alter table public.user_stats add column if not exists diamonds_earned int not null default 0;

update public.user_stats set diamonds = 0 where diamonds < 0;
alter table public.user_stats drop constraint if exists user_stats_diamonds_nonneg;
alter table public.user_stats add constraint user_stats_diamonds_nonneg check (diamonds >= 0);
alter table public.user_stats drop constraint if exists user_stats_earned_nonneg;
alter table public.user_stats add constraint user_stats_earned_nonneg check (diamonds_earned >= 0);

-- Earned only ever grows: a stale device replaying an older total can't shrink it.
create or replace function public.guard_user_stats()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.diamonds_earned := greatest(new.diamonds_earned, old.diamonds_earned);
  return new;
end;
$$;

drop trigger if exists user_stats_guard on public.user_stats;
create trigger user_stats_guard
  before update on public.user_stats
  for each row execute function public.guard_user_stats();

-- Mastery is last-write-wins by last_practiced_at; attempts only grow. Mirrors
-- the client merge (progress.ts mergeRemote) so an outbox flushed late (e.g.
-- after an offline sign-out) can't overwrite newer practice from another device.
create or replace function public.guard_skill_mastery()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.attempts := greatest(new.attempts, old.attempts);
  if old.last_practiced_at is not null
     and (new.last_practiced_at is null or new.last_practiced_at < old.last_practiced_at) then
    new.mastery := old.mastery;
    new.last_practiced_at := old.last_practiced_at;
    new.due_for_review := old.due_for_review;
  end if;
  return new;
end;
$$;

drop trigger if exists skill_mastery_guard on public.skill_mastery;
create trigger skill_mastery_guard
  before update on public.skill_mastery
  for each row execute function public.guard_skill_mastery();

-- ── 6. CSPRNG friend codes ──────────────────────────────────────────────────
-- 6 chars from a 32-symbol alphabet. Bytes 0..5 of a v4 UUID are fully random
-- (version/variant bits live in bytes 6 and 8) and 256 % 32 = 0, so `byte % 32`
-- is uniform.
create or replace function public.gen_friend_code()
returns text
language plpgsql
set search_path = public, pg_temp
as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  code text;
  bytes bytea;
  i int;
begin
  loop
    bytes := uuid_send(gen_random_uuid());
    code := '';
    for i in 0..5 loop
      code := code || substr(alphabet, 1 + (get_byte(bytes, i) % 32), 1);
    end loop;
    exit when not exists (select 1 from public.profiles where friend_code = code);
  end loop;
  return code;
end;
$$;

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ── 5. Clients may write only their own profile fields, never friend_code ───
revoke all on public.profiles from anon;
revoke insert, update on public.profiles from authenticated;
grant insert (id, first_name, last_name, birth_date, onboarding_complete) on public.profiles to authenticated;
grant update (id, first_name, last_name, birth_date, onboarding_complete) on public.profiles to authenticated;

-- Per-user tables are never anon-accessible (RLS already returns nothing; this
-- removes the surface entirely).
revoke all on public.skill_mastery, public.lab_meta, public.levels_passed,
  public.active_days, public.user_stats, public.owned_stickers, public.friendships
  from anon;

-- ── 4. Friend request rate limiting ─────────────────────────────────────────
-- One row per send_friend_request call. Only SECURITY DEFINER code touches it.
create table if not exists public.friend_request_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now()
);
create index if not exists friend_request_attempts_user_at_idx
  on public.friend_request_attempts (user_id, at);
alter table public.friend_request_attempts enable row level security;
revoke all on public.friend_request_attempts from anon, authenticated;

-- An unknown code now RETURNS NULL instead of raising, so the attempt row
-- commits and counts toward the limit (a raise would roll it back, leaving
-- guesses unmetered). The client maps a null result to "code not found".
create or replace function public.send_friend_request(code text)
returns public.friendships
language plpgsql
security definer set search_path = public, pg_temp
as $$
declare
  me uuid := auth.uid();
  target uuid;
  existing public.friendships;
  created public.friendships;
begin
  if me is null then
    raise exception 'not_authenticated';
  end if;

  delete from public.friend_request_attempts
    where user_id = me and at < now() - interval '1 day';
  insert into public.friend_request_attempts (user_id) values (me);
  if (select count(*) from public.friend_request_attempts
        where user_id = me and at > now() - interval '1 hour') > 20 then
    raise exception 'rate_limited';
  end if;

  select id into target from public.profiles
    where friend_code = upper(trim(code));
  if target is null then
    return null;
  end if;
  if target = me then
    raise exception 'cannot_add_self';
  end if;

  select * into existing from public.friendships
    where (requester_id = me and addressee_id = target)
       or (requester_id = target and addressee_id = me)
    limit 1;
  if existing.id is not null then
    if existing.status = 'accepted' then
      raise exception 'already_friends';
    else
      raise exception 'request_exists';
    end if;
  end if;

  insert into public.friendships (requester_id, addressee_id, status)
    values (me, target, 'pending')
    returning * into created;
  return created;
end;
$$;

create or replace function public.respond_friend_request(friendship_id uuid, accept boolean)
returns void
language plpgsql
security definer set search_path = public, pg_temp
as $$
declare
  me uuid := auth.uid();
  fr public.friendships;
begin
  if me is null then
    raise exception 'not_authenticated';
  end if;
  select * into fr from public.friendships where id = friendship_id;
  if fr.id is null then
    raise exception 'not_found';
  end if;
  if fr.addressee_id is distinct from me then
    raise exception 'not_addressee';
  end if;
  if fr.status <> 'pending' then
    raise exception 'not_pending';
  end if;

  if accept then
    update public.friendships set status = 'accepted' where id = friendship_id;
  else
    delete from public.friendships where id = friendship_id;
  end if;
end;
$$;

create or replace function public.remove_friend(friendship_id uuid)
returns void
language plpgsql
security definer set search_path = public, pg_temp
as $$
declare
  me uuid := auth.uid();
  fr public.friendships;
begin
  if me is null then
    raise exception 'not_authenticated';
  end if;
  select * into fr from public.friendships where id = friendship_id;
  if fr.id is null then
    return; -- idempotent: already gone
  end if;
  if fr.requester_id is distinct from me and fr.addressee_id is distinct from me then
    raise exception 'not_involved';
  end if;
  delete from public.friendships where id = friendship_id;
end;
$$;

-- Outgoing requests reveal only the code the requester typed — the addressee's
-- name and uid stay private until they accept. Incoming requests still show the
-- requester's name (they chose to reach out).
create or replace function public.list_pending()
returns table (
  friendship_id uuid,
  user_id uuid,
  first_name text,
  last_name text,
  friend_code text,
  direction text,
  created_at timestamptz
)
language sql
security definer set search_path = public, pg_temp
as $$
  select
    f.id,
    case when f.addressee_id = auth.uid() then p.id end,
    case when f.addressee_id = auth.uid() then p.first_name else '' end,
    case when f.addressee_id = auth.uid() then p.last_name else '' end,
    p.friend_code,
    case when f.addressee_id = auth.uid() then 'incoming' else 'outgoing' end,
    f.created_at
  from public.friendships f
  join public.profiles p
    on p.id = case when f.requester_id = auth.uid() then f.addressee_id else f.requester_id end
  where f.status = 'pending'
    and (f.requester_id = auth.uid() or f.addressee_id = auth.uid())
  order by f.created_at desc;
$$;

-- ── 8. In-app account deletion ──────────────────────────────────────────────
-- Deleting the auth user cascades to profiles, every progress table,
-- friendships and friend_request_attempts (all `on delete cascade`).
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer set search_path = public, pg_temp
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'not_authenticated';
  end if;
  delete from auth.users where id = me;
end;
$$;

-- ── 4. EXECUTE grants ───────────────────────────────────────────────────────
-- Postgres grants EXECUTE to PUBLIC by default (and Supabase re-grants to anon).
-- Client RPCs: authenticated only. Internal/trigger functions: nobody.
revoke execute on function
  public.send_friend_request(text),
  public.respond_friend_request(uuid, boolean),
  public.remove_friend(uuid),
  public.list_friends(),
  public.list_pending(),
  public.friend_streaks(),
  public.delete_my_account()
  from public, anon;
grant execute on function
  public.send_friend_request(text),
  public.respond_friend_request(uuid, boolean),
  public.remove_friend(uuid),
  public.list_friends(),
  public.list_pending(),
  public.friend_streaks(),
  public.delete_my_account()
  to authenticated;

revoke execute on function
  public.gen_friend_code(),
  public.handle_new_user(),
  public.assign_friend_code(),
  public.touch_updated_at(),
  public.guard_user_stats(),
  public.guard_skill_mastery()
  from public, anon, authenticated;

-- ── 7. Drop unused progress tables from realtime ────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array['skill_mastery', 'lab_meta', 'levels_passed', 'active_days', 'user_stats', 'owned_stickers']
  loop
    if exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime drop table public.%I', t);
    end if;
  end loop;
end;
$$;

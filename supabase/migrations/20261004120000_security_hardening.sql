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

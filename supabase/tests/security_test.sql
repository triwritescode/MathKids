-- Security regression tests for migrations/20261004120000_security_hardening.sql.
-- Run against a database with all migrations applied (everything is rolled back):
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/security_test.sql
-- Each block raises on failure and prints `ok: …` on success.

begin;

-- Fixtures (as the migration owner). A sends requests, B receives them.
insert into auth.users (id, email) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a@test.local'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'b@test.local');
update public.profiles set first_name = 'Budi', last_name = 'Santoso', friend_code = 'BBBBBB'
  where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

do $$ begin
  if (select count(*) from public.profiles where friend_code ~ '^[A-HJ-NP-Z2-9]{6}$') <> 2 then
    raise exception 'FAIL friend codes: expected 2 well-formed codes';
  end if;
  raise notice 'ok: friend codes assigned';
end $$;

-- ── anon ────────────────────────────────────────────────────────────────────
set local role anon;

do $$ begin
  perform public.remove_friend(gen_random_uuid());
  raise exception 'FAIL anon: remove_friend executed';
exception when insufficient_privilege then
  raise notice 'ok: anon cannot call friend RPCs';
end $$;

do $$ begin
  perform 1 from public.skill_mastery;
  raise exception 'FAIL anon: skill_mastery readable';
exception when insufficient_privilege then
  raise notice 'ok: anon has no access to progress tables';
end $$;

-- ── user A ──────────────────────────────────────────────────────────────────
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"authenticated"}', true),
       set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true); -- older auth.uid() reads this

do $$ begin
  insert into public.active_days (id, user_id, day)
    values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb:2026-10-05', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2026-10-05');
  raise exception 'FAIL squat: inserted a row under another user''s id';
exception when check_violation then
  raise notice 'ok: row id must match owner';
end $$;

do $$ begin
  insert into public.skill_mastery (id, user_id, lab, skill_id, mastery)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:x', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'add', 'x', 500);
  raise exception 'FAIL mastery range: 500 accepted';
exception when check_violation then
  raise notice 'ok: mastery capped at 100';
end $$;

do $$ begin
  update public.profiles set friend_code = 'VANITY' where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  raise exception 'FAIL friend_code: client rewrote it';
exception when insufficient_privilege then
  raise notice 'ok: friend_code is server-assigned only';
end $$;

-- Profile upsert (the onboarding write path) still works.
insert into public.profiles (id, first_name, last_name, birth_date, onboarding_complete)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Ani', 'Wijaya', '2017-01-01', true)
  on conflict (id) do update set first_name = excluded.first_name, last_name = excluded.last_name,
    birth_date = excluded.birth_date, onboarding_complete = excluded.onboarding_complete;

-- Diamonds earned never shrinks.
insert into public.user_stats (id, user_id, diamonds, diamonds_earned)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 80, 100);
insert into public.user_stats (id, user_id, diamonds, diamonds_earned)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 30, 50)
  on conflict (id) do update set diamonds = excluded.diamonds, diamonds_earned = excluded.diamonds_earned;
do $$ begin
  if (select diamonds_earned from public.user_stats where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') <> 100 then
    raise exception 'FAIL earned: stale write shrank diamonds_earned';
  end if;
  raise notice 'ok: diamonds_earned is monotonic';
end $$;

-- Stale mastery replay is ignored; attempts only grow.
insert into public.skill_mastery (id, user_id, lab, skill_id, mastery, attempts, last_practiced_at)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:s', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'add', 's', 90, 20, '2026-10-04T10:00:00Z');
insert into public.skill_mastery (id, user_id, lab, skill_id, mastery, attempts, last_practiced_at)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:s', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'add', 's', 10, 5, '2026-10-01T10:00:00Z')
  on conflict (id) do update set mastery = excluded.mastery, attempts = excluded.attempts,
    last_practiced_at = excluded.last_practiced_at;
do $$ begin
  if (select (mastery, attempts) from public.skill_mastery where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:s') <> (90, 20) then
    raise exception 'FAIL mastery LWW: stale replay overwrote newer row';
  end if;
  raise notice 'ok: mastery is last-write-wins server-side';
end $$;

-- Unknown code → NULL (not an exception), so the attempt is metered.
do $$ declare r public.friendships; begin
  r := public.send_friend_request('ZZZZZZ');
  if r.id is not null then raise exception 'FAIL unknown code returned a row'; end if;
  raise notice 'ok: unknown code returns null';
end $$;

-- Real request: outgoing pending row hides the addressee's identity.
select public.send_friend_request('bbbbbb');
do $$ declare p record; begin
  select * into p from public.list_pending();
  if p.direction <> 'outgoing' or p.user_id is not null or p.first_name <> '' or p.last_name <> '' then
    raise exception 'FAIL list_pending leaks addressee: % % %', p.user_id, p.first_name, p.last_name;
  end if;
  if p.friend_code <> 'BBBBBB' then raise exception 'FAIL list_pending: code missing'; end if;
  raise notice 'ok: outgoing request hides name + uid';
end $$;

-- Requester cannot accept their own outgoing request.
do $$ begin
  perform public.respond_friend_request((select friendship_id from public.list_pending()), true);
  raise exception 'FAIL respond: requester accepted own request';
exception when raise_exception then
  if sqlerrm <> 'not_addressee' then raise; end if;
  raise notice 'ok: only the addressee may respond';
end $$;

-- Rate limit: 2 attempts so far; the 21st in an hour is rejected.
do $$ declare i int; begin
  for i in 1..18 loop perform public.send_friend_request('ZZZZZZ'); end loop;
  begin
    perform public.send_friend_request('ZZZZZZ');
    raise exception 'FAIL rate limit: 21st attempt allowed';
  exception when raise_exception then
    if sqlerrm <> 'rate_limited' then raise; end if;
  end;
  raise notice 'ok: friend requests rate limited';
end $$;

-- ── user B ──────────────────────────────────────────────────────────────────
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","role":"authenticated"}', true),
       set_config('request.jwt.claim.sub', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true); -- older auth.uid() reads this

do $$ declare p record; begin
  select * into p from public.list_pending();
  if p.direction <> 'incoming' or p.first_name <> 'Ani' then
    raise exception 'FAIL incoming request should show requester name';
  end if;
  perform public.respond_friend_request(p.friendship_id, true);
  if (select count(*) from public.list_friends()) <> 1 then raise exception 'FAIL accept'; end if;
  raise notice 'ok: addressee sees requester + accepts';
end $$;

-- ── account deletion (user A) ───────────────────────────────────────────────
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"authenticated"}', true),
       set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true); -- older auth.uid() reads this
select public.delete_my_account();
reset role;
do $$ begin
  if exists (select 1 from auth.users where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
     or exists (select 1 from public.profiles where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
     or exists (select 1 from public.skill_mastery where user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
     or exists (select 1 from public.user_stats where user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
     or exists (select 1 from public.friendships where requester_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
     or exists (select 1 from public.friend_request_attempts where user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') then
    raise exception 'FAIL delete_my_account left data behind';
  end if;
  raise notice 'ok: delete_my_account removes all user data';
end $$;

rollback;

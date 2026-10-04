-- Admin: delete one user and ALL their data (Supabase SQL Editor, service role).
-- Users can also do this themselves in-app (Pengguna → Hapus Akun), which calls
-- public.delete_my_account(). Deleting the auth user cascades to profiles,
-- every progress table, owned_stickers, friendships and friend_request_attempts.
--
-- Replace the placeholder with the user's auth uid before running.
delete from auth.users where id = '00000000-0000-0000-0000-000000000000';

-- =====================================================================
-- NoteGoat — Activity Log: nobody in the app can delete log entries.
-- HIPAA audit trail: views, downloads, prints and sign-ins are logged, and
-- the log must be tamper-resistant.
--
-- NOT APPLIED YET. Apply by hand (Supabase SQL editor) after this PR is
-- approved. Safe to re-run.
--
--   1. Drops the policy that let office admins delete log rows.
--   2. Removes the DELETE / UPDATE / TRUNCATE grants from signed-in users.
--      (TRUNCATE ignores row-level security, so the grant matters too.)
--   3. Blocks UPDATE and DELETE for every role except the database owner /
--      service role, as a backstop against future policies or grants.
--
-- The app no longer has a "Clear Log" button or the auto-delete sweep.
-- =====================================================================

drop policy if exists "audit_delete_admin" on public.audit_log;

revoke delete, update, truncate on table public.audit_log from authenticated;
revoke delete, update, truncate on table public.audit_log from anon;

create or replace function public.audit_log_block_change()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Activity log entries cannot be changed or deleted.';
end;
$$;

drop trigger if exists audit_log_no_update_delete on public.audit_log;
create trigger audit_log_no_update_delete
  before update or delete on public.audit_log
  for each row execute function public.audit_log_block_change();

drop trigger if exists audit_log_no_truncate on public.audit_log;
create trigger audit_log_no_truncate
  before truncate on public.audit_log
  for each statement execute function public.audit_log_block_change();

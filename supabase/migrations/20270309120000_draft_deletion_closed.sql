-- `delete_draft_team` erased a space at once, past the week 20270309100000 gives every deleted space.
-- No screen has called it since v1.8.1 (a tab older than that is refused and erases nothing). The
-- door is closed, the function stays for a rollback.

begin;

revoke all on function public.delete_draft_team(uuid) from public, anon, authenticated, service_role;

commit;

# Rollback notes

## 20270427100000 — what a content manager does not write

No web and no edge function asks for it: either may go out before or after.

To take it out: `supabase/rollback/20270427100000_content_manager_writes.sql` with
`psql -v ON_ERROR_STOP=1`, **before** 20270422105000 and 20270422100000: they drop what its conditions ask,
and the second stops with `CONTENT_MANAGER_CHECK_LEFT` if one is still there. No row is changed. A content
manager then reaches again the writes that the triggers of the role do not stand on: a bulk launch,
spending, runs, tags and 2FA keys of ad accounts, the names of launches.

The file stops, changing nothing, if a line of its own is gone from one of the functions. The migration can
be applied again after it.

## 20270424120000 — the levels of a re-stitch: the team's files, the space's, one's own

The web and the edge function `space-storage` of before go out first: the new ones ask for functions
that this takes away.

To take it out: `supabase/rollback/20270424120000_team_restitch_pools.sql` with
`psql -v ON_ERROR_STOP=1`, **before** 20270423110000, 20270423100000, 20270422120000 and 20270422110000:
it was laid on functions of theirs. The team's lists, what each person chose («only mine», «with the
shared», «only the shared») and what they switched off are deleted with their tables; the files themselves,
the lists of the spaces and of the people stay. Everybody draws again by their settings alone: their own
settings, their own files; the owner's settings, the space's files. Launches and catalogs made ready with a
picture of the team keep it. One that has drawn such a picture and has not fetched it is refused the file,
so let the queue of re-stitches run dry first. A catalog whose files are others after it is made over at its
next round.

The file stops, changing nothing, if a line of its own is gone from one of the functions. The migration can
be applied again after it, and starts with no team list and no choice.

## 20270421140000 — an erased catalog takes its growth

Run
`supabase/rollback/20270421140000_an_erased_catalog_takes_its_growth.sql` with
`psql -v ON_ERROR_STOP=1`. It puts back the body of `20261226330000`: an R2 catalog that got «add
products» stays in the trash again. What was erased meanwhile does not come back.

## 20270421130000 — the watchdog asks the author's program

One function of the recovery watchdog changed and one added, no data. To take it back, run
`supabase/rollback/20270421130000_vady_the_watchdog_asks_the_author.sql` with
`psql -v ON_ERROR_STOP=1`: the program of any member of the space is a witness again.

## 20270421120000 — a dropped line is not a failure

One check of Vady changed, no data. To take it back, run
`supabase/rollback/20270421120000_vady_a_dropped_line_is_not_a_failure.sql` with
`psql -v ON_ERROR_STOP=1`: the lost reads of the task board are counted by events once more. The edge
function `vady` works with either.

## 20270423110000 — the shares of a team

To let the days of the joined spaces go by, and not stand, leave the database:
`update private.billing_settings set crew_days_stand = false`. It counts from that day: the days that
stood until then are given back by the same statement, and those after it go by. Back to `true`: the
days that went by stay gone.

To take it out: `supabase/rollback/20270423110000_team_shares.sql` with `psql -v ON_ERROR_STOP=1`,
**before** 20270423100000, 20270422120000 and 20270422110000, in this order. Every joined space goes back
to its own plan first, with the days it stood (given to the old Drive space, where the plan lies there); one that had no plan, or whose plan was over, is closed
again. The spaces stay in the team, only without a share of it. The file stops, changing nothing, if a
line of its own is gone from one of the functions. The migration can be applied again after it, and
the shares then begin anew.

## 20270423100000 — the Team plan tried out without money

To stop it, leave the database: `select public.admin_set_billing_trial(false)` as a Soty administrator
ends every trial, and each space has the plan of before with the days it had left. Nobody else saw it.

To take it out: `supabase/rollback/20270423100000_team_tariff_trial.sql` with
`psql -v ON_ERROR_STOP=1`. It ends the trials first, by the same function, and then takes its own lines
out of the payment functions; it stops, changing nothing, if one of them is gone. The column
`private.billing_invoices.trial` stays: without the mark those invoices would read as sales. The
migration can be applied again after it.

What stays of the history: the events of `public.space_tariff_events` with `trial` or `stoodDays`. The
functions of before take them for days given or taken by hand, so what is left of a recorded payment may
read lower for those spaces. Nobody is asked for money while payments are closed; look at those plans by
hand before payments are opened without this migration.

Before payments open for everybody: end the trial first (`admin_set_billing_trial(false)`) and empty the
list, or a person on it goes on «paying» without money. From that day the plan of every head on «Team»,
one given by hand too, is shared with the spaces already on the team.

## 20270422105000 — a content manager is not told of accounts and launches

Only reads changed. `supabase/rollback/20270422105000_content_manager_reads.sql` with
`psql -v ON_ERROR_STOP=1` answers them like any editor again; what they write stays refused. A later
migration that replaced one of these functions whole is no obstacle: the file takes out its own lines
and stops, changing nothing, if one is left.

## 20270422100000 — the content manager

An editor with `duty = 'content'`. To stop giving the role, leave the database and take the web back:
every older site reads such a person as an editor, and the database still keeps them out of accounts
and launches.

To take it out: `supabase/rollback/20270422100000_content_manager.sql` with `psql -v ON_ERROR_STOP=1`,
after 20270422110000 and 20270422105000. Whoever has the role becomes a **viewer**, not an editor: an
editor would reach what they were never given. Write the list down first, to give the rights by hand:

```sql
select team_id, user_id from public.team_members where duty = 'content' and status = 'active';
```

## 20270421110000 — a public copy nobody needs is not unfinished work

One check of Vady changed, no data. To take it back, run
`supabase/rollback/20270421110000_vady_a_copy_nobody_needs_is_not_work.sql` with
`psql -v ON_ERROR_STOP=1`: every failed copy of the last 24 hours is a finding once more. The edge
function `vady` works with either.

## 20270421100000 — the trash can keep a day

Laid, it changes no term: `private.space_trash_day_since()` is `infinity` and everything has seven days.
The one day begins with `supabase/switch/20270421100000_the_trash_keeps_a_day_on.sql`, run by hand right
after the web that says «1 day» is promoted; `..._off.sql` beside it takes that back. No migration does
it, so a database built anew has seven days until the switch is run there too.

To take the one day back, `..._off.sql` is enough: everything in the trash has seven days again, also what
was deleted while it had one. What was erased meanwhile is not put back. The web may stay: the trash shows
the date the server gives. Switched on again, it takes a new moment, and what was deleted before it keeps
seven days.

To take the migration itself back: `supabase/rollback/20270421100000_the_trash_keeps_a_day.sql` with
`psql -v ON_ERROR_STOP=1`. This one goes back before 20270420100000 and 20270411110000.

## 20270420100000 — everybody sees what the space holds

Only reads changed: nothing is stored, so nothing is put back. Run
`supabase/rollback/20270420_everyone_sees_what_the_space_holds.sql` and nobody is told what lies in
the trash, a share is told nothing of the space, and the storage list of «Trash» is empty again
(20270411110000 takes a deleted thing out of the ledger that list reads). The web of this build works
on both: without `trashBytes` and `space` it leaves those lines out, and without `delete_after` it
counts seven days from the deletion, so on a one-day trash it then says too long a time.

This one goes back before 20270411110000, never after it: the list of the trash asks
`private.space_trash_until`, and without that function it fails in every R2 space.

## 20270411210000 — an erased catalog takes its copies out of the queue

Functions and no data. To take it back, run these bodies from the older files, each as
`create or replace function` (two of the files say `create function`, which would stop on «already
exists»):

- `private.space_catalog_variant_removed` from 20261226380000;
- `private.space_catalog_copy_removed` from 20261227220000;
- `public.service_retire_space_restitch_copies` from 20261227200000;
- the four-argument `service_empty_space_trash` from 20270221110000.

Then a catalog erased for good leaves behind the copies the batch window once asked about, and again
takes with it a copy that a person renamed or shared.

What this one added to `private.space_trash_delete_until` may stay: files a task holds are tried last,
the copies that lie under a catalog are let go of first (without that such a catalog is held for ever),
and `private.release_service_rows` lets go of former catalog names, purged public pictures and finished
runs. The two `release_…` functions and `restitch_copy_…` stay with it.

It needs `private.release_library_work` (20270411100000): take this one back first.

## 20270411200000 — the batch transcript leaves re-stitched copies out

Run `scan_library_requirements`, `claim_library_job` and `retry_failed_library_jobs` from
20261207090000, then 20261226930000 again: it taught the first two to read R2. The requests it put aside
stay `stale`; to have them wait again:

```sql
update public.team_library_requirements requirement set state = 'pending'
 where requirement.kind = 'transcription' and requirement.state = 'stale'
   and private.restitch_output(requirement.team_id, requirement.source_material_id);
```

Then `private.restitch_output` may go.

## 20270411110000 — what is in the trash takes no room

`supabase/rollback/20270411110000_what_is_in_the_trash_takes_no_room.sql` with `psql -v ON_ERROR_STOP=1`
puts the older bodies back in one transaction and counts the trash again: files, public videos, pictures
and feeds. If 20270420100000 is in place, undo that one first: its list of the trash reads what this one
keeps. A space can stand over its limit after this. Nothing is erased for it; new uploads wait for room.

Three functions stay on purpose. Without this `private.space_trash_delete_until` a catalog whose copies
lie in the trash under it could not be erased, and `private.restitch_copy_kept_by_person` and
`private.restitch_copy_taken` are read by a later migration. The copies that went to the trash with
their catalog stay under it and come back with it.

What was erased for good is not put back.

## 20270411100000 — the processing queue lets a deleted file go

Nothing is stored and no table changes. One line takes it back: files the queue names stay in the trash
again, as before.

```sql
create or replace function private.release_library_work(p_team uuid, p_material uuid)
returns void language sql security definer set search_path = '' as $$ select $$;
```

`private.space_trash_delete_until` keeps its call, which then does nothing. What was already erased with
its file is not put back: the window «Transcribe» asks about a video again when it finds it.

## 20270409110000 — the old re-stitches are set aside by themselves

To stop it, nothing is rolled back: `select cron.unschedule('soty-restitch-choice-set-aside');`. What it
has put aside is made again anyway. To see it: `select * from private.restitch_choice_rollout;`.

If drive-ops, space-storage or team-recovery goes back to an older build, it makes videos of the space's length again.
Once the newer build of all three is out for the second time, start it anew; it waits a quarter of an
hour from this moment by itself:

```sql
update private.restitch_choice_rollout
   set drive_ops_at = clock_timestamp(), space_storage_at = clock_timestamp(),
       team_recovery_at = clock_timestamp(), done = 0, busy = null, next_look_at = null,
       finished_at = null;
select cron.schedule('soty-restitch-choice-set-aside', '* * * * *', 'call private.run_restitch_choice_set_aside()');
```

The table and the functions may stay: nothing else reads them. Without them the functions of this
build work as before; their call fails unseen.

When it has ended with `busy` above 0 (a round open for two weeks) or with `busy` null (its last look
failed; the reason is a warning in the database log), the same recipe starts it again.

## 20270409100000 — an update keeps the length and the end of the Launch

Nothing is stored, so one function takes it back: every update works with the space's settings again,
as before.

```sql
create or replace function private.catalog_restitch_settings(p_team uuid, p_actor uuid, p_catalog uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select private.effective_restitch_defaults_json(p_team, p_actor)
$$;
```

The videos already put aside are made again; nothing needs to be put back. The job of 20270409110000
finds nothing to do after this and ends by itself.

Leave the other functions where they are: the bodies that read the settings call this one, and
drive-ops and space-storage of this build call `service_draw_catalog_restitch_screens`. Sets and
rounds already asked for keep the settings they were given. The functions of the build before this
one work with the migration in place.

## 20270408100000 — the files of tasks are searched for in portions

To stop it, nothing is rolled back: `select cron.unschedule('soty-task-cleanup-search');`. No pass is
read, no file is cleared, and only what was cleared before still goes. Files wait. One thing stops with
it: a file a montage names that could not leave the trash at once is no longer tried again, and the trash
keeps it seven days. After stopping, and every day for the next seven, until it returns no row:
`select private.task_cleanup_return_file(id) from private.task_attachment_cleanup where state = 'trashed' and reason = 'cleanup_pending';`

What waited when it was applied gets `search_after` a week later, and the lease 20270407110000 gave
ends. A file it sends away is in the space's trash (R2) or Google's (Drive) for its days.

`supabase/rollback/20270408_task_files_are_searched_for_in_portions.sql` with `psql -v ON_ERROR_STOP=1`
puts the older bodies back and forgets the passes. The older search does not see the projects of the Studio:
undone, a file that stands only in a montage can go to the trash if that search ever ends. It goes
before the rollback of any earlier migration that touches `private.task_attachment_cleanup`.

## 20270406100000 — a paid translation of a transcript that never arrives is refunded by itself

Adds `private.refund_stale_transcript_translations(integer)` and the cron job
`soty-transcript-translations-stale-refund` (every five minutes). No existing object is changed. The
first runs also refund earlier translations whose run died or whose video was deleted meanwhile. A
refund goes to the day of the debit: the day's own чарунки of a day that is over stay in that day,
and only the bonus part can be spent again.

```sql
select cron.unschedule('soty-transcript-translations-stale-refund');
drop function private.refund_stale_transcript_translations(integer);
```

What was refunded stays refunded. Without it a translation whose run died is refunded only when
somebody opens its video or asks for it again, and one whose video was deleted is not, as before.

## 20270405100000 — the friend programme and the cells for a watched video start off

To switch them on, nothing is rolled back: `select private.set_bonus_programs(true);`, by hand, on
the beta too, and `false` switches them off again. USDT payouts need `cash_open` as well. The web reads the
friend programme from `billing_open()`, the atlas reads the reward from its own answer; both follow at the
next opening of the page.

`supabase/rollback/20270405_bonus_programs_start_off.sql` with `psql -v ON_ERROR_STOP=1` puts the older
`private.referral_give_welcome`, `private.referral_code_refused`, `public.request_referral_spend` and
`public.billing_open` and the older column defaults back. It leaves the three switches as they stand, and the
web, no longer told that the programme is on, does not offer it. It goes before the rollbacks of 20270326
and 20270225.

## 20270404100000 — one sum for the months of a deal

`supabase/rollback/20270404_one_sum_for_the_months_of_a_deal.sql` with `psql -v ON_ERROR_STOP=1` puts the older
`private.billing_recorded_terms` and `private.tariff_payment_left` back. It stores nothing, so nothing is
lost; a purchase that is paid keeps what it took over. It goes before the rollback of 20270329. Undone, «+1 month» twice
and then the sum is counted otherwise than the same sum written down first.

## 20270330110000 — a buyer in any alphabet

```sql
do $patch$
declare
  d text;
  v_signature text;
  c_old constant text := $old$if char_length(v) not between 1 and 80 or v !~ '^[A-Za-z0-9_-]+$' then raise exception 'LAUNCH_SUB_INVALID' using errcode='22023';end if;$old$;
  c_new constant text := $new$if char_length(v) not between 1 and 80 or v ~ '[[:cntrl:]]' then raise exception 'INVALID_INPUT' using errcode='22023';end if;$new$;
begin
  foreach v_signature in array array[
    'public.create_launch_dictionary(uuid,text,text,text)',
    'public.edit_launch_dictionary(uuid,text,uuid,text,text,text,text)'] loop
    select pg_get_functiondef(v_signature::regprocedure) into d;
    if strpos(d, c_old) > 0 then continue; end if;
    if strpos(d, c_new) = 0 then raise exception 'BUYER_ALPHABET_UNDO_MISSING: %', v_signature; end if;
    execute replace(d, c_new, c_old);
  end loop;
end
$patch$;
alter table public.team_launch_buyers drop constraint if exists team_launch_buyers_value_check;
alter table public.team_launch_buyers add constraint team_launch_buyers_value_check
  check (char_length(value) between 1 and 80 and value ~ '^[A-Za-z0-9_-]+$') not valid;
```

`not valid`: buyers already named in another alphabet stay, and cannot be edited until renamed. The
older web and `drive-ops` refuse a Launch with such a buyer (`LAUNCH_SUB_INVALID`), so rename them.

## 20270330100000 — a deleted batch ends its creations

```sql
do $cron$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from cron.job where jobname = 'soty-deleted-quick-creations') then
    perform cron.unschedule('soty-deleted-quick-creations');
  end if;
end $cron$;

do $patch$
declare
  d text;
  piece record;
begin
  for piece in
    select * from (values
      ('public.cancel_quick_catalog_attempt(uuid,uuid,uuid)',
$old$  update private.catalog_generation_intents i
    set state = 'canceled'
    from private.quick_catalog_rows r
    where r.attempt_id = attempt.id
      and i.team_id = attempt.team_id and i.actor_id = attempt.actor_id
      and i.request_key = 'product-catalog:' || r.child_key
      and i.state in ('reserved', 'planning', 'planned');
$old$,
$new$  -- 20270330100000: and the ones that failed once, with whatever a worker holds of them.
  perform private.end_deleted_quick_creations(attempt.id, null);
$new$),
      ('public.cancel_quick_catalog_row(uuid,uuid,integer,uuid)',
$old$  update private.catalog_generation_intents
    set state = 'canceled'
    where team_id = attempt.team_id and actor_id = attempt.actor_id
      and request_key = 'product-catalog:' || target.child_key
      and state in ('reserved', 'planning', 'planned');
$old$,
$new$  -- 20270330100000: the one that failed once too, with whatever a worker holds of it.
  perform private.end_deleted_quick_creations(attempt.id, p_ordinal);
$new$),
      ('public.service_defer_initial_catalog_recovery(uuid,uuid,text,text)',
$old$ if i.id is null then return 'missing';end if;
$old$,
$new$ if i.id is null then return 'missing';end if;
 -- 20270330100000: its batch was deleted and it has made nothing: it ends instead of waiting.
 if private.end_deleted_quick_creation(i.id) then return 'canceled';end if;
$new$)) as p(signature, old, new)
  loop
    select pg_get_functiondef(piece.signature::regprocedure) into d;
    if strpos(d, '20270330100000') = 0 then continue; end if;
    if strpos(d, piece.new) = 0 then
      raise exception 'DELETED_BATCH_UNDO_MISSING: %', piece.signature;
    end if;
    execute replace(d, piece.new, piece.old);
  end loop;
end
$patch$;
drop function if exists private.sweep_deleted_quick_creations(integer);
drop function if exists private.end_deleted_quick_creations(uuid, integer);
drop function if exists private.end_deleted_quick_creation(uuid);
drop function if exists private.quick_creation_made(uuid, jsonb);
```

Any older migration that writes one of the three patched functions whole and is applied again takes
the patch away: apply 20270330100000 again after it.

The creations it ended stay `canceled`: their batches were deleted and they had made nothing. Undone,
a failed creation of a deleted batch is taken again every five minutes and keeps its video busy.

## 20270329100000 — the credit of an upgrade counts the days a payment is for

`supabase/rollback/20270329_credit_by_the_days_paid_for.sql` with `psql -v ON_ERROR_STOP=1` puts the older
`private.billing_unused` back. It stores nothing, so nothing is lost; a purchase that is paid keeps what it took over. It
goes before the rollback of 20270326, which refuses until then.

## 20270328120000 — a folder taken out of one in the trash comes back with its files

Only the piece of this migration leaves the live body; what other migrations have changed there stays. No row
changed. Undone, a folder taken out of one that lies in the trash of a Mac comes back empty again. Then take the
version out of `supabase_migrations.schema_migrations`.

```sql
do $undo$
declare
  c_function constant regprocedure :=
    'public.service_space_folder_restore(text,text,text,jsonb,text)'::regprocedure;
  c_end constant text := 'select distinct coming.id from coming);';
  v_body constant text := pg_catalog.pg_get_functiondef(c_function);
  v_from constant integer := pg_catalog.strpos(v_body, '    -- 20270328120000:');
  v_to constant integer := pg_catalog.strpos(v_body, c_end);
begin
  if v_from = 0 or v_to < v_from then
    raise exception 'BACK_OUT_OF_FOLDER_PATCH_MISSING %', c_function using errcode = '55000';
  end if;
  execute pg_catalog.left(v_body, v_from - 1)
    || '    v_ids := array(select distinct value::uuid from jsonb_array_elements_text(p_ids));'
    || pg_catalog.substr(v_body, v_to + length(c_end));
end;
$undo$;
```

## 20270328110000 — content that comes back to a folder needs room

Take the piece marked `20270328110000` out of the live body of `public.service_space_folder_upload(…)`
(`pg_get_functiondef`), and leave the rest: other migrations may have changed the function since.

## 20270328100000 — erased bytes wait a week

Run the bodies of `private.space_purge_due_at(text)` and `private.space_object_refs_released()` from
20261226380000 again. The body of `private.space_object_revive(uuid)` (20261226150000) and
the piece marked `20270328100000` in `public.service_admit_space_upload(uuid, jsonb)` need not go back with
them. Never run an older body of that function whole: other migrations change it too. What already waits keeps its week; to erase it now:
`update public.space_object_purges set due_at = now() where state = 'due' and reason in ('trash_emptied', 'trash_expired');`

## 20270327100000 — an abandoned creation frees its video

Run the body of `private.catalog_reinsert_targets(uuid, uuid)` from 20270214100000 again, then
`drop function if exists private.catalog_creation_abandoned(uuid);`. No row changed. Undone, «Swap
video» and «Replace inserts» stay unavailable for the video of a creation given up after its videos
were made.

## 20270326100000, 110000, 120000, 130000 — money out of the referral program (099)

Behind `referral_settings.cash_open`, off by default: `update public.referral_settings set cash_open = false;` stops
the program and needs no rollback. To take the four away while nobody has used them, the web and the edge first, then
`supabase/rollback/20270326_referral_cash.sql` with `psql -v ON_ERROR_STOP=1`, as the role that applied them. It is one
transaction with the older bodies of every function they replaced, and it removes their rows in
`supabase_migrations.schema_migrations`.
It refuses, and changes nothing, while there is a partner (so while there is a public code), a school's code, an unpaid invoice with somebody's code, an open payout request or one with a
transfer hash: those are money and promises. The monthly parts of a year become one accrual again; the days written down with a payment go; cells that burnt
stay burnt; the list of names once taken (`private.code_names`) and the two analytics views go. It goes before `supabase/rollback/20270225_billing.sql`, which does not know these tables.
`tests/referral-cash-rollback.test.ts` applies, rolls back and compares.

## 20270325100000 — what the AI sees in clips, and the themes of a folder

Undeploy `clip-looks` and roll the web back first (both only call the functions below), then:

```sql
drop trigger if exists space_objects_clip_forget on public.space_objects;
drop function if exists public.space_clip_sights(uuid, uuid[], integer);
drop function if exists public.move_space_clip(uuid, uuid, text, uuid);
drop function if exists public.set_space_clip_auto(uuid, uuid[], boolean);
drop function if exists public.service_space_clip_looks_batch(uuid, uuid, uuid, text[], text, integer, boolean);
drop function if exists public.service_space_clip_looks_release(uuid, uuid, text);
drop function if exists public.service_space_clip_looks_blind(uuid, uuid, text, uuid[]);
drop function if exists public.service_space_clip_looks_save(uuid, integer, jsonb);
drop function if exists public.service_space_clip_sort_begin(uuid, uuid, uuid);
drop function if exists public.service_space_clip_sort_save(uuid, uuid, uuid, jsonb, jsonb, boolean);
drop function if exists public.service_ai_job_finish_part(uuid, text, jsonb, integer);
drop function if exists private.space_clip_forget();
drop function if exists private.space_clip_editor(uuid, uuid, uuid);
drop function if exists private.space_clip_theme_list(uuid, uuid);
drop function if exists private.space_clip_sprite(uuid, uuid, text);
drop function if exists private.space_clip_auto_left(uuid, uuid, uuid);
drop function if exists private.space_folder_clips(uuid, uuid);
drop table if exists private.space_clip_sorted, private.space_clip_themes,
  private.space_clip_auto, private.space_clip_auto_looks, private.space_clip_blind,
  private.space_clip_folders, private.space_clip_looking, private.space_clip_looks;
```

The tables hold what was paid for: looking again costs чарунки again. Leave the `clip_looks` row in
`private.ai_features` once anything was charged, the ledger refers to it.

## 20270324100000 — a catalog's copy is its own file

Put back `service_admit_space_upload` (`20261231100000`, then its patch in `20261231400000`) and
`service_record_restitch_output` (`20261206120000`), `private.catalog_spare_public_state` and
`private.space_catalog_spare_copy_ready` (`20261227200000`), `private.space_catalog_file_guard`
(`20270221103000`), then:

```sql
drop function if exists private.settle_shared_restitch_outputs();
drop function if exists private.space_upload_is_catalog_copy(uuid, text, text);
```

The runs it settled keep their `output_recorded_at`: without it their catalogs could not be
re-stitched. Undone, a re-stitch that makes bytes the folder already holds blocks its catalog again.

## 20270323100000 — an ended creation keeps no open set

```sql
select cron.unschedule('soty-ended-creation-sets');
drop trigger if exists ended_creation_settles_its_sets on private.catalog_generation_intents;
drop function if exists private.ended_creation_settles_its_sets();
drop function if exists private.sweep_ended_creation_sets(integer);
drop function if exists private.settle_ended_creation_sets(uuid);
```

Nothing before it is replaced. The sets it settled stay `ready` or `canceled`: no work was waiting on
them, and opening them again would only hold their videos. Undone, a creation that finds its catalog
already made leaves its set `preparing` again, and «Swap video» of that video stays unavailable.

## 20270322130000 — a space copy keeps the removed tags

Run `private.space_copy_finalize` again from 20261226860000 with the material-tag piece of
20261231999400, and take the `removed_labels` line out of `private.space_copy_counts`. Rows already
copied into `private.removed_labels` are ordinary removed tags and can stay.

## 20270321100000 — what payment brings back in an R2 space

Turn the four pieces its `$patch$` block lists back, each `new` text to its `old`, in the live bodies
(`pg_get_functiondef` and `replace`) of `private.dispatch_workspace_recovery`,
`service_settle_quick_catalog_row`, `private.wake_space_quick_catalogs` and
`cancel_quick_catalog_unfinished`, then `drop table private.space_openings;` (it holds only when each
space was last opened). The migration changes no row itself; the minute's sweep then
completes the preview, archive and clean-up items of R2 spaces that stood `waiting_drive`, and they
stay completed. Undone, such items of the next pause wait for a Drive for good again.

20270305130000 applied again replaces `private.wake_space_quick_catalogs` whole and drops the piece that
writes `private.space_openings`: apply 20270321100000 again after it.

## 20270313100000 — the way back from «Replace inserts» and «Swap video»

Adds `private.catalog_reinsert_candidates.undo_of` with its indexes, two service functions (undo,
cancel of a swap) and seven private ones, and replaces the bodies of register, decline, read and
settle of the candidates, of `private.catalog_reinsert_catalog_blocker(uuid, uuid, uuid)` and of
`private.space_restore_within_capacity()`. When it is applied, closed candidates get the file of
their run written on them (`result_material_id`), which nothing before it reads; the settle then
closes runs nobody finished, which cannot be reopened. Undo, in this order: redeploy `space-storage` without
`/catalog-reinsert/undo` and `/catalog-reinsert/swap-cancel`; re-run
`service_register_catalog_reinsert`, `service_decline_catalog_reinsert` and
`service_settle_catalog_reinserts` from 20270120300000, `service_read_catalog_reinserts` and
`private.catalog_reinsert_catalog_blocker` from 20270125100000 and
`private.space_restore_within_capacity` from 20261226380000; take
`and coalesce(current_setting('soty.reinsert_exchange', true), '') = ''` out of the live body of
`service_catalog_video_r2_resolve` (`pg_get_functiondef` and `replace`, not an older file); then
`drop function public.service_undo_catalog_reinsert(uuid, uuid, uuid, text), public.service_cancel_catalog_video_swap(uuid, uuid, uuid, uuid);`
`drop function private.catalog_reinsert_sweep(integer), private.catalog_reinsert_undo_of(uuid, uuid),`
`private.catalog_reinsert_stop_run(uuid), private.catalog_reinsert_run_open(text, timestamptz),`
`private.catalog_reinsert_catalog_blocker(uuid, uuid, uuid, jsonb, uuid),`
`private.catalog_reinsert_take_off(uuid, jsonb), private.catalog_reinsert_put_away(uuid);`
Leave `undo_of` and the partial unique index: an undo shares the run of what it undid, so the old
unique constraint on `operation_id` cannot come back once one was made.

## 20270221120000 — a canceled quick catalog waits in the trash

Replaces `service_clean_canceled_quick_r2_catalogs` (it erases nothing now) and
`private.quick_catalog_cleanup_due`; adds `public.cancel_quick_catalog_unfinished`,
`private.quick_catalog_delete_refused`, `private.quick_catalogs_in_trash_are_away` with their lines in
`cancel_quick_catalog_row` and `cancel_quick_catalog_attempt`, the column
`private.quick_catalog_rows.put_away_at`, and `and r.put_away_at is null` in the view
`private.meta_ready_catalogs`.

Undo this one first, then 20270221110000, then 20270221106000:

0. Put the older web and the older `space-storage` back first: the new ones call functions that go
   away here.
1. Look for catalogs somebody brought back (`put_away_at is not null` and an active catalog). The
   old clean-up erases them at once and for good. While there is one, do not undo this migration:
   20270221110000 cannot be undone without it either.
2. In one transaction: re-run the first body from 20261226650000 and the second from
   20270220110000; take the added lines out of the two cancels; take the condition out of the view
   (`create or replace view … with (security_invoker = true)`); drop the three new functions; drop
   the column.

## 20270221110000 — a catalog waits seven days in the R2 trash with its video

Replaces whole `service_purge_trashed_space_catalogs` (it erases nothing now),
`service_delete_space_materials_for_good` and `service_empty_space_trash(uuid, uuid, uuid[])` (both
need `withCatalogs` to erase a catalog). Patches, one place each:
`private.catalog_video_r2_release_removed` and `service_catalog_video_r2_retire_orphans` (the
condition of a trashed catalog), `private.queue_orphan_cleanups`,
`service_sweep_launch_creative_images`, `private.space_catalog_publication_claimable`,
`public.mark_team_bulk_trash_request`; two places of
`private.space_trash_delete_until`; three lines of `service_mutate_space_materials`. Adds
`private.space_trash_companions`, `private.space_restore_companions`,
`private.space_restore_transcripts_apart`, `private.space_trash_catalogs_along`,
`private.retire_catalog_creative_images`, `service_empty_space_trash(uuid, uuid, uuid[], uuid[])`,
`public.space_deletion_effect`, `public.space_trash_catalogs`. No row changes when it is applied.

Undo, after the older web and `space-storage` are back and 20270221120000 is undone. Steps 2–5 are
one transaction:

1. Bring back what must live: after an undo a catalog that lies in the trash loses its public videos
   within a minute and comes back without an address.
2. What lies in the trash under a video would be seen by nobody and erased by nothing. Give it rows
   of its own:
   `update public.team_materials c set folder_trash_root = null from public.team_materials r
where c.folder_trash_root = r.id and r.kind = 'file' and c.connection_id is null and
c.lifecycle = 'trashed';`
3. Turn every patch round in the live body (`pg_get_functiondef` and `replace`), do not re-run an old
   migration: in the first two functions `(m.lifecycle='trashed' and m.connection_id is not null)`
   goes back to `m.lifecycle='trashed'`. Their files (20261207400200 for the first, 20261207193000
   and later ones up to 20261231500000 for the second) lack later patches, which a re-run would lose.
4. Re-run the three whole bodies as `create or replace function`, the bodies only:
   `service_purge_trashed_space_catalogs` from 20261227220000,
   `service_delete_space_materials_for_good` from 20270101300000, the three-argument
   `service_empty_space_trash` from 20270221100000.
5. Drop the eight new functions.

## 20270221106000 — a twin confirms the shared video

Patches four places in `service_catalog_video_r2_confirm_use` and one condition in
`service_catalog_video_r2_resolve`, for R2 spaces only. Undo: run the five replacements of the
migration the other way round. No row changes when it is applied.

## 20270312110000 — a quick look for references

Replaces the body of `private.task_cleanup_has_reference`; adds `private.uuids_in` and one index.
No row changes. Undo: re-run the body from 20261226180000, then
`drop index public.agent_journal_records_received_brin;`. `private.uuids_in(jsonb)` may be dropped
only after 20270320160000 is undone: its functions call it.

## 20270407120000 — a catalog change reads its rows once

Replaces the body of `private.catalog_settings_observation`; its answers are the same. No row changes.
Undo: run this file's `create or replace function` again with two changes. (20270305120000 holds only
patches of the body, it cannot be re-run.) First, `isActive` becomes
`exists(select 1 from private.live_catalog_sources as live where live.catalog_material_id =
profile.catalog_material_id and live.team_id = profile.team_id)`. Second, the two last joins, `sheet`
and `creative`, go.

## 20270407110000 — an unfinished clean-up search rests

Replaces the body of `public.service_claim_task_cleanup`. No row changes when it is applied. Undo:
re-run the body from 20270312100000. Leases already given end by themselves within six hours.

## 20270407100000 — references without id indexes

Drops the four `*_uuids_idx` indexes an earlier text of 20270312110000 built, and repeats that
migration's present body. No row changes, and nothing at all where the indexes never were. Nothing to
undo: the body before it answers the same, only slower.

## 20270312100000 — a kept task file stays

Adds the trigger `space_task_upload_kept` on `public.team_materials` and replaces the body of
`public.service_claim_task_cleanup`. No row changes when it is applied. Undo:
`drop trigger space_task_upload_kept on public.team_materials;`
`drop function private.space_task_upload_kept();` and re-run the body from 20261226180000. Files
moved or renamed meanwhile stay out of the clean-up: their `private.task_owned_uploads` rows are gone.

## 20270309120000 — a draft space is deleted like any other

Takes `execute` on `public.delete_draft_team(uuid)` from everyone; nothing calls it. Undo:
`grant execute on function public.delete_draft_team(uuid) to authenticated, service_role;` — it then
erases a space without connected storage at once, past the week of 20270309100000.

## 20270309110000 — a deleted space is erased after its week

Adds `private.space_keyless_tables`, `private.space_erasure_targets`, `private.erase_space_rows`,
`private.erase_removed_space`, `private.erase_next_portion`, the procedure `private.run_space_erasure` and the job `soty-space-erasure`; replaces the body of
`private.guard_restitch_selection_deletion`. Undo, the job first:
`select cron.unschedule('soty-space-erasure');`, drop the view `public.analytics_space_removals`, the
procedure and the five functions, re-run the guard's body from 20261207159000. A space already erased
cannot be brought back; one half erased (`erasing_at` set, `erased_at` null) stays archived and incomplete.

## 20270309100000 — a deleted space waits a week

Adds `private.space_removals`, `private.space_removal_term`, `private.take_waiting_tariff`,
`public.restore_space` and `public.list_removed_spaces`; replaces the body of `public.delete_space` and patches
`public.get_space_removal_preview`, `public.service_expire_space_trash` and
`private.space_storage_sweeper_has_work`, `private.catalog_text_schedule_due` and
`public.service_claim_catalog_text_schedule`. The web of before goes back first: the one that came with
this asks a server that names no day nothing, so an owner could not delete a space at all. Undo after
20270309110000: re-run the six bodies as they
stood before, drop the two public functions, `take_waiting_tariff` and `space_removal_term` (left
behind, it stops the migration from being applied again), then the table. Dropping the table forgets
which spaces were waiting: they stay archived, like those deleted before it.

`private.space_tariff_reference_lost` and `space_tariffs_unbound_email_idx` are those of
20270225200000: leave them if payments are out. Otherwise the body is in 20261206141000 and the index
in 20261130100000; the old index refuses while one person has two plans waiting, so give each of them
a space first.

## 20270221105000 — a trashed folder leaves empty

Replaces the body of `private.space_trash_delete_until`. Undo: re-run it from 20270221100000.

## 20270221104000 — one public video serves two files

Replaces the body of `private.space_catalog_use_copy` and writes the missing rows of
`private.catalog_video_r2_uses`. Undo: re-run the body from 20261226250000. The rows stay: each names
the copy its catalog links, and leaves with the catalog.

## 20270221103000 — a retired spare leaves past the guard

Replaces the bodies of `private.space_catalog_file_guard` and `private.space_catalog_copy_guard`.
Undo: re-run both from 20270221100000.

## 20270221100000 — the R2 trash keeps what live catalogs stand on

Adds two guards, `private.space_catalog_holds`, `private.space_trash_delete_until`,
`private.space_trash_repaired_at` and an index; replaces the bodies of `private.space_trash_delete`,
`public.service_empty_space_trash` (its answer gains `remaining` and `held`) and
`public.service_expire_space_trash`. No row changes when it is applied. Undo, in this order: re-run
the three bodies from 20261226380000 (with `7 days` for `30 days` in the last one), then
`drop trigger space_catalog_file_guard on public.team_materials;`
`drop trigger a_space_catalog_copy_guard on private.catalog_video_r2_copies;` and drop the new
functions. Undoing brings back the error that stops the whole trash when a video leaves before its
transcript. What the trash erased for good after the repair cannot be brought back.

## 20270101400000 — name matches come in name order

Recreates `public.search_materials` with one more key in both `ORDER BY` lists. Undo: re-run the
function body from `20261231999300_material_labels_search.sql`. No data or contract changes.

## 20270101300000 — R2 trash keeps things seven days; deleting may skip the trash

Replaces `30 days` by `7 days` in `public.service_expire_space_trash` and
`private.space_storage_sweeper_has_work`, and adds `public.service_delete_space_materials_for_good`
(service_role only; nothing calls it until the `space-storage` function sends `permanent`). What
the first passes delete for good cannot be brought back. To go back to thirty days: re-run the two
bodies from 20261226380000 as `create or replace function`. To switch the shortcut off: redeploy
`space-storage` without `permanent`, then `drop function public.service_delete_space_materials_for_good(uuid, uuid, jsonb);`.

## 054 — Replace a catalog video

Disable new Change video admission through a compatible forward release. Keep
`catalog_video_replacements`, absence tombstones, publication receipts and all
pending-writer fences until every accepted request is authoritatively reconciled.
An expired lease or missing browser response is not proof that Sheets or Drive
was unchanged. Do not restore the old association, move the document back, replay
an uncertain move, delete either video, or clear reconciliation flags as rollback.
The existing publication lane verifies only video cells; placement recovery reads
the actual parent and exact ETag before committing the association. Preserve the
safe diagnostic view and SELECT-only consumer until those requests settle.
Local fixture rollback may discard its disposable database; this does not
authorize a production migration, provider write or destructive cleanup.

## 045 — R2 catalog images

This is a forward-only metadata feature; rollback must retain issued public image URLs and their
publication/use/purge evidence. Disable new import/selection admission through the validated release
workflow, retain the compatible v2 checkpoint/dictionary readers, and preserve R2 read access.
Do not delete buckets, publication mappings, historical uses, pending unknown-write evidence or purge
tombstones as a rollback shortcut. Stopping new imports is not proof that external catalogs no longer
use their URLs.

For an isolated local/beta rollback, pause `soty-catalog-images` dispatch only after recording pending
leases, staging grants and unknown writes. Existing staging lifecycle remains a private-only safety
net; explicitly requested public revocations and team deletion still require a live cleanup worker.
Do not replay uncertain PUT/DELETE operations blindly. Reconcile positive provider receipts and keep
an unknown status when completion cannot be proved. Neither origin deletion nor CDN purge proves
that external cached/downloaded copies disappeared.

The diagnostic migration `20261206151000_catalog_r2_diagnostics.sql` may be disabled by removing its
safe read projections/state-capture triggers only after diagnostic consumers and feature readiness
are disabled compatibly. Keep the underlying sanitized journal and publication/purge identity
records. Recreate safe views/grants through a forward migration rather than dropping business data.
No production rollback, credential change or destructive provider operation is authorized merely by
this document.

## 20261202111000_agent_tenant_index_dedup.sql

If the unreferenced duplicate was removed, restore it with
`alter table public.team_account_agents add constraint team_agents_tenant_key unique (id, team_id)`.
The retained tenant key and all foreign keys remain intact. No data is deleted.

## 20261202110000_operational_history_retention.sql

Unschedule `soty-catalog-event-retention` and `soty-cron-history-retention` first.
Drop `private.cleanup_team_catalog_events(integer)` and
`private.cleanup_cron_history(integer)`, then
`public.team_catalog_events_retention_idx`. The managed cron primary key is
unchanged. Already-expired history deleted by a job
cannot be restored by this rollback; recent history, active jobs, audit and
material records were never removed. Schedules can be disabled without dropping
the functions or indexes.

## 20261130120000_space_tariff_notices.sql

Unschedule `wishly-tariff-notices-queue` and `wishly-tariff-notices`
(`select cron.unschedule(jobid) from cron.job where jobname in (...)`), then drop
`public.service_claim_tariff_notices(integer)`,
`public.service_finish_tariff_notice(uuid, boolean, text, boolean)`,
`private.invoke_tariff_notices()`, `private.tariff_notices_endpoint(text)`,
`private.queue_tariff_notices(timestamptz)`,
`private.tariff_notice_still_due(public.space_tariff_notices)` and
`private.tariff_notice_kind(text, integer)`. The `tariff-notices` edge function
then has nothing to claim and answers `{ claimed: 0 }`. Rows already in
`public.space_tariff_notices` stay (the table belongs to the first migration).

## 20261130110000_space_tariffs_background.sql

First give every paused catalog its schedule back, or the old functions will
delete the rows on the next sync:

```sql
update public.team_catalog_updater_items
   set update_interval = paused_interval, next_run_at = now(), paused_interval = null
 where paused_interval is not null;
update public.team_catalog_updaters set paused_by_tariff_at = null;
select private.sync_catalog_updater(team_id) from public.team_catalog_updaters;
```

Unschedule `wishly-tariff-pauses`, drop `public.resume_team_catalog_updater(uuid)`,
`private.apply_tariff_pauses(uuid)`, `private.clear_tariff_pause_mark(uuid)` and
`private.resume_space_sync(uuid)`, and re-apply the bodies this file replaced
from their latest earlier definitions: `private.sync_catalog_updater`,
`private.forget_unscheduled_catalog_item` and `private.claim_catalog_updater_items`
(`20260928120000_catalog_update_now_restitch.sql`),
`public.set_team_catalog_update_interval` and `public.stop_team_catalog_updater`
(`20260920100000_catalog_updater_cancel.sql`), `public.run_team_catalog_update_now`
and `public.service_open_catalog_updater_rounds`
(`20260916170000_catalog_updater_per_catalog.sql`), `private.claim_catalog_sync_jobs`
(`20261022100000_sync_replay_fencing.sql`), `private.invoke_catalog_sync_worker` and
`private.sweep_catalog_sync_orphans` (`20261008100000_sync_orphan_recovery.sql`),
`public.service_claim_preview_warm` (`20260902130000_retry_missing_provider_thumbnail.sql`),
`public.service_claim_archive_inspections` (`20260829170000_team_archive_inspection.sql`),
`public.service_claim_retired_restitch_copies`
(`20260916120000_catalog_updater_restitch_web.sql`) and
`public.service_claim_orphan_cleanups` (`20260918140000_orphan_cleanup.sql`).
Signatures are unchanged, so `create or replace` is enough. Do this only together
with the first file's rollback: on its own, suspended spaces would start
background work again.

## 20261130100000_space_tariffs.sql

Roll the web build back first (the previous build calls none of the new RPCs;
its `join_team_workspace_waitlist()` call keeps working until the step below).
While the legacy rule is still on and no tariff has been granted, nothing has
changed for anybody, and the file can be reversed by re-applying from
`20260809150000_team_workspace_access_gate.sql` the bodies of
`private.team_workspace_allowed`, `public.can_access_team_workspace` (it was
`language sql stable`), `public.list_my_teams` and `public.accept_invitation`;
`private.team_role` from `20260801094000_team_security_foundation.sql`;
`public.create_team` from `20260809120000_team_workspace_waitlist.sql`;
`public.create_invitation` and `public.resend_invitation` from
`20260801095000_team_invitation_drive_actions.sql`; and
`public.service_direct_add_registered_member` from
`20260802100000_team_direct_member_testing.sql`. Then:

```sql
drop trigger teams_tariff_bound_owner on public.teams;
drop function public.join_team_workspace_waitlist(text, text);
-- re-create the zero-argument join_team_workspace_waitlist() from
-- 20260809120000_team_workspace_waitlist.sql, with its revoke/grant lines
drop function public.get_my_space_access(), public.get_team_tariff(uuid),
  public.ack_space_tariff_toast(uuid), public.request_space_owner_nudge(uuid);
-- every public.admin_*tariff*/admin_*space* function this file creates, then
-- the private helpers it creates (kyiv_today, kyiv_day_end, space_tariff_state,
-- team_seat_*, claim_space_tariffs, ...)
alter table public.team_catalog_updaters drop column paused_by_tariff_at;
alter table public.team_catalog_updater_items drop column paused_interval;
alter table public.team_workspace_waitlist
  drop column plan_interest, drop column channel, drop column last_contact_at,
  drop column handled_at, drop column admin_note;
drop table public.space_tariff_notices, public.tariff_settings_events,
  public.tariff_settings, public.space_tariff_events, public.space_tariffs,
  public.tariff_plans;
notify pgrst, 'reload schema';
```

Once tariffs have been granted, dropping `public.space_tariffs` loses who holds
what until when; export it first (`copy public.space_tariffs to stdout csv
header`). Once the legacy rule has been switched off, re-applying the old gate
reopens every space that has an admin member and closes every space that only a
tariff opened — forward-fix instead (grant the missing tariffs, or switch the
legacy rule back on with `admin_set_tariff_settings`).

## 20261126100000_sync_status_running_between_slices.sql

Display-only. Re-applying the `get_team_folder_sync_status` body from
`20261015100000_sync_requests_and_cancel.sql` restores "queued" for a pending
job between worker slices. No data is written or migrated.

## 20261125110000_team_agent_transfer_rehome.sql

Forward-fix only once an agent has moved under it: its values, events and
legacy amounts were rewritten to the new social account and new placement, and
nothing records the old split. Keep the transfer audit's account ids and names,
the nullable placement links (`on delete set null`) and the guard that ignores
zero-length audit placements — restoring the old guard makes every former
account undeletable again, and restoring `not null` fails on events whose
former account was deleted. A web build that still sends an effective date
keeps working; the date is ignored.

## 20261125100000_support_goal_admin_edit.sql

Roll the web build back first (the previous build only calls
`admin_update_support_goal_amount`, which this migration leaves untouched),
then `drop function public.admin_update_support_goal(uuid, text, text, bigint, bigint);`.
Titles and targets already edited stay as they are in `public.support_goals`.

## 20261124100000_agent_journal.sql

Roll the web build back first (or accept that its journal forwarder fails
silently: it swallows every error and never advances its cursor). Then restore
`private.purge_analytics_events(integer)` verbatim from
`20261120100000_analytics_retention.sql` (including its `revoke` line and
comment) — the signature is unchanged, so `create or replace` is enough and the
`analytics-retention` schedule keeps working; only the
`deleted_journal_records` key disappears from its result. Then drop the RPC
and the table, in this order:

```sql
drop function public.ingest_agent_journal(uuid, uuid, jsonb);
drop table public.agent_journal_records;
notify pgrst, 'reload schema';
```

Dropping the table deletes every forwarded journal record; there is nothing to
restore them from except the users' own local journals (`diagnostics.jsonl`,
bounded to 2 000 records). Keep the table (drop only the function) if the
records still matter for an open investigation. Regenerate
`apps/web/src/lib/database.types.ts` afterwards if it was regenerated with the
RPC.

## 20261117110000_analytics_envelope_v3.sql

Restore `public.ingest_analytics_events(jsonb)` verbatim from
`20260721113000_fix_analytics_ingestion.sql` (including its `revoke`/`grant`
lines), then drop the index `analytics_events_attempt_created_idx`, the
constraints `analytics_agent_platform_v3_check` and
`analytics_attempt_id_v3_check`, and finally the columns `attempt_id`,
`agent_platform` and `agent_instance_id` from `public.analytics_events` — in
that order, because the function's INSERT names the columns. Rows ingested in
between lose their Agent identity and the attempt correlation with the columns;
the older function puts a client-sent `attempt_id` back inside `properties`,
where the guard still accepts it, so no 031 web build is refused by the
rollback. A client that only sends `attempt_id` in the envelope (the 031 web)
has that id silently dropped by the restored function; roll the web back with
it if attempt correlation of team events matters for the period. Regenerate
`apps/web/src/lib/database.types.ts` afterwards.

## 20261117100000_analytics_guard_contract.sql

Restore `public.analytics_properties_are_safe_v2(jsonb)` verbatim from
`20261110100000_link_analytics_keys.sql`. The function is immutable and sits in
the check constraint of `public.analytics_events`, so `create or replace` is
the whole rollback: no table, grant or type changes. Rows already ingested with
the keys this file added stay as they are — a check constraint is not
re-evaluated on existing rows and analytics rows are never updated — but every
further `power_limit_changed`, `team_storage_*`, `team_index_completed`,
`team_previews_ready`, `team_landing_*`, `team_library_*`,
`team_task_completed`, `tool_ready`, `analytics_delivery_report` and every
`error_occurred` carrying one of the new `error_stage` words is refused at
ingestion as "Unsafe event properties", and the 031 client counts and reports
each refusal — which the older guard refuses too, so the losses go dark as
well. `tests/analytics-guard-contract.test.ts` fails for as long as the
rollback stands, by design: the client allowlist and the guard disagree again.
Roll the web build back with it, or accept the dark period.

## 20261120100000_analytics_retention.sql

Roll back the analytics CLI first if a build of it already reads
`analytics_daily_events` / `analytics_daily_tool_outcomes` for periods longer
than 90 days. Then stop the schedule, drop the trigger, the two private
functions and the three tables, in this order:

```sql
select cron.unschedule(job.jobid) from cron.job as job
where job.jobname = 'analytics-retention';
drop trigger analytics_events_anonymise_on_user_null on public.analytics_events;
drop function private.anonymise_analytics_event();
drop function private.purge_analytics_events(integer);
drop function private.materialize_analytics_daily(date);
drop table public.analytics_daily_tool_outcomes;
drop table public.analytics_daily_events;
drop table private.analytics_daily_materialized;
notify pgrst, 'reload schema';
```

Two things this does not undo. Events older than 90 days that the purge has
already deleted are gone; only their daily aggregates remain, so consider
keeping the two public tables (drop only the schedule, trigger and functions)
if that history still matters. Rows anonymised by an account deletion keep
`installation_id` and `session_id` as null; that is the FR-057 guarantee and is
not reversible either. `public.ingest_analytics_events(jsonb)`, the event table
itself and its grants are untouched by this migration. If rolling back while
the 03:15 UTC job is running, wait for that invocation to finish before dropping
the functions.

## 20261110100000_link_analytics_keys.sql

Restore `public.analytics_properties_are_safe_v2(jsonb)` verbatim from
`20260801103000_team_analytics.sql`. The function is immutable and sits in the
check constraint of `public.analytics_events`, so `create or replace` is the
whole rollback: no table, grant or type changes. Rows already ingested with the
link keys (`link_trigger`, `link_origin`, `browser_family`, `link_reason`,
`link_stage`, `link_transport`, `recovery_mode`, `surface`, `instance_changed`,
`token_changed`, `pairing_method`, `link_stream_open`) stay as they are — a
check constraint is not re-evaluated on existing rows and analytics rows are
never updated — but every further `link_*`, `reconnect_clicked` and
`blocked_by_browser_detected` event from a 032 web build is refused at
ingestion as "Unsafe event properties", and the `connection` CLI command reads
only what landed before. Roll back the web build with it, or accept that the
link lifecycle goes dark; the older guard also stops bounding `duration_ms`.

## 20260928140000_catalog_restitch_visible_progress.sql

Stop progress reports from the web before reverting. Restore
`public.list_team_product_catalogs(uuid)` from
`20260920110000_catalog_update_real_progress.sql`, then drop
`public.service_report_restitch_job_progress(uuid,uuid,bytea,integer,text)`,
the `catalog_restitch_job_progress_reset` trigger and its function, and the
`progress` and `progress_stage` columns on `private.catalog_restitch_jobs`.
This removes display progress only; queued jobs and video copies remain.

## 20260928130000_catalog_create_with_restitch.sql

Stop new catalog creation with re-stitching and let in-flight creates finish.
Revert the web and `drive-ops` code, then drop
`public.service_link_restitched_product_catalog_companion(uuid,uuid,uuid,uuid,jsonb)`.
Catalogs already created with a re-stitched video keep their in-use copy and
`current_video_link`; the existing updater can continue to serve them.

## 20260928120000_catalog_update_now_restitch.sql

Let one-off catalog updates finish or cancel them before reverting. Restore
`private.sync_catalog_updater`, `private.queue_restitch_jobs`,
`private.claim_catalog_updater_items`, and
`private.forget_unscheduled_catalog_item` from
`20260916170000_catalog_updater_per_catalog.sql`. Then restore the original
`team_catalog_updaters_due_check` from `20260915140000_catalog_updater.sql`.
The old behavior updates an unscheduled catalog without waiting for a
re-stitched copy; existing in-use video copies remain intact.

## 20260927011000_library_totals_role_guard.sql

This migration changes only the body of
`public.list_library_contribution_totals(uuid,timestamptz,timestamptz)`; its
signature, grants and generated types are unchanged. A safe rollback must keep
the null-safe owner/admin guard while restoring any previous function body.
Restoring the original nullable `NOT IN` expression would disclose another
space's contribution aggregates to a non-member. No stored records change.

## 20260927010000_catalog_resync_role_guard.sql

This migration changes only the body of
`public.request_team_catalog_resync(uuid)`; its signature, grants and generated
types are unchanged. If it must be reverted, restore the previous definition
from `20260921130000_admin_can_resync_drive.sql` only after replacing its
nullable `NOT IN` guard with an equivalent null-safe owner/admin check. Restoring
the vulnerable guard would let non-members request a full Drive resync. No jobs,
connections or catalog rows need deletion.

## 20260924180000_upload_folder_claim.sql

Stop new folder intake and let in-flight requests finish. Restore the prior
`drive-ops` code before dropping its service-only claim function. Keep completed
folder/material rows; do not delete their Drive folders. Then:

```sql
drop function public.service_claim_upload_folder(uuid,uuid,text,uuid,text);
delete from public.team_operations where kind = 'folder_create';
alter table public.team_operations drop constraint team_operations_kind_check;
alter table public.team_operations add constraint team_operations_kind_check check (
  kind in ('upload','download','rename','move','trash','restore',
    'content_edit','new_version','process')
);
```

The operation-row deletion is limited to this new kind and only after the old
code no longer needs replay. It does not remove catalog materials or provider
folders. Rollback forfeits automatic retry coordination for those requests.

## 20260924170000_catalog_sync_retention.sql

Stop only the retention schedule, then remove its private function. This does
not restore rows already aged out; finite status history older than seven days
is intentionally not recoverable. Canonical jobs, confirmed cursors and
material rows are not touched by this migration.

```sql
select cron.unschedule(job.jobid) from cron.job as job
where job.jobname = 'wishly-catalog-sync-retention';
drop function private.cleanup_catalog_sync_retention(integer);
```

There is no public RPC/type change. If rolling back during a running cleanup,
wait for that invocation to finish before dropping the function.

## 20260924160000_catalog_sync_fairness.sql

Stop catalog claims and drain live leases. Restore the
`private.claim_catalog_sync_jobs(text,integer,integer)` definition from
`20260924100000_catalog_sync_ownership.sql`, including its narrow grants, then
remove the scheduling counter:

```sql
drop table private.catalog_sync_scheduler_state;
```

The counter contains no provider cursor, material or job progress; keep all
jobs and confirmed checkpoints. The previous claim order is not fair under
sustained manual demand, so make the rollback explicit in monitoring. Public
RPC signatures are unchanged; regenerate types to confirm no public diff.

## 20260924150000_catalog_coverage_health.sql

Switch the web client back to `public.get_team_storage_health(uuid)` first,
then remove only the additive projection. It stores no catalog data and does
not change the existing connection or scan tables:

```sql
drop function public.get_team_storage_health_v2(uuid);
notify pgrst, 'reload schema';
```

Regenerate the affected public type and keep all material rows and confirmed
sync timestamps. A rollback removes coverage/freshness detail from the chip;
it must not make an unconfirmed empty catalog look complete.

## 20260924140000_catalog_discovered_subtrees.sql

Stop the catalog scheduler and drain workers first. Existing discovered jobs
already in the durable frontier must finish or be restarted from their scope;
never discard their material rows or use a partial listing as complete. Restore
the previous `public.request_team_folder_resync(uuid,text)` definition from
`20260924120000_catalog_sync_scope_join.sql`, then remove the service entry and
shared helper:

```sql
drop function public.service_enqueue_discovered_catalog_subtree(uuid,text,bigint,text,text);
drop function private.join_catalog_subtree(uuid,text,text,text);
notify pgrst, 'reload schema';
```

Restore the matching Edge adapter and regenerate public types before resuming.
Without the service entry, change-feed folder events no longer guarantee a
finite descendant scan; keep coverage visibly partial until a forward fix.

## 20260924130000_catalog_invalidation_scope.sql

Stop new Drive mutations and catalog workers while reverting the event shape.
The scoped rows are disposable invalidations, not catalog state or a replay
cursor; do not delete materials. Drop the trigger/function, restore the
publication's old explicit column list, then remove the added column and grant:

```sql
drop trigger catalog_move_scope on public.team_materials;
drop function private.emit_catalog_move_scope();
alter publication supabase_realtime drop table public.team_catalog_events;
alter publication supabase_realtime add table public.team_catalog_events
  (id, team_id, material_id, event_kind, occurred_at);
revoke select (parent_folder_id) on table public.team_catalog_events from authenticated;
alter table public.team_catalog_events drop column parent_folder_id;
```

Regenerate the event types and restore the prior client. Existing team-wide
invalidation events continue to work during rollback, but old/new parent scope
is unavailable until the forward migration is applied again.

## 20260924120000_catalog_sync_scope_join.sql

Stop manual sync requests and drain catalog workers. Restore the
`public.request_team_folder_resync(uuid,text)` body from
`20260922190000_folder_resync_completion.sql`, then reload PostgREST's schema.
The replacement has no new tables or columns. Already widened jobs retain their
broader `requested_folder_id` and must finish or be retried from that scope;
do not shrink a running frontier or discard its seen-generation records.
Keep the T006/T007 ownership and scan migrations in place for those jobs.

```sql
notify pgrst, 'reload schema';
```

## 20260924110000_catalog_scan_generations.sql

Drain catalog workers and stop the scheduler first. Back up the private frontier,
generations and seen sets if the scans must be resumed. The legacy worker cannot
resume their page checkpoints: restart each affected finite scan from its original
scope/selection roots with a new, freshly captured provider start token. Never
truncate a frontier into a bounded JSON queue or treat partial coverage as complete.
Keep all material rows and their identity/metadata.

Restore the epoch overload of `public.service_complete_catalog_sync_job` from
`20260924100000_catalog_sync_ownership.sql` before removing its dependencies, then:

```sql
drop function public.get_team_folder_sync_status(uuid,uuid);
drop function public.service_finish_catalog_folder(uuid,text,bigint,uuid);
drop function public.service_resolve_catalog_candidate(uuid,text,bigint,uuid,text,bigint,text,jsonb);
drop function public.service_catalog_missing_candidates(uuid,text,bigint,uuid);
drop function public.service_commit_catalog_scan_page(uuid,text,bigint,uuid,text,text,jsonb,boolean);
drop function public.service_catalog_scan_frontier(uuid,text,bigint);
drop function public.service_begin_catalog_folder(uuid,text,bigint,text,boolean);
drop function private.upsert_catalog_snapshot(uuid,text,jsonb,pg_snapshot);
drop table private.catalog_scan_seen;
drop table private.catalog_scan_frontier;
drop table private.catalog_scan_generations;
alter table private.catalog_sync_jobs drop column scan_initialized;
drop trigger catalog_material_mutation on public.team_materials;
drop function private.stamp_catalog_mutation();
alter table public.team_materials drop column catalog_mutation_xid;
notify pgrst, 'reload schema';
```

Regenerate public types and restore the matching Edge adapter before resuming.
The removed tables contain rebuildable scan staging only, not user catalog data.

## 20260924100000_catalog_sync_ownership.sql

Prefer a forward fix. Stop the catalog scheduler and drain every worker before
reverting; old workers must not overlap with the new lease protocol. Back up
`private.catalog_sync_jobs` and `private.catalog_sync_authority` first. No
material rows or user metadata need to be deleted.

1. Save each authority's confirmed cursor and provenance. Never recover an
   ambiguous historical cursor by sorting job tokens or update timestamps.
2. Retire active finite jobs and change canceled jobs to failed before restoring
   the old state constraint. Keep at most one active legacy job per connection;
   seed it only from a confirmed authority cursor, or capture a fresh provider
   start token and restart an initial walk. A fresh token alone is not coverage.
3. Drop the new entry points and triggers, then the authority and added columns:

```sql
drop function public.service_bootstrap_catalog_sync(uuid, text, bigint, text);
drop function public.service_claim_catalog_sync_work(text, integer, integer);
drop function public.service_save_catalog_sync_progress(uuid,text,bigint,text,text,text,jsonb,jsonb);
drop function public.service_release_catalog_sync_job(uuid,text,bigint);
drop function public.service_complete_catalog_sync_job(uuid,text,bigint,text,text);
drop function public.service_retry_catalog_sync_job(uuid,text,bigint,text,timestamptz,boolean);
drop trigger catalog_sync_ensure_authority on private.catalog_sync_jobs;
drop trigger catalog_sync_classify on private.catalog_sync_jobs;
drop function private.ensure_catalog_sync_authority();
drop function private.classify_catalog_sync_job();
```

4. Restore `public.get_team_folder_resync_status`, `private.claim_catalog_sync_jobs` and
   `public.service_complete_catalog_sync_job` from
   `20260922190000_folder_resync_completion.sql`, and
   `public.service_retry_catalog_sync_job` from `20260801101000_team_catalog_search.sql`.
   Restore `public.get_team_storage_health` from
   `20260918180000_indexing_must_be_getting_somewhere.sql` before removing `last_progress_at`.
   Then remove the now-unused lease helper, authority and columns:

```sql
drop function private.lock_catalog_sync_lease(uuid, text, bigint);
drop table private.catalog_sync_authority;
drop index private.catalog_sync_one_canonical;
alter table private.catalog_sync_jobs
  drop column job_kind, drop column lease_epoch, drop column run_count,
  drop column last_progress_at, drop column replay_after;
alter table private.catalog_sync_jobs drop constraint catalog_sync_jobs_state_check;
alter table private.catalog_sync_jobs add constraint catalog_sync_jobs_state_check
  check (state in ('pending', 'leased', 'retry', 'succeeded', 'failed'));
grant execute on function public.service_claim_catalog_sync_jobs(text, integer, integer) to service_role;
grant execute on function public.service_save_catalog_sync_progress(uuid,text,text,text,text,jsonb,jsonb),
  public.service_release_catalog_sync_job(uuid,text),
  public.service_complete_catalog_sync_job(uuid,text,text,text),
  public.service_retry_catalog_sync_job(uuid,text,text,timestamptz,boolean),
  public.service_checkpoint_catalog_sync_job(uuid,text,text,text,text,jsonb,jsonb),
  public.service_checkpoint_initial_sync(uuid,text,jsonb,text),
  public.service_begin_change_replay(uuid,uuid) to service_role;
notify pgrst, 'reload schema';
```

5. Restore the matching legacy Edge worker, regenerate public database types,
   validate claims/completion on an isolated database, then resume the scheduler.

These migrations create the complete Wishly account and analytics foundation. Prefer a database backup and a forward-fix after production data exists.

For an empty development project, roll back in reverse order:

0. From `20260731120000_support_goals.sql`: remove `public.support_goals` from the `supabase_realtime` publication, drop `public.admin_update_support_goal_amount(uuid, bigint)` and `public.admin_active_support_goal()`, then drop `public.support_goals`. This removes only the published aggregate goal progress; no donor records exist.
1. From `20260719130000_analytics_readonly.sql`: drop policy `analytics_readonly_select` on `public.analytics_events`, `revoke` the grants and `drop role wishly_analytics_ro` (reassign/drop owned objects first if any), then `drop view public.analytics_users`. This role/view are read-only and safe to recreate by re-running the migration.
2. Drop the seven `admin_*` functions from `20260718212000_admin_functions.sql`.
3. Drop `public.analytics_events`, then `public.analytics_properties_are_safe(jsonb)`.
4. Drop the `on_auth_user_created` trigger on `auth.users`.
5. Drop `public.admin_users` and `public.profiles`.
6. Drop `public.touch_last_seen()`, `public.is_admin()`, `public.handle_new_user()`, `public.set_marketing_consent_time()` and `public.set_updated_at()`.

Dropping `profiles` permanently removes user preferences and consent history. Dropping `analytics_events` permanently removes product analytics. Do not run a destructive rollback against production without exporting the required records and confirming the retention policy first.

## Team media workspace migrations (development recovery only)

0. `20260920110000_catalog_update_real_progress.sql`: re-apply `list_team_product_catalogs` from `20260916180000`; drop `service_set_catalog_update_progress` and `private.catalog_update_progress`.

1. `20260920100000_catalog_updater_cancel.sql`: re-apply `set_team_catalog_update_interval` and `stop_team_catalog_updater` from `20260916170000_catalog_updater_per_catalog.sql`.

2. `20260918180000_indexing_must_be_getting_somewhere.sql`: re-apply `public.get_team_storage_health` from `20260913000500_preview_chip_counts_only_live_work.sql`.
3. `20260918170000_pool_picture_names.sql`: drop `public.list_team_product_catalog_pool_names`; drop and re-apply `service_draw_product_catalog_images` from `20260917170000` (without the name column).
4. `20260918160000_folder_page_companions.sql`: re-apply `public.list_team_folder_page` from `20260906160000_a_file_can_be_tagged.sql`.
5. `20260918150000_missing_reason.sql`: re-apply `service_tombstone_catalog_files` from `20260801101000` and `private.queue_orphan_cleanups` from `20260918140000`; drop `private.is_gone_for_good` and column `team_materials.missing_reason`.
6. `20260918140000_orphan_cleanup.sql`: drop `service_claim_orphan_cleanups`, `service_complete_orphan_cleanup` and `private.queue_orphan_cleanups`; drop table `private.orphan_cleanups`. Files already moved to Drive's bin stay there — restore them from Drive.
7. `20260918130000_catalog_update_in_history.sql`: delete the actorless rows first (`delete from public.team_audit_events where actor_id is null`), then `alter table public.team_audit_events alter column actor_id set not null`; re-apply `service_complete_catalog_update` from `20260918120000` and drop `private.record_team_system_audit`; delete the `catalog.updated` rows from `team_audit_events` if they are unwanted.
8. `20260918120000_catalog_updater_grow.sql`: drop `set/get_team_catalog_updater_grow`; drop column `team_catalog_updaters.grow_products`; re-apply `service_claim_catalog_updater_items` from `20260918110000` and `service_complete_catalog_update` from `20260916120000` (dropping the six-argument form first).
9. `20260918110000_catalog_updater_refresh_texts.sql`: drop `set/get_team_catalog_updater_refresh_texts`; drop column `team_catalog_updaters.refresh_texts`; re-apply `service_claim_catalog_updater_items` from `20260917170000`.
10. `20260918100000_search_by_word_start.sql`: re-apply `public.search_materials` from `20260916230000`; drop `private.material_search_query(text)`.
11. `20260917180000_history_events_in_order.sql`: `alter table public.team_audit_events alter column occurred_at set default now();`
12. `20260917170000_catalog_pools.sql`: drop functions `service_draw_product_catalog_images`, `service_draw_product_catalog_texts`, `private.draw_product_catalog_items`, `private.product_catalog_pool_images`, `list/set_team_product_catalog_image_sources`, `list/replace/update_team_product_catalog_text(s)`, `set/get_team_catalog_updater_refresh_images`; drop tables `private.product_catalog_draws`, `team_product_catalog_texts`, `team_product_catalog_image_sources`; drop column `team_catalog_updaters.refresh_images`; re-apply `service_claim_catalog_updater_items` from `20260916120000` and `set_team_product_catalog_settings` from `20260915010000`; fill null title/description/image_link, drop `price_min`/`price_max`, restore the original checks and NOT NULLs.
13. `20260917160000_catalog_name_and_file_tasks.sql`: drop `public.next_product_catalog_variant(uuid, uuid)` and `public.list_material_tasks(uuid, uuid)`.
14. `20260917150000_agent_counts_open_tasks.sql`: re-apply `private.team_agent_json` from `20260906220000`.
15. `20260917140000_history_actor_id.sql`: drop `public.list_team_audit_events(uuid, integer, timestamptz)` and re-apply it with its grants from `20260917130000`.
16. `20260917130000_history_records_work.sql`: drop triggers `team_tasks_audit_work`, `team_task_attachments_audit`, `team_task_agents_audit`, `team_agent_runs_audit` and functions `private.audit_team_task_work()`, `private.audit_team_task_links()`, `private.audit_team_agent_runs()`, `private.team_agent_label(uuid)`; re-apply `private.record_team_audit` from `20260823120000` and `public.list_team_audit_events` from `20260906140000`.
17. `20260917120000_attachment_parent_folder.sql`: drop `public.list_task_attachment_folders(uuid, uuid)`; re-apply `public.get_team_task` from `20260906200000`.
18. `20260917110000_drive_status_folder_id.sql`: drop `public.get_drive_connection_status(uuid)` and re-apply it with its grants from `20260916100000`.
19. `20260917100000_rename_space.sql`: drop `public.rename_team(uuid, text)`.
20. `20260916230000_search_shows_note.sql`: re-apply `search_materials` from `20260916210000`.
21. `20260916220000_material_notes.sql`: drop `public.get_team_material_note(uuid, uuid)`, re-apply
    `update_material_metadata`, `private.refresh_team_material_search` and its trigger from
    `20260801101000`, then drop the `team_materials_note_check` constraint and the `note` column.
    Dropping the column deletes every note.

22. `20260916210000_search_by_marker.sql`: re-apply `search_materials` from `20260906170000`
    and `get_team_vocab_and_facets` from `20260916200000`. No data is touched.

23. `20260916200000_filter_languages_in_use.sql`: re-apply `get_team_vocab_and_facets` from
    `20260815113000` (without `usedLanguages`). No data is touched.

24. `20260916190000_batch_chooses_its_work.sql`: drop
    `scan_library_requirements(uuid, text, uuid[], boolean, text[])` and re-create the four-argument
    function with its grants from `20260906100000`. No data is touched.

25. `20260916180000_catalog_registry_folder.sql`: drop `list_team_product_catalogs(uuid)` and
    re-create it from `20260916170000` (without `folder_drive_id`). No data is touched.

26. `20260916170000_catalog_updater_per_catalog.sql`: re-apply `private.queue_restitch_jobs`,
    `private.catalog_updater_state`, `save_team_catalog_updater`, `stop_team_catalog_updater`,
    `service_claim_catalog_updater_items`'s `private.claim_catalog_updater_items` and
    `private.invoke_catalog_updater_worker` from `20260916120000`/`20260915140000`, and
    `service_open_catalog_updater_rounds` and `list_team_product_catalogs` (drop and re-create
    with the old columns) from `20260915140000`; drop the trigger
    `team_catalog_updater_items_forget_unscheduled`, the functions
    `private.forget_unscheduled_catalog_item()`, `private.sync_catalog_updater(uuid)`,
    `private.checked_catalogs(uuid, uuid[])`, `set_team_catalog_update_interval`,
    `run_team_catalog_update_now` and `set_team_catalog_updater_restitch`; delete items whose
    `update_interval` is null, then drop the check, the index and the `update_interval` and
    `next_run_at` columns of `team_catalog_updater_items`.

27. `20260916160000_product_catalog_variations.sql`: first leave each video at most one live
    `product_catalog` companion (trash the extra sheets), then re-apply
    `service_link_product_catalog_companion` from `20260915010000`, drop
    `public.list_material_product_catalogs(uuid, uuid)` and
    `public.service_next_product_catalog_variant(uuid, uuid)`, drop
    `team_materials_one_transcript_idx` and re-create `team_materials_one_companion_idx` on
    `(team_id, companion_of, companion_kind) where companion_of is not null and lifecycle =
'active'`, then drop the `variant` column and its check from `team_product_catalogs`.

28. `20260916150000_task_progress_max_per_space.sql`: re-apply `create_team_task` from
    `20260830160000` (the default read from `profiles`), drop
    `public.get_team_task_progress_max_default(uuid)` and
    `public.set_team_task_progress_max_default(uuid, integer)`, then drop the
    `task_progress_max_default` column and its check from `public.teams`. The per-person column
    on `profiles` was never touched. No task data is lost.

29. `20260830170000_task_progress_manual_only.sql`: restore `update_team_task` with the
    auto-fill branch (`elsif next_status = 'done' and not next_manual then next_value := next_max`).
    Pure function redefinition; no data changes.

30. `20260830160000_task_progress_max_default.sql`: restore `create_team_task` to its prior body
    (no `progress_max` from the profile), drop `public.get_task_progress_max_default()` and
    `public.set_task_progress_max_default(integer)`, then drop the `task_progress_max_default`
    column and its check from `public.profiles`. No task data is lost.

31. `20260830150000_video_text_variants_companion.sql`: `list_video_text_variants` gained a
    companion-transcript fallback. To revert, re-create the function from
    `20260830100000`-era definition (library-results only). No data is touched — it is a pure
    function redefinition.

These are forward-only production migrations. Prefer a backup plus a forward fix after any
team has connected storage. For an empty isolated development database, reverse the
feature group in this exact order:

0. `20260830140000_transcript_delete_pref.sql`: drop
   `public.get_transcript_delete_pref()`, `public.set_transcript_delete_pref(text)`, and the
   column `transcript_delete_pref` from `public.profiles`.
1. `20260830130000_landing_render_refresh.sql`: drop
   `public.request_landing_render_refresh(uuid, uuid)`.
2. `20260830120000_transcript_companion_link.sql`: drop
   `public.service_link_transcript_companion(uuid, uuid, uuid, text, text)` and
   `public.service_find_transcript_by_fingerprint(uuid, text)`.
3. `20260830110000_landing_render_lifecycle.sql`: restore the previous body of
   `public.list_landing_renders(uuid, uuid[], text)` from `20260815113000` (without the
   `material.lifecycle = 'active'` join condition).
4. `20260830100000_media_companions.sql`: drop
   `public.get_material_transcript_companion(uuid, uuid)`, the three companion indexes, and the
   columns `companion_of`, `companion_kind`, `audio_fingerprint` from `public.team_materials`.
5. `20260829170000_team_archive_inspection.sql`: drop
   `public.service_commit_archive_inspection(uuid, text, text, text)`,
   `public.service_claim_archive_inspections(integer)` and the column
   `public.team_materials.landing_inspection_claimed_at`. Archives it promoted keep their
   category; they are landings.
6. `20260829160000_team_rescan_after_reconsent.sql`: drop
   `public.service_request_catalog_rescan(uuid, uuid)`. Scans it queued finish on their own.
7. `20260829150000_team_sync_claim_live_connections.sql`: restore the previous body of
   `private.claim_catalog_sync_jobs(text, integer, integer)` from `20260801094000`. The
   jobs it closed as `failed` / `CONNECTION_DETACHED` belonged to detached connections and
   need no reopening.
8. `20260829140000_team_intent_audit.sql`: restore the previous body of
   `public.service_complete_material_group_intent(uuid)` from `20260814101000`. Audit rows
   already written stay; they are history.
9. `20260829130000_team_root_finalize.sql`: restore the previous body of
   `public.service_finalize_uploaded_material`, which read the destination folder as a
   material row.
10. `20260829120000_team_root_reservation.sql`: restore the previous body of
    `public.service_start_team_operation` (the reservation check that required a destination
    material) and recreate `team_operations_name_reservation_idx` on the plain column.
11. `20260829110000_team_root_destination.sql`: drop
    `public.service_get_root_operation_context` and
    `public.service_find_team_name_conflicts_in_folder`. Both are read-only; dropping them
    restores the earlier behaviour, in which the space root could not be a destination.
12. `20260829100000_team_storage_health_stall.sql`: re-apply the previous body of
    `public.get_team_storage_health` from `20260827109000`. Read-only.
13. `20260827109000_team_storage_health.sql`: drop `public.get_team_storage_health`. Read-only;
    nothing depends on it but the storage chip.
14. `20260827108000_team_search_scope.sql`: drop
    `public.search_materials(uuid, text, jsonb, integer, integer, text, text[])` and restore the
    five-argument definition from `20260815118000` (with its grants and comment).
15. `20260827107000_preview_warm_schedule.sql`: `select cron.unschedule(jobid) from cron.job
where jobname = 'wishly-preview-warm'`; drop `private.invoke_preview_warm_worker`; delete
    the `wishly_preview_warm_url` / `wishly_preview_warm_secret` Vault secrets.
16. `20260827106000_team_thumbnail_session.sql`: drop `public.assert_team_member`; delete
    grants with purpose `thumbnail_session`; restore `private.issue_team_transfer_grant`,
    `private.consume_team_transfer_grant` and the purpose check from `20260801093000`
    (without `thumbnail_session`).
17. `20260827105000_team_catalog_page_markers.sql`: drop
    `public.service_commit_thumbnail`, `public.service_claim_preview_warm`,
    `public.service_mark_folder_indexed`; restore `public.service_enqueue_catalog_reconciliation`
    from `20260801101000` (root-only queue). Prepared thumbnails in the bucket become
    unreachable but are harmless; delete the `team-thumbnail-cache` objects if desired.
18. `20260827104000_team_folder_tree_and_paging.sql`: drop `public.list_team_folder_page`,
    `public.list_team_folder_tree`, `public.team_material_kind`. Nothing else depends on them.
19. `20260827103000_team_material_index_columns.sql`: drop `public.remove_team_drive_selection`;
    drop triggers `team_materials_assign_selection` and `team_materials_provider_thumbnail_state` and
    their `private.` functions; drop the three indexes; drop columns `selection_id`,
    `folder_indexed_at`, `provider_thumbnail_state`, `provider_thumbnail_reason`, `provider_thumbnail_version`,
    `provider_thumbnail_claimed_at` from `public.team_materials`.
20. `20260827102000_team_connection_state_011.sql`: drop `public.service_record_access_expiry`,
    `public.service_touch_catalog_reconciled`, `public.service_mark_root_state`; set any
    `root_missing` connection to `needs_reauth`; restore the state and event-kind checks
    without the 011 values (delete 011 event rows first); drop columns `scope_set`,
    `access_expires_at`, `last_reconciled_at` from `public.team_drive_connections`.
21. `20260827101000_team_drive_selections.sql`: drop `public.service_list_connection_selections`,
    `public.add_team_drive_selection`, `public.list_team_drive_selections`; drop trigger
    `team_drive_connections_sync_root_selection` and `private.team_sync_root_selection`; drop
    `public.team_drive_selections`. Do this after `20260827103000` so the FK is gone.
22. `20260827100000_team_error_codes_011.sql`: delete the six 011 rows from
    `public.team_error_codes` (`SELECTION_UNREACHABLE`, `ROOT_SELECTION_REQUIRED`,
    `ROOT_MISSING`, `TREE_TOO_LARGE`, `THUMBNAIL_SESSION_EXPIRED`,
    `RESTRICTED_SCOPE_NOT_APPROVED`). Nothing references them by foreign key.
23. `20260823120000_team_ux_lifecycle.sql`: revoke and drop
    `public.list_team_trashed_materials(uuid, int, timestamptz)`,
    `public.delete_team_task(uuid, uuid)`, `public.delete_draft_team(uuid)`, and
    `public.leave_team(uuid)`. Then restore `private.record_team_audit`'s target key
    whitelist by re-running the definition from
    `20260801094000_team_security_foundation.sql` — do this _after_ dropping
    `delete_team_task`, and only once no `task.deleted` row remains, because the
    narrower whitelist rejects the `task_id`/`task_title` keys those rows carry.
    Nothing here is data: no team, task, material, or Drive file is removed by
    this rollback. Memberships already ended through `leave_team` stay ended, and
    draft teams already deleted are not recoverable — restore them from a backup
    if that matters.
24. `20260815117000_request_catalog_resync.sql`: revoke and drop
    `public.request_team_catalog_resync(uuid)`. Do not delete or cancel the
    resulting catalog jobs or Drive files during production recovery; allow an
    already queued scan to finish, or forward-fix its state explicitly.
25. `20260814102000_creative_library_security.sql`: first remove only
    `team_upload_batches`, `team_upload_batch_items`, `team_library_requirements`, `team_tasks`,
    and `team_task_attachments` from `supabase_realtime`; then revoke all feature RPC grants
    and drop the feature RLS policies. Do not remove any Drive file or sidecar.
26. `20260814101000_creative_library_actions.sql`: stop local Library workers and let their
    leases expire; then drop caller/service RPCs, the membership cleanup/task normalization
    triggers, feature `updated_at` triggers, and their private trigger/helper functions. Resolve
    every `reconciling` group intent before continuing, because catalog rollback cannot repair a
    provider-side partial move.
27. `20260814100000_creative_library_foundation.sql`: export task, contribution, processing
    result and provenance history if it must be retained. Drop in dependency order:
    `team_library_results`, the requirement current-result FK, private attempts, requirements,
    task attachments, tasks, upload items/batches, share preferences, contribution records,
    private enrichments/group intents/folder bindings; then remove Creative Library indexes,
    constraints and columns from `team_materials`. These steps remove only Postgres authority;
    transcript/translation files in Drive remain intact and must be reconciled explicitly.

28. `20260810113000_team_landing_render_delivery.sql` (feature 004 delivery helpers): revoke and
    drop `public.service_invalidate_landing_renders(uuid,text[])`,
    `public.service_get_landing_render_upload(uuid,uuid,uuid)`, and
    `public.service_get_landing_render_artifact(uuid,uuid,text)` plus
    `public.service_get_landing_render_artifact_by_id(uuid,uuid,uuid)` before rolling back the table.
29. `20260810090000_team_landing_renders.sql` (feature 004 — reverse after delivery helpers): revoke and
    drop `public.list_landing_renders(uuid, uuid[], text)`,
    `public.service_start_landing_render(uuid, uuid, uuid, text, text, text)`,
    `public.service_commit_landing_render(uuid, text, integer, text)`,
    `public.service_fail_landing_render(uuid, text)`, and
    `public.service_mark_landing_renders_stale(uuid, uuid)`; then drop
    `public.team_landing_renders`. The table is intentionally not in `supabase_realtime`, so no
    publication change is needed. If a test connection produced render artifacts, delete the
    hidden `.soty/landing-previews/` subtree through the service path first; this rollback never
    deletes source landing files.
30. `20260802100000_team_direct_member_testing.sql`: revoke and drop
    `public.service_direct_add_registered_member(uuid,uuid,text,text)`. Disable
    `TEAM_DIRECT_ADD_MODE` in Edge and web before rollback. Existing memberships are normal
    team memberships and must not be deleted; matching invitations intentionally remain in
    their recorded terminal state.
31. `20260801103000_team_analytics.sql`: revoke/drop
    `public.analytics_team_workspace`, then drop `private.team_pilot_enrollments`. Restore the
    prior `public.analytics_properties_are_safe_v2(jsonb)` body from
    `20260720130000_analytics_v2.sql`; do not drop it because analytics ingestion depends on
    that function. Export pilot interval evidence first if it must be retained.
32. `20260801102000_team_transfer_operations.sql`: revoke/drop `get_operation`,
    `get_material_provenance`, `cancel_team_operation`, and every `service_*` operation,
    source-binding, folder-resolution, transition/finalize/edit/mutation function introduced
    there. Then drop `private.team_operation_intents`. Reconcile any Drive-succeeded operation
    before removal; this rollback never deletes or rewrites its provider file.
33. `20260801101500_team_preview.sql`: revoke/drop `get_material_preview`,
    `service_get_material_transfer_context`, and
    `service_commit_landing_preview_validation`. Revoke outstanding preview grants through the
    existing service path first; cached agent preview directories are cleaned by agent shutdown,
    not by database rollback.
34. `20260801101000_team_catalog_search.sql`: unschedule only the named
    `wishly-team-catalog-sync` Cron job, revoke/drop all search/vocabulary/metadata and catalog
    worker `service_*` functions plus `private.invoke_catalog_sync_worker`; drop
    `team_materials_refresh_search`, its trigger, the search/facet/missing-value indexes, and
    the three landing/transcript identity constraints. Preserve or export transcript/catalog
    rows before removing search support.
35. `20260801100000_team_membership_actions.sql`: revoke/drop `list_team_members`,
    `update_membership`, `remove_member`, `transfer_ownership`, `list_team_audit_events`,
    `owned_team_count`, and `service_revoke_user_team_grants`. Transfer ownership or archive
    affected test teams first so account recovery never creates an ownerless team.
36. `20260801095000_team_invitation_drive_actions.sql`: drop the caller RPCs
    `create_team`, `list_my_teams`, `lookup_invitable_account`, every invitation action,
    `get_drive_connection_status`, and `list_team_materials`; then drop all public
    `service_*` Drive/OAuth functions and the private helpers
    `team_confirmed_email`, `team_expire_invitations`,
    `team_invitation_identity_matches`, and `upsert_google_drive_credential`. Revoke
    service/client grants before dropping. Detach/revoke any test credential through the
    service path first; this rollback never deletes Google Drive files.
37. `20260801094000_team_security_foundation.sql`: remove `team_operations` and
    `team_catalog_events` from `supabase_realtime`; drop the team RLS policies and triggers;
    revoke/drop every function in `private` created by the migration. Do this before dropping
    their backing tables so no definer or policy is left with a broken dependency.
38. `20260801093000_team_operations_audit.sql`: drop `public.team_catalog_events`,
    `public.team_audit_events`, `private.catalog_sync_jobs`,
    `private.team_transfer_grants`, then `public.team_operations`. This permanently removes
    operation recovery, leases, grants, and audit history.
39. `20260801092000_drive_vault_catalog.sql`: detach test connections first; delete their
    Vault secrets through the service accessor; then drop `public.team_material_links`,
    `public.team_materials`, `public.team_drive_connections`,
    `private.drive_oauth_transactions`, and `private.google_drive_credentials`. Drop the
    `private` schema only if no other migration uses it. No Google Drive file is deleted by
    these database steps.
40. `20260801091000_teams_members_invitations.sql`: drop
    `public.team_invitations`, `public.team_members`, and `public.teams`. Keep the `citext`
    extension if another feature uses it.
41. `20260801090000_team_contract_seed.sql`: drop `public.language_options`,
    `public.geo_options`, `public.team_error_codes`, `public.role_permissions`,
    `public.team_permissions`, `public.team_roles`, and finally
    `public.team_contract_settings`.

Never automate this recovery sequence against production. Export audit/provenance/catalog
records and confirm Vault/Google credential revocation before any destructive rollback.

## 20260830180000_finalize_overwrite_support.sql

Re-apply the previous `service_finalize_uploaded_material` definition (from
20260830150000 or the latest prior migration touching it): the three added
`version_of_material_id` conditions are the only changes — removing them
restores the old behavior (overwrite finalize rejected with SOURCE_CHANGED).

## 20260830190000_group_intent_release_reservation.sql

Re-apply the prior `service_complete_material_group_intent` definition (drop
the added `reservation_released_at` line in the succeeded update). Stale
held reservations released manually during this fix stay released.

## 20260903100000_two_factor_notebook.sql

Destructive and irreversible for stored data: the seeds live in Vault, and
dropping the table alone would leave every secret behind as an orphan nobody can
reach or account for. Delete the secrets **first**, through the pointer, and only
then the table:

```sql
delete from vault.secrets
where id in (select vault_secret_id from private.two_factor_entries);

revoke all on function public.list_two_factor_entries() from authenticated;
revoke all on function public.create_two_factor_entry(text, text) from authenticated;
revoke all on function public.update_two_factor_entry(uuid, text, text) from authenticated;
revoke all on function public.delete_two_factor_entry(uuid) from authenticated;

drop function if exists public.delete_two_factor_entry(uuid);
drop function if exists public.update_two_factor_entry(uuid, text, text);
drop function if exists public.create_two_factor_entry(text, text);
drop function if exists public.list_two_factor_entries();
drop function if exists private.two_factor_secret_is_plausible(text);

drop table if exists private.two_factor_entries;
```

Every stored 2FA seed is gone at that point, with no export and no recovery —
each affected person has to re-enrol two-factor authentication with the service
that issued it. Keep the `private` schema; other migrations use it.

## 20260905100000_team_accounts.sql

Feature 017. Dropping the tables loses every account and every agent's run note
in every space; there is no export. For an isolated development database:

```sql
alter publication supabase_realtime drop table public.team_account_agents;
alter publication supabase_realtime drop table public.team_accounts;

drop function if exists public.delete_team_account_agent(uuid, uuid);
drop function if exists public.update_team_account_agent(uuid, uuid, text, text);
drop function if exists public.add_team_account_agent(uuid, uuid, text, text);
drop function if exists public.delete_team_account(uuid, uuid);
drop function if exists public.rename_team_account(uuid, uuid, text);
drop function if exists public.create_team_account(uuid, text);
drop function if exists public.list_team_accounts(uuid);
drop function if exists private.team_agent_note(text);
drop function if exists private.team_account_name(text);

drop table if exists public.team_account_agents;
drop table if exists public.team_accounts;
```

## 20260905120000_team_task_agents.sql

Feature 017, part 2. Dropping the link table loses every tag on every task; the
accounts and agents themselves stay. For an isolated development database:

```sql
alter publication supabase_realtime drop table public.team_task_agents;
drop function if exists public.detach_team_task_agent(uuid, uuid, uuid);
drop function if exists public.attach_team_task_agent(uuid, uuid, uuid);
drop function if exists public.list_team_tasks(uuid, timestamptz, timestamptz, uuid, integer, text, uuid, uuid);
-- Re-create list_team_tasks, get_team_task and list_team_accounts from
-- 20260815115000, 20260814101000 and 20260905100000 respectively.
drop function if exists private.team_task_agent_tags(uuid);
drop table if exists public.team_task_agents;
alter table public.team_account_agents drop constraint team_account_agents_id_team_unique;
```

## 20260905140000_team_agent_runs.sql

Feature 017, part 3. Runs became rows; the old `note` column is gone. Reversing
keeps at most one run per agent (the newest). For an isolated development database:

```sql
alter table public.team_account_agents add column note text;
alter table public.team_account_agents add constraint team_account_agents_note_length
  check (note is null or char_length(note) between 1 and 120);
update public.team_account_agents as agent set note = (
  select run.note from public.team_agent_runs as run
  where run.agent_row_id = agent.id order by run.created_at desc limit 1);
alter publication supabase_realtime drop table public.team_agent_runs;
drop function if exists public.clear_team_agent_runs(uuid, uuid);
drop function if exists public.delete_team_agent_run(uuid, uuid);
drop function if exists public.update_team_agent_run(uuid, uuid, text);
drop function if exists public.add_team_agent_run(uuid, uuid, text);
drop function if exists public.update_team_account_agent(uuid, uuid, text);
drop function if exists public.add_team_account_agent(uuid, uuid, text, text);
drop function if exists private.team_agent_json(uuid);
drop function if exists private.team_agent_runs_json(uuid);
-- Re-create add/update_team_account_agent, list_team_accounts and
-- private.team_task_agent_tags from 20260905100000 / 20260905120000.
drop table if exists public.team_agent_runs;
```

## 20260905160000_team_task_date.sql

Feature 017, part 4. Dropping the column loses every date a person moved off
the creation day; nothing else depends on it. For an isolated development
database:

```sql
alter publication supabase_realtime drop table public.team_tasks;
alter publication supabase_realtime add table public.team_tasks (
  id, team_id, title, assignee_id, status, progress_max, progress_value,
  progress_manually_set, created_at, updated_at, completed_at
);
-- Re-create update_team_task from 20260830170000 and list_team_tasks from
-- 20260905120000 (both without task_date), then:
alter table public.team_tasks drop column task_date;
```

## 20260905180000_team_task_date_filter.sql

Feature 017, part 4b. Read-path only: no data is written or dropped. Reverting
puts the board back to filtering and ordering by `created_at`, so a task whose
date was moved answers for the day its row was made again.

```sql
drop function if exists public.list_team_tasks(
  uuid, timestamptz, timestamptz, uuid, integer, text, uuid, uuid, date, date
);
-- Re-create list_team_tasks from 20260905160000 (created_at range and order),
-- then:
drop function if exists private.team_task_sort_at(date, timestamptz);
```

## 20260906010000_library_processing_reaches_catalog.sql

Read-path only: two functions are redefined and no data is written or dropped.
`scan_library_requirements` and `claim_library_job` demanded
`library_stage = 'library'`, a column only the separate placement flow ever
writes — so in a space that simply connected a drive and started working, the
batch scanned an empty set and reported that everything was already up to date
beside fifty-five untranscribed videos. Both now read a null stage as library
work; `finds` stays excluded. Reverting restores the old reading, and the batch
goes back to seeing nothing until placement has run.

```sql
-- Re-create scan_library_requirements and claim_library_job from
-- 20260814101000_creative_library_actions.sql (the `= 'library'` form).
```

## 20260905200000_team_task_attachment_drive_version.sql

Read-path only: `get_team_task` gains `driveVersion` on each attachment, which
the card's "download re-stitched" needs to ask for the right revision. Nothing
is written or dropped; reverting only removes the field from the payload.

```sql
-- Re-create get_team_task from 20260830170000 (without driveVersion).
```

## 20260906020000_library_scan_counts_remaining_work.sql

`scan_library_requirements` counted every video every time: it offered to
transcribe six files that already carried a transcript and to translate
fifty-five that had nothing to translate yet — a hundred and sixteen "jobs"
where there were forty-nine. Transcription now skips a video whose active
`transcript` companion holds text, translation requires one, and requirements
that are no longer warranted are retired to `stale` instead of being counted
forever. The retirement is a write: reverting does not bring those rows back to
`pending`, though the next scan re-creates any that are genuinely still needed.

```sql
-- Re-create scan_library_requirements from 20260906010000.
```

## 20260906030000_library_scope_is_a_set.sql

Both batch RPCs took `p_source uuid`: the whole space, or exactly one file. So
a selection of four videos could not be processed at all, and a folder could
only be walked by asking the same question once per file. `p_sources uuid[]`
says the same thing for any number, bounded at 500. The old signatures are
dropped rather than kept alongside, so a named-argument call cannot land on two
candidates at once — which is also why reverting has to drop the new ones
first.

```sql
drop function if exists public.scan_library_requirements(uuid, text, uuid[]);
drop function if exists public.claim_library_job(uuid, uuid, text[], text, uuid[]);
-- Re-create both from 20260906020000 / 20260906010000 (the `p_source uuid`
-- form), then re-grant execute to authenticated.
```

## 20260906040000_processing_context_reaches_catalog.sql

The last place the batch still demanded `library_stage = 'library'`. The loop
claimed a job and then could not say what it was about: every claim came back
as NOT_FOUND, and a batch over two chosen videos reported "failed: 2" a second
after it started. The migration also returns the rows that failed for this
reason to `pending`, which is a write — reverting leaves them pending rather
than failed, and the next scan decides whether they are still work.

```sql
-- Re-create get_library_processing_context from
-- 20260814101000_creative_library_actions.sql (the `= 'library'` form).
```

## 20260906050000_retry_speaks_of_a_set.sql

`retry_failed_library_jobs` was the last function in this family still taking
one material, so "retry the failed ones" over a chosen set of four hundred fired
four hundred round trips from one press. It now takes the same `uuid[]` scope as
the scan and the claim, bounded at 500. Read-path shape only — the same rows are
returned to `pending` either way. The old signature is dropped rather than kept
alongside, so reverting has to drop the new one first.

```sql
drop function if exists public.retry_failed_library_jobs(uuid, uuid[]);
-- Re-create retry_failed_library_jobs(uuid, uuid) from
-- 20260814101000_creative_library_actions.sql, then re-grant execute to
-- authenticated.
```

## 20260906060000_scan_stays_inside_its_scope.sql

Three things were still team-wide inside a scoped scan: the two housekeeping
sweeps rewrote requirement rows across the whole space on every dialog open, so
reading the counts for three chosen files wrote to every other member's queue;
`landing_optimization` was keyed by the reader's interface language, so opening
the same space in EN and then UA created two requirements per landing and
doubled the count; and nothing indexed `source_material_id`, so every scoped
count and claim scanned the team's whole pending queue. The migration also
restores the repo's `revoke ... from public, anon` convention, which was lost
when three functions were dropped and recreated in 20260906030000/050000.

The rows already written under a language variant are carried over by
20260906070000, which renames them in place; this migration no longer touches
them.

```sql
drop index if exists public.team_library_requirements_source_idx;
-- Re-create scan_library_requirements from 20260906030000 (team-wide sweeps,
-- p_interface_language as the landing variant).
```

## 20260906070000_landing_variant_keeps_its_history.sql

The variant rename in 20260906060000 retired only the `pending` and `failed`
language-keyed landing rows. A finished optimisation is `ready` and kept its
`variant = 'uk'`, which does not collide with the new `'default'` on the unique
key — so the first scan after that migration would have offered a fresh job for
every landing that had already been optimised, in every space. This renames in
place instead: the most advanced row per source version becomes `'default'`, and
the rest are retired to `stale` under a variant of their own so they stop sitting
on the key the survivor needs.

Reverting is not useful on its own — the language variant a row had before is not
recoverable from the row. Revert 20260906060000's function first (which puts the
reader's language back in the variant), and let the next scan re-create what it
wants; the `'default'` rows stay as history.

```sql
-- No inverse. See above.
```

## 20260906080000_one_rule_for_housekeeping.sql

`.DS_Store` and its kind were hidden from the file list by a name rule in the
browser and by nothing anywhere else, so the folder tree's badge counted them
and the list's total did not — the same folder showed two numbers two hundred
pixels apart. `private.is_housekeeping_name` is the one rule now, read by
`list_team_folder_tree` and by both halves of `list_team_folder_page`. Read-path
only; nothing is written. Reverting brings the disagreement back and makes those
rows visible in the list again.

```sql
-- Re-create list_team_folder_tree and list_team_folder_page from
-- 20260827104000_team_folder_tree_and_paging.sql, then:
drop function if exists private.is_housekeeping_name(text);
```

## 20260906090000_folder_subtree_in_one_read.sql

"Process this folder and everything in it" read the drive one folder at a time
from the browser — up to five hundred sequential round trips, and a ceiling that
had to be explained when it was reached. `list_team_folder_subtree` answers the
same three things (the videos and landings, the folders passed through, whether
the read was cut short) in one query, bounded at depth 64 and at `p_max_folders`.
Read-path only. Reverting means restoring the client-side walk in
`apps/web/src/team/explorer/folderScan.ts`, deleted in the same change.

```sql
drop function if exists public.list_team_folder_subtree(uuid, text, integer);
```

## 20260906100000_counting_is_not_queueing.sql

Opening the batch window scanned, and the scan wrote a requirement row for every
candidate in scope — while the window said processing starts only after
confirmation. True of the processing; but those rows are what other members'
devices claim from, so reading the numbers enqueued the work for the space, and
closing the window left it enqueued. `p_commit` splits the two: the window opens
with `false` and counts candidates, Start runs the committing scan. The old
four-argument signature is dropped, so reverting has to drop the new one first.

```sql
drop function if exists public.scan_library_requirements(uuid, text, uuid[], boolean);
-- Re-create scan_library_requirements from 20260906060000 (no p_commit), then
-- re-grant execute to authenticated.
```

## 20260906110000_stale_work_can_come_back.sql

A requirement retired to `stale` keeps its row, and the row keeps the unique key
— so when the same job became warranted again (a video that had no transcript
gets one, and its translation becomes real work) the insert hit `on conflict do
nothing` and dropped it for good. The window counted the candidate and offered
it; the claim loop found no pending row and called the batch complete a second
after Start. A stale row is now revived; pending, leased, running and ready rows
are left exactly as they are. Reverting restores the silent drop.

```sql
-- Re-create scan_library_requirements from 20260906100000 (`do nothing`), then
-- re-grant execute to authenticated.
```

## 20260906120000_offered_work_can_be_claimed.sql

Two states let the window offer work the claim loop could not take. A `failed`
row was counted in the numbers over Start, revived by nothing, and skipped by
the claim, which takes `pending` only — a scope holding three failures from an
earlier session offered three jobs and finished with none. And a `ready` row
whose result was trashed left the video counted as needing work that could never
be claimed, because the video's own version had not changed and no sweep touched
the row. Start now revives `failed` alongside `stale`, a `ready` requirement
whose result is gone is retired before the inserts, and the retirement sweep
covers `failed` so a revived row is not offered when the work is no longer
warranted. Reverting brings both dead ends back.

```sql
-- Re-create scan_library_requirements from 20260906110000 (revival on 'stale'
-- only, no ready-result sweep, retirement over 'pending' only), then re-grant
-- execute to authenticated.
```

## 20260906130000_a_deep_read_says_it_was_cut.sql

`list_team_folder_subtree` stops at sixty-four levels, but reported `truncated`
from the folder ceiling alone — so a tree deeper than that dropped everything
below it and called the read complete, and the window above handed the scope
over as if it were the whole folder. It now ors in `max(depth) >= 64`, erring the
honest way: a tree exactly sixty-four deep with nothing under it is called cut,
which costs a person one extra sentence and never a missing file. Read-path only.

```sql
-- Re-create list_team_folder_subtree from 20260906090000 (breadth-only
-- truncation), then re-grant execute to authenticated.
```

## 20260906140000_history_says_what_it_happened_to.sql

Every history line read as the action, the person, the outcome and the time, and
never the thing it happened to — so three stopped jobs were three identical rows
and the page was unreadable. `list_team_audit_events` now also returns
`subject_label`: the file's name, an invitation's address, or the file behind a
stopped job's operation, resolved at read time so a renamed file reads under the
name it has. Read-path only; nothing is written. The drop-and-create also
restores the `p_limit`/`p_before` defaults, whose loss made the panel's first
read match no signature at all.

```sql
drop function if exists public.list_team_audit_events(uuid, integer, timestamptz);
-- Re-create list_team_audit_events from 20260828120000 (without subject_label),
-- keeping `p_limit integer default 50, p_before timestamptz default null`, then
-- re-grant execute to authenticated.
```

## 20260906200000_tasks_carry_tags.sql

Tags on tasks (018): two new tables (`team_task_labels`, `team_task_label_links`),
their read/write functions, and a `list_team_tasks` that gained `p_labels` (keep
the tasks carrying any of the given tags), `p_sort` (`date` or `label`) and a
`labels` column; `get_team_task` gained `labels` too. Nothing existing changed
shape: a caller that sends neither new argument gets exactly the page part 4b
returned. Reverting drops the dictionary and every tag hung on a task; no task
is touched.

```sql
drop function if exists public.list_team_tasks(
  uuid, timestamptz, timestamptz, uuid, integer, text, uuid, uuid, date, date, uuid[], text
);
-- Re-create list_team_tasks and get_team_task from 20260905180000 /
-- 20260905200000 (no labels, no p_sort), then re-grant execute to authenticated.
drop function if exists public.attach_team_task_label(uuid, uuid, uuid);
drop function if exists public.detach_team_task_label(uuid, uuid, uuid);
drop function if exists public.list_team_task_labels(uuid);
drop function if exists public.create_team_task_label(uuid, text, text);
drop function if exists public.update_team_task_label(uuid, uuid, text, text);
drop function if exists public.delete_team_task_label(uuid, uuid);
drop function if exists private.team_task_labels(uuid);
drop function if exists private.team_task_label_key(uuid);
drop function if exists private.team_task_label_name(text);
alter publication supabase_realtime drop table public.team_task_label_links;
alter publication supabase_realtime drop table public.team_task_labels;
drop table if exists public.team_task_label_links;
drop table if exists public.team_task_labels;
```

## 20260906210000_the_board_narrows_to_one_person.sql

`list_team_tasks` gained `p_assignee` (one person's tasks) and `p_unassigned`
(the ones nobody is on); asking for both is `INVALID_INPUT`. Adds
`team_tasks_assignee_idx`. Read-path only — nothing is written, and a caller
that sends neither argument gets exactly the page 018 part 1 returned.

```sql
drop function if exists public.list_team_tasks(
  uuid, timestamptz, timestamptz, uuid, integer, text, uuid, uuid, date, date, uuid[], text,
  uuid, boolean
);
-- Re-create list_team_tasks from 20260906200000 (no p_assignee/p_unassigned),
-- then re-grant execute to authenticated.
drop index if exists public.team_tasks_assignee_idx;
```

## 20260906220000_agents_carry_money_and_tags.sql

Feature 019. Renames `team_task_labels` to `team_labels` and gives it a `scope`
(`task` / `agent`); adds `team_agent_labels`, the two money columns on
`team_account_agents`, and the generic label RPCs in place of the task-only
ones. Reverting drops the agent tags, both money columns and every figure in
them; the task tags survive under the old table name.

```sql
drop function if exists public.attach_team_agent_label(uuid, uuid, uuid);
drop function if exists public.detach_team_agent_label(uuid, uuid, uuid);
drop function if exists public.set_team_agent_money(uuid, uuid, integer, integer);
drop function if exists public.clear_team_agent_topups(uuid);
drop function if exists public.list_team_labels(uuid, text);
drop function if exists public.create_team_label(uuid, text, text, text);
drop function if exists public.update_team_label(uuid, uuid, text, text);
drop function if exists public.delete_team_label(uuid, uuid);
drop function if exists private.team_agent_labels(uuid);
drop function if exists private.team_label_scope(uuid, text);
alter publication supabase_realtime drop table public.team_agent_labels;
drop table if exists public.team_agent_labels;
alter publication supabase_realtime drop table public.team_account_agents;
alter table public.team_account_agents drop column topup, drop column balance;
alter publication supabase_realtime add table public.team_account_agents (
  id, team_id, account_id, agent_id, created_at, updated_at
);
alter table public.team_labels drop column scope;
alter table public.team_labels rename to team_task_labels;
-- Re-create private.team_agent_json, private.team_task_labels,
-- private.team_task_label_key and the four *_team_task_label functions from
-- 20260906200000, then re-grant execute to authenticated.
```

## 20260906230000_the_balances_can_be_cleared_too.sql

Feature 019, part 2: `clear_team_agent_balances`, the mirror of
`clear_team_agent_topups` for what an agent has left. Adds one function and
nothing else; reverting takes the button's server side away and leaves every
figure where it is.

```sql
drop function if exists public.clear_team_agent_balances(uuid);
```

# Catalog progress lease and faster scheduling (20260907140000)

Deploy the previous `catalog-sync` function first (it uses the unchanged legacy
checkpoint). Restore `private.claim_catalog_sync_jobs` from `20260907100000` and
`private.invoke_catalog_sync_worker` from `20260815102000`; reschedule
`wishly-catalog-sync` to `* * * * *`. The new save/release RPCs can remain unused
until all in-flight workers have finished. No catalog rows need to be deleted.

## 20260915010000_product_catalogs.sql

Feature 022: a video's product catalog sheet. Deploy the previous `drive-ops` first, so nothing
creates or links a catalog while the schema goes away. Sheets already created stay in Drive and
in the catalog as ordinary spreadsheets; unlinking them is what lets the old constraint return.

```sql
drop function if exists public.service_link_product_catalog_companion(uuid, uuid, uuid, uuid, jsonb);
drop function if exists public.service_get_team_product_catalog_settings(uuid);
drop function if exists public.get_material_product_catalog(uuid, uuid);
drop function if exists public.set_team_product_catalog_settings(uuid, jsonb);
drop function if exists public.get_team_product_catalog_settings(uuid);
drop table if exists public.team_product_catalogs;
drop table if exists public.team_product_catalog_settings;
update public.team_materials
   set companion_of = null, companion_kind = null
 where companion_kind = 'product_catalog';
alter table public.team_materials drop constraint if exists team_materials_companion_kind_check;
alter table public.team_materials
  add constraint team_materials_companion_kind_check
  check (
    (companion_of is null and companion_kind is null)
    or (companion_of is not null and companion_kind in ('transcript'))
  );
```

## 20260915140000_catalog_updater.sql

Feature 023, delivery 1: the catalog updater. Unschedule the worker first so no round runs while the
schema goes away. Sheets already updated keep their shifted IDs; nothing in Drive needs undoing.

```sql
select cron.unschedule(job.jobid) from cron.job as job where job.jobname = 'wishly-catalog-updater';
drop function if exists private.invoke_catalog_updater_worker();
drop function if exists private.catalog_updater_endpoint(text);
drop function if exists public.service_retry_catalog_update(uuid, text, text, timestamptz);
drop function if exists public.service_complete_catalog_update(uuid, text, integer);
drop function if exists public.service_claim_catalog_updater_items(text, integer, integer);
drop function if exists private.claim_catalog_updater_items(text, integer, integer);
drop function if exists public.service_open_catalog_updater_rounds();
drop function if exists public.stop_team_catalog_updater(uuid);
drop function if exists public.save_team_catalog_updater(uuid, uuid[], text, boolean);
drop function if exists public.get_team_catalog_updater(uuid);
drop function if exists public.list_team_product_catalogs(uuid);
drop function if exists private.catalog_updater_state(uuid);
drop function if exists private.catalog_updater_interval(text);
drop function if exists private.live_product_catalogs(uuid);
drop table if exists public.team_catalog_updater_items;
drop table if exists public.team_catalog_updaters;
alter table public.team_product_catalogs
  drop constraint if exists team_product_catalogs_update_error_check,
  drop constraint if exists team_product_catalogs_update_count_check,
  drop column if exists last_update_error,
  drop column if exists last_updated_at,
  drop column if exists update_count;
```

## 20260916070000_refresh_material_revision.sql

Processes on a file whose Drive version moved without its bytes go back to failing at finalize.

```sql
drop function if exists public.service_refresh_material_revision(uuid, text, text, text);
```

## 20260916100000_catalog_sync_outage_guards.sql

Re-apply `private.invoke_catalog_sync_worker()` from
`20260907140000_catalog_progress_keeps_its_lease.sql`,
`private.claim_catalog_sync_jobs(text, integer, integer)` from that same migration, and
`public.get_drive_connection_status(uuid)` from
`20260801095000_team_invitation_drive_actions.sql`. This restores the silent invalid-config
return and the mismatched connection ordering, so prefer a forward fix in production.

## 20260916120000_catalog_updater_restitch_web.sql

Feature 023: re-stitched copies prepared by an open Soty tab. Turn re-stitching off in every updater
first (`update public.team_catalog_updaters set restitch = false`) and let the worker delete the
retired copies, or they stay in Drive as ordinary materials; the copy each sheet points at stays.
Then re-apply the delivery-1 definitions of `save_team_catalog_updater`, `stop_team_catalog_updater`,
`private.catalog_updater_state`, `private.invoke_catalog_updater_worker`,
`service_claim_catalog_updater_items(text, integer, integer)` and
`service_complete_catalog_update(uuid, text, integer)` from `20260915140000_catalog_updater.sql` after
the drops below.

```sql
drop function if exists public.service_forget_restitch_copy(uuid, boolean);
drop function if exists public.service_claim_retired_restitch_copies(integer);
drop function if exists public.service_complete_catalog_update(uuid, text, integer, uuid);
drop function if exists public.service_claim_catalog_updater_items(text, integer, integer);
drop function if exists public.service_record_restitch_output(uuid, uuid, text, text);
drop function if exists public.service_complete_restitch_job(uuid, uuid, bytea, text, text);
drop function if exists public.service_heartbeat_restitch_job(uuid, uuid, bytea, integer);
drop function if exists public.service_bind_restitch_job_operation(uuid, bytea, uuid);
drop function if exists public.service_claim_restitch_job(uuid, uuid, bytea, integer);
drop function if exists private.retire_restitch_spares(uuid, uuid[]);
drop function if exists private.queue_restitch_jobs(uuid);
drop table if exists private.catalog_restitch_operations;
drop table if exists private.catalog_restitch_jobs;
drop table if exists public.team_catalog_restitch_copies;
alter table public.team_product_catalogs drop column if exists current_video_link;
```

## 20260916130000_catalog_updater_custom_interval.sql

Move every custom interval back to a preset first
(`update public.team_catalog_updaters set update_interval = '1d' where update_interval not in ('1h', '1d', '1w')`),
then restore the preset-only rule and function body from `20260915140000_catalog_updater.sql`:

```sql
alter table public.team_catalog_updaters drop constraint if exists team_catalog_updaters_interval_check;
alter table public.team_catalog_updaters
  add constraint team_catalog_updaters_interval_check check (update_interval in ('1h', '1d', '1w'));
```

## 20260916140000_task_conflict_answers_at_once.sql

Re-apply `public.update_team_task` from `20260905160000_team_task_date.sql` (the same body with the
stale-copy refusal raised as SQLSTATE 40001).

## 20260928150000_team_agent_two_factor.sql

Remove the encrypted Vault values before dropping their pointers. Team agents and their ordinary
account data remain intact; only the optional 2FA credentials are removed.

```sql
delete from vault.secrets as secret
using private.team_agent_two_factor as credential
where secret.id = credential.vault_secret_id;
drop function if exists public.add_team_account_agent_with_2fa(uuid, uuid, text, text, text);
drop function if exists public.list_team_agent_two_factor_seeds(uuid);
drop trigger if exists team_agent_two_factor_delete_secret on private.team_agent_two_factor;
drop function if exists private.delete_team_agent_two_factor_secret();
drop table if exists private.team_agent_two_factor;
```

## 20260929100000_team_account_two_factor.sql

Rolling back removes social-account 2FA seeds. The former agent association is intentionally not
recreated: the new meaning is one seed per social account, and the old per-agent assignments were
discarded when the migration moved them. Restore from a database backup if those credentials are
needed after rollback.

```sql
delete from vault.secrets as secret
using private.team_account_two_factor as credential
where secret.id = credential.vault_secret_id;
drop function if exists public.set_team_account_two_factor_seed(uuid, uuid, text);
drop function if exists public.list_team_account_two_factor_seeds(uuid);
drop trigger if exists team_account_two_factor_delete_secret on private.team_account_two_factor;
drop function if exists private.delete_team_account_two_factor_secret();
drop table if exists private.team_account_two_factor;
```

## 20260930130000_release_security_hardening.sql

No independent rollback: this migration only tightens permissions and RLS. Keep the
hardening in place while either object exists; the objects themselves are removed
by their originating migrations' rollback steps above.

# Feature 027 — daily agent finance

The 20261003100000–20261003103000 migrations preserve undated money in
`team_agent_finance_legacy` and make old writes fail closed. After any daily
entries exist, never drop the finance tables, restore old write RPCs, or copy
daily values back to undated balance/topup. A UI rollback leaves finance editing
unavailable until a forward fix. Export/read access and original legacy values
remain preserved. Validate rollback against a disposable local snapshot first.

### Finance draft-team guard (20261003104000)

Forward fix preferred. To revert only this guard, restore
`public.delete_draft_team(uuid)` from `20261003103000_team_agent_finance_operations.sql`.
Do not restore the pre-finance version from `20260823120000_team_ux_lifecycle.sql`:
it would let an owner delete a draft space that already holds money history.

### Finance history paging (20261003105000)

Forward fix preferred. To revert only the paging, restore
`public.list_team_agent_finance_history(...)` from
`20261003101000_team_agent_finance_values.sql`; later redefinitions (for example
`20261125110000_team_agent_transfer_rehome.sql`) must then be re-applied on top.
No data is changed. The older form loads an agent's whole transfer archive at once.

# Finance delete compatibility (20261003106000)

Forward-only clarification: transferred agents without financial journal or legacy data remain deletable. A former social account remains protected when its placement explains an agent with financial history. Do not restore the older guard functions: that would reintroduce the deferred-FK failure for transfer-only agents. All monetary archive protections remain enabled. No applied finance migration should be edited.

### Agent finance calendar ranges (20261003107000)

Forward-only widening of snapshot periods to 366 inclusive days. Existing money,
placements, journals and authorization are unchanged. To temporarily hide ranges,
roll back only the source UI; do not remove historical records or edit applied
migrations. A narrower server policy requires a new forward migration.

### Catalog link variation (20261004100000)

Drop `get_team_catalog_updater_random_link_variation(uuid)` and
`set_team_catalog_updater_random_link_variation(uuid, boolean)`. Drop
`service_claim_catalog_updater_items(text, integer, integer)` and restore its
definition and grants from `20260918120000_catalog_updater_grow.sql`. Then drop
`team_catalog_updaters.random_link_variation`. Catalog snapshots can retain the
`randomLinkVariation` key; older workers ignore it.

### Manual full Drive resync (20261006120000)

Forward fix preferred. To roll back only this migration, restore
`public.request_team_catalog_resync(uuid)` from
`20260927010000_catalog_resync_role_guard.sql` and
`public.get_team_folder_resync_status(uuid, uuid)` from
`20260924100000_catalog_sync_ownership.sql`. No data or jobs are removed by
this migration; already queued full scans remain valid.

## 20261008100000_sync_orphan_recovery.sql

Forward fix preferred: the data repair at the end of this file is idempotent
and nothing it does needs undoing. To revert the behaviour only, restore
`private.claim_catalog_sync_jobs(text,integer,integer)` from
`20260924160000_catalog_sync_fairness.sql`,
`public.service_retry_catalog_sync_job(uuid,text,text,timestamptz,boolean)` and
`public.service_complete_catalog_sync_job(uuid,text,text,text)` from
`20260924100000_catalog_sync_ownership.sql`,
`public.request_team_folder_resync(uuid,text)` from
`20260924140000_catalog_discovered_subtrees.sql`,
`public.request_team_catalog_resync(uuid)` and
`public.get_team_folder_sync_status(uuid,uuid)` from
`20261006120000_manual_root_resync_status.sql` and
`20260924110000_catalog_scan_generations.sql`, and
`private.invoke_catalog_sync_worker()` from
`20260916100000_catalog_sync_outage_guards.sql`. Reschedule
`wishly-catalog-sync-retention` to `select private.cleanup_catalog_sync_retention()`
and drop `private.run_catalog_sync_maintenance()`, `private.sweep_catalog_sync_orphans(integer,interval)`,
`private.recover_catalog_sync_feed(uuid,interval)`, `private.nudge_catalog_sync_feed(uuid)`
and `public.find_team_folder_sync_request(uuid,text)`. Keep the new columns
(`error_detail`, `scan_completed_at`, `lease_lost_count`, `recovery_count`,
`last_recovery_at`): they carry defaults and older functions ignore them.
Jobs the sweep retired as `REPLAY_TIMEOUT`, `CANONICAL_FAILED` or
`CONNECTION_DETACHED` stay terminal; a new manual request creates a fresh scan.
Cursor provenance is never touched by this migration or its rollback.

## 20261008110000_sync_diagnostics_view.sql

`drop view public.analytics_catalog_sync_jobs;` — the grant to
`wishly_analytics_ro` goes with it. No data is written or removed by this
migration; the `analytics -- sync` command simply stops working until the
view is restored.

## 20261015100000_sync_requests_and_cancel.sql

Stop the web from calling the keyed request RPCs first (the older two-argument
forms keep working). Then drop `public.cancel_team_folder_sync(uuid,uuid)`,
`public.find_team_folder_sync_request_by_key(uuid,text)`,
`public.request_team_folder_resync(uuid,text,text)`,
`public.request_team_catalog_resync(uuid,text)`,
`private.record_catalog_sync_request(...)`, and the fenced overloads
`public.service_upsert_catalog_page(uuid,text,bigint,uuid,text,jsonb)` and
`public.service_tombstone_catalog_files(uuid,text,bigint,uuid,jsonb)` (the
worker must be rolled back to call the unfenced forms). Restore
`public.request_team_folder_resync(uuid,text)`, `public.request_team_catalog_resync(uuid)`,
`private.claim_catalog_sync_jobs`, `public.get_team_folder_sync_status(uuid,uuid)` from
`20261008100000_sync_orphan_recovery.sql`; `private.lock_catalog_sync_lease` from
`20260924100000_catalog_sync_ownership.sql`; `private.join_catalog_subtree` from
`20260924140000_catalog_discovered_subtrees.sql`; `service_commit_catalog_scan_page`,
`service_resolve_catalog_candidate`, `service_finish_catalog_folder` from
`20260924110000_catalog_scan_generations.sql`; the diagnostics view from
`20261008110000_sync_diagnostics_view.sql`. Keep `private.catalog_sync_requests` and the
new job columns: they hold history and defaults, and nothing older reads them.
No catalog rows or cursors change in either direction.

## 20261022100000_sync_replay_fencing.sql

Roll the `catalog-sync` function back first: the worker built for this
migration calls the fenced overloads. Then drop
`public.service_catalog_sync_lease_live(uuid,text,bigint)` and the fenced
overloads of `service_invalidate_landing_renders`, `service_mark_folder_indexed`,
`service_mark_root_state`, `service_touch_catalog_reconciled` and
`service_enqueue_catalog_reconciliation` (the ones whose first three arguments
are `uuid, text, bigint`); the unfenced originals are untouched. Restore
`public.service_begin_catalog_folder` from `20260924110000_catalog_scan_generations.sql`,
`public.service_finish_catalog_folder`, `private.claim_catalog_sync_jobs` and the
diagnostics view from `20261015100000_sync_requests_and_cancel.sql`. Keep
`catalog_sync_jobs.no_progress_runs`. Jobs retired as `NO_PROGRESS` stay failed;
a new request starts a fresh scan.

## 20261029100000_restitch_sources.sql

Roll the web back first (the panel of this release writes `set_restitch_sources`),
then `drive-ops` (its claim calls `service_draw_restitch_screens` and
`service_defer_restitch_job`). Then drop, in this order:
`public.service_defer_restitch_job(uuid,bytea,text,interval)`,
`public.service_draw_restitch_screens(uuid,uuid,uuid[])`,
`public.draw_restitch_screens(uuid,uuid[])`, `private.draw_restitch_screens_for(uuid,uuid,jsonb,uuid[])`,
`public.set_member_restitch_sources(uuid,text,jsonb)`, `public.set_restitch_sources(uuid,text,jsonb)`,
`private.replace_restitch_sources(uuid,uuid,text,jsonb)`, `public.list_restitch_sources(uuid,text)`,
`private.restitch_listing_json(uuid,uuid)`, `private.restitch_pool_json(uuid,uuid,text)`,
`private.restitch_pool_images(uuid,uuid,text)`, `private.resolve_restitch_pending(uuid)`,
`private.restitch_image_ok(text,bigint,text,text)`, and the table `public.team_restitch_sources`.
Restore `public.set_restitch_defaults(uuid,jsonb)`, `public.set_member_restitch_defaults(uuid,jsonb)`
from `20260929150000_member_restitch_preferences.sql` and
`private.effective_restitch_defaults_json(uuid,uuid)` from
`20261001011000_restitch_defaults_owner_lookup.sql`. Drop the `source_mode` columns from
`team_restitch_defaults` and `team_member_restitch_preferences` last: a row saved in `drive`
mode has empty id lists, so after the rollback that space shows as "not configured" and the
owner re-publishes from a local library. The error codes may stay in `team_error_codes`.

The INSERT policy on the bucket was dropped on purpose. To reopen the bucket for writes
(only together with the rolled-back web), re-create it verbatim from
`20261001010000_restitch_storage_policy_access.sql`:

```sql
create policy team_restitch_images_write on storage.objects for insert to authenticated
with check (
  bucket_id = 'team-restitch-images'
  and (storage.foldername(name))[2] = auth.uid()::text
  and case when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then private.can((storage.foldername(name))[1]::uuid, 'view', auth.uid())
    else false end
);
```

## 20261105100000_restitch_bucket_retirement.sql

Reserved for the approved deletion of the legacy `team-restitch-images` objects
(feature 030, release C). Not written yet; it will carry an explicit object list
and no bucket-wide delete. Deleted objects cannot be restored, which is why the
list is approved first.

## 20261008120000_team_agent_transfer_safety.sql

Forward-fix only after use. Retain same-day audit placements, task account
snapshots, transfer events and finance receipts. Do not restore strict
`ends_on > starts_on` over audit-only zero intervals, and do not grant the
unguarded eight-argument finance setter to authenticated clients. A reverted
web build must leave financial editing unavailable until a placement-aware
client is restored. Preserve task tags and their historical account filter;
removing the snapshot columns would rewrite history on the next transfer.
Deploy the new migration and the placement-aware web client together.

## 20261009100000_team_agent_finance_backdating.sql

Forward-fix only after historical entries have been written. The initial
placement starts at `0001-01-01` as a technical lower bound, not an asserted
account creation date. Do not restore registration-date boundaries over
backdated finance values or alter transfer boundaries. Preserve placement IDs,
versions, finance receipts, amounts and audit events. Rolling back the UI alone
does not remove historical data or require deleting it.

## 20261009110000_team_task_copy.sql

Disable clipboard pasting in the web client before dropping
`public.copy_team_tasks(uuid, uuid[])`. Preserve already-created task copies,
their labels, attachments and audit records. The RPC copies attachment
references, never Drive files, and its batch is atomic.

## 20261128100000_media_companion_projection.sql

Feature 012 (T003/T004/T007). Re-apply `public.list_team_folder_page` from
`20260918160000_folder_page_companions.sql`, `public.search_materials` from
`20260918100000_search_by_word_start.sql` and `public.service_link_transcript_companion` from
`20260902090000_retired_companion_leaves_drive.sql`; then drop
`public.find_reusable_transcript(uuid, uuid)`, `private.has_readable_transcript(uuid, uuid)` and
the index `team_materials_active_checksum_idx`. A web build that calls
`find_reusable_transcript` treats a missing function as "nothing to reuse" and transcribes as
before. Fingerprints already stamped on videos stay; they are harmless data.

## 20261201100000_smarter_material_search.sql

Space search rework (weighted document, name-first ranking, infix and typo tolerance,
`p_recursive`, `matchedIn`/`snippet`). To roll back:

1. `drop function public.search_materials(uuid, text, jsonb, integer, integer, text, text[], boolean);`
   then re-apply `public.search_materials` from `20261128100000_media_companion_projection.sql`
   together with its revoke/grant (`revoke all … from public, anon, authenticated, service_role;
grant execute … to authenticated`) and the comment from `20260827108000_team_search_scope.sql`.
   A web build that asks for `p_recursive` gets PGRST202 and retries without it (direct-children
   scope); rows simply lack `matchedIn`/`snippet`.
2. Re-apply `private.refresh_team_material_search()` from `20260916220000_material_notes.sql` and
   backfill the unweighted vector with the same trigger-silencing DO block this migration uses
   (disable `team_materials_set_updated_at`, `team_materials_thumbnail_state`,
   `catalog_material_mutation`; `update … set search_tsv = <old expression>`; re-enable). Leaving
   the weighted vector in place is also harmless: the old search ignores weights.
3. Optional cleanup: `drop function private.material_search_document(text, text[], text, text,
text, text, text)`, `private.name_fuzzy_match(text, text)`, `private.name_similarity(text,
text)` and `drop index if exists public.team_materials_name_trgm_idx`. Keep the `pg_trgm`
   extension; other objects may come to depend on it.

## Launches — 20261201110000 / 111000 / 112000

Local rollback only after exporting any wanted Launch history: revoke the new Launch RPCs,
remove `team_launch_signals` from `supabase_realtime`, drop new public/private Launch functions
with their exact signatures, then drop `team_launches` active-revision FK and the new
`team_launch_*` tables in dependency order. No existing Tasks/accounts/materials/catalog data
is removed. Production rollback is an additive corrective migration, never rewriting these
files or deleting historical results. No production migration is applied by this implementation.

## 20261202121000_transfer_grant_retention.sql

Stop `soty-transfer-grants-retention` first with `cron.unschedule` for that exact
job. The cleanup function/index can remain, or drop
`private.cleanup_team_transfer_grants(integer)` and
`private.team_transfer_grants_retention_idx` after the job has stopped.
If removing the full index, restore the previous expiry index on `expires_at`
where `revoked_at is null` first. Already-cleaned expired tickets cannot be
restored by rollback. No material,
operation or stored file is deleted by the function.

## 20261202120000_landing_grant_reuse.sql

Redeploy the previous `drive-transfer` source to resume random tickets. Keep the
additive service-only RPC, nullable reuse key and index until no function uses
them; existing grants remain consumable through their hashes and expire normally.
Do not remove grant rows or user data as a rollback.

## Launches — durable catalog / coordinator / defaults / diagnostics (20261201113000, 122000–125000)

These are additive implementation migrations, not a production deployment. Before any local rollback, stop the Launch executor and settle pending intents/cleanup; preserve its receipts until every owned resource is reconciled. Never infer ownership from a name or delete resources belonging to published/historical revisions.

For a local-only rollback, revoke/drop the new `service_*catalog_intent`, `service_plan_catalog_resources`, `service_reconcile_catalog_result`, `service_retry_catalog_child` and `service_*launch_generation`/`service_attach_launch_catalog` routines by their exact signatures in these files; then drop `private.catalog_generation_sharing` before `private.catalog_generation_intents`. Restore the preceding analytics guard from `20261117100000_analytics_guard_contract.sql` only together with a compatible client; drop `public.analytics_launch_generations` and its read-only grant; remove the defaults validation trigger before its private function. Existing Tasks, catalogs, materials and Drive files are retained. A production correction would be a new forward migration, not rewriting applied SQL or destroying historical results.

## Launches — projections, source identity and replay corrections (20261201126000–135000)

Keep existing catalog/material/Drive resources and all immutable Launch revisions. Local rollback
requires stopping the Launch executor before dropping the new restore/reuse RPCs by their exact
signatures. Restore previous source/list/detail function definitions only with the matching web
build. Remove the Launch workspace invalidation publication entry before its signal table; remove
the material-operation/updater/reference guard triggers before their private guard functions.
Dictionary normalization correction and protected resume fields can remain with older clients.
Never drop the catalog intent journal while an unpublished output or uncertain permission needs
reconciliation. Production corrections must be forward migrations.

## Launches — provider-free hosted settlement (20261201136000)

Stop the scheduled catalog updater before rolling back locally. Restore
`private.invoke_catalog_updater_worker()` from `20261127100000_restitch_cache_cleanup.sql`,
then drop `public.service_settle_launch_batch(integer)` and `private.launch_settlement_due()`.
Use the matching prior worker build. Existing completed results and cancelled states remain;
this path neither deletes Drive files nor rolls back permissions. It does not resolve uncertain
provider work, which must retain its journal for ownership-aware cleanup.

## Launches — fault isolation, cleanup claims and recovery dispatch (20261201137000–139000)

Stop both hosted recovery endpoints before any local rollback. Keep all cancellation journals,
sharing receipts and provider IDs until cleanup is settled. Roll back the worker/drive-ops build
together with the exact service cleanup/list-recovery routines; restore the previous scheduler
definition (136000) before dropping `private.launch_cleanup_due()` /
`private.launch_catalog_recovery_due()`. Do not delete registered catalogs or materials.
`service_finish_launch_cleanup` deliberately preserves unknown permission/create outcomes
in `canceled_with_cleanup_pending`; rollback must not relabel them canceled. Unknown causes
are stored as closed codes, never SQL exception text. Production corrections remain forward-only.

## Launches — restitch preparation and settlement (20261201141000–146000)

For a local rollback, stop Launch execution and use the matching prior worker/web build.
Restore the previous settlement wakeup predicate and catalog attach definition before dropping
`service_settle_launch_restitch_batch(integer)`, `settle_launch_restitch(uuid,uuid)` and the
private settlement routine. Remove the reserved-key start and cancellation triggers before
their functions. Keep `private.launch_restitch_preparations` until every bound operation and
uncertain output is reconciled. Preserve generated videos, catalogs and immutable revisions;
rolling back must never turn a canceled parent into accepted work. Production corrections
remain forward migrations. The latest-secret worker readiness correction may remain.

## Launches — local runner, retry and immutable video reuse (20261201147000–151000)

Use a matching older web/worker build and stop Launch executors before local rollback.
Restore the previous catalog recovery list, attach and receipt definitions before removing
`service_link_launch_restitch_catalog`, `get_launch_restitch_reuse` and the private reuse
predicate. Restore the prior detail projection and bind implementation before removing
`process_attempt` or the explicit retry RPC. Retain all preparation rows, prior attempt steps,
copy ledger rows and historical material identities; do not detach or trash videos shared by
multiple Launch revisions. Completed copy ownership stays with its original catalog while
new immutable Launch catalog references record reuse. Production corrections remain forward-only.

## Launches — retention, publication and retry fences (20261201152000–160000)

Stop Launch executors and ordinary cleanup workers before a local rollback. Restore
matching prior claim/retention, material write/trash, ancestor-lock, catalog-link,
publication and unlock routines together with their matching web/worker build.
Do not remove retention guards while any immutable revision references its files
or while an unpublished output is unresolved. Preserve cancellation journals,
restitch preparations, attempt steps and catalog reservations. Unknown outcomes
must stay unsettled; do not relabel partial/interrupted work as editable or canceled.
Keep checksum identity receipts and prior manual revisions intact. Restore the
previous override validation only with a compatible client; larger saved SUB values
remain historical data. Production correction is forward-only and never deletes
historical catalogs or videos as a rollback side effect.

## Launches — working copies, frozen resources and request cancellation (20261201161000–172000)

Stop matching Launch executors before local rollback and restore the matching
web/worker build, analytics guard and diagnostic view together. Preserve immutable
manual revisions, frozen catalog checkpoints, registered output references and
canceled-request tombstones. Never remove the acceptance fence while late or
uncertain acceptance requests can still arrive: that would resurrect canceled work.
The unfenced acceptance function is intentionally not callable by service_role;
only the fenced wrapper is exposed. Restore the wrapper and grants as one unit.
Do not remove registered-output retention while a catalog or video remains in the
workspace, and do not trash historical resources as a rollback side effect.
Production corrections remain forward-only.

## Launches — preparation receipts, bounded steps and authority loss (20261201173000–176000)

Stop the matching recovery worker before local rollback. Preserve recorded failure
causes and step receipts; never reinterpret failed preparation as unaccepted work
or a revoked actor as permission to publish. Restore the preparation wrapper and
its unchecked-function grants together; browsers must never bypass the wrapper.
Restore the recovery predicate, dispatcher due predicate and authority-settlement
call as one compatible unit. Authority loss does not prove native termination or
provider cleanup. Keep those receipts pending until their independent proof exists.

## Launches — existing-installation error vocabulary (20261201177000)

This additive migration synchronizes the closed error vocabulary for installations
that applied the older seed. Keep the codes while matching web, worker or stored
diagnostic receipts reference them. Do not remove historical failure evidence;
production vocabulary corrections remain forward-only.

## Launches — cleanup lease presence (20261201178000)

Keep the cleanup authorization and settlement routines together. Missing owner
or lease expiry explicitly revokes cleanup authority, even with matching fences.
Do not restore the earlier nullable comparison logic: it could authorize a
provider effect after its lease was removed. No historical resources are deleted
as a migration or rollback side effect.

## Launches — restitch upload phase (20261201179000–181000)

Deploy the matching Edge handler and migration together, with older Launch upload
handlers drained before using `not_started` as proof. The marker is private and
nullable: `NULL` means legacy or unknown, `started` means a Drive request may
have happened. Never backfill old rows as `not_started`. Stop the matching worker
before rollback; keep unresolved uploads in cleanup_pending and preserve every
provider/material receipt. Migration 180000 makes missing phase/tool values fail
closed on installations that applied 179000 before its corrected guard.
Migration 181000 serializes the final upload-start authorization against parent
cancellation using the existing launch → generation → child lock order. Keep
that order when changing either path; an earlier authorization order could read
an active parent while cancellation was in progress.

Migrations 182000–183000 add a service-only lease and a marked native-video
cleanup receipt. Stop the hosted worker before rollback. Never clear the private
phase or delete a material as a rollback shortcut: unregistered uploads with
unknown Drive outcomes must remain cleanup_pending. The corrected claim query
in 183000 is also present in 182000 for fresh databases.

Migrations 184000–185000 add the local-upload quiescence receipt and require it
before a provider cleanup claim. Migration 186000 wakes the hosted worker for
quiesced native-video cleanup even without a catalog intent. Restore the prior
`private.launch_cleanup_due()` definition from 138000 if rolling back 186000.
Drain the matching agent version before rollback; a canceled database child
alone does not prove the native uploader has stopped. Preserve pending rows
without a receipt.
Migration 187000 adds a five-minute retry delay for uncertain video cleanup.
Restore `service_finish_launch_video_cleanup` from 182000 only with the worker
stopped; retain the `cleaned` phase until provider-free settlement completes.
Migration 188000 locks new copy requests during generation. Restore `copy_launch`
from 163000 only together with a matching UI; committed request replay is
preserved in both versions and must never create another copy.
Migration 189000 binds a failed Launch catalog child retry to the exact child
attempt that existed when the actor explicitly retried the parent. Stop the
Launch worker before restoring the earlier `retry_launch_generation` and
`service_retry_catalog_child` definitions together. Do not lower an existing
`attempt_no`, clear a registered intent, or retry a terminal child merely to
complete a rollback; preserve its catalog reservation and output receipts.
Migration 190000 keeps a permission in `cleanup_pending` when an `anyone`
grant appears after the provider's create reply was lost. Do not roll this
guard back while such ledger rows exist: the earlier function can relabel an
uncertain grant as preexisting and falsely settle a canceled Launch. Keep the
worker stopped for any function replacement and preserve pending receipts.
Migration 191000 marks grants on a positively trashed, owned unpublished sheet
as cleaned in the same fenced transaction. Grants on source videos and images
remain separate pending receipts. Restore the prior finish routine only with
the worker stopped; preserve existing `cleaned` receipts during rollback.
Migration 192000 adds exact source-permission cleanup behind a service lease,
consumer proof and a short catalog-start fence. Deploy it with the worker that
reads the new permission plans and confirms deletion by listing the exact ID.
Stop that worker before a forward-only correction. Preserve `cleaned`,
`retained` and unknown ledger rows; never replace an unknown lost-create reply
with an assumed owned grant. If the worker is rolled back, leave cancellation
pending rather than deleting a source grant without the matching fence.
Migration 193000 adds the producing `generationId` to the protected revision
projection. A rollback can restore the prior `private.launch_revision_json`
definition from 110000 without data changes, but browser result visibility
then loses its run correlation. Treat delivery as unknown until the projection
and matching web build are restored; do not count revision-only receipts as
proof that a particular generation reached the user.
Migration 20261202123000 enables and forces RLS on the private restitched-folder
registry. Keep it enabled during rollback; the existing security-definer worker
continues to use the table, and no data rewrite is needed.
Migration 20261202124000 exposes only active member IDs and display names to
Launch viewers for assignment controls. Dropping this function requires the
matching web build to stop calling it; keep the stronger member-management
permission on `list_team_members`.
Migration 20261202125000 factors the existing copy date calculation into
`private.launch_tomorrow` so deterministic timezone boundaries can be tested.
Restore the previous `copy_launch` definition from 188000 before dropping
that helper; committed copy receipts must remain unchanged and replayable.
Migration 20261202126000 makes the restricted Launch diagnostic view return a
non-null active-result flag for drafts and failed attempts. Do not restore the
nullable expression from 172000 while the read-only CLI expects a boolean;
keep the view content-free and repair it forward instead.

### 20261202132000_launch_dictionary_management

Drop `public.edit_launch_dictionary(uuid,text,uuid,text,text,text,text)` to remove
management writes. Restore the prior analytics guard from
`20261201172000_launch_cancel_diagnostic_code.sql` only after rolling back clients.
Dictionary rows and revision snapshots are retained; no data rollback is required.

### 20261202134000 — Launch restitch pool scope

Reapply `prepare_launch_restitch_unchecked` from
`20261202133000_launch_automatic_restitch.sql` to roll back the function change.
Also restore `private.launch_restitch_settings_version` from
`20261201131000_launch_content_identity.sql`, then drop the private helper
`private.launch_restitch_pool_user(uuid,uuid)`. No rows are changed. The rollback restores the known
incorrect personal-pool lookup for inherited settings; prefer a forward fix.

### 20261202135000 — Launch reuse input identity

Prefer a forward fix: restoring the old guards reintroduces stale duration reuse.
If required, restore only `private.launch_reusable_restitch` from
`20261201151000_launch_restitch_reuse.sql` and `public.service_reuse_launch_catalog`
from `20261201132000_launch_content_reuse.sql`, then drop
`private.launch_restitch_config_identity(jsonb)`. Keep the additive diagnostic
`reuse_evidence` column and provenance index; old CLI versions ignore them, and
Postgres cannot remove a view column through CREATE OR REPLACE VIEW. This
migration changes no stored revisions, settings, files, or generation states.

### 20261202136000 — Launch reuse checkpoint

Restore only `public.service_reuse_launch_catalog` from
`20261202135000_launch_reuse_input_identity.sql`. This preserves the corrected
input guards but restores the premature catalog-registering checkpoint. No data
changes need reversing.

# 039 Catalog manager profiles (`20261203110000_catalog_manager_profiles.sql`)

This migration copies each catalog's effective content switches into
`team_catalog_update_profiles`. Before reverting, export those rows: reverting loses
independent per-catalog choices and attempt history. Drop the
`analytics_catalog_updates` view, `retry_team_catalog_update`,
`cancel_team_catalog_update`, `patch_team_catalog_update_profile`,
`list_team_catalog_update_profiles`, `list_team_catalog_update_attempts` and
`track_catalog_update_result`/`track_catalog_update_round` triggers and functions.
Drop `seed_catalog_update_profile` and its trigger, then the attempt/profile tables
and private `catalog_update_reconciliations` table. Remove the
`reconciliation_required`, `default_restitch` and `last_update_error_at` columns.
Drop the service begin/finish/unknown/claim/resolve reconciliation functions.
Restore all replaced
`private` and `public` updater function bodies from their immediately preceding
migrations, including claim, queue, sync, retry, interval, manual run and
restitch setter. This is a local rollback guide, not an authorization to modify
production data.

## 20261204160000 — Catalog calendar schedules

Prefer a forward correction. Export `team_catalog_update_profiles.schedule` before
any rollback; these are user choices, not disposable cache entries. To disable
calendar execution without deleting choices, replace only the scheduled worker's
`next_catalog_schedule(...)` expression with the preceding elapsed interval
expression. Retain its workspace entitlement, reconciliation, due-time and lease
checks. Restore the preceding profile patch/interval-setter behavior from
`20261203110000_catalog_manager_profiles.sql` if reverting the corresponding UI,
so old clients cannot edit calendar schedules. Keep the additive schedule column,
its validation helper, the appended profile-list field and analytics view fields;
older callers ignore them. Removing view fields requires replacing the view and
its grants/dependencies and is unnecessary for a behavior rollback. Remove the
new timing helper only after no function references it. This guide does not
authorize resetting beta or modifying production.

## 20261204170000 — Authoritative catalog settings observations

Prefer a forward fix. The journal is committed history: export it before any
schema removal, and never recreate historical changes from present-day settings.
To stop capture, disable the five constraint triggers
`catalog_profile_settings_journal`, `catalog_interval_settings_journal`,
`catalog_record_settings_journal`, `catalog_material_settings_journal` and
`catalog_material_deleted_journal` on their profile/item/catalog/material tables.
Keep the private journal, lock-head and installation-metadata tables and the three read-only analytics views;
`analytics_catalog_settings_coverage.capture_enabled` becomes false when any of
those triggers is disabled. Report capture as unavailable from that point rather
than treating the retained latest rows as fresh settings. Re-enabling triggers does not reconstruct changes
during the gap: record fresh observation baselines with an explicit new coverage
boundary through a forward migration before making trend claims again. If full
removal is required, first remove the analytics views and their grants, then the
triggers, `private.track_catalog_settings_observation`,
`private.record_catalog_settings_observation` and
`private.catalog_settings_observation`, then the private tables after exporting
them. No product profile, schedule, material or credential needs to be deleted.

## 20261204180000 — catalog manager active count

Forward-only additive RPC field. To roll back presentation, deploy the prior web; it ignores `activeCount`. If reverting the database separately, restore `public.get_team_catalog_updater(uuid)` from `20260915140000_catalog_updater.sql` (the same authentication/view permission guard and `private.catalog_updater_state(p_team)` return). Do not reset catalog schedules, attempts or history. Apply through the normal release process; local beta application is not production promotion.

## 20261205100000_tariff_catalog_recovery

034 recurring-catalog increment. No new tables or columns. Before rollback stop candidate rollout;
keep current data and profile/calendar schedules. Forward compensation must restore the definitions
of `private.apply_tariff_pauses`, `private.after_space_tariff_change` and
`public.resume_team_catalog_updater` from `20261130110000_space_tariffs_background.sql` /
`20261130100000_space_tariffs.sql`, and `private.catalog_settings_observation` from
`20261204170000_catalog_settings_journal.sql`. Drop trigger `space_tariff_capture_catalog_pause`
on `public.space_tariffs`, then functions `private.capture_tariff_catalog_pause()` and
`private.restore_tariff_catalog_schedules(uuid)`. Previously restored schedules remain active;
do not turn them off or replay their catch-up rounds. Review false preference observations if
restoring the historical observation function. Full one-off/agent recovery has not shipped in this migration.

### 037 workspace UX receipts and image choice (20261205120000–20261205127000)

Forward-only. Before any rollback, stop the existing catalog-updater lane from claiming
new task cleanup and reconcile every `claimed` receipt against the exact Drive object.
Do not clear its reference fence while the provider outcome is unknown. Restore trashed
files only through the ordinary authorized restore flow; never infer reclaimed quota.
Retain task-upload provenance, copy receipts and bulk item keys until all accepted work
has settled and the corresponding client has been rolled back. A compensating migration
may then remove the diagnostic view and revoke the new client/service RPCs, drop the
new receipt tables and their triggers, and restore the previous dispatcher body and
analytics-property guard. Keep every pre-existing catalog/Launch recovery lane. Remove
`task_cleanup_reference_fence` triggers only after no cleanup claim remains. Never drop
`team_operations`, user materials, task links or the existing upload journal. Removing
optional image settings fields does not rewrite historical frozen jobs. Validate the
compensation in an isolated database before any separately authorized release.

## 034 durable recovery and native delegation (20261205110000, 20261206100000–110000)

Stop `soty-workspace-recovery` and the `team-recovery` endpoint before a local rollback. Revoke native
delegations and stop participating agents before restoring older claim/heartbeat routes. Never weaken
current tariff checks while a previously leased worker is running. Keep WorkspacePause/PauseItem,
RecoveryItem, original one-off attempts and operation receipts until every unresolved item is reconciled;
do not delete snapshots to make a rollback appear clean.

Roll the web/agent capability back together with Edge routing. The browser preparer must not compete
with a still-authorized native delegation. Restore the exact pre-migration functions from the prior
migration chain, including catalog settings/attempt hooks and sync dispatch. Retain unresolved private
records; deleting terminal history is only permitted after the documented 30-day retention and no live
updater reference. Vault replay responses and expired credentials can be removed independently after
revocation. Keychain/DPAPI deletion is per explicit installation disable, never a production-wide reset.

These migrations have only local implementation evidence here; this is not a production rollback command.

### 034 late-output fence (`20261206120000`)

Keep the source/version/configuration receipt columns on `private.catalog_restitch_operations`.
They fence promotion of uploaded files after a lease, permission, source or configuration change.
Existing operations without a receipt become retired cleanup entries. Do not roll back to an
unfenced `service_record_restitch_output` while old workers can still finish. The cleanup worker
must deploy with `service_authorize_catalog_cleanup`; a missing/failed authorization stops deletion.
A provider HTTP request already sent cannot be canceled atomically by PostgreSQL: retain its actual
completion receipt even if access closes in flight. Never report such a receipt as a resumed job.

### 20261206130000_membership_access_signals

If06132000 is present, roll it back first as described below.
Rollback requires web rollback first: stop subscribing to `team_membership_access_signals`.
Then drop view `public.analytics_membership_access_signals`, trigger `membership_access_changed`
on `public.team_members`, function `private.signal_membership_access_change()`, and table
`public.team_membership_access_signals` (Postgres removes its publication membership).
This discards only invalidation metadata. It does not restore or change memberships, roles,
permission overrides or protected audit history. Clients must authoritative-reread on reconnect.

`20261206131000` adds the attachment-reference fence on that new team table. Removing
only this trigger intentionally makes cleanup coverage incomplete and retains orphan candidates;
do not bypass the coverage check. Rolling back the table removes the trigger with it.

### 20261206132000_membership_manager_invalidation

Restore only the body of `private.signal_membership_access_change()` from06130000 (do not replay its table-creation migration). Drop `membership_invitation_changed` on `public.team_invitations`, then `private.signal_membership_invitation_change()`, then `private.bump_membership_access_signals(uuid,uuid)`. Own-row table/RLS, affected-client invalidation and cleanup reference fence remain. This removes manager live invalidation; manager pages again require reconnect/refresh. Shared revision wiring in the web is backward compatible. No membership, invitation or audit data is deleted.

### 20261206133000_membership_signal_force_rls

Retain FORCE ROW LEVEL SECURITY while the team signal table exists: it is part of the
platform-wide team-table boundary. A web/function rollback does not require removing it.
For a complete feature rollback, remove the manager invalidation functions/triggers as
described above, then remove the signal table/view using the06130000 procedure; dropping
the table removes the flag too. Do not leave a non-forced team table behind as a standalone
rollback. No membership, invitation or protected content rows are changed by this migration.

### 20261206139000_process_error_codes

Retain the additive PROCESS_RESULT_UNCERTAIN catalog row when rolling back agent or Edge code. Historical operations and diagnosis may continue to contain this code. No schema, permissions, user rows or provider objects need removal; deleting the catalog row is not a required rollback step. The applied base seed and account-code extension remain immutable.

### 20261206139500_recovery_execution_fence

Keep the one-time operation fences and public checkpoint wrapper during an agent or Edge rollback. Older Edge code must still receive a failure on a reserved checkpoint rather than permission to execute again. Do not grant service_role direct execution of private.service_team_recovery_core, rename that core back over the wrapper, or delete a fence to retry an uncertain operation. Resolve the existing operation and its output first; a new explicit operation has its own identity. Fences follow normal operation retention through the foreign key. The read-only reservation projection contains no credential or provider payload and can remain for diagnosis.

### 20261206139700_recovery_execution_reference_fence

Retain this trigger while team_recovery_execution_fences exists. It registers the execution metadata as a conservative material consumer and blocks late references to an already claimed task-file cleanup. Dropping it disables verified orphan cleanup through the existing unknown-consumer check; bypassing that check or exempting the table is not an acceptable rollback. Removing the complete execution feature requires reconciling its operation fences first, as described above.

### 20261206139900_recovery_diagnostics_readonly

Retain the explicit SELECT-only service-role grants on both recovery diagnostic views. Application rollback does not require mutation through a diagnostic projection. Do not restore ALL privileges or allow deletion of execution/ownership fences through an updatable view. Keep source schema-scoped default ACL restoration in isolated verification so its privileges match the running Supabase baseline; removing that restoration weakens test fidelity rather than rolling back product behavior.

## 20261206139950 — bounded recovery retention

Keep the bounded sweep when rolling application code back: its signature and lifecycle guards are unchanged. It selects at most100 records per security-retention class and100 eligible lifecycle roots, skipping locked candidates; cascaded descendants are not a fixed row budget. Vault pointer/receipt detachment and secret deletion remain transactional. Do not restore the unbounded deletion statements as an application rollback. The six supporting indexes may remain; removing them does not restore different access or retention rights. No local Beta application or production deployment is implied by this source migration.

## 20261206139975 — recovery actor receipt and scoped retirement (source only)

Not applied locally or deployed at this checkpoint. Preserve the one-time checkpoint wrapper and private-core ACL when changing this function. Desktop redeem's actorId is additive; retirement is authenticated only by its own current/previous refresh hash and cannot select a different actor or operation. It cancels only unfinished process operations bound by that delegation's credentials/receipts, revokes their transfer grants and uses canonical cancellation audit; published results and unrelated operations are not selected. Once a native retirement queue is in use, do not roll the server back to an endpoint that cannot acknowledge those handles, and do not delete the pending handle merely because an old endpoint refuses the action. Older producer/agent compatibility still requires validation before cutover. This does not authorize production deployment.

## 20261206139980 — browser retirement attempt receipts (T167 isolated draft)

Not applied to Beta or production at this checkpoint. Revert the matching observed-RPC web/CLI code before removing this contract. Preserve any diagnostic evidence required by the operator; dropping the new receipt tables destroys that evidence. The original `public.retire_team_recovery_installation(uuid)` and its actor/installation locking must remain intact.

In one guarded schema transaction: drop `public.analytics_recovery_retirement`; drop `public.retire_team_recovery_installation_observed(uuid,uuid)`; drop the new wrapper `private.sweep_workspace_recovery()`; rename `private.sweep_workspace_recovery_before_retirement_receipts()` back to `sweep_workspace_recovery`; drop `private.sweep_recovery_retirement_receipts()`; then drop only `private.team_recovery_retirement_rates` and `private.team_recovery_retirement_attempts`. Restore the original sweep privileges and the complete preceding definition of `private.task_cleanup_reference_tables()` from migration20261205122000; remove only the two exact identity-table exemptions introduced by358, preserving all conservative consumer checks. Do not alter/delete native delegations, credentials, enrollment state, the normal lifecycle sweep implementation or the existing cron schedule. Rerun the isolated migration chain and retirement/retention diagnostics checks. This is a rollback procedure, not an instruction to run it against production.

## 20261206140000 — launch offer defaults

Source migration only; no production application is implied. Roll back the web feature first and retain the new table, RPCs, validation and content-free invalidation trigger: older clients continue using the unchanged workspace RPC signature and replay digests. Keeping dormant offer profiles preserves saved settings. Do not drop the table or narrow the budget validator while saved manual-budget profiles exist. A destructive schema downgrade requires an explicit data-preservation plan; ordinary application rollback requires no database writes.

## 20261206140500 — Launch offer defaults reference fence

Retain `task_cleanup_reference_fence` while `team_launch_offer_defaults` exists. It registers this consumer with the existing conservative reference scan and rejects late material references after cleanup has been claimed. An application rollback requires no schema action. Removing or disabling this trigger makes cleanup coverage unknown and retains files as `cleanup_unverified`; do not bypass that check or exempt this table. A complete offer-defaults feature removal must preserve saved profiles as described above. This source fix does not authorize a production migration.

## 20261206141000 — Tariff domain clock

The forward migration is now present in ROOT source; retained beta remains on360 migrations and production was not changed. Restore real tariff time and remove any owned local acceptance overlay before applying `supabase/rollback/20261206141000_tariff_time_seam.sql`. The rollback restores19 prior function definitions, the real-time starts_at default and named hourly notice schedule before dropping private.tariff_now. It does not delete application rows. Production rollback requires the canonical production runbook and authorization.

The combined361migration disposable run passed948pgTAP assertions,2actual Auth clock tests and26native tests, including actual rollback/forward with nonempty synthetic tariff and Launch-offer data preserved. This is a NEXT source integration proof, not a production rollback or current ROOT full canonical result. Evidence: `release/acceptance/acceptance-036-fresh-20261021/drive-followup/t011-native-auth-clock-proof.json`. Guarded live CLI, notice capture under overlay and physical UI calendar agreement remain open.

## 20261206145000 — Launch catalog live updates

Forward-only behavior correction; no data rewrites. To restore the old blocking behavior, reapply only private.guard_launch_catalog_updater and private.guard_launch_catalog_reference from 20261201130000, and public.service_reuse_launch_catalog from 20261202136000. Existing schedules would then be blocked again; disable them through the normal ACL-checked updater before rollback. Do not delete catalogs, revisions or update attempts. No grants, RLS or retention guards change.

## 20261206145100 — Launch restitch updater swaps

Preserve the reference-based cleanup fences and the catalog-SUB wrapper. Revert this change only together with disabling Launch-linked catalog updates: restoring guard_launch_copy_retirement from 20261201152000 while leaving swaps enabled can strand a delivered update. The prior linker and inner attach definitions are in 20261201151000 (the inner attach is named service_attach_launch_catalog_before_catalog_sub after 20261206142000). Never delete retained video materials or their ledger/reference rows as part of rollback.

### 20261206145200 — Launch restitch with a versioned catalog SUB

Restore `service_link_launch_restitch_catalog` from 20261206145100 only after active Launch catalog registrations settle. This restores the previous URL check and therefore reintroduces refusal of a restitched catalog whose SUB includes its reserved catalog name; no rows or published revision snapshots are rewritten. Keep the catalog-SUB publication wrapper and all provenance/lease guards.

## 20261206145300_launch_complete_profiles

Additive launch profile fields (date/timezone, original URL and notes) use the existing protected RPCs, scope versions and idempotency receipts. No profile is rewritten. Prefer rolling the UI forward. A UI rollback must retain all stored fields and prevent an older client from silently replacing a complete profile with its former reduced whitelist. Do not strip those fields or restore the old validator while complete profiles are still writable. For a database rollback, first stop profile writes, retain a protected backup, restore the prior definitions of `private.validate_launch_defaults_row` and `private.save_launch_defaults`, then drop `private.launch_profile_details_valid(jsonb)` only after removing its callers. Existing rows remain protected; this does not affect launch revisions or generated resources.

## 046 original-only processing

Forward-only retirement migrations preserve ready results, provider files and companion links.
Unfinished requirements/attempts/operations are canceled with FEATURE_RETIRED and process
grants revoked in the same transaction as writer fences. Do not run a down migration,
restore old grants, delete files, or relabel old translations as originals. A lock timeout
or deadlock aborts the whole migration: inspect the transaction outcome and retry the
affected canonical migration only after confirming rollback. Old compiled in-flight calls
may return LEASE_EXPIRED; a fresh post-cutover call returns FEATURE_RETIRED.
A provider upload already outside the transaction may remain unregistered; retain the
existing ownership/reconciliation evidence rather than deleting files indiscriminately.

## Search cache exclusion — 20261206149200

To revert `20261206149200_search_excludes_cache_subtrees.sql`, restore only
`public.search_materials(uuid, text, jsonb, integer, integer, text, text[], boolean)`
from `20261201100000_smarter_material_search.sql`. No indexed rows are changed
or deleted by this migration; do not drop the function or its existing grants.

## Integrated launch analytics guard — 20261207092000

Restore the guard definition from `20261206154000_catalog_image_analytics_guard.sql` only after assignment producers are disabled. This removes assignment-action acceptance and does not change existing event rows.

### 20261207094000–20261207098000 · Launch assignment and recovery correction

Forward fixes only for application rollout. The optional-assignment migration removes only the matching reservation requirement and preserves active-account/source fences. Process source matching accepts a known unchanged binary checksum while retaining strict identity for other operations. Cancellation returns protected readback and cleanup can prove exact completed uploads under its lease; cataloged outputs are retained. Do not restore the mandatory assignment gate or remove retained-phase support while affected operations exist. No production data reset, down migration or deletion of cancellation evidence is part of recovery. The diagnostic view is SELECT-only for the analytics role and contains no provider IDs, paths, names or tickets. Validate using launch-state, process-output-ownership-sql, launch-generation-hook and launch-recovery regressions before promotion.

### 20261207099000 · Launch progress retry projection

Adds only the accepted parent attempt counter to protected Launch detail. It preserves existing assignment/source/result fields and permissions; older clients ignore the additive field and newer clients accept older servers without it. Do not conflate this counter with per-step attempt history when diagnosing a retry. The UI must retain completed earlier phases and reset only the affected retry scope. Verify launch-step-contract, launch-state and launch-progress-memory before rollout.

### 20261207100000 — native screen failure receipt

Forward-only recovery correction. To disable the new report action, restore
`service_team_recovery` from `20261206139975_recovery_actor_retirement.sql`.
Existing operation failures, transfer revocations, audit evidence and execution
fences must remain. Do not replay native work or clear blocked journals. The
previous private wrapper may remain inaccessible; it grants no service access.

### 20261207101000 · Launch note colors

Additive optional JSON field; no stored rows are rewritten. Roll back the UI before
restoring the validator from 20261206143000. Existing colored notes must remain
readable and editable: keep the additive validator while any such notes exist.
Never strip user notes or rewrite immutable revisions to perform a rollback.

### 20261207102000 — Launch original-video update policy

Keep the profile policy binding while original-video recovery is exposed. A UI rollback needs no schema change. The wrapper delegates all actor/lease/fence and exact registered catalog checks before changing only that catalog’s restitch flag; unrelated update flags and team defaults are retained. Do not restore inherited team stitching defaults on existing catalogs as rollback. Full removal must first remove the recovery promise and retain committed policy choices. No production application is authorized by this change.

### 20261207103000 — Bounded calendar timezone validation

No user rows or schedule choices are rewritten. Keep the direct PostgreSQL timezone lookup while calendar schedules are enabled; restoring the pg_timezone_names scan can reintroduce statement timeouts in profile saves, constraints and scheduler reads. A UI rollback needs no schema change. Preserve the existing validation shape and DST contract. Applied only to local beta for verification; no production migration is authorized.

### 20261207110000_commercial_access_guards.sql

Forward-only commercial hardening. Do not delete identity reservations or mutation receipts:
that would permit a second Google identity or replay a paid-period change. Do not restore old
OAuth guards, ownership transfer, or legacy administrator mutation entry points as a rollback.
A rollback of the web must retain the revision/idempotency-aware admin client; an older admin
page receives WRONG_STATE and must be refreshed. Existing Team capacities are preserved by
extra-seat compensation during the 3→2 catalog conversion. Never rerun that conversion by hand.
Google allowlist/quota and the explicit legacy cutover are separate release checks. Repair any
failed rollout forward after readback; there is no automatic data/provider rollback.

Commercial R01–R07 follow-up (same unreleased migration): preserve the populated principal
reservations, ambiguous-identity review markers, mutation receipts and privacy-safe commercial
journal. Removing credentials or auth accounts must not remove reservations. Approval now needs
a fresh affected-space preview revision. Old three-argument approval calls fail closed.
Capacity migration preserves prior sold totals even when already over capacity; resolve those
observations explicitly, never delete pupils or add free seats as rollback. Browser pending grants
must be reconciled before clearing storage or switching browsers. The analytics projection is
read-only evidence of commit/observation, not Google quota, payment or browser delivery proof.

### 20261207111000 — Commercial mutation cleanup reference fence

A UI rollback needs no schema action. Keep `task_cleanup_reference_fence` on
`private.commercial_tariff_mutations` while its JSON receipts exist. Removing the
fence makes material-reference coverage unknown and retains cleanup candidates;
never exempt this table or delete its idempotency receipts to restore cleanup.

### 20261207112000 — Designated no-tariff Drive owner access

Keep the existing legacy designation enabled for the 1.3.0 owner-approved rollout.
A web rollback needs no schema change. Do not delete approved identity reservations
or grant global admin rights/a synthetic tariff as rollback. Reverting these Drive
checks would block an otherwise authorized legacy owner; removing designation remains
an explicit operator action and must also revoke Drive admission consistently.

### 20261207113000 — Catalog generation diagnostic projection

Additive read-only evidence; no application rows, generation fences or provider
files are changed. A web rollback needs no schema action. Prefer retaining this
restricted projection for diagnosis. If removal is explicitly authorized through
the release runbook, remove only `public.analytics_catalog_generations`; never
drop or rewrite `private.catalog_generation_intents` or its checkpoint receipts.
The CLI detects a missing/inaccessible view and reports unknown evidence. Before
re-enabling the view, reset inherited defaults for every consumer and grant only
SELECT to service/analytics roles; no INSERT, UPDATE or DELETE privilege belongs
on this projection. Never apply rollback SQL automatically or against an unknown
release outcome.

### 20261207115000 — Catalog generation failure diagnosis

Additive restricted projection over the existing fenced private checkpoint; no
RPC signature, lease, idempotency receipt or provider file is changed. A web
rollback needs no schema action. Retain the normalized checkpoint code as
diagnostic evidence. If explicitly authorized removal is needed, restoring only
the view definition from 20261207113000 makes newer checkpoint-only causes
unknown; it must not delete or rewrite intents/checkpoints. Preserve SELECT-only
ACLs for service/analytics and deny writes to every consumer. Do not claim a
nonfailed current snapshot still has the earlier interrupted failure. Never run
rollback SQL automatically or while a release outcome is unknown.

### 20261207120000 — Drive mutation preflight refusal receipts

The new service-only RPC fails only a still-pending trash/restore operation with
no material-group intent, under the same operation row lock as the existing
running transition. A reused/advanced or unknown write must retain its receipt
and reconciliation path. Roll back the Edge caller before explicitly removing
this RPC; never substitute an unconditional failed transition or classify
client-reported permission errors as proof that no write occurred. Preserve all
bulk items, operation keys and material-group checkpoints. A missing/newer RPC
leaves the operation nonterminal rather than asserting a false failure. No
automatic rollback or production repair is authorized.

### 20261207124000 — Catalog claim eligibility and retained receipts

Retain the handoff actor, extended expiry and output-observed markers: removing
them after copy cleanup or Stop destroys independent recovery evidence. Restore
claim and profile functions only through an explicitly reviewed forward migration;
never mark uncertain operations failed or replay an upload as rollback. The old
claim function reintroduces the multi-installation deadlock and cannot interpret
retained output receipts. Keep view SELECT and helper EXECUTE grants restricted
to the analytics role; clients and service_role cannot read this diagnostic view.
The new view is optional for the CLI, which reports unavailable coverage if absent.
Native empty-claim telemetry requires an agent release. No automatic rollback or
production data repair is authorized.

### 20261207125000 — Scope manual retries to accepted attempts

The RPC signature and authorization are unchanged. Preserve accepted attempt
snapshots and existing retry diagnostics. Reverting the function to its older
implementation reintroduces resets for pending selections in mixed bulk requests;
use an explicitly reviewed forward correction instead. Do not rewrite attempts
or clear uncertain-operation fences as rollback.

## 047 catalog file action analytics

`20261207130000_catalog_file_action_analytics.sql` extends the closed diagnostic
vocabulary with `action=share`, `file_surface=material|catalog_manager` and an explicit
`storage_kind=unknown` when connection metadata is unavailable. It does
not change application rows or permissions. To withdraw the candidate before any
production activation, revert its producers with it. A reviewed forward migration
can restore the exact `analytics_properties_are_safe_v2` definition from
`20261207114000_workspace_read_analytics_guard.sql`; already applied history stays
immutable. Old clients omit the optional surface and remain accepted. Restoring the
old guard while new producers still run would reject their events.

`20261207131000_catalog_manager_snapshot.sql` adds an invoker-only read RPC that
combines the existing authorized projections in one statement snapshot. The
previous RPCs and their grants are unchanged. Withdraw its web consumer before a
reviewed forward migration drops `public.list_team_catalog_manager_snapshot(uuid)`.
No application rows need restoration.

047 follow-up deltas remain additive and unactivated in production:

- `20261207132000_catalog_reliability_error_codes.sql` adds closed failure codes.
  Retain their reader mappings while historical diagnostics may reference them.
- `20261207133000_catalog_export_context.sql` adds a service-only live catalog/actor
  download authorization check. Withdraw the XLSX grant/range consumer before any
  reviewed forward removal; do not issue native Sheets media grants as a fallback.
- `20261207134000_catalog_progress_identity.sql` enriches the invoker snapshot
  through an explicitly view-authorized helper. Withdraw identity-dependent UI,
  restore the preceding snapshot definition in a reviewed forward migration, then
  remove the helper. No attempt, catalog or provider data is rewritten.
- `20261207135000_catalog_cancel_observed_round.sql` adds a process-authorized,
  row-locked stop bound to an observed round/attempt. Withdraw its web consumer
  before forward removal. An error in the new route must never fall back to the
  unfenced legacy route. Existing in-flight provider lease protection remains.

The 047 analytics guard also admits `file_delivery=browser_handoff|agent_saved|
url_visible`. Withdraw those producers before narrowing the guard. Browser handoff
must never be relabeled as a proven disk save during withdrawal. None of these
notes authorizes automatic rollback, deletion of evidence or production repair.

`20261207136000_catalog_snapshot_observation.sql` adds the database statement's
observation time to the same authorized snapshot. To withdraw it, restore the
preceding snapshot definition through a reviewed forward migration. New clients
explicitly treat an omitted legacy observation as unknown; never manufacture a
server observation time from response arrival or settings version.

## 20261207137000–20261207138100 — catalog holds and command receipts

137000 preserves authoritative pending provider-reconciliation holds even when an
updater item's cached flag or round is missing. It also makes legacy Stop obey the
same hold and lock order as observed Stop. Keep these safety checks during a UI
rollback; restoring the previous legacy body would permit discarding unresolved
provider work. This migration creates no replacement round and rewrites no user
settings.

138000 adds actor-bound manager Run/Retry acceptance receipts, cancellation
intent tombstones and exact attempt bindings. Roll back the new client first and
retain the private command ledger, its attempt FK and restricted analytics views.
Pending browser identities and already accepted work must still be reconcilable;
never remove their evidence merely to retry. Any later explicit schema removal
requires proving that no retained client command or protected run depends on it.
138100 adds closed storage/unsupported error codes. Retain these codes when
reverting UI so historical diagnosis remains readable. No provider file, account,
Drive connection, schedule or credential is removed by these migrations.

## 20261207143000–20261207144000 — actor fences and Stop diagnosis

143000 adds actor-bound profile/default/observed-Stop entry points while preserving
existing entry points. Keep the actor fence and closed Stop error code during a
client rollback; old deployed clients still have their original RPCs. Withdrawal
must never make a stale intent execute as the replacement account or fall back to
unqualified Stop. No provider hold, schedule, last-success or attempt terminal is
removed by these wrappers.

144000 adds three nonunique partial analytics indexes for Stop target, original
request and actor discovery. They can remain when reverting the new web/CLI
consumer. Any later index removal is a reviewed forward migration; it does not
remove event or attempt evidence. Stop diagnostics use the existing attempt
projection and keep browser acknowledgement distinct from server state. There is
no new Stop queue/receipt ledger to reset or replay. These notes authorize no
production change or automatic rollback.

## 20261207145000 — actor-bound bulk-trash acceptance

New callers bind the initial batch group to its originating actor before session
refresh. Keep this wrapper and the original group-owned prepare/mark functions
during a client rollback. Missing support must refuse the new request, never
fall back to an unbound writer. No group/item receipt, operation key, provider
state or ACL is changed by this migration. Retain accepted and uncertain batch
evidence; this note authorizes no production mutation or automatic rollback.

## 20261207146000 — restore diagnostic projection

This adds restore receipts to the restricted workspace analytics view. Reverting
the web consumer needs no schema rollback. Retain the projection and existing
service/analytics-only grants so interrupted restore requests remain diagnosable.
Unknown legacy reason text is exposed only as UNKNOWN; do not broaden the view
to user content or grant it to browser roles. No operation, provider state or
restored material is changed. Removal, if necessary, requires a reviewed forward
migration preserving the earlier view branches and grants.

## 20261207147000 — proved preflight retry provenance

Retain this retry fence when reverting the UI. Historical failed/canceled
operations do not establish provider quiescence and must not be backfilled with
the new preflight_refused marker. Only the service-only locked fresh metadata
preflight sink creates that marker before any lifecycle intent or provider write.
A new bulk attempt requires that explicit marker, the same source, a closed cause
and no lifecycle intent; other terminals remain uncertain and retain their keys.
Existing ACLs and attempt limits are preserved. Never restore the terminal-only
retry condition or delete receipts to enable a new write. No production action
or automatic rollback is authorized by this note.

## 20261207148000 — bounded screen recovery outcomes

Keep the additive closed error codes during a client rollback so retained failure
receipts remain readable. This migration changes no operation, screen selection,
provider file or grant. Do not delete historical receipts or reset uncertain
accounting to enable a retry. No production action is authorized by this note.

## 20261207149000 — overlapping bulk-trash acceptance fence

Retain the team-scoped acceptance lock and unresolved-item overlap check during
client rollback. A replacement group UUID must not bypass an older accepted,
running, failed or uncertain request, including folders and frozen lifecycle
members. Recover through the original group and its provenance checks; do not
delete evidence, rotate its key or infer quiescence from a historical terminal.
Confirmed successful receipts do not permanently block restored active files.
The index and function replacement change no provider file or operation state.
Existing authenticated grants and the actor-bound wrapper remain intact. No
production action or automatic rollback is authorized by this note.

## 20261207150000 — tied trash-page cursor

The new authenticated-only read RPC uses the exact timestamp and material UUID
as one cursor. Keep the legacy three-argument function unchanged for older
clients. New clients require the versioned RPC and must surface a read failure
instead of silently returning to timestamp-only paging. This migration writes
no material, lifecycle receipt or provider data. A web rollback needs no schema
rollback; removal requires a reviewed forward migration after dependent clients
are retired. No production action is authorized by this note.

## 20261207151000 — material-group dispatch ownership

Keep the four nullable execution fields, overlap fence, immutable managed nonce
and service-only execution RPCs during a client rollback. Existing rows remain
legacy unknown; never backfill them as unexecuted or clear a pending member after
an elapsed timeout. A provider reply lost after dispatch is held for explicit
reconciliation through the same intent. The old checkpoint refuses managed
intents, so an older Edge instance cannot acknowledge them without ownership.
An old request nonce cannot adopt a new managed operation. Before applying this
migration, quiesce owned old beta Edge instances and retain exact history,
function definitions and old-row snapshots. No down migration, evidence deletion,
production action or automatic rollback is authorized here.

## 20261207152000 — confirmed active-group completion

Retain this service-only reconciliation function during web rollback. It can
complete only the existing managed active intent after every frozen member is
acknowledged and no dispatch remains pending. It rechecks actor/source/action/
destination bindings, the active parent under its lock and the original pending
material placement/lifecycle. It never grants a provider write or treats an old
terminal receipt as a current generation. Cancellation committed first remains
canceled. The additive function changes no rows during migration. Removal needs
a reviewed forward migration after dependent clients retire; no automatic down
migration, production change or deletion of held evidence is authorized.

## 20261207153000 — late material-group failures

Keep the private failure guard and service-only owner-bound wrapper during client
rollback. Legacy failure writers cannot mutate managed execution. A closed,
replacement or terminal executor cannot change material placement or its parent.
Active legacy failure reporting remains available. Registration of an already
fully acknowledged group closes its completed marker atomically without clearing
an unknown dispatch or granting provider execution. The migration changes no
application rows. Keep original receipts and new function definitions; any
removal needs a reviewed forward migration after dependent clients retire.
No production action or automatic rollback is authorized.

## 20261207154000 — observed material-group completion

Retain this service-only active-intent reconciliation change during client
rollback. An authorized catalog observation may already match the acknowledged
trash or restore result before the original receipt completes. The original
managed pending placement, complete member acknowledgements, no pending dispatch,
actor/source/action/destination and cancellation fences still apply. Missing or
replaced placement and terminal-generation replay remain refused. Fresh writes
still require live provider preflight. This migration changes no application
rows and grants no provider execution. No production action or automatic rollback
is authorized.

### 20261207155000 — restitch selection storage foundation

This additive private storage has no public root initializer, advertised native
capability or wired product path. Browser table/RPC access is revoked; only the
service can read exact scope, CAS a canonical transition or settle an issued
measurement. The diagnostic projection is content-free and SELECT-only.

Before reverting a future producer, stop accepting new roots and keep all held
ranges and original identities. Cancellation/access revocation cannot delete
accounting or prevent its exact late settlement. Confirmed history and snapshots
must not reset; unknown reservations never expire into new dispatch permission.
Do not drop live storage, erase receipts, rotate keys or run a destructive down
migration to recover a read. Retain the additive schema while reconciling any
issued work. Candidate/pool/recipe acceptance, aliases and retention must be
completed and verified before exposing a producer.

### 20261207156000 — frozen restitch range context

Adds immutable provider mapping to the disabled selection foundation. Existing
rows adopt context only when their frozen content/version identity still agrees;
otherwise the entire migration refuses. The candidate trigger derives mapping
from the team material/connection, and rejects caller substitutions. The existing
reservation CAS also checks that mapping and connection root. A new service-only
read returns context for the exact active candidate acquisition; browser roles
have no execute privilege. No initializer, grant or capability is introduced.

Keep both the additive columns and the original reservations while reconciling
issued work. Disabling a future producer must not remove measured prefixes or
turn unknown ranges into fresh permits. Do not restore weaker CAS definitions,
delete ledger rows or run an automatic destructive down migration. Root/recipe
acceptance, stable version handles, retention and product-path integration still
require their own verification before enabling a producer.

### 20261207157000 — stable restitch candidate identities (source work)

Adds an internal opaque-version registry keyed by team, actual connection/file
and checksum/MIME/size. Renaming or metadata-only provider versions do not reset
a candidate; changed bytes and independent provider copies get distinct handles.
No actor or browser can read/write the registry directly, and its private factory
is not a public RPC or a new permission. No roots or product producer are enabled.

Do not remap existing root snapshots or ledger IDs while adopting this registry.
Existing foundation roots retain their original handles; a future accepted-root
factory must use registered handles for new snapshots. Keep live references when
reconciling failures. Do not erase an unknown range or use registry expiry as
permission for another draw. Retention/root retirement still needs its own proof
before a producer can be enabled. This source migration is not yet applied to beta.

### 20261207158000 — manual root admission and bounded pools (source work)

Service-only acceptance atomically binds a cloud download operation to a local
display UUID, immutable recipe, actor-private source namespace and candidate list.
It samples duration once using the renderer's policy and permits metadata-only
versions only for the new content-bound manual-download protocol. Legacy process
source/finalize ownership is unchanged. The paired read RPC is nonmutating;
missing accounting cannot initialize another budget. The namespace uses native
PostgreSQL SHA256 and has no direct browser/service table privileges.

This migration also bounds folder and image observations, preserves unknown or
truncated coverage, keeps independent provider copies and projects disabled slots.
No provider/network action, product route, native capability or execution lease
is enabled. It is source-only, pending native concurrency and beta verification.
Do not drop accepted roots, rewrite their recipes or use a failed read as fresh
acceptance. Keep the additive schema during any future producer rollback.

### 20261207159000 — ledger deletion fence (source work)

Held ranges and active roots refuse deletion, including cascades. The guard uses
NOWAIT in reverse-order deletion paths; contention preserves the deletion
transaction rather than racing an issued-range writer. A protocol1 terminal
parent still lacks native-quiescence proof and remains conservatively retained.
This is not completed retirement support. Complete the owned native executor and
verified retirement lifecycle before enabling a producer; never disable the
fence or erase unknown accounting to make cleanup appear successful.

### 20261207160000_restitch_owned_executor.sql

Internal ownership and claim receipts only; no product producer is enabled.
Do not drop executor or claim records while an accepted protocol 1 root exists.
A missing owner ledger is unknown and cannot be recreated as unclaimed. Preserve
exact late settlement after cancellation or ACL revocation. Retain the private
CAS/source cores and service-only wrappers together; removing only the ownership
checks would allow stale executors to mint new I/O. Forward repair must keep the
original epoch and claims, and must not infer native quiescence from a timeout or
parent terminal state. No production application or down migration is authorized.

### 20261207161000_material_group_claim_epochs.sql

Keep each adopted lifecycle intent's claim protocol and monotonic epoch together
with its versioned begin/checkpoint/close/failure RPCs. Do not reset an epoch,
reactivate a legacy UUID or clear an unconfirmed provider dispatch. Old callbacks
must continue to refuse an adopted scope, including when an executor UUID repeats.
A readback loss permits no second claim mutation. Forward repair must retain the
original operation, actor and member snapshot. The new default epoch0 is not an
observed historical claim count; the restricted projection returns null for that
legacy boundary. Preserve all pre-existing intent columns and only add the two
owned fields. Native restitch still requires its independent quiescence proof.
No automated down migration or production application is authorized.

### 20261207162000 — private screen range authority (not yet applied)

The additive grant row is bound to an existing root, slot, immutable candidate,
original executor epoch, native instance and exact reserved request. It stores a
32-byte ticket hash, never the bearer. Issuance commits budget and row together;
consumption gives one server invocation permission, not proof of provider I/O or
native delivery. Unconsumed abandonment records authoritative zero; consumed
unknown ranges stay held and may settle after cancellation. Expiry cannot renew
a consumed permit or reset its budget. Replacing an expired unused ticket also
requires its same-candidate durable refresh entry, within the existing limits.
Current roles/source/owner are rechecked
before consumption. Raw table access and all six public-schema RPCs are refused
to browser roles. The cryptographic helper is purpose-separated from existing
landing and generic transfer tickets; no user route or capability is enabled.

Do not delete rows, clear a consumed marker, roll budgets backwards or recreate a
root to undo this migration. The existing protocol1 root-retention fence remains
conservative. If a candidate fails acceptance, keep it unexposed and repair
forward; inspect the issued row and exact settlement without sending another
provider request. Native concurrency, canonical types, diagnostic coverage and
paired beta/controller acceptance remain required before activation. No
production migration or promotion is authorized by this source-only increment.

### Material selection direct-parent lookup (20261207163000)

Forward-only performance change. To reverse it in a later migration, restore the
SQL definition of `private.team_material_selection_for(uuid, uuid, text)` from
20260827103000 and retain the revoked application-role execute privileges.
No rows, selection state, ancestry bound or public RPC contract changes.

### 20261207164000 — internal native control draft

Adds private bounded native enrollment/control records and six service-only RPCs.
Actor/session/native boot and proof/token hashes are immutable. The first claim
and control binding commit atomically; another grant cannot adopt an existing
claim UUID. Current Auth session/access are required for new I/O. Exact late
claim readback and closure remain available after logout/cancellation. No control
credential is returned by SQL, browser route or installed capability. The full
447-migration disposable gate passes1320 pgTAP assertions,3 real Auth tests and71
native tests. Local beta447 preserves all23 protected table digests; actual owner
JWTs cannot invoke any of its6 service RPCs. This is internal schema acceptance,
not routed/installed controller or product acceptance.

Do not drop or rewrite records to recover an unknown native claim. Retain the
existing conservative root/material deletion fence. Roll forward through the
canonical beta/release workflow after full native and diagnostic acceptance.

### 20261207165000 — controlled screen ranges (local beta449)

Adds private immutable leaf/control binding and seven service-only wrappers.
Issue commits binding with the original reservation; consume and protected
upstream checks validate current session/owner. Exact readback and known-zero
unconsumed abandon remain available after logout; consumed cost stays held.
Existing unbound internal grants cannot enter this controlled transport.

The disposable 449 chain passes1339 pgTAP assertions,3 real Auth checks and73
native scenarios. Local beta applies448+449 with25 preexisting row projections
unchanged; the only projection exclusion is449's new nullable claim outcome.
Do not remove bindings or range ledgers to recover unknown I/O. Keep the original
root/material retention fence and use forward canonical migrations.

### 20261207166000 — control-bound selection and atomic native finish

Adds service-only read/CAS adapters over the existing frozen selection ledger and
an atomic native/root terminal, plus a nullable closed terminal_outcome on private
claims. Existing claim values remain unchanged. No new queue or data rewrite.
Exact same-nonce/outcome closure works after logout; conflicting outcome or nonce
is refused. Delivered requires every enabled frozen slot to be accepted, and held
range costs prevent closure. Parent cancellation is retained.

Rollback must not delete owners or infer termination from absence. Keep unknown
claims and receipts for reconciliation, disable the experimental beta flag if
needed, and roll forward. Installed/manual and packaged acceptance are separate
from the migration proof.

### 047 additive historical receipts and video publication authority (167000–169000)

These beta-only additions do not authorize production activation. Historical
receipt protocol 2 is optional: older callers retain the conservative refusal.
Its catalog observation is separate from original completion and never proves
current provider delivery. Missing diagnostic projections stay unknown. Disable
new callers to stop opting into the protocol; preserve original operation,
material-group and receipt evidence. Do not replay old writes, erase uncertain
state or run a down migration as recovery.

Video sets and publication jobs retain immutable owners, original request keys,
registered outputs and catalog-wide fences. An unknown provider outcome requires
readback by its original owner. Turning off dispatch must retain active and
pending delivery references; it must not remove an existing signed agent channel,
clear a dispatched fence or delete an output still referenced by a pending job.
The new publication policy fences legacy video writers until preservation-aware
integration is verified. Configured source metadata is not publication evidence.

### 20261207170000 — frozen process aliases and delegated native control

New video sets capture original source identity, version and configured image
pools once. Do not backfill legacy sets from today's defaults or replace missing
capture with a new random selection. Process aliases retain the original process
operation UUID and request binding; replay cannot sample another duration or
borrow another set's authority. Browser session controls and delegated process
controls use separate authentication modes.

Disabling variant admission stops new work but must preserve aliases, leases,
selection receipts and outstanding native accounting. Revocation or cancellation
refuses new I/O while allowing exact late bookkeeping and quiescence receipts.
Process selection finish can close accounting only after canonical processing and
upload finalization are terminal; it cannot declare the original process complete.
Never delete an alias or reset held accounting to recover an uncertain outcome.
These additions require the complete native migration gate and packaged beta
acceptance before activation; isolated SQL tests alone are insufficient.

### 20261207173000 — catalog video diagnostic projections

Adds only content-free restricted views. Dropping their read grants makes native
set/child evidence unavailable; CLI readers must report this as unknown. Do not
interpret registered outputs as a completed or visibly delivered catalog. The
views expose current state and never reconstruct historical transitions at an
`as-of` instant. Preserve underlying sets, requests and original process receipts.

### 20261207184000 — catalog video variant output retention

Adds a `private.catalog_video_variants` exclusion to the hourly Restitched-folder
sweep and to `private.launch_output_retained`, and un-retires already retired
variant outputs. Do not roll back: without it every N-variant output is retired
after one hour and then permanently deleted (`files.delete`) by the updater.
A retained variant output can leak storage; a deleted one cannot be restored.

### 20261207185000 — catalog publication absent requeue

`service_settle_catalog_publication` also accepts `absent` (no receipt marker of
the fence in the sheet). Before 2 minutes after dispatch it is stored as
`unknown`; afterwards the same job returns to `retry_wait` with no fence,
dispatch or validation epoch, and its reconciliation row is removed. Rolling
back restores the earlier body from 20261207169000 lineage; workers must then
stop sending `absent` (the settle call would raise `PROCESS_RESULT_UNCERTAIN`).

### 20261207186000 — launch_code restitch analytics

Redefines `public.analytics_properties_are_safe_v2` as the 20261207141000 body plus
38 `launch_code` values (STITCH__, RESTITCH_SCREEN__, BODY_*, PROCESS_RESULT_UNCERTAIN).
Rolling back means re-running the 20261207141000 definition; those events are then refused again.
Any later full redefinition of the guard (e.g. 049's native identity keys) must start from this body.

### 20261207190000 — Agent native identity analytics (049)

Guard-only change: `analytics_properties_are_safe_v2` additionally accepts the
closed `agent_architecture`, `package_target` and `installer_target` vocabularies
and a UUID `native_startup_id`. No table, column, RPC shape or grant changes.
Rolling back means restoring the previous guard body exactly (on main
`20261207114000_workspace_read_analytics_guard.sql`; after 047 is merged, its
`20261207141000_material_link_parent_analytics.sql`) through a reviewed forward
migration; agents and web builds that send the new keys will then have those
events rejected, so roll back the web release first. Stored events are not
rewritten. No automatic rollback or production data repair is authorized.

### 20261207188000 — restitch unavailable screen source

`private.capture_catalog_video_restitch_context()` raises `RESTITCH_SOURCES_INVALID`
(not `RESTITCH_SCREEN_ACCOUNTING_UNCERTAIN`) when a screen pool is incomplete only
because a chosen source is unavailable (deleted, not an image, disconnected Drive).
Nothing is written in that case. Rolling back restores the misleading uncertain code.

### 20261207189000 — publication window after videos are ready

`service_catalog_publication_cells_context` clears an undispatched
`validation_epoch_started_at` whenever it answers "waiting" for the video set, so the
one-hour due-validation window starts when the videos are ready, not at the due time.
Rolling back restores the old behaviour: sets slower than one hour after the due time
block their publication (`validation_epoch_expired`).

### 20261207193000 — optional catalog video publication to R2 (050)

Additive `private.catalog_video_r2_*` tables (config, preferences, copies, parts, uses,
tombstones, journal, diagnostic metadata), the public Realtime mirror
`team_catalog_video_r2_signals`, the `service_catalog_video_r2_*` RPCs, two `pg_cron`
jobs (`soty-catalog-video-r2-claim`, `soty-catalog-video-r2-sweep`) on the existing
catalog-sync vault entries, and four `analytics_catalog_video_r2_*` views. Two existing
objects change: `private.catalog_publication_link_receipts` gains a nullable `link_kind`
column, and `public.service_record_catalog_publication_link` is dropped and recreated
with a sixth argument `p_link_kind text default 'drive'` (five-argument callers are
unchanged; the Drive branch is the previous body verbatim).

Everything starts disabled (`catalog_video_r2_config.enabled=false`,
`policy_confirmed_at=null`), so a deployed client sees no behaviour change. Rolling back
means a reviewed forward migration that unschedules both cron jobs, drops the views, RPCs
and new tables in dependency order, drops the `link_kind` column, and recreates the
five-argument receipt RPC from `20261207176000`. Objects already copied to R2 must be
deleted through the tombstone sweep **before** the tables go, or they leak: never drop
`catalog_video_r2_purges` while `purged_at is null` rows remain. No automatic rollback or
production data repair is authorized.

### 20261207194000 — catalog video R2 error codes (050)

Generated by `scripts/generate-team-contract-sql.mjs` (`--video-extension-output`): an additive
`insert ... on conflict do nothing` of the sixteen `VIDEO_R2_*` codes into
`public.team_error_codes`. Applied batches stay immutable; rolling back means a reviewed
forward migration deleting exactly these codes after the 050 functions that raise them are gone.

### 20261207195000 — catalog video R2 link reconciliation (050)

Adds `private.catalog_video_r2_reconcile`, two triggers that call it
(`catalog_video_r2_after_publication` on `private.catalog_video_publication_jobs`,
`catalog_video_r2_copy_became_ready` on `private.catalog_video_r2_copies`), the service RPC
`service_catalog_video_r2_reconcile_pending`, the `pg_cron` job
`soty-catalog-video-r2-reconcile` (every minute, SQL only) and replaces
`service_catalog_video_r2_set_preference` so that ticking the option plans the copies at
once. The reconciliation inserts ordinary rows into `catalog_publication_commands` and
`catalog_video_publication_jobs` (payload `origin: video_r2`) and bumps the policy revision;
it never writes a spreadsheet itself. Catalogs without a preference row are not touched.

Rolling back means a reviewed forward migration that unschedules the cron job, drops both
triggers and the three functions, and recreates `service_catalog_video_r2_set_preference`
from `20261207193000`. Jobs already queued by the reconciliation are ordinary publication
jobs and finish (or are superseded) through the existing publication path. No automatic
rollback or production data repair is authorized.

### 20261207195500 — catalogs with an R2 video are deleted for good (050)

Replaces `service_catalog_video_r2_retire_orphans` so that, before retiring unused copies, it
deletes the `private.catalog_video_r2_uses` rows of catalogs whose material is `trashed` or
`missing` with reason `removed`, and makes the released copies due at once (no grace window), so
the same sweep deletes the objects. Replaces `private.catalog_video_r2_reconcile` and
`service_catalog_video_r2_reconcile_pending` so that a catalog whose published cells hold an R2
link without a ready copy (restored from the Drive trash by hand) is republished at once and its
copy planned. Patches `service_catalog_video_r2_resolve` so that a retiring copy under a delete
lease is not revived, and `list_team_trashed_materials_v2` so that the Soty trash does not list a
catalog with the option on. Copies moved out of the watched folder (`out_of_root`) are kept.

Rolling back means a reviewed forward migration that recreates these functions from
`20261207193000`, `20261207195000` and `20261207150000`. Use rows already released and objects
already deleted are not restored: a catalog that becomes active again plans a fresh copy through
the normal reconciliation. No automatic rollback or production data repair is authorized.

### 20261207240000 — catalog video executor liveness

Adds `heartbeat_at` and `silence_observed_at` to `private.catalog_video_variants`
and records the agent's 30-second variant heartbeat. Silence (no heartbeat, operation
update or grant round) decides three things that age alone decided before: a restarted
agent of the same installation takes over a variant silent for 2 minutes, a cancelled
variant silent for 3 minutes ends canceled, and the per-minute settlement abandons a
variant silent for 15 minutes on a second observation 2 minutes later. Deploy the
`drive-ops` and `team-recovery` functions before this migration so heartbeats are
recorded from the first minute (their note is best-effort and tolerates the missing
RPC). Rolling back the functions only stops recording heartbeats: a live run would then
look silent, so roll back the migration through a reviewed forward migration that
restores the 12-hour rule, the 180000 redeem branch, the 181000/182000 quiescence and
settlement bodies and the 180000 creation read. The columns may stay.

### 20261207280000 — catalog re-verification requires an active catalog

Adds `private.initial_publication_catalog_active` and replaces
`private.initial_publication_reverify_owed` (230000) so that a registered catalog whose material
is trashed or missing is no longer owed its initial publication, and replaces
`service_claim_initial_publication_reverify` (196000) so that a claim for such an intent closes
its paced row as exhausted with `last_code='CATALOG_INACTIVE'`. Open rows of such intents are
closed by the migration itself. Rolling back means a reviewed forward migration that restores
the 230000 and 196000 bodies; closed rows stay closed (a restored catalog is not re-verified).

### 20261207281000 — a ready video set dispatches its creation

Replaces `private.catalog_ready_set_wakes_creation` (264000) so that, when a set becoming ready
wakes its creation, the `drive-ops/launches/recover` route is posted at once through pg_net with
the worker secret the per-minute dispatcher uses. Best-effort: any dispatch error is swallowed.
Rolling back means restoring the 264000 body through a reviewed forward migration; the
per-minute pass keeps picking creations up either way.

### 20261207290000 — the baseline check recognizes a restitched catalog's variants

Adds `private.catalog_baseline_video_rows` and `private.catalog_baseline_video_sets`, adds a
`videoSets` field to `service_authorize_catalog_baseline_check` (169000), and replaces
`service_finish_catalog_baseline_check` (169000) with a nine-argument version whose two new
arguments default to null: outcome `video_set` adopts a candidate set as the active delivery.
The seven-argument call keeps its old meaning. Rolling back means a reviewed forward migration
that restores both 169000 bodies (dropping the nine-argument finish first) together with an edge
function that no longer sends `p_video_set`; deliveries already adopted as `video_set` stay valid
targets and need no repair.

### 20261207300000 — a canceled restitch Launch settles

Replaces `public.service_settle_launch_restitch_cancellations` (the 154000 body as amended by
179000, 182000 and 097000) so a canceled generation settles when its restitch succeeded and its
video is a registered material (the upload phase becomes `retained`), or when an unproven upload
ended more than seven days ago (nothing is touched; the step checkpoint records
`provider_output_unverified`). Adds `private.launch_video_absence_observations` and
`public.service_note_launch_video_absent`, which the video cleanup lane calls after a complete
Drive search finds no marked file: a second empty search at least ten minutes later, once the
agent acknowledged quiescence an hour earlier or the operation ended seven days earlier, closes
the upload as `cleaned` with the step outcome `provider_output_absent`. Rolling back means
restoring the previous settlement body through a reviewed forward migration and an edge function
that no longer calls the absence note, then dropping the function and the table; generations
already settled stay canceled and need no repair.

### 20261207301000 — a failed variant's ended upload cleanup no longer blocks its set

Adds `private.process_upload_settled(operation)` and patches `private.catalog_video_cancel_quiescent`,
`private.retry_failed_catalog_video_variant` and `public.service_settle_catalog_video_cancellations`:
an upload ownership blocks only while its operation is live or its cleanup is still running; a
cleanup that has not ended 24 hours after the operation finished is recorded as `attention`
(nothing in Drive is touched). Rolling back means restoring the earlier bodies of the three
functions through a reviewed forward migration; sets already canceled or variants already
requeued stay as they are, and ownership rows moved to `attention` keep that recorded outcome.

### 20261207302000 — a canceling set closes over a variant that never had an operation

Patches `private.catalog_video_cancel_quiescent`: a variant with no operation no longer blocks
its canceling set; a dispatched or reported one first waits three minutes without a heartbeat.
No operation can be admitted for a canceling set, so nothing can still produce output. Rolling
back means restoring the 240000 condition through a reviewed forward migration; sets already
canceled stay canceled and need no repair.

### 20261207320000 — a retired variant operation releases its output name

Adds two triggers on `public.team_operations`: entering a terminal state stamps
`reservation_released_at` (before update) and revokes open transfer grants (after update), the
way `service_transition_team_operation` already did, so the direct-update failures of 199000 and
240000 (silence takeover, abandonment) no longer keep a variant's fixed output name reserved.
Replaces `private.team_validate_operation_transition` so a terminal operation may still be
stamped with that release and nothing else, releases every terminal operation still holding a
name, patches `private.retry_failed_catalog_video_variant` to requeue (same request id) a variant
reported unknown before any operation of its request existed, counts that as `retried` in
`service_retry_failed_catalog_video_variants`, and requeues sets already stuck that way. Rolling
back means dropping both triggers and restoring the validator, the 240000 resolver body and the
199000 owner retry body through a reviewed forward migration; released names and requeued
variants stay as they are and need no repair.

### 20261207340000 — a silent 'unknown' variant with a live operation is taken over

Replaces `private.release_silent_catalog_video_variants` (240000 body, now also over variants in
state `unknown`) and patches `public.service_settle_catalog_video_cancellations` so the
15-minute sweep selects and resolves `unknown` variants whose operation is still
pending/running, owns no output, upload or provider result, and is silent. Rolling back means
restoring the 240000 bodies of both through a reviewed forward migration; variants already
failed and requeued stay as they are and need no repair.

### 20261207345000 — the same agent instance takes a silent variant over

Patches `public.service_redeem_catalog_video_foreground` so a redeem from the native instance
that already executes the set calls `private.release_silent_catalog_video_variants(set, 2
minutes)`, as a redeem from a new instance has since 240000. Rolling back means restoring the
340000 body of the function through a reviewed forward migration; variants already failed and
requeued stay as they are and need no repair.

### 20261207370000 — a person's unfinished catalog creations are listed for a video

Adds `public.list_my_unfinished_product_catalog_creations(team, video)`, a read-only,
security-definer list of the caller's own unregistered, uncanceled creations with their video
set progress. It writes nothing. Rolling back means dropping the function through a reviewed
forward migration; the web then falls back to the browser-remembered creation only.

### 20261207346000 — the foreground silence release commits on its own

Adds `public.service_release_silent_catalog_video_foreground` (drive-ops calls it before a redeem
that names an execution instance) and patches `public.service_redeem_catalog_video_foreground`
to answer `WRONG_STATE` for a set that is no longer active. Rolling back means dropping the new
function (drive-ops ignores its absence: the call is best effort) and restoring the 345000 body
of the redeem through a reviewed forward migration. Releases already committed need no repair.

### 20261207347000 — an uncertain catalog-variant upload is reconciled by its generated Drive id

Adds `reconcile_requested_at`, `reconcile_attempts` and `reconcile_next_at` to
`private.process_upload_ownership`, the functions `service_claim_uncertain_process_uploads`,
`service_settle_uncertain_process_upload` and `service_request_process_upload_reconcile`, and
extends `private.process_output_cleanup_due()`. Rolling back means dropping the three functions
(drive-ops and the worker treat their absence as nothing due), restoring the 137000 body of the
due function through a reviewed forward migration, and leaving the columns (nullable or
defaulted, unread by older code). Uploads already settled keep their recorded outcome.

### 20261207390000 — a manager round says when background work has not picked it up

Replaces `private.catalog_registry_video_generation` with the 192000 body plus two signals on an
accepted update-round set older than three minutes: `waitReason: AGENT_REQUIRED` when no live
recovery delegation exists for its executor, and `backgroundStalled: true` when one exists but
has not claimed since the set was accepted while not busy with another set. Rolling back means
restoring the 192000 body through a reviewed forward migration; the new key is advisory and older
clients ignore it.

### 20261207380000 — new spaces get R2 catalog images from the start

Changes the default of `private.catalog_image_config.import_enabled` from `false` to `true`, so the
row a space gets the first time it opens its image settings starts with R2 uploads enabled.
Existing rows are untouched. Rolling back means setting the default back to `false` through a
reviewed forward migration; rows created in the meantime keep `true` unless an operator turns a
space off on purpose.

### 20261207395000 — one row can no longer abort a per-minute settlement pass

Adds `private.settle_row_failures` with `private.settle_row_deferred`,
`private.note_settle_row_failure` and `private.clear_settle_row_failure`, and redefines
`service_settle_catalog_video_cancellations`, `service_settle_launch_restitch_cancellations`,
`service_sweep_catalog_updater_rounds` (its variant-round loop), `service_claim_uncertain_process_uploads`
and `private.close_unreachable_catalog_rounds` so each row runs in its own subtransaction: a row that
raises is recorded with a closed code, backed off up to an hour, and the pass continues. Rolling back
means restoring the previous bodies (those left by 300000–347000) through a reviewed forward migration
and dropping the table and helpers; rows backed off at that moment are simply retried on the next pass.
The same migration adds the trigger `catalog_video_set_canceled_closes_variants` (a set entering
'canceled' returns its operation-less 'working' variants to 'queued') and repairs canceled sets once;
dropping the trigger restores the old behavior, and the repaired variants need no reversal.

### 20261207396000 — the video R2 worker's minute loops back off a failing row

Redefines `service_catalog_video_r2_reconcile_pending` and `service_catalog_video_r2_retire_orphans`
with the 20261207395000 rule: a catalog (scope `video_r2_reconcile`) or orphan copy (scope
`video_r2_retire_orphan`) that raises is recorded in `private.settle_row_failures`, skipped while backed
off, and cleared once it passes; the orphan loop now runs each copy in its own subtransaction instead of
aborting the pass. Rolling back means restoring the bodies left by 20261207195500 through a reviewed
forward migration and deleting the rows of those two scopes; nothing else depends on them.

### 20261207398000 — the manager row keeps its round stage after the lease is released

Patches `public.list_team_product_catalogs` and `public.list_team_catalog_progress_identity` so that
progress recorded for the current round still counts once `service_complete_catalog_update` has
released the worker's lease (the round stays due until delivery is confirmed). It also extends
`private.catalog_video_set_canceled_closes_variants` so a set entering 'canceled' moves a 'working'
variant whose operation already ended (failed or canceled) to 'unknown', and repairs canceled sets
once. Rolling back means restoring the previous bodies through a reviewed forward migration; the
read change is display-only and the repaired variants need no reversal.

### 20261207399000 — deferred video links are published within seconds of their time

Adds `private.catalog_publication_work_due(boolean)`, `private.invoke_catalog_publication_worker(boolean)`,
the trigger `catalog_ready_set_wakes_publication` on `private.catalog_video_sets`, the ten-second cron
job `soty-catalog-publication` (it calls the catalog-updater with `{"publicationsOnly":true}` only while
a publication became due recently), and patches `private.invoke_catalog_updater_worker` so the
per-minute pass also starts for any due publication. Rolling back means `cron.unschedule('soty-catalog-publication')`,
dropping the trigger and restoring the previous invoker body through a reviewed forward migration;
publications then fall back to the per-minute pass, and nothing in the jobs needs reversal.

### 20261207399500 — the manager row names a scheduled video-link publication

Adds `private.catalog_registry_video_publication(uuid, uuid)` and patches
`public.list_team_catalog_manager_snapshot` so each catalog carries `video_publication` (due time,
zone, whether its videos are still being made) while a scheduled publication is pending. Display
only. Rolling back means restoring the previous snapshot body through a reviewed forward migration
and dropping the helper; older clients ignore the extra key.

### 20261207399600 — the launch read says when the current attempt began

Renames `public.get_launch` to `public.get_launch_before_started_at` (no grants) and wraps it so the
generation carries `startedAt`: the generation's creation for its first attempt, the first step of a
later attempt, and nothing while a retried attempt has no step yet. Display only (the elapsed clock).
Rolling back means dropping the wrapper and renaming the inner function back, with the
`authenticated` and `service_role` grants restored; older clients ignore the extra key.

### 20261207399700 — an idle space's Drive feed backs off

Adds `private.catalog_sync_jobs.idle_polls`, redefines `service_complete_catalog_sync_job(uuid,text,text,text)`
so an incremental pass whose change token did not move doubles the next wait (1 → 2 → 4 → 8 → 10
minutes) and a moved token returns it to 1 minute, makes `private.nudge_catalog_sync_feed` reset the
backoff, and adds `public.wake_team_catalog_sync(uuid)` (members; the web calls it when a space opens or
its tab becomes visible). Rolling back means restoring the 20261008100000 bodies through a reviewed
forward migration, dropping `wake_team_catalog_sync` (and the web call) and the column; feeds then return
to the fixed 1-minute cadence on their next pass.

### 20261207399900 — a restarted agent takes its own silent variant over sooner

Redefines `public.service_release_silent_catalog_video_foreground` with an optional
`p_execution_native`: a new execution instance of the same enrolled agent (its restart) releases
the predecessor's silent variants after 75 seconds instead of two minutes; the same instance and the
four-argument call keep two minutes. Rolling back means recreating the four-argument function from
20261207346000 through a reviewed forward migration; the edge function's five-argument call then
fails, which it already tolerates (the release is best effort and the redeem decides).

### 20261207399910 — a ready video set wakes its catalog launch

Adds `private.catalog_ready_set_wakes_launch()` and its trigger on `private.catalog_video_sets`: a set
becoming ready makes a catalog launch generation waiting on its own backoff due at once and dispatches
the launch recovery route through pg_net (best effort). Rolling back means dropping the trigger and
the function; launches then wait for their backoff and the per-minute recovery pass again.

### 20261207399990 — the manager row follows its round's stages

Patches `public.list_team_product_catalogs` (through `pg_get_functiondef`, failing if either
text it replaces is missing): progress recorded after the round became due is read whichever
worker wrote it, and a re-stitch record counts as 'restitching' only while its lease is live.
Read-only change to a listing; rolling back means restoring the previous body (the one left
by 20261207398000) through a reviewed forward migration.

### 20261207399997 — a set whose variant failed for good, and that nothing drives, cancels

Patches `private.settle_catalog_stuck_shapes` (through `pg_get_functiondef`, failing if either text
it replaces is missing) with a fourth step: a variant whose run failed with a code the retry refuses
(or with its budget spent), when neither the run nor its set moved for twelve hours and no variant of
the set has a live heartbeat, is handed to `private.retry_failed_catalog_video_variant`; its terminal
answer cancels the open update round or asks the set to cancel, as the missing-output step does. The
result gains `failedSets`. Runs the pass once on apply. Rolling back means restoring the body left by
20261207399920 through a reviewed forward migration; sets already canceled stay canceled.

### 20261207400400 — a publication that can no longer be verified closes

Adds `private.close_unverifiable_catalog_publications(integer)`, runs it once and schedules it as
`soty-catalog-unverifiable-publications` every ten minutes: a dispatched job still `unknown` two
hours later whose last verification said `SOURCE_CHANGED` becomes `blocked` / `stale_job`, and the
update reconciliation waiting on it is deleted. Rolling back means unscheduling the job and
dropping the function; jobs already closed stay closed and the next publication rewrites the cells.

### 20261207400300 — a review flag nothing backs clears itself

Adds `private.clear_stale_catalog_review_flags(integer)`, runs it once and schedules it as
`soty-catalog-stale-review-flags` every ten minutes: `CATALOG_ATTEMPT_STATE_INCONSISTENT` is
cleared on a catalog with no item waiting for reconciliation, no reconciliation row and no
running or unknown attempt. Rolling back means unscheduling the job and dropping the function;
flags already cleared stay cleared (the attempts keep their history).

### 20261207400200 — trashing a catalog deletes its R2 copy at once

Adds `private.catalog_video_r2_release_removed(uuid)` and the trigger
`catalog_video_r2_after_catalog_removed` on `public.team_materials` (a catalog becoming trashed,
or missing as removed, drops its R2 uses, makes the copies nobody else uses due now and wakes the
worker's sweep), and patches `private.catalog_video_r2_has_work` (through `pg_get_functiondef`,
failing if the text it replaces is missing) so uses of removed catalogs count as sweep work.
Rolling back means dropping the trigger and the two functions and restoring the previous
`has_work` body through a reviewed forward migration; copies already deleted stay deleted.

### 20261207400100 — production receives the error codes the seed gained after it ran

Inserts every code `public.team_error_codes` gets from the migrations (`on conflict do nothing`);
production lacked thirty-five codes added to 20260801090000 after it had run there. Rows only
add vocabulary that foreign keys and checks already expect; rolling back is not needed and would
break the writers that use them.

### 20261207400000 — a catalog creation whose recovery keeps failing backs off, then parks

Patches `public.service_defer_initial_catalog_recovery` (through `pg_get_functiondef`, failing if
the text it replaces is missing): after a failed recovery pass an unfinished intent is always
pushed at least five minutes out, and one created more than a day ago gets
`next_attempt_at='infinity'` (answer 'parked') so the automatic pass stops taking it. Rolling
back means restoring the body left by 20261207260000 through a reviewed forward migration;
parked intents stay parked until resumed from the browser or released by hand
(`update ... set next_attempt_at=now()`).

### 20261207399999 — an update round survives an R2 republish of its catalog

Adds `private.catalog_variant_publication_revision(uuid)` and patches
`public.service_attach_catalog_updater_variant_target` (through `pg_get_functiondef`, failing if
the text it replaces is missing): attaching a round's variants expects the current publication
revision when every revision after the one the round froze was written by the R2 reconciliation.
Rolling back means restoring the previous body through a reviewed forward migration and dropping
the function; rounds already attached stay attached.

### 20261207399998 — the minute R2 sweep plans a copy nothing ever attempted

Adds `private.catalog_video_r2_cells_unplanned(uuid)` and patches
`public.service_catalog_video_r2_reconcile_pending` (through `pg_get_functiondef`, failing if
the text it replaces is missing): a catalog with the option on whose published cells hold a
video with no copy row (other than deleted) and no recorded refusal gets that copy planned.
Rolling back means restoring the body left by 20261207396000 through a reviewed forward
migration and dropping the function; copies already planned finish or are retired as usual.

### 20261207399995 — a canceled set whose published variant output went missing settles

Patches `private.catalog_video_cancel_quiescent` (through `pg_get_functiondef`, failing if the text
it replaces is missing): the upload settlement check no longer blocks an operation whose output is
gone (`private.catalog_variant_output_gone`), the rule 20261207399920 already applies to its result.
Rolling back means restoring the body left by 20261207399920 through a reviewed forward migration;
sets already canceled stay canceled.

### 20261207399920 — production's last stuck catalog shapes settle, and the updater sleeps when idle

Adds `private.restitch_released_executor_claims`, `private.release_silent_restitch_executor`,
`private.catalog_variant_output_gone` and `private.settle_catalog_stuck_shapes` with the cron job
`soty-catalog-stuck-shapes` (every ten minutes), and patches four functions in place:
`private.catalog_video_cancel_quiescent` (quiesces an executor whose native session expired at least
15 minutes after its operation ended; an output that is gone no longer blocks a cancellation),
`private.retry_failed_catalog_video_variant` (a succeeded run whose output is gone is retried within
the budget, `PROCESS_OUTPUT_MISSING` once spent), `private.launch_catalog_recovery_due` and
`private.launch_catalog_recovery_due_before_variant_rounds` (publication work counts only when the
claim would take it). Rolling back means unscheduling the cron job, restoring the four bodies from
the migrations before this one through a reviewed forward migration, and dropping the new functions
and table. Claims already released stay released (recorded in the table), retried variants keep
their new identity, and publication jobs closed as `blocked` stay blocked until republished.

### 20261207400500 — a publication job keeps the Drive link it already recorded

Patches `public.service_catalog_video_r2_resolve` in place (through `pg_get_functiondef`, failing
if the text it extends is missing, a no-op when already patched — production was patched with this
body on 2026-11-12): when a publication job already recorded the Drive link for the same video
version it answers `enabled:false`, so a deferred publication whose R2 copy became ready while it
waited no longer refuses its own link as `SOURCE_CHANGED` and is no longer blocked an hour after its
due time. The switch to R2 stays with the reconcile job after publication. Rolling back means
restoring the body left by 20261207193000 and its later patches through a reviewed forward
migration; catalogs already published keep their links.

### 20261207400600 — a cancellation no longer waits for good on a published output

Adds `private.catalog_variant_output_settled` (a succeeded run whose output is gone, or whose
upload was published and that finished more than five minutes ago) and patches
`private.catalog_video_cancel_quiescent` in place to use it where 399920/399995 used
`private.catalog_variant_output_gone` (four checks; fails if they are not all there, a no-op when
already patched — production was patched with this body on 2026-11-13). Rolling back means
restoring the 399995 body through a reviewed forward migration and dropping the helper; sets
already canceled stay canceled and their outputs stay in Drive.

### 20261207400700_launch_bulk_projection.sql — bulk Launch projection

This additive migration keeps all existing public RPC signatures, grants and JSON fields.
It adds optional creation cursors, bounded generation/video progress, source-grouping identity,
a reserved catalog name, a partial index for newest-first listing and an index for the latest generation lookup. The prior detail body
remains in `private.get_launch_before_bulk`; its public grants are revoked. Public generated
DB types do not change: both RPC arguments and their JSON return types are unchanged.

For a product rollback, deploy the previous verified web/agent snapshot through the normal
release channel. Leave the additive projection and index in place: older clients ignore the
new fields and continue using legacy date pagination when `sort=created` is absent. No data,
generation receipts, copied marks or catalog resources need reversal. Do not run a down
migration, remove the index or replay uncertain writes. A defect in this projection is repaired
with a new forward migration after checking the original wrapper chain and its ACL tests.

### 20261207401000–20261207401300 — durable launches, automatic background and catalog names

These migrations add durable batch receipts and pending admission, automatic recovery setup,
fair background claims, canonical catalog rename intents and searchable prior names. Existing
launch generations, native ownership grants and material operation identities remain authoritative.
The new worker paths retry only retained identities and respect leases, cancellation, source
versions and conditional provider writes. The analytics views expose metadata only.

A product rollback uses the previous verified release snapshot. Keep the additive tables,
receipts, aliases and indexes: deleting them could lose accepted work or permit a repeated
provider write. Inspect pending batches, recovery grants and rename operations before changing
worker behavior. An unknown rename is reconciled against its original provider ETag; do not
issue a fresh rename merely to repair the UI, revoke an unrelated native owner or replay a
consumed upload grant. A fenced absent rename request must remain fenced.

Any correction uses a reviewed forward migration preserving the public wrapper chain and ACLs.
Do not remove old-name aliases, rewrite immutable launch URLs/name snapshots or revert names
as a rollback action. Confirmed names and outputs are user data. These source migrations have
not been applied to production by this feature task.

The durable batch, background claim schedule and canonical rename tables retain
`task_cleanup_reference_fence` while they exist. It guards late material references
and keeps global cleanup coverage verified. Disabling it intentionally fails
closed and retains files as `cleanup_unverified`; never exempt these consumers or
bypass the coverage check to restore cleanup. An application rollback requires no
trigger removal.

### 20261207401400 — single launch budget

Additive enum admission in the existing profile validator; no data rewrite. Forward-fix only. Older clients do not understand single mode, so retain the updated shared/web/Edge code together; never restore the old validator while single profiles exist. Existing automatic/manual rules and ACLs are unchanged.

### 20261208120000–20261208121000 — automatic catalog content

Add an immutable INSERT-only policy discriminator for catalog generation intents,
policy-aware source hashes/resource freezing, one latest content recipe per catalog
and bounded historical attempt receipts. Diagnostic views append only validated
scalar policy/count/quality fields; their existing ACLs and column order remain.
No legacy text, settings, catalog rows or historical attempts are rewritten.

A rollback must retain a worker that understands policy1 frozen recipes and updater
receipt authority. Replaying old creation code against newly admitted policy1 work
can demand retired settings or reroll choices. Keep the additive schema, triggers,
source-version helper and recipe data; reconcile uncertain provider writes before
changing workers. Do not remove a recipe, clear a marker, run a down migration or
restart an old text-schedule tick merely to restore the old UI. Correct defects
through reviewed forward migrations and the normal release channel. Existing
legacy admissions retain their previous source hash and checkpoint interpretation.

These migrations do not activate the global image pool or authorize production.
Public generated DB types must reflect the new receipt columns and service RPC;
JSON-only diagnostic additions retain their existing return types.

The latest content recipe is a registered material-reference consumer and keeps
`task_cleanup_reference_fence`. Removing or disabling that trigger intentionally
closes automatic cleanup as unverified; never exempt the recipe table to bypass
coverage. Existing recipes may retain images needed by an unresolved catalog write.

### 055 analytics guard compatibility

`20261208122000_automatic_catalog_analytics_guard.sql` adds seven closed global-image
Launch error values to the existing analytics guard. Retain these values while any
compatible client or queued historical event may emit them. Restoring an older
body would silently discard those diagnostic events. No property names, payload
limits, path/credential filters or function privileges are broadened.

## 20261208123000 — pasted launch batch inputs

Forward correction only. Copy retains the reviewed input expectation without results or assignment; explicit batch admission records an initial RK assignment only for a fresh unassigned copy, atomically with successful generation acceptance. Released/mismatched assignments and changed sources are refused. To disable the added behavior, ship a forward migration restoring `copy_launch` from 20261202125000 and `private.accept_launch_batch` from 20261207401000; retain all already accepted generations, assignments, event history and receipts. Never delete assignments or rewrite frozen work to roll back this behavior.

## 20261208130000 — resumed R2 integrity

Forward recovery only. Keep full-source verification and ready guards: restoring the old ready RPC would allow mixed resumed content to be published. Checkpoints and staging-cleanup obligations are private and may coexist with older readers. Before activation, drain legacy R2 claim invocations and deploy the matching worker plus additive schema as a coordinated cutover; a DB lease cannot cancel an already signed provider request. Keep copy object keys generation-unique and never reuse them. Do not use the public purge queue for ready staging cleanup. A rollback must pause new R2 copies or ship a compatible forward worker; existing public ready objects and diagnostic history remain intact. No production migration or rollout was performed during implementation.

## 20261218100000 — navigation analytics guard (058)

Additive only: `analytics_properties_are_safe_v2` keeps every previous key, value,
bound and privacy filter, and admits the eleven `navigation_attempt_finished`
keys (closed screen, motion, mode, skip-reason, final and history vocabularies;
four bounded integers). Restoring the 20261208122000 body is safe at any time —
the web client then loses only its navigation-smoothness events, which the guard
rejects whole; no stored row changes. Prefer a forward migration if a client that
emits the event is already live.

## 20261218210000 — creative ranks join the cleanup fence (059)

Additive only: the attachment cleanup guard on `team_creative_launch_events` and
`team_creative_ranks`. Do not drop the two triggers while the tables exist:
`task_cleanup_coverage_verified` then answers false for the whole database and no
orphaned task upload can be claimed. Removing creative ranks removes the tables and the
triggers with them.

## 20261221100000–20261221150000 — several creatives and images in catalog Launches (062)

Forward-only in production. Every migration keeps configs without `creatives` on the
exact path they took before, so the compatible rollback is a web/edge release that
stops writing `creatives`/`creativeKind`; the SQL stays. Do not drop anything while a
Launch, catalog or image created by 062 exists. What each step would need, and why it
must not be done casually:

- `20261221100000_launch_multi_creative_config` — `save_launch_draft` and admission
  patches only add refusals; `launch_sources_from_config` adds `materials` only for a
  list. Reverting the identity/equivalence functions would make a retry of a
  several-creative Launch blind to changes of its non-first creatives. To undo on a
  disposable database: restore the four functions from `20261201121000`,
  `20261201156000` and `20261215100000` bodies as they are live before this migration
  (`pg_get_functiondef` on a copy), then drop `private.launch_creatives_error`,
  `launch_creatives_kind_error`, `launch_normalize_sub`, `launch_json_positive`,
  `launch_material_entry_identity`, `launch_materials_versionless`,
  `launch_generation_creative_count`.
- `20261221110000_launch_catalog_video_segments` — `catalog_video_sets` unique per
  (intent, source) and recipe references per (intent, set) cannot go back to one per
  intent while an intent holds several sets. `launch_catalog_video_segments` is the
  only record of which set belongs to which creative block: dropping it orphans the
  sets of running generations from waiting, cancellation and retry. Settle or cancel
  every such generation first; never delete sets or variants.
- `20261221115000_catalog_image_creatives_invariants` — `video_link` may not return to
  `not null` while an image catalog exists; the widened payload limits are harmless.
- `20261221116000_catalog_publication_creatives_target` — a `creatives` target is the
  publication truth of its catalog (segments, sets, sources, images). Do not delete
  targets, segments, policies or jobs; a future single-video target can only be added
  by a forward migration after the catalog is rebuilt.
- `20261221120000_launch_creative_images` — rows are the evidence of public `c1/`
  objects. Never delete a row that is not `purged`: the object would outlive its
  record and nothing would ever remove it. Stopping new images is a release of the
  edge, not a schema change. Purge only through the catalog-images worker (delete,
  404, CDN purge, `service_mark_launch_creative_image_purged`).
- `20261221130000_launch_multi_creative_ranks` — the ledger is unique per material of
  a source. Going back would require deleting the extra events of several-creative
  Launches and re-running `private.backfill_creative_ranks()`; ranks shown to people
  would drop. Prefer leaving it.
- `20261221140000_catalog_updater_multi_creative` — only refusals, a wider
  `list_team_catalog_update_profiles` (extra columns are ignored by old clients), video
  R2 sources of `creatives` targets and `set_catalog_creative_image_r2`. The renamed
  `*_before_062` functions are the original bodies; restoring them by rename is safe
  once no catalog with several creatives can be reached by the manager.
- `20261221150000_launch_multi_creative_analytics` — additive allowlist entries;
  removing them only drops the new events again.
- `20261221090000_launch_creative_error_codes` — additive vocabulary; keep the codes
  while any client can still receive them.
- `20261221160000_launch_multi_creative_edge_followups` — the widened publication
  source check and `service_confirm_catalog_creative_links` only serve catalogs with a
  `creatives` target; drop the RPC only after no worker build calls it.

## 20261220100000 — empty recovery claims leave no secret

Additive in schema (no column, no table): `service_team_recovery_core` is patched in place,
`prune_empty_recovery_claims` is new and `sweep_workspace_recovery` calls it.

To go back, do both of these in **one transaction**:

1. restore the core's previous body (20261207197000 applied over 20261206100000);
2. `delete from private.team_recovery_claim_receipts where state = 'confirmed' and response_secret_id is null`.

The delete is not optional and waiting does not replace it. While the new body is live every
empty poll writes a confirmed receipt without a secret, and under the old body such a receipt
replays `null`: the Edge handler passes it on, the agent reads a non-record answer as
`DRIVE_UNAVAILABLE` and retries the same request id against the same receipt until its retry
budget parks background work for that computer. Deleting the receipt turns the next retry
into an ordinary new poll.

The prune may keep running under the old body — it only removes receipts that handed out no
job, with their secrets — or be stopped by recreating `sweep_workspace_recovery` without its
third call. Receipts and secrets it has already removed are not restored and are not needed.

## 20261220110000 — cheap copy retirement

Same rows, same order, same limit; only the plan changed. Restoring the previous body of
`retire_unused_restitch_copies` (20261207184000) is safe at any time and brings back the
211 ms a minute. `catalog_video_variants_output_material_idx` is a plain partial index and can
stay or go independently.

## 20261220120000 — lean analytics events

Additive: `analytics_tool_contract_sets`, `analytics_events.tool_contract_set_id`,
`private.analytics_tool_contract_list_is_plain` and a new body for `ingest_analytics_events`.
Restoring the 20261117110000 body is safe at any time: events again carry their own
`tool_contracts` and leave `tool_contract_set_id` empty; rows written in between keep their
reference, so do not drop the dictionary or the column. Do not drop the dictionary's
`task_cleanup_reference_fence` trigger while the table exists:
`task_cleanup_coverage_verified` then answers false for the whole database and no orphaned
task upload can be claimed. The shape function is used by the dictionary's check constraint
and must outlive it.

Four indexes were dropped. If a query ever needs one, recreate it from 20260718211000 or
20260720130000 with `create index concurrently`, outside a transaction, on a table this size:
`analytics_events_local_build_idx`, `analytics_events_event_name_idx`,
`analytics_events_tool_idx`, `analytics_events_user_id_idx`.

The file sets `lock_timeout = '5s'`. If it fails with a lock timeout nothing was changed;
apply it again.

## 20261220130000 — re-stitch candidate retention

Stop it with `select cron.unschedule('soty-restitch-candidate-retention')`; the function can
stay, and scheduling it again later loses nothing — a run reaches every root whose operation
ended more than seven days ago, however old. Rows it removed are not restored and nothing reads them: every reader of
`restitch_selection_candidates` refuses an operation that is not pending or running. Roots,
slots, grants and the candidates a grant points at are never touched, so the screen
accounting of 047 is as it was. `restitch_selection_roots_created_idx` can stay.

## 20261220140000 — agent journal duplicate index

`agent_journal_records_instance_seq_idx` duplicated the unique constraint's index
`agent_journal_records_instance_seq_key`. Nothing to roll back; recreating it only brings
back 20 MB and a second index write per journal record.

## 20261221180000–20261221190000 — updater restitch per video and creative diagnostics (062 follow-up)

- `20261221180000_catalog_updater_restitch_segments` — forward-only while any update
  attempt holds more than one set. `catalog_video_sets` is unique per (update attempt,
  source) and recipe references per (update attempt, set); going back to one per attempt
  needs every multi-video round settled or canceled first, and never deletes sets,
  variants or references. `private.catalog_updater_variant_segments` is the only record of
  which set of a round belongs to which video: dropping it while a round runs orphans its
  sets from read, cancel, the sweeps and publication. Every patched function keeps its
  old branch for single-video catalogs, so the compatible rollback is an edge release
  that stops reading `segments` (an old edge treats a segmented answer as one set and
  admits only the first video); restoring a patched body means re-applying it from the
  live database copy before this migration (`pg_get_functiondef`), never from an older
  file. A `creatives` target written by an attached round is the catalog's publication
  truth: do not delete it, its segments, the policy or the jobs. Do not drop the
  `task_cleanup_reference_fence` trigger of the segments table while it exists:
  `task_cleanup_coverage_verified` then answers false for the whole database.
- `20261221190000_analytics_catalog_generations_creatives` — additive: a last view
  column and two pure functions. Re-creating the view from `20261208121000` drops
  `creative_diagnostics` (the analytics CLI then reports no creative evidence) and the
  nine 062 safe error codes (they read as `UNKNOWN` again); the functions can stay.

## 20261222100000 — a repeated update error closes the attempt

`private.track_catalog_update_result()` gained one branch: the same error recorded again
(a new `last_update_error_at`, the code unchanged) fails the running attempt of the catalog's
current round. Rolling back is re-applying the body from `20261207177000` — then an update
that fails the way the previous one did stays «в роботі» again until someone cancels it, as
TR 84_v1 did on 2026-11-20. Attempts this branch closed stay closed; nothing to restore.

## 20261222110000–20261222113000 — transcript translation through Claude (063)

- `20261222110000_ai_allowance_and_usage` — additive: allowance, reservations and the model-call
  ledger. Dropping `private.ai_allowance_reservations` loses who spent what today (every
  allowance is full again until midnight); dropping `private.ai_usage_events` loses the cost
  history the `ai-usage` CLI reports. The compatible rollback is a function release that stops
  calling the model; the tables can stay. Changing the limit is an `update` of
  `private.ai_feature_allowances`, never a migration rollback.
- `20261222111000_transcript_translations` — additive. Dropping the table deletes every saved
  translation (people pay again to get them back). Do not drop the `task_cleanup_reference_fence`
  trigger while the table exists: `task_cleanup_coverage_verified` then answers false for the
  whole database and attachment cleanup stops. Rolling back the web without the function leaves
  the rows unread and harmless.
- `20261222112000_translation_error_codes` — additive seed; codes stay (rows reference them).
- `20261222113000_ai_usage_analytics` — views only; dropping them makes `ai-usage` report the
  feature as unsupported, nothing else.

## 20261222114000 — delete a translation (063)

Additive: one RPC. Dropping it removes the "Delete translation" action (the web then answers
the delete with an error toast); rows already deleted stay deleted — there is nothing to restore.

## 20261223250000 — the assistant's space tools (064)

Widens the card kind check with `table` and lets a `purpose: 'tool'` review card be remembered as
done. Rolling back: put the old check back only after deleting `table` cards (they are answers,
nothing depends on them); the old `assistant_card_confirmed` refuses tool cards, which then stay
open in the window — every action they performed is already done.

## 20261223260000 — the minute R2 sweep is no longer starved by trashed catalogs

Patches `public.service_catalog_video_r2_reconcile_pending` (through `pg_get_functiondef`, failing
if the text it replaces is missing): candidates are only active catalogs whose policy is neither
held nor awaiting legacy verification, visited in random order instead of oldest first. Production
2026-11-22: 55 of 66 candidates were trashed or missing, filled all 50 slots every minute, and no
catalog made after 2026-11-19 got its missed copies planned. Rolling back means restoring the body
left by 20261207399998 through a reviewed forward migration; nothing else changes state.

## 20261223270000 — a lost rotation reply no longer revokes background work

Patches `private.service_team_recovery_core` (through `pg_get_functiondef`, failing if the text it
replaces is missing): a `rotate` that presents the previous handle under the same rotation ID,
within 30 minutes, while the credentials of that rotation were never used (no claim, no probe
since), rotates again from the held handle and drops the lost claim instead of revoking the
family. Production 2026-11-20/21: a reply lost while the database was slow left two spaces with
«Фонова робота очікує. У вас немає дозволу на цю дію.» for good. Rolling back means restoring the
body left by 20261220100000 through a reviewed forward migration.

## 20261223270100 — one-time repair of the two delegations revoked that way

Data only: delegations `3df94e9b…` and `b612180e…` get their previous handle back as current and
are live again, only if every guard above still holds and nothing newer exists for the same
person, space and computer. Rolling back means revoking them again
(`update private.team_recovery_delegations set revoked_at=clock_timestamp(),version=version+1`
for those two ids); their desktops then show the same notice as before.

## 20261223280000 — «Не треба» on an assistant card (064)

Additive: one RPC. Dropping it removes the «Не треба» button's effect (the web shows the card
cancelled until a reload, then open again); cards already cancelled stay cancelled.

## 20261223290000 — removal by day sees launched launches (064)

Additive: `service_assistant_rows_v2` beside the unchanged `service_assistant_rows`. Dropping it
makes the assistant's removal cards fail with an error until the function release is rolled back
too; nothing is stored by it.

## 20261223300000 — claimed action cards, launch retry, command sweep (064)

Additive: `assistant_card_claim`, `assistant_card_finish`, `service_assistant_sweep_stuck` and two
indexes. Dropping the claim and finish functions makes the assistant's action buttons refuse with
an error until the web is rolled back too; nothing is lost. Dropping the sweep leaves a command
that died after its debit unrefunded, as before.

## 20261223310000 — assistant dialogs deleted after seven idle days (064)

Additive: `private.prune_idle_assistant_dialogs`, an index on `assistant_conversations(last_active_at)`
and the hourly cron job `soty-assistant-dialog-retention`. To stop deleting:
`select cron.unschedule('soty-assistant-dialog-retention')`. Dialogs already deleted are not
recoverable — they were past the seven days the window promises. Money records are untouched.

## 20261223320000 — new spaces join the picture pool

Drop the trigger `teams_join_catalog_global_pilot` on `public.teams` and the function
`private.join_catalog_global_pilot()`; rows it added to `private.catalog_global_pilot_teams` can stay
(the owner's rule is «пілот для всіх») or be deleted by `note`.

## 20261223330000 — catalog cells read creative blocks by their rows

Restores nothing destructive: it rewrites one expression of
`public.service_prepare_catalog_publication_cells`. To undo, re-run the definition from
20261221116000's era (the expression `context->'sources'->((product.ordinality-1)::integer)`), which
brings back the SOURCE_CHANGED of multi-video catalogs without re-stitching.

## 20261223340000 — creative links confirmed while their job is verified

Rewrites one condition of `public.service_confirm_catalog_creative_links`: a dispatched job may be
confirmed before it is marked verified. To undo, drop `and j.dispatched_at is null` from that
condition — which brings back the 'unknown' loop of every second publication of a creatives target.

## 20261223350000 — launch attach counts variations per creative

Rewrites one condition of `public.service_attach_launch_catalog_before_catalog_sub` so a set matches
its own segment's `variantCount`. Undo by restoring the bare
`s.requested_count=(x.initial_video_plan#>>'{preferences,videoVariationCount}')::integer`.

## 20261224100000 — a desktop that lost its recovery handle can be set up again

Patches `public.service_team_recovery` (through `pg_get_functiondef`, failing if the text it
replaces is missing): automatic setup naming `renewalDelegationId` may replace that delegation while
it is still live (it used to have to be expired), and only that one — any other live delegation of
the same person, space and computer still refuses automatic setup. Production 2026-11-24: a Windows
desktop could no longer read its stored handle after a hard shutdown and «Soty не бере це завдання»
stayed for good. Undo by restoring `and d.expires_at<=clock_timestamp()` to the renewal check and
dropping the `renewalDelegationId` exclusion from the live-credential check; desktops that lost their
handle then need the delegation revoked by hand again.

## 20261224110000 — catalog work goes to the delegation that worked last

Adds `private.recovery_executor_for(team, actor)` and patches `public.service_adopt_catalog_variant_round`
and `public.service_initial_catalog_video_context_before_foreground` (through `pg_get_functiondef`,
failing if the replaced text is missing): with several live delegations of one person the most
recently active one carries the work instead of «Чекає на комп'ютерний агент». Production
2026-11-24: an orphaned delegation of an earlier setup blocked every catalog round. Undo by restoring
`if executors<>1 then return private.note_catalog_variant_round_wait(p_attempt,'AGENT_REQUIRED');end if;`
and the `count(*)=1` executor select, then dropping the helper.

## 20261224120000 — the code for a full Google storage

Additive: one row in `public.team_error_codes` (`DRIVE_STORAGE_FULL`). Leave it in place on rollback;
an older build never writes it, and rows that reference it keep their foreign key.

## 20261224130000 — an orphaned working variant is requeued; a trashed catalog stops its videos

Patches `private.release_silent_catalog_video_variants` (through `pg_get_functiondef`, failing if the
replaced text is missing): a 'working' variant with no operation, no heartbeat and no execution
fence is requeued after an observed silence instead of being skipped for ever. Adds
`private.cancel_unfinished_video_sets_of_catalog` and the trigger `catalog_removed_cancels_video_sets`
on `public.team_materials` (a product catalog moved to the trash or removed from Drive stops its
unfinished sets: 'cancel_requested' or 'canceled'), and stops once the unfinished sets of catalogs
already in the trash. Undo by dropping the trigger and both functions' additions; sets already
cancelled stay cancelled (restoring a catalog from the trash never resumed its videos).

## 20261224140000 — catalog intents found by their catalog without reading the checkpoint

Additive: two expression indexes on `private.catalog_generation_intents` (created concurrently on
production during the 1.6.3 release, so the heal of 20261224130000 fit the statement timeout).
Dropping them is safe; finding a removed catalog's unfinished videos becomes slow again.

## 20261224150000 — opening the assistant twice at once gives one dialog

Replaces `private.assistant_latest_dialog` and `public.assistant_new_dialog` with the same bodies
plus a transaction-scoped advisory lock per (space, person). No data changes. Undo by restoring the
bodies from 20261223160000; concurrent opens can then make two dialogs again.

## 20261224160000 — a catalog round without re-stitch settings ends instead of waiting for ever

Adds `private.close_catalog_round_without_restitch_settings` and
`private.settle_unconfigured_catalog_variant_request`, and patches (through `pg_get_functiondef`,
failing if the replaced text is missing) `private.capture_catalog_round_video_snapshot` (marks a
round opened without configured settings RESTITCH_INVALID), `public.service_adopt_catalog_variant_round`
(re-reads the settings; still missing, the round ends 'failed' with RESTITCH_INVALID and no request),
both resume functions (a request admitted with empty settings and no video set takes settings saved
since, or ends the same way) and `public.service_read_catalog_updater_variants_before_foreground`
(a failed request-less round reads 'canceled'). No table or column. Undo by restoring the bodies
from 20261224110000 / 20261221180000 and dropping both helpers; rounds already ended stay ended.

## 20261224190000 — the desktop says why its background work stopped (072, agent package)

Adds `agent_block_reason`, `agent_block_code`, `agent_block_at` to `private.team_recovery_delegations`
(text and timestamptz only: no jsonb, no foreign key, so the recovery tables stay outside the
cleanup-fence inventory) and `private.record_recovery_agent_state`; patches (through
`pg_get_functiondef`, failing if the replaced text is missing) `public.service_team_recovery` (a probe
carrying `localState` records it after the probe itself was authorized),
`public.service_complete_catalog_video_variant` and `private.catalog_video_failure_code` (DISK_FULL,
NEEDS_REAUTH, DRIVE_STORAGE_FULL are closure codes). Undo by restoring the three bodies from
20261224100000 / 20261207180000 / 20261207168000 and dropping the helper and the columns. Desktops
that send the field keep working (an unpatched probe ignores it; a refused closure code falls back to
PROCESS_FAILED on the desktop).

## 20261224200000 — a catalog round ends with its code or waits with a limit (072, server П1)

Adds `retry_at`, `first_error_at` (timestamptz) to `private.catalog_updater_variant_requests`, widens
the failure-code checks of the request and of `private.catalog_variant_round_snapshots`, adds
`private.catalog_round_failure_kind`, `private.close_catalog_variant_round`,
`private.pause_catalog_variant_request`, `public.service_fail_catalog_updater_variant_admission`,
`public.service_fail_catalog_updater_variant_target`, `private.settle_catalog_round_limits` and the cron
job `soty-catalog-round-limits`; redefines `public.service_note_catalog_updater_variant_admission`,
`public.service_list_catalog_variant_rounds`, `public.service_list_catalog_updater_variant_targets`;
patches `private.catalog_registry_video_generation` (`waitCode`, `agent_block_code`). Undo:
`cron.unschedule('soty-catalog-round-limits')`, drop the new functions, restore the three bodies from
20261207172000 / 20261207175000 and the registry from 20261207390000. The columns and the wider checks
may stay. drive-ops falls back to the old diagnostic note when the service functions are missing.
Rounds already ended stay ended.

## 20261224220000 — runs that cannot run are refused; waiting for a computer has a limit (072, server П2)

Adds `private.catalog_run_preflight` and one `perform` line at the top of
`public.run_team_catalog_update_now`, `public.retry_team_catalog_update` and
`public.request_team_catalog_update_command` (through `pg_get_functiondef`, failing if the replaced
text is missing); redefines `private.note_catalog_variant_round_wait` (final codes end the round,
AGENT_REQUIRED/AGENT_ID_CONFLICT wait 2 hours with a growing pause) and
`private.settle_catalog_round_limits` (sets no computer took up: 6 hours, or 1 hour after the computer
reported a stop). Undo by removing the three preflight lines, dropping the helper, restoring
`note_catalog_variant_round_wait` from 20261207175000 and `settle_catalog_round_limits` from 20261224200000.

## 20261224210000 — publish again, Drive coming back, creation preflight (072, П3/П6)

Adds `public.retry_team_catalog_publication` (a blocked, undispatched job goes back to `retry_wait`;
a dispatched one answers `republish`), `private.requeue_catalog_publications_for_connection`, the
trigger `team_drive_connections_requeue_catalog_publications` with
`private.team_drive_connection_requeue_catalog_publications`, and `public.team_catalog_creation_preflight`;
requeues once the `target_unavailable` jobs whose connection is already connected; redefines
`public.service_read_initial_catalog_video` (adds `waitReason`/`backgroundStalled`). No table or column.
Undo: drop the trigger and the four functions, restore `service_read_initial_catalog_video` from 20261207240000. Requeued jobs simply publish or block again; the web hides
«Опублікувати ще раз» and the preflight when the functions are missing (PGRST202).

## 20261224260000 — DISK_FULL and AGENT_STALLED codes (072, П6)

Inserts two rows into `public.team_error_codes`. Forward-only vocabulary: leave the rows; a web without
them shows the general sentence.

## 20261224250000 — the catalog updater dispatches its next tick when rounds are waiting

Adds `public.service_continue_catalog_updater()` (service_role only): it calls
`private.invoke_catalog_updater_worker()`, the minute's dispatcher with its own gate (due work, the
lease cap), and answers null when nothing is sent. The catalog-updater function calls it when its
time budget ran out on a full claim it made progress on. No table, column or cron change. Undo by
dropping the function; the worker logs «continuation not dispatched» and the rest waits for the
minute's schedule, as before.

## 20261224271000 — a space's final picture as any range of minutes (071)

Adds `final_duration_range_seconds integer[]` (with a range check) to `team_restitch_defaults` and
`team_member_restitch_preferences`, widens both duration-mode checks with `random-centered`, adds
`private.restitch_duration_range_input`, and redefines `public.set_restitch_defaults`,
`public.set_member_restitch_defaults` and `private.effective_restitch_defaults_json` (the latter
unchanged from 20261224170000 but for `finalDurationRangeSeconds`). Undo: first rewrite any row with
`final_duration_mode = 'random-centered'` to `'random-40-50'` (or `'custom'`), restore the three
functions from 20261029100000/20261224170000, restore the old checks, then drop the helper and the
two columns. A web without the column saves the three old windows and `custom` only.

## 20261224290000 — launches re-stitch out of the box too

Adds `private.launch_restitch_draw` and patches (through `pg_get_functiondef`, failing if the
replaced text is missing) `public.prepare_launch_restitch_unchecked` (a draw or a redraw with
nothing left falls back to Soty's standard pictures; a redraw after the pictures changed takes
today's settings instead of SOURCE_CHANGED; both screens off is RESTITCH_INVALID instead of the
automatic end frame) and `public.service_accept_launch_catalog_video_generation` (both screens
off is RESTITCH_INVALID; `builtin` is left out of the settings comparison). No table or column.
Undo by restoring both bodies from their previous migrations and dropping the helper.

## 20261224280000 — the catalog updater keeps within a Drive owner's Sheets quota

Adds `private.google_sheets_read_budgets` (one row per Drive credential: tokens, refilled_at; no
FK, no jsonb, not a team table), `public.service_take_google_sheets_reads(uuid, integer, integer)`
(a bucket of 28 reads refilling 0.5 a second; answers 0 or the milliseconds to wait, and reserves
a wait no longer than the caller's limit) and `public.service_defer_catalog_update(uuid, text,
timestamptz)` (the lease holder hands a round back for at most ten minutes and the claim's try is
returned). Both service_role only. Undo by dropping the two functions and the table; the worker
then treats the budget as granted (logged «Sheets budget unavailable») and a deferral that fails
falls back to the ordinary retry, as before.

## 20261224300000 — a background re-stitch keeps what it read (071)

Adds `public.service_record_material_restitch_prep(uuid, jsonb)` (service_role only): drive-ops
calls it after an agent's successful process finalize that carries `restitchPrep`, and it upserts
`team_material_restitch_prep` for the operation's own source only when the Drive version the agent
read is the material's current one, the actor may still `process`, and the record is not older than
the existing one. No table or column. Undo by dropping the function; drive-ops ignores the failed
call (best effort) and background re-stitches simply read their source again, as before.

## 20261224310000 — a typed name for several creatives (062)

Patches `private.launch_creatives_error(jsonb, boolean)` to refuse a config whose `creativeLabel`
is not 1..80 characters of `[A-Za-z0-9_+-]` (`LAUNCH_SUB_INVALID`, at the draft and at admission),
and `private.list_launches_pre_assignment(uuid, jsonb, integer)` to list `creativeLabel` and search
it. No table or column: the name lives in the Launch config jsonb. Undo by re-running the two
functions' definitions from 20261221100000 / 20261221110000 without the inserted lines; a stored
`creativeLabel` then passes unchecked and the card falls back to «<first> +N» (the shared naming
still reads it from the config).

## 20261224340000 — leaving or deleting a space (owner, 2026-11-25)

Adds `public.get_space_removal_preview(uuid)` (stable; owner gets counts of what deleting would
take, anyone else only their role) and `public.delete_space(uuid)` (owner alone in the space:
`OWNER_TRANSFER_REQUIRED` while any other member is active). Deleting archives the team
(`teams.status = 'archived'`), revokes pending invitations, pauses scheduled catalog updates,
unbinds a live tariff (`create_team` binds it to the owner's next space), queues the team's R2
video copies and catalog pictures for purging with reason `team_deleted` (copies → `deleted`) and
closes its global-pool identities. No table or column. Undo by dropping the two functions; the
lobby then answers `NOT_FOUND`/unknown RPC on delete. An archived space comes back with
`update public.teams set status = 'active'` (R2 copies are re-made on demand by the reconcile;
a tariff already rebound elsewhere stays there).

## 20261224350000 — a Launch's image step hands itself on (2026-11-25)

Adds `public.service_yield_launch_generation(uuid, uuid, uuid, text, text)` (service_role only):
the executor that holds a running catalog generation's lease releases it and its catalog
intent's lease, makes the generation due now and wakes `/drive-ops/launches/recover` through
pg_net, so twenty image creatives continue in fresh invocations instead of waiting out a 180 s
lease after each CPU-limited one. No table or column. Undo by dropping the function: drive-ops
ignores the failed call and the generation is resumed by the per-minute pass once its lease
expires, as before.

## 20261224360000 — a preparing catalog video is read again (hotfix 2026-11-26)

Replaces `public.service_read_initial_catalog_video(uuid, uuid, text)`: the row variable that
20261224210000 named `s` is `vset`, so it no longer collides with the table alias `s` of the
agentSilent check (42702 on every read of a launch whose catalog video was still preparing).
Behaviour is otherwise that of 20261224210000. No table or column. Applied to production by hand
on 2026-11-26 09:42 UTC; the migration re-declares the same body. Do not undo: the previous body
cannot be executed on that path.

## 20261224370000 — a re-stitch picture is its content, not its Drive version

Replaces the trigger function `private.restitch_selection_freeze_candidate()`: a picture
candidate whose checksum, size and MIME type are what the set froze is accepted under a newer
Drive version (Drive raises the version of a fresh upload by itself), and the frozen row records
the version it was accepted at. No table or column; the video source keeps its strict version
policy. Undo by re-running the function from 20261207156000: launches started within minutes of
uploading their pictures fail with SOURCE_CHANGED again.

## 20261224380000 — the children of a folder, whatever their lifecycle

Adds the index `public.team_materials_children_idx (team_id, connection_id, parent_folder_id)`
for the walk below «Soty cache» in `public.search_materials`, which no partial index could
answer. No function changes, so no result changes. Undo with
`drop index concurrently public.team_materials_children_idx`: the search of a large space goes
back to seconds and statement timeouts.

## 20261224390000 — a kept catalog sheet closes a cancelled launch's cleanup

Replaces `public.service_finish_launch_cleanup_before_video(uuid, uuid, uuid, text, text, text)`:
a created output that is a material of a space (any lifecycle) is settled as kept, marked
`launchOutputRetained` on the intent's checkpoint, instead of leaving the generation in
`canceled_with_cleanup_pending` for ever. Replaces `private.archive_launch_pre_assignment`: a
launch whose only unfinished generation is `canceled_with_cleanup_pending` can be deleted. No
table or column. Undo by re-running both functions from 20261207171000 and 20261201167000; a
generation already closed stays closed, and the checkpoint mark is read by nothing.

## 20261224400000 — a rebased catalog video set keeps its window and its pictures

Replaces `public.service_rebase_catalog_video_source(uuid, bytea, uuid, integer, text, text)`:
the rebase also moves `source_version` of the set's `private.catalog_video_foreground_authorities`
row and of its `private.catalog_video_restitch_contexts` row, which used to stay behind and
refuse every later call of the set (AUTH_REQUIRED, REQUEST_REUSE_CONFLICT). Replaces
`private.guard_catalog_foreground_immutable()` and puts the new
`private.guard_catalog_video_context_immutable()` on the context's update trigger: both rows
stay frozen except that their source version may follow their own set. Replaces
`public.service_read_initial_catalog_video(uuid, uuid, text)`: `agentSilent` is also answered for
a window-bound creation with videos still owed and no sign of life for two minutes. No table or
column. Undo by re-running the three functions from 20261215110000, 20261207180000 and
20261224360000 and pointing the trigger back at `private.restitch_candidate_version_immutable()`;
sets rebased in the meantime keep working only while the new functions are in place.

## 20261224410000 — sets rebased before 20261224400000 get their copies back in step

New `private.heal_rebased_foreground_sets()` (owner-only), run once by the migration: for sets
in `accepted`, `preparing` or `unknown`, `source_version` of their
`private.catalog_video_foreground_authorities` row (and its `updated_at`) and of their
`private.catalog_video_restitch_contexts` row is set to the set's own `source_version` where it
lagged — the one move the guards of 20261224400000 allow. Nothing else changes; ready,
cancel_requested and canceled sets are left as they are. No table or column. Undo: drop the
function; the healed rows keep their set's version, which is what the rebase writes since
20261224400000, so there is nothing to move back.

## 20261224420000 — a refused publication preparation ends

Replaces `public.service_release_catalog_publication_preparation(uuid, uuid, text)`: the first
reported refusal of a due, undispatched job stamps `validation_epoch_started_at` (the stamp
`service_catalog_publication_cells_context` sets and loses when it raises), and a refusal with
SOURCE_CHANGED, PERMISSION_DENIED or SHARE_NOT_ALLOWED blocks the job as `job_blocked` ten
minutes later, keeping its code. A job not due yet, or dispatched, is released as before. No
table or column. Undo by re-running the function from 20261207176000: a job whose videos are
gone is then refused every thirty seconds until the daily sweep blocks it.

## 20261224470000 — the pool image check finds each assignment by its key

Replaces `public.service_catalog_global_validate_rows(uuid, jsonb)` with the same checks, but the
assignment is looked up by `a.id = <uuid>` instead of `a.id::text = <text>`, so the primary key
is used instead of a walk over every open pool catalog of the space. An id that is not canonical
lowercase uuid text is refused, as the text comparison refused it. No table or column. Undo by
re-running the function body that production held before (the one with `a.id::text`): large
spaces then time out again in the updater's pre-write check.

## 20261225100000 — a withdrawn delegation can be renewed by name

Patches `public.service_team_recovery` (through `pg_get_functiondef`, failing if the text it
replaces is missing): automatic setup naming `renewalDelegationId` is no longer refused when that
delegation — still this person's, space's and computer's — is already revoked; it proceeds as a
fresh setup. Every other live delegation of the computer still refuses automatic setup
(AUTH_REQUIRED). Production 2026-11-27: a desktop whose handle the server had refused renewed it by
name after a sign-out had withdrawn it, and PERMISSION_DENIED kept background work off for good.
Undo by restoring `and d.revoked_at is null` to the renewal check; such desktops then need their
journal removed by hand again.

## 20261225110000 — a walked scan waiting for its feed is not a failed scan

Patches `public.get_team_storage_health(uuid)` and `private.claim_catalog_sync_jobs(text, integer,
integer)` (through `pg_get_functiondef`, failing if the text they replace is missing). Health: a
finite scan pending behind the replay barrier reads as indexing while the space's change feed
confirms progress within 15 minutes, not `sync_failed`. Scheduler: a feed that such a scan waits for
is claimed before every other ready job. No table or column. Undo by re-running both functions from
their previous definitions (20260924100000 and the 034 patch of the claim); a scan waiting for a
slow feed then reads «Останнє сканування не вдалося» again after 15 minutes.

## 20261225120000 — a catalog in the previous Drive folder can be taken out of Soty

Adds `public.forget_team_detached_catalog(uuid, uuid)` (members who may delete): a catalog whose
Drive connection is detached is marked removed in Soty exactly as the sync marks a sheet deleted on
Drive (`lifecycle` 'missing', `missing_reason` 'removed', audit `catalog.forgotten`); Drive is not
touched and the sheet stays in that folder. Any other catalog answers WRONG_STATE. Undo with
`drop function public.forget_team_detached_catalog(uuid, uuid)`; a catalog already taken out is
brought back by setting its `lifecycle` to 'active' and `missing_reason`/`missing_at` to null.

## 20261226100000 — 057 storage codes

Additive: twelve rows in `public.team_error_codes` (`SPACE_STORAGE_ERROR_CODES`). Leave them in
place on rollback; an older client maps an unknown code to its generic sentence.

## 20261226110000 — 057 foundation of R2 spaces

Adds `teams.storage_backend` (fixed after creation), `storage_pilot`, `content_revision`,
`access_epoch`, `storage_root_material_id`; makes `team_materials.connection_id` and
`drive_file_id` nullable with `team_materials_storage_shape_check`, `space_object_id` and
`material_revision`; new tables `space_objects`, `space_object_refs`, `space_storage_usage`,
`space_storage_reservations`, `space_uploads`, `space_upload_derivatives`,
`space_derivative_jobs`, `space_object_purges`, `space_storage_reconciliations`,
`team_space_storage_signals` (Realtime, fenced), `storage_r2_pilots`,
`private.storage_r2_pilot_events`, `private.space_storage_journal`; the pilot admin RPCs, the
journal RPC and an hourly retention cron `soty-space-storage-retention`. Replaces
`private.fence_process_output_adoption()` with the same body plus an early return for a row
without `drive_file_id`.

While no R2 space exists, every new trigger on `team_materials` is inert (it fires only for rows
without a connection) and Drive behaviour is unchanged. Undo, only while no `teams` row has
`storage_backend = 'r2'`: `select cron.unschedule('soty-space-storage-retention')`; drop the
triggers `team_materials_space_shape`, `team_drive_connections_backend`,
`teams_storage_backend_fixed`; drop the new tables (signals out of `supabase_realtime` first) and
functions; drop the two new `team_materials` columns and constraint; re-run
`private.fence_process_output_adoption()` from 20261206138000. Do not restore `NOT NULL` on the
two Drive columns once an R2 row has existed — delete those rows first. The new `teams` columns
may stay: nothing old reads them.

## 20261226120000 — 057 who sees an R2 space

Replaces `public.list_my_teams()` (now `storage_backend = 'drive'` only),
`private.team_workspace_allowed(uuid)` (a pilot space opens to pilot users only),
`public.list_team_folder_page`, `list_team_folder_tree`, `list_team_folder_subtree`,
`list_team_materials` and `list_team_trashed_materials_v2` (an R2 branch at the top; the Drive
branch is the previous body). Adds `public.list_my_teams_v2()`, the R2 list helpers
`private.space_list_folder_*`, and the `access_epoch` triggers on `team_members`, `teams` and
`storage_r2_pilots`. No table or column. While no R2 space exists the result of every replaced
function is unchanged. Undo by re-running the previous bodies (20261130100000 for the team list
and the gate, 20261128100000, 20260906080000, 20260906130000, 20260815113000 and 20261207150000
for the lists) and dropping the new function and triggers; an R2 space then shows to every
client as a Drive space without a connection.

## 20261226130000 — 057 creating an R2 space

Adds `private.space_create_requests` (idempotency of a creation per person and key),
`private.space_created_snapshot`, `public.service_create_r2_space` and
`public.service_space_storage_context` (both service-only). No existing function or table
changes. Undo by dropping the three functions and the table; spaces already created stay, and a
retry with an old key then creates a new space instead of returning the old one.

## 20261226140000 — 057 the Drive paths refuse an R2 space

Replaces `public.service_get_material_operation_context` and
`public.service_get_root_operation_context` (plpgsql now; the previous query behind
`private.require_drive_space`), patches `public.service_team_recovery` ('claim' calls
`private.require_recovery_workspace_contract` first) and `private.claim_catalog_sync_jobs` (a
join on `teams.storage_backend = 'drive'`), and adds `public.service_space_storage_backend`.
For a Drive space every answer is unchanged. Undo by re-running the two context functions from
20260801102000 and 20260829110000, re-running the two patched functions without their
`space_storage_claim_contract` / `space_storage_drive_only` lines (pg_get_functiondef and replace,
as the patch did), and dropping the three new functions; an R2 space then answers the Drive paths
with an empty context (PERMISSION_DENIED) instead of STORAGE_BACKEND_MISMATCH. Edge functions
from this release read a missing `service_space_storage_backend` as Drive.

## 20261226150000 — 057 uploads into an R2 space

Adds `space_uploads.verified_content_id` and `object_etag`, the admit/attach/session/
completing/complete/reject/abort service functions, the reference triggers on R2 rows of
`team_materials` (`team_materials_space_refs`, `team_materials_space_refs_deleted`, both
`when connection_id is null`), the purge-queue trigger on `space_object_refs` and private
helpers; replaces the R2-only `private.space_list_folder_page` and `private.space_list_folder_tree`
(folder key = its id, plus `contentId` and `materialRevision`). A Drive space executes none of
it. Undo by dropping the two triggers on `team_materials` and the one on `space_object_refs`, the
new functions and the two columns, and re-running the two list functions from 20261226120000;
R2 references then stop following materials and the meter stops moving.

## 20261226160000 — 057 changing an R2 space

Adds `service_mutate_space_materials`, `service_empty_space_trash` and the R2-folder cascade
trigger `cascade_space_folder_trash` (`when connection_id is null`). The Drive cascade is
untouched. Undo by dropping the trigger and the functions; trashing an R2 folder then no longer
hides its children.

## 20261226170000 — 057 the access epoch for the files host

Adds the service-only `service_space_read_epoch(uuid)`. Undo by dropping it; the space-read
Worker then answers 503 for every read.

## 20261226180000 — 057 task attachments in an R2 space

Makes `private.task_owned_uploads.upload_operation_id` and `drive_file_id` nullable, adds
`space_upload_id` with a check that one source is set, adds triggers on `space_uploads`
(task capture) and `team_task_attachments` (attachment references), and redefines
`private.task_cleanup_has_reference` (a null Drive id no longer turns the match unknown; a
material's own space upload receipt is not a reference) and `public.service_claim_task_cleanup`
(an R2 file is trashed in SQL and settled at once). Both bodies are otherwise the
20261205122000 ones, so a Drive material is answered as before. Undo by re-running those two
functions from 20261205122000 and dropping the two triggers and the column; R2 task uploads
then stay as ordinary materials and their cleanups are never claimed.

## 20261226190000 — 057 tool runs in an R2 space

Adds the service-only `service_space_process_source`, `service_space_process_upload` and
`service_finalize_space_process_output`, and redefines `private.space_material_category` (a
tool's output counts under `process`; otherwise the 20261226150000 body). Every new function
refuses a Drive space, and the category function is read only for R2 rows. Undo by dropping the
three functions and re-running `private.space_material_category` from 20261226150000; R2 tool
runs then answer 503 at `/process/start`, and existing outputs move back to `materials` on their
next reference change.

## 20261226200000 — 057 catalog feeds of R2 spaces

Adds `feed_id`, `feed_revision`, `feed_written_at` and `feed_bytes` to
`public.team_product_catalogs` (with checks and a unique index on `feed_id`), the service-only
`service_record_catalog_feed` (an R2 space only: counts the feed's bytes under `catalogs`) and the
delete trigger `catalog_feed_released` (`when old.feed_id is not null`), which takes them out
again. A Drive catalog never has a feed, so none of it runs for one. Undo by dropping the trigger,
its function, `service_record_catalog_feed`, the index, the checks and the four columns; an R2
catalog then has no feed to rewrite and its updates fail retryably, and the `catalogs` meter keeps
whatever feed bytes it last counted until the space's ledger is reconciled.

## 20261226210000 — 057 catalog sources of R2 spaces

Replaces `service_catalog_video_r2_claim` (a source material with a space object is claimed with
its content id, no Drive fields and `sourceKind: 'space'`; the Drive branch is unchanged) and
`service_catalog_video_r2_verification_advance` (adds the `space-1` part-MD5 state, accepted only
for a space source; the Drive checks are unchanged), adds `private.catalog_video_r2_space_source`
and `private.catalog_update_target_usable`, patches `private.claim_catalog_updater_items` to use
the latter, recreates `service_claim_catalog_updater_items` with two more columns (`feed_id`,
`feed_revision`, null for every Drive catalog) and a left join on the connection, and adds the
feed removal queue `private.catalog_feed_removals` (delete trigger on `team_product_catalogs`
when `old.feed_id is not null`, `service_catalog_feed_claim_removal`,
`service_catalog_feed_finish_removal`, one more `has_work('sweep')` condition). Undo by restoring
the two functions from 20261207195000 and 20261208130000, the wrapper from 20261203110000, the
predicate in the private claim to `catalog_connection_usable`, the `has_work` text, and dropping
the trigger, the queue and the new functions. Space-sourced copies then fail as
`VIDEO_R2_SOURCE_UNAVAILABLE`, feed catalogs are no longer claimed by the updater, and queued feed
CSVs stay in the public bucket until removed by hand (`feeds/{feed_id}.csv`).

## 20261226220000 — 057 what a finished run in an R2 space leaves

Adds the service-only `service_commit_space_transcript` (an R2 transcript only, while its object
still holds the named content id) and patches `service_record_material_restitch_prep` to read the
source's bytes identity as `coalesce(drive_version, content_id of its committed object)`; for a
Drive material that is its Drive version, exactly as before. Undo by dropping the new function and
re-running the recorder's definition from 20261224300000. R2 transcription results then keep no
text for search, and R2 re-stitch findings are no longer kept (each answers false as before).

## 20261226230000 — 057 creating a catalog in an R2 space

Adds the service-only `service_space_catalog_material`, `service_space_catalog_names`,
`service_space_catalog_video_link` (plans or finds the video's R2 copy under its object's content
id and returns its address), `service_commit_space_catalog_feed` (the feed's companion row: an R2
row without an object, `text/csv`, committed by the catalog's upload operation) and
`service_link_space_catalog_feed` (the Drive link function, then `service_record_catalog_feed` and
the catalog's R2 video preference in the same transaction). Patches two function bodies in place:
`service_link_product_catalog_companion` (a companion row without a connection may be a CSV feed
that is already the video's companion, and a retired one keeps its companion fields) and
`service_catalog_video_r2_resolve_current` (`coalesce` of the Drive identity and the R2 object's
content id). Every Drive row has a connection and a Drive identity, so both answer as before for
it. Undo by dropping the five new functions and re-running the two bodies from the migrations that
last defined them (20261221115000 and 20261207195000). Creating a catalog in an R2 space
then fails with `STORAGE_BACKEND_MISMATCH`; feed catalogs already made keep their rows and feeds,
but their updater no longer finds their R2 copy and keeps the address it wrote.

## 20261226240000 — 057 catalog pictures from the files of an R2 space

Widens `team_catalog_image_imports_source_kind_check` to `'space'`, patches two bodies in place —
`private.catalog_image_control_impl_v2` (`'space'` accepted for an R2 space only and `'drive'` for
a Drive space only, `'space'` enumerates like `'drive'`, `continue` repeats the job's own source
kind) and `service_catalog_image_claim_v2` (an enumeration claim names `sourceKind`) — and adds the
service-only `service_catalog_image_space_enumerate` and `service_catalog_image_space_source`. A
Drive space's import answers as before. Undo by re-running the two bodies from the migrations that
last defined them, dropping the two functions and, once no job has `source_kind = 'space'`,
restoring the check to `('local', 'drive')`. Space imports then fail at `begin` with
`INVALID_INPUT`; jobs already staged from a space fail their entries as unavailable.

## 20261226260000 — 057 background completion of an R2 catalog's variations

Adds the lease columns of `private.space_catalog_variants` (`job_id`, `lease_hash`,
`lease_expires_at`), the service-only claim/bind/heartbeat/defer/complete functions,
`service_list_space_catalog_completions` and `private.space_recovery_receipt`; replaces the R2-only
`service_space_catalog_variant_run` (answers `background` under a live lease) and patches
`service_team_recovery` so an R2 receipt names `storageBackend`. A Drive receipt is unchanged. Undo
by re-running `service_team_recovery` and `service_space_catalog_variant_run` from the migrations
that last defined them (20261226140000 and 20261226250000), then dropping the new functions and the
three columns. R2 variations then wait for the page that created the catalog again; runs a lease
had opened stay ordinary runs of the space.

## 20261226270000 — 057 emptying a tool's output from an R2 trash

Replaces the R2-only `service_empty_space_trash`: a material emptied from the trash takes its
`processed_from` links with it in the same subtransaction, and the other side is counted again.
Undo by re-running the body from 20261226160000. A tool's output (or a source that had one) then
stays in the trash again when it is emptied; nothing already deleted comes back.

## 20261226280000 — 057 an R2 space's catalog copies count in its own ledger

Widens `space_storage_reservations_purpose_check` with `catalog_video`, adds
`catalog_video_r2_copies.space_counted`, `private.space_free_bytes`,
`private.space_catalog_copy_uncount` and the three `space_catalog_copy_ledger` triggers, and patches
the quota line of `service_catalog_video_r2_resolve` (an R2 space checks its free bytes and is
refused `STORAGE_QUOTA_EXCEEDED`; a Drive space keeps `VIDEO_R2_QUOTA_EXCEEDED` against
`team_quota_bytes`). Undo by re-running the resolve body from the migration that last defined it,
dropping the triggers and functions, subtracting the counted copies from each R2 space's
`catalogs` row (`sum(size_bytes) where space_counted`), releasing the `catalog_video` reservations,
then dropping the column and restoring the check.

## 20261226290000 — 057 a silent variation run of an R2 space is closed

Adds `private.space_catalog_variant_run_life`, `private.sweep_space_catalog_variant_runs` and the
pg_cron job `soty-space-catalog-variant-stalled-runs`, and replaces the R2-only
`service_read_space_catalog_variants` (adds `waitReason`/`retry` and `variantsFailed`). Nothing of
a Drive space is touched. Undo with `select cron.unschedule('soty-space-catalog-variant-stalled-runs')`,
re-running the read body from 20261226250000 and dropping the two functions. Runs already closed
as `AGENT_STALLED` stay closed and their variations keep their next attempt; a silent run then stays
`working` again until a page hands it over or the member's agent claims after a lapsed lease.

## 20261226300000 — 057 a catalog of an R2 space publishes its video link later

Adds `private.space_catalog_publication_source_version`, `private.register_space_catalog_publication`,
`private.space_catalog_publication_claimable`, `private.space_catalog_publication_work_due`,
`service_claim_space_catalog_publication_jobs`, `service_space_catalog_publication_context` and the
`space_catalog_publication_removed` trigger on `team_materials` (R2 catalog rows only); replaces the
R2-only `service_link_space_catalog_feed` (registers a scheduled policy with `spacePublicationKey`);
patches `catalog_publication_source_matches` (a `space-v1:` branch first),
`catalog_publication_work_due` (`or private.space_catalog_publication_work_due(p_recent)`),
`service_mark_due_catalog_publications_unsupported` and `service_list_initial_catalog_recovery`
(both skip R2 spaces). Undo by re-running those four bodies and the link body from the migrations
that last defined them (20261226250000 for the link), dropping the trigger and the new functions.
Scheduled R2 policies already registered then have no writer: hold them first
(`service_save_catalog_publication` with `held`), or their catalogs keep empty video cells; such a
catalog can no longer be deleted for good until its publication rows are removed by hand.

## 20261226310000 — 057 a Launch's catalog in an R2 space: several videos or pictures

Adds `service_reserve_space_creative_image`, `private.space_creative_image_ledger` (two triggers on
`private.launch_creative_images`, R2 spaces only), the column `launch_creative_images.space_counted`
and `private.space_launch_material_version`; replaces the R2-only `service_link_space_catalog_feed`
(uses every video creative's copy, no video copy for a picture catalog); patches
`private.launch_sources_from_config` (`coalesce` of the Drive version with the space version, no
`materialDriveFileId` for a file without a Drive connection) and
`service_attach_launch_catalog_before_catalog_sub` (`not private.space_is_r2(p_team) and` before the
Drive publication check). Undo by re-running the link body from 20261226300000 and the two patched
bodies from the migrations that last defined them (20261221100000 for the sources,
20261223350000 for the attach), dropping the triggers, the functions and the column. Pictures
already counted keep their bytes in `space_storage_usage` until recounted; R2 Launch catalogs
already made keep working, only new R2 Launches fail at their source again.

## 20261226320000 — 057 a re-stitched Launch catalog and bulk launches in an R2 space

Replaces the unique index `space_catalog_variant_sets_intent` (one set per creation) with
`space_catalog_variant_sets_intent_source` (one per creation and video); adds
`private.admit_launch_space_catalog_set`, `private.launch_space_video_sets`,
`private.launch_space_video_generation_json` and the trigger `launch_space_catalog_variants_cancel`
on `team_launch_generations` (R2 spaces only, `when ... private.space_is_r2(new.team_id)`);
replaces the R2-only `service_link_space_catalog_feed` (`spaceVariantSetIds`) and
`service_space_catalog_variant_links` (null for a catalog with several sets); patches
`service_admit_space_catalog_variants` (a plan's video segment; the set by creation and video),
`service_accept_launch_catalog_video_generation` (R2 branch before the Drive context, before the
Drive set acceptance, and `case ... null` for the context's Drive set),
`accept_launch_catalog_video_segments` (R2 admission before the Drive proof, no Drive set on the
segment rows), `service_wait_launch_catalog_video` (space sets when there are no Drive sets),
`get_launch_before_started_at` (`coalesce` with the space progress),
`private.list_launches_pre_assignment` (an R2 `when` before the Drive branch) and
`service_attach_launch_catalog_before_catalog_sub` (the R2 sets check before the insert). Undo by
re-running each patched body from the migrations that last defined it (20261226250000 for the
admit and the variant links, 20261226310000 for the link and the attach, 20261224290000 for the
acceptance, 20261224310000 for the list, 20261221110000 for the segments, the wait and the Launch
read), dropping the trigger and the new functions and recreating the old index — which fails while
a creation holds more than one set: cancel such Launches first (their generations' sets go
`canceled`) and delete their extra sets. Every Drive branch is the text it was, so a Drive space is unaffected either way.

## 20261226330000 — 057 a later link for several creatives or pictures in an R2 space

Adds `private.register_space_catalog_creatives_target` and
`private.space_catalog_creatives_publication_context`; replaces the R2-only
`private.register_space_catalog_publication` (a 'creatives' target for several creatives or
pictures), `private.space_catalog_publication_source_version` (a picture is named by its content
too), `service_space_catalog_publication_context` (a 'creatives' target answers its segments; the
'source' answer is unchanged) and `private.space_catalog_publication_removed` (the segments of the
removed targets leave first). Undo by re-running the four bodies from 20261226300000 and dropping
the two new functions. A catalog already registered with a 'creatives' target then reads as
`blocked` in the feed's context (its job never publishes): hold such catalogs' publications or
publish them first. Nothing here is a Drive function.

## 20261226340000 — 057 an R2 space's variations on the member's open Soty

Adds `private.space_catalog_variant_wait_reason`; replaces the R2-only
`private.launch_space_video_generation_json` (`waitReason`, `spaceSets`) and
`service_read_space_catalog_variants` (`waitReason: AGENT_REQUIRED`); patches the R2 branch of
`service_accept_launch_catalog_video_generation` (the delegation check is skipped when the
admission carries `spaceForeground: true`). Undo by re-running the acceptance body from
20261226320000 (or replacing the patched line back), the two bodies from 20261226320000 and
20261226290000, and dropping the new function. Launches already accepted without background work
keep their sets; their variations then need the page again or background work, as before. No Drive
line changes.

## 20261226360000 — 057 what an R2 space's storage holds (T053)

Adds `private.space_shared_catalog_uncount`, `private.space_catalog_image_ledger` (trigger
`space_catalog_image_ledger` on `private.catalog_image_storage`), `private.space_usage_signal` (five
statement triggers on `space_storage_usage` and `space_storage_reservations`),
`private.space_pool_bytes`, `private.space_catalog_breakdown` and the reads
`get_space_storage_summary`, `get_catalog_storage_breakdown`, `list_space_storage_items`; replaces
the R2-only `private.space_content_changed` (its `usage` row is skipped when the transaction already
wrote one). The backfill adds an R2 space's charged library pictures under `catalogs` (shared).
Undo: drop the triggers and functions, re-run `space_content_changed` from 20261226150000, and
subtract each R2 space's charged `catalog_image_storage` bytes from its `catalogs` row (bytes and
shared_bytes). Drive spaces: the library trigger returns at its first line for them; nothing else
of theirs is touched.

## 20261226370000 — 057 an R2 space's pictures made in the background (T121)

Adds `public.service_space_recovery_derivative_actor(bytea, jsonb)` (service role only). Nothing
else changes; `service_team_recovery` is untouched. Undo: drop the function. Agents that ask
`derivative_claim` are then refused with an unclassified error and keep working through the page's
own claims; Drive spaces never call it.

## 20261226380000 — 057 the sweeper of R2 spaces (T059)

Adds lease and fence columns to `space_object_purges`, `space_storage_reconciliations` and
`space_uploads` (settle), the tombstone table `private.space_storage_removed_spaces`, the service
RPCs of `space-storage-sweeper` (purge claim/finish, trash expiry, upload expiry, uncertain
reservations, removed spaces, reconciliation pages, R2-only catalog retire and feed claims), the
triggers `space_restore_within_capacity` (team_materials, R2 restore over the limit),
`space_storage_before_team_delete` (teams, R2 only) and `space_storage_wake_for_catalog` (on 050's
copies and feed removals; exits at once for a Drive team), and two pg_cron jobs. Replaces
`private.space_object_refs_released` (orphan due after a day; wakes the sweeper),
`service_empty_space_trash` (same body via `private.space_trash_delete`) and
`private.space_catalog_variant_removed` (cancels a still-running variation run). Undo: unschedule
`soty-space-storage-sweeper` and `soty-space-storage-reconcile`, drop the three triggers and the
new functions, restore the three replaced bodies from 20261226150000, 20261226270000 and
20261226250000; the added columns are inert without them. Drive spaces: no Drive row ever reaches
the new code paths beyond the first-line exits named above.

## 20261226390000 — 057 the space storage projection (T061)

Adds the view `public.analytics_space_storage` (select for `wishly_analytics_ro` only). Undo: drop
the view; the `space-storage` CLI command then answers `unsupported`.

## 20261226400000 — 057 an R2 creation whose answer was lost (T041)

Replaces `service_read_space_catalog_variants` (an unfinished R2 creation without a variation set
answers `outcome: creating` with its lease instead of null) and adds the service-only
`service_read_space_catalog_request` (the frozen request it is continued from). Undo: restore the
function from `20261226340000_space_storage_variant_foreground.sql` and drop the reader; drive-ops
then reads such a creation as nothing again (the dialog calls it «not received» after 90 s).

## 20261226410000 — 057 the cron lane finishes a plain R2 creation

Adds the service-only `public.service_list_space_catalog_creations(integer)`: the unfinished
creations of an R2 space with no variation set and no re-stitch, once their lease is gone and their
paced attempt is due. drive-ops `/launches/recover` continues each from
`service_read_space_catalog_request`. Undo: drop the function; drive-ops then answers
`spaceCreations: {pending: true}` and such a creation is again continued only by its dialog read.
Drive spaces: never listed.

## 20261226420000 — 057 the folder tree of an R2 space

Replaces `private.space_list_folder_tree`: the space's root folder is no longer listed (its children
are the top level, as on Drive) and `indexed_at` falls back to the folder's creation time. Undo:
restore the body from `20261226120000_space_storage_access.sql`; the tree then shows the root as a
folder again and every R2 folder reads «still being read». Drive spaces never reach this function.

## 20261226430000 — 057 the text of a video of an R2 space

Patches `public.list_video_text_variants`: the video's version falls back to its space object's
content id after the Drive version and checksum. Undo: restore the body from
`20261207090000_retire_translation.sql`; an R2 video's preview then answers NOT_FOUND again. A
Drive video reads exactly as before.

## 20261226440000 — 057 the R2 creation lanes are dispatched

Patches `private.launch_catalog_recovery_due()`: also due while
`service_list_space_catalog_completions(1)` or `service_list_space_catalog_creations(1)` has an entry,
so the minute's catalog-updater dispatch posts to drive-ops `/launches/recover`. Undo: restore the
body from `20261207176000_catalog_video_cell_publication.sql`; the R2 lanes then run only when other
Launch or Drive recovery work happens to be due.

## 20261226450000 — 057 the publication read of an R2 catalog

Patches `private.catalog_publication_source_version`: a row without a Drive connection in an R2
space is versioned by `private.space_catalog_publication_source_version` (`space-v1:<content id>`).
Undo: restore the body from `20261221116000_catalog_publication_creatives_target.sql`; the
publication read of an R2 catalog then answers SOURCE_CHANGED again. Drive rows are untouched.

## 20261226720000 — 079 a quick catalog batch is listed by its catalogs' names

Replaces `public.list_quick_catalog_attempts`: each item also carries `names`, the names of its
first three ready catalogs that are still active, in row order. Nothing else in the answer changes.
Undo: restore the body from `20261226650000_quick_catalog_row_cancel_and_list.sql`; the launch list
then titles every batch «Quick catalogs · N» again. A client that does not read `names` is unaffected.

## 20261226800000 — background work names a miss of Soty's own server

Registers the error code `BACKEND_UNREACHABLE`. Undo: nothing to undo while an agent that sends it
is installed — removing the row makes the server refuse that agent's reports. With no such agent
left: `delete from public.team_error_codes where code='BACKEND_UNREACHABLE'`.

## 20261226810000 — a catalog variant that never started is requeued without spending a retry

Adds `private.catalog_video_variants.unstarted_requeues` (0–8, default 0) and patches two functions
at their seams: `private.release_silent_catalog_video_variants` (a silent operation that consumed no
execution fence, heartbeat, grant, upload or output is requeued without counting as a retry) and
`public.service_claim_catalog_video_set` (a set holding an admitted, live operation is claimed
before fresh ones). Undo: restore both bodies from the migrations that last defined them
(`pg_get_functiondef` on a database without this migration, or remove the block marked
`unstarted_requeues` and the `interrupted_first` ordering); the column may stay, nothing else reads
it. A never-started variant then spends its two retries again and ends PROCESS_RESULT_UNCERTAIN.

## 20261226820000 — an abandoned rotate request is refused instead of withdrawing the permission

Patches `private.service_team_recovery_core`: a rotate that presents the previous handle and whose
`receivedAt` stamp (set by the `team-recovery` edge function) is 20 seconds to 10 minutes old answers
RATE_LIMITED and changes nothing. Without a stamp the function behaves as before, so the migration
is safe ahead of the function and with any agent. Undo: remove the block marked
`abandoned_rotation` (or restore the body from the migration that last defined it); a rotate
request the computer gave up on can then again revoke the delegation when it reaches the database
late. The edge function may keep sending the stamp — an unpatched database ignores it.

## 20261226830000 — an R2 variation run that never reached the computer is handed out again

Adds `private.space_catalog_variants.unstarted_handouts` (0–3) and
`private.space_catalog_variant_rehand`, and patches four functions at their seams, each marked
`unstarted_rehand`: `public.service_claim_space_catalog_variant` (a lapsed lease's never-started
run is this claim's hand-out, named by `operationId` and `destinationFolderId`, same attempt),
`private.sweep_space_catalog_variant_runs` (such a run is given up on after the long silence, not
ten minutes after its lease lapsed), `public.service_read_space_catalog_variants` (the dialog is
told AGENT_STALLED at the same ten minutes) and `public.service_defer_space_catalog_variant_job`
(a re-handed run that could be handed nothing is held and its hand-out given back). Safe ahead of
the functions: the older claim step opens the run again under its own key, finds the same run and
binds it as the binding it already is. Undo: restore the four bodies from the migrations that last
defined them (20261226260000 for the claim and the defer, 20261226290000, 20261226400000) — the
column and the predicate may stay, nothing else reads them. A never-started run then costs one of
the variation's three attempts again. The newer claim step keeps working against the restored
claim: an answer that names no run is an ordinary first hand-out.

## 20261226840000 — a recovery claim cut half-way holds its space for 5 minutes, not 15

Patches one interval in `private.service_team_recovery_core` (marker
`pending_claim_credential_life`): a 'pending' claim receipt is dropped once it is five minutes old —
the life of the claim credential that alone could confirm it — instead of fifteen. Needs no function
deploy and no agent change. Undo: put `interval '15 minutes'` back in that delete (or restore the
body from 20261226820000's result); a claim interrupted between its receipt and its registration
then parks the space's background work for up to seventeen minutes again. Nothing else depends on
the value.

## 20261226850000 — a page that takes over a lapsed lease's run lets the lease go

Patches `public.service_space_catalog_variant_run` at one seam (block marked
`page_takeover_releases_lease`): when it hands a variation over and a lapsed background lease
still sits on it, `job_id`, `lease_hash` and `lease_expires_at` are cleared. A live lease still
answers `background`. Undo: remove that block (or restore the body from
`20261226260000_space_storage_catalog_variant_background.sql`); the next background claim then
again fails a run a page took over from a lapsed lease. Functions are unaffected either way.

## 20261226860000 — 080 space copy (Drive → new R2 space), operator only

Adds `private.space_copy_runs`, `private.space_copy_map` (both fenced for attachment cleanup),
service_role-only `service_space_copy_*` functions and one guard line in
`private.team_set_updated_at` (keep a row's own `updated_at` while the transaction-local
`soty.space_copy` is `on`; nothing but the copy sets it). Nothing a user path calls changes.
Undo: drop the `service_space_copy_*` and `private.space_copy_*` functions and the two tables,
and restore `private.team_set_updated_at` without the guard. A space a copy already made is an
ordinary R2 space: rolling the code back neither deletes it nor touches the old Drive space.
The `space-copy` edge function can simply be removed.

## 20261226870000 — automatic setup replaces a delegation nothing has used for 15 minutes

Patches `public.service_team_recovery` at one seam (line marked `silent_delegation`): the guard
that refuses automatic setup while another live delegation of the same person, space and computer
exists (AUTH_REQUIRED) now ignores a delegation on which nothing — creation, rotation, claim or
probe — has happened for fifteen minutes. The setup then revokes it through the existing delegate
path, as a named renewal does. Production 2026-12-02..03: 1.7.2 and older desktops whose handle
the server no longer recognised asked for setup without naming the delegation and were refused on
every page until it expired. Needs no function deploy and no agent change. Undo: remove the
marked condition (or restore the body from 20261225100000's result); such desktops then stay
without background work until their delegation is revoked by hand or expires.

## 20261226880000 — a hold left by a cancel no longer holds a later round's videos

Adds `private.catalog_round_publication_mode(uuid, text)` and patches one anchor in each of
`public.service_accept_catalog_updater_variants(...)` and `public.service_adopt_catalog_variant_round(...)`:
a new round takes `immediate` instead of `held` when the hold was left by a cancelled updater round
of the same catalog or by a cancel of its first videos (`private.catalog_initial_video_cancellations`).
A hold chosen in the publication dialog is kept. Written 2026-11-30 as 20261224420000 and never
applied; that number went to another migration. No table or column. Undo by patching both anchors
back to `coalesce(<mode>,'immediate')` and dropping the helper; rounds already published stay
published. With it undone, do not keep 20261226890000's sweep running: every set it stops would
leave its catalog held for all later rounds.

## 20261226890000 — a catalog's first videos can be stopped, and stop when no computer takes them

Adds `public.cancel_team_catalog_initial_video_as_actor(uuid, uuid, uuid, uuid, uuid)` (the
manager row's stop, creator only), `private.settle_catalog_unclaimed_initial_sets(integer)` with
the cron job `soty-catalog-unclaimed-first-videos` (every five minutes),
`private.catalog_initial_video_auto_cancel_code(uuid, uuid)`, the index
`private.catalog_initial_video_cancellations_key`, and patches two anchors of
`private.catalog_registry_video_generation(uuid, uuid)`: the wait reason is said for first-video
sets too, and a stopped set reports `cancelCode`. Both cancels go through
`public.service_cancel_initial_catalog_video`; the sweep adds `autoCancel` to that cancellation's
receipt. No table or column. Undo: `select cron.unschedule('soty-catalog-unclaimed-first-videos')`,
drop the three functions and the index, and patch the two anchors back
(`s.update_attempt_id is not null and s.native_instance_id is null` in place of the condition
that names `catalog_video_foreground_authorities`; remove the `'cancelCode'` pair). Sets already stopped stay stopped; an older page ignores `cancelCode`, and a page that
calls the dropped function says the command is not supported.

## 20261226900000 — the manager row is told whether this person may stop a catalog's first videos

Adds `private.catalog_initial_video_stoppable_by(uuid, uuid, uuid)` and patches one anchor of
`private.catalog_registry_video_generation(uuid, uuid)`: the set's progress carries
`canStop: true` for the creator of first videos that can still be stopped. The cancel function of
20261226890000 is unchanged and stays the authority. No table, column or index. Undo: remove the
`'canStop'` pair from the registry and drop the helper. A page that needs `canStop` then offers no
stop for first videos to anyone (the sweep still closes sets nothing will make), so undo the web
change with it, or keep this migration.

## 20261226910000 — a catalog in the bin or gone from Drive is not claimed for publication

Patches `public.service_claim_catalog_publication_preparations` at one seam (condition marked
`publication_skips_gone_catalog`): a job whose catalog sheet is not `active` is left unclaimed,
still `waiting`, and goes on if the catalog comes back. Undo: remove that condition (the body
before it is the one on production since 20261224420000); the worker then again claims such a
job every 30 seconds and is refused `SOURCE_CHANGED` until its publication time.

## 20261226920000 — a launch whose videos are in goes on at once

Adds `private.wake_launch_recovery()` (the pg_net dispatch to `drive-ops/launches/recover`,
best-effort). Patches `public.service_wait_launch_catalog_video` at two seams (marked
`launch_ready_video_resumes_at_once`): when every set is already `ready` and the last became so
within 30 s (`private.launch_video_ready_just_now`, added), the generation is due now instead
of in 15 s and the recovery route is woken. Replaces `private.catalog_ready_set_wakes_launch()`:
it now finds the launch by any of its sets (segments too, not only the context's first set),
wakes it once none is still `accepted` or `preparing`, and wakes a due one as well. Undo:
restore `next_attempt_at=clock_timestamp()+interval '15 seconds'` and drop the added
`if agg='ready'` line in the wait; recreate the trigger function from 20261207399910; drop
`private.launch_video_ready_just_now(uuid,uuid)` and `private.wake_launch_recovery()`. Launches then wait for the per-minute
recovery pass again, up to a minute after their last video.

## 20261226930000 — the space's batch sees an R2 space's files

Patches `public.scan_library_requirements` (five places), `public.claim_library_job` and
`public.service_accept_library_result` (one each) where a file's version is read: after the Drive
version and the checksum comes the content id of the file's `space_objects` row. Replaces
`public.get_library_processing_context` with an R2 branch (the folder is the material whose id is
the file's parent). Undo: restore the three functions from 20261207090000 and the context from 20260906040000. An R2 space's batch then finds no work again; Drive spaces see no change either way
(a Drive file always has a Drive version, so the added fallback is never reached).

## 20261226940000 — a launch card names its creatives' files

Adds `private.launch_card_creative_ids(jsonb)` and patches `private.list_launches_pre_assignment`
at one seam (after `'sourceMaterialId'`): each card carries `creativeMaterialIds`, at most 24, from
the same config `creativeCount` counts. Undo: remove the `'creativeMaterialIds', …` line from the
function and drop `private.launch_card_creative_ids(jsonb)`. The web then draws no pictures on the
cards (the key is optional); nothing else reads it.

## 20261226950000 — re-stitch pictures and preparation in an R2 space

Adds the column `public.space_objects.md5` (with `space_objects_md5_check`), fills it once from
`private.space_copy_map`, and patches two anchors marked `r2_restitch_md5`: in
`public.service_space_copy_bind_file` (the copier's md5 lands on the bound object) and in
`public.service_complete_space_upload` (a one-part upload's `md5` from the edge function). Renames
`private.restitch_pool_images(uuid, uuid, text)` and `private.restitch_pool_json(uuid, uuid, text)`
to `*_drive` (bodies untouched) and puts dispatchers under the old names that send an R2 space to
the new `private.restitch_pool_images_r2` / `private.restitch_pool_json_r2`. Patches
`private.replace_restitch_sources` (anchor `r2_restitch_sources`: a Drive-id source is refused in
an R2 space), `public.get_material_restitch_prep` (compares with the new
`private.material_restitch_prep_version(uuid)`) and `public.set_material_restitch_prep` (anchor
`r2_restitch_prep`: an R2 record only for the current content id). Adds
`public.service_space_restitch_prep(uuid, uuid)` for space-storage. Undo: drop the two dispatchers
and the two `*_r2` functions, rename the `*_drive` functions back, revert the four anchors
(`prep.drive_version is not distinct from material.drive_version` in the read), drop
`service_space_restitch_prep` and `material_restitch_prep_version`; the column can stay (nothing
else reads it) or be dropped. An R2 space's pools then read empty and «not connected to Google
Drive» again, and its preparation records are no longer read; Drive spaces see no change either
way. Undo the space-storage change with it (the claim calls the dropped function, and an upload
passes `md5`, which the unpatched commit ignores).

## 20261227200000 — the catalog updater's spare video in an R2 space

Adds `private.catalog_spare_public_state(uuid)`, `public.service_claim_space_restitch_job(uuid,
uuid, bytea, integer)`, `public.service_space_job_is_updater_spare(uuid)`,
`private.space_catalog_spare_finalized(uuid, uuid, uuid)`,
`public.service_retire_space_restitch_copies(integer)` and the trigger
`space_catalog_spare_copy_ready` on `private.catalog_video_r2_copies` (function
`private.space_catalog_spare_copy_ready()`). Patches three functions at one anchor each:
`private.catalog_has_usable_spare(uuid)` (an R2 spare counts while its public copy is ready or
being made), `public.service_claim_catalog_updater_items(text, integer, integer)` (a round takes an
R2 spare only with a ready public copy) and
`public.service_finalize_space_process_output(uuid, uuid, uuid)` (after
`private.space_catalog_variant_finalized` it calls `private.space_catalog_spare_finalized`). Undo:
remove the added `and (… .connection_id is not null or private.catalog_spare_public_state(…) …)`
line from the first two and the `perform private.space_catalog_spare_finalized(…);` line from the
third, drop the trigger and the six functions. Undo the edge change with it (team-recovery's claim
for an R2 space calls the dropped functions; `catalog-updater` only loses a call it already
tolerates failing). An R2 space's catalog then never gets its next video ahead of the round again
(«Відео ще не підготовлене»), as before; spares already recorded stay as rows of
`team_catalog_restitch_copies` with `drive_file_id` `space:<material>` and are swapped in by the
next round without the readiness check — retire them first
(`update public.team_catalog_restitch_copies set role = 'retired', next_delete_at = now() where
drive_file_id like 'space:%' and role = 'spare'`) and delete their files from «Restitched» by hand.
Drive spaces see no change either way: every added condition passes a file with a Drive connection.

## 20261227500000 — quick catalogs wait 3 s for an R2 copy

Replaces `public.service_settle_quick_catalog_row(uuid, integer, uuid, text, boolean, boolean,
boolean)` with 20261226710000's body plus one case: a yield with `p_release_intent` (a row that
stopped for an R2 copy of its video) is due again in 3 s instead of 15 s. Undo: re-run the
`create function` of 20261226710000 as `create or replace` (same signature and grants). Rows that
wait for a copy then come back after 15 s again; nothing else changes.

## 20261227510000 — a quick catalog receipt names its rows' re-stitch sets

Replaces `private.quick_catalog_receipt(uuid)` with 20261226680000's body plus `videoSets` on each
pending or running row: the row's `private.space_catalog_variant_sets` still `preparing`, with
their requested and registered counts. Undo: re-run 20261226680000's `create or replace function
private.quick_catalog_receipt`. The web then hands no quick catalog set to the open Soty (the
field is optional) and the background worker makes them as before.

## 20261227210000 — what re-stitching made, for the space's preparation

Adds `public.list_team_restitch_outputs(uuid)`: for a member who may view the space, the ids of the
videos re-stitching made (`team_material_links` of the `restitch` tool, a catalog's copies, the
variations of a catalog in an R2 space). Nothing is changed or stored. Undo: drop the function. The
web then leaves out of «Перезашиті відео — за секунди» only what lies in «Restitched» (it treats a
failed call as an empty answer); nothing else reads it.

## 20261227220000 — a catalog of an R2 space is deleted at once and for good

Adds `public.service_purge_trashed_space_catalogs(uuid, uuid, uuid[])` (space-storage calls it
after every trash), the trigger `space_catalog_copy_removed` on `public.team_catalog_restitch_copies`
(function `private.space_catalog_copy_removed()`) and the trigger `space_catalog_spare_job_removed`
on `private.catalog_restitch_jobs` (function `private.space_catalog_spare_job_removed()`). Undo:
drop the two triggers and the three functions. space-storage tolerates the missing function (the
catalog then stays in the trash, as before), so the edge change need not be undone with it; the
web's storage list still deletes a catalog for good by asking «empty the trash» for it. Without
the triggers a catalog deleted for good leaves its updater's copies as files in «Restitched» again,
and a run making its next video ends by itself when its lease lapses. Catalogs already deleted
cannot be brought back. Drive spaces see no change either way.

## 20261226960000 — a catalog adds an exact number of products

Adds `grow_count smallint` (1–50, null = the old behaviour) to
`public.team_catalog_update_profiles` and `public.team_catalog_updaters`; the before-insert
trigger `catalog_round_grow_count` on `public.team_catalog_update_attempts`
(`private.freeze_catalog_round_grow_count()`), which writes `growCount` into a round's profile
snapshot; `private.catalog_round_grow_count(jsonb)`; `public.service_catalog_update_grow_count`,
`public.get_team_catalog_updater_grow_count` and
`public.set_team_catalog_updater_grow_count_as_actor`. Recreates
`public.list_team_catalog_update_profiles(uuid)` with a last column `grow_count`. Loosens
`catalog_growth_video_recipes_check` from «one more product» to «up to fifty more». Patches four
functions at anchored seams: `private.capture_catalog_round_video_snapshot()` (adds the number
instead of 1), `private.prepare_catalog_growth_video_recipe(uuid,text)` (`n` new recipe rows in a
loop instead of one), `public.patch_team_catalog_update_profile` (accepts and returns
`growCount`) and `private.seed_catalog_update_profile()` (a new catalog takes the space's
number).

Undo, in this order: set `grow_count = null` in both tables (every round then grows as before
and nothing below is reached with a number); drop the trigger and its function; drop the three
new public functions (the list's extra column may stay: readers ignore it). The patched functions may stay — without a number they behave as before —
or be restored from their previous definitions (20261207175000, 20261207178000, the live
`patch_team_catalog_update_profile`, 20261221140000). The constraint goes back to
`product_count = base_product_count + 1` only once no row in
`private.catalog_growth_video_recipes` is more than one product larger than its base. Dropping
the two columns needs the patched `patch_team_catalog_update_profile` and
`seed_catalog_update_profile` restored first: both name `grow_count`. Deploy the previous
`catalog-updater` function before dropping `service_catalog_update_grow_count`, or its rounds
with the growth tick fail until then.

## 20261226970000 — a catalog keeps its product IDs when it updates

Adds `change_ids boolean not null default true` to `public.team_catalog_update_profiles` and
`public.team_catalog_updaters`; the before-insert trigger `catalog_round_change_ids` on
`public.team_catalog_update_attempts` (`private.freeze_catalog_round_change_ids()`), which writes
`changeIds: false` into a round's profile snapshot when its catalog keeps its IDs;
`private.catalog_public_ids_of(jsonb,integer)`; `public.service_catalog_update_kept_ids`,
`public.get_team_catalog_updater_change_ids` and
`public.set_team_catalog_updater_change_ids_as_actor`. Recreates
`public.list_team_catalog_update_profiles(uuid)` with a last column `change_ids` (it copies the
body 20261226960000 made, and refuses to apply over any other). Patches two functions at
anchored seams: `public.patch_team_catalog_update_profile` (accepts and returns `changeIds`) and
`private.seed_catalog_update_profile()` (a new catalog takes the space's choice).

Nothing is rewritten: with `change_ids = true` everywhere a round's snapshot has no new key and
the updater worker is told to change IDs, as before. The `catalog-updater` function that comes
with this migration also records the IDs it writes in every catalog's snapshot
(`_catalogPublicIds`, until now only for catalogs with a publication policy); the key is ignored
by readers that do not know it and may stay after a rollback.

Undo, in this order: set `change_ids = true` in both tables (every round then changes its IDs
again); deploy the previous `catalog-updater` function — it does not call
`service_catalog_update_kept_ids`, and the function of this migration fails its rounds without
it; drop the trigger and its function; drop the three new public functions and
`private.catalog_public_ids_of` (the list's extra column may stay: readers ignore it). The two
patched functions may stay — with the default they behave as before — or be restored from the
definitions 20261226960000 left. Dropping the two columns needs both restored first: they name
`change_ids`, and so does the recreated profile list.

## 20261227400000 — the catalog sheet editor

Adds `public.team_catalog_sheet_pins` and `private.catalog_sheet_edits` (both under the cleanup
fence trigger), the private helpers `private.catalog_sheet_*`, `private.restore_catalog_sheet_pins`,
`private.release_catalog_sheet_lease`, the service RPCs `public.service_catalog_sheet_context`,
`service_begin_catalog_sheet_edit`, `service_settle_catalog_sheet_edit`,
`service_catalog_sheet_edit_status`, `service_due_catalog_sheet_edits`, `service_catalog_sheet_pins`,
`service_record_catalog_sheet_autos`, and the view `public.analytics_catalog_sheet_edits`. No
existing function is patched. Undo: first release any lease the editor holds
(`update public.team_catalog_updater_items set lease_owner = null, lease_expires_at = null where
lease_owner like 'catalog-sheet-edit:%'`), then drop the view, the service RPCs, the helpers and the
two tables. The cells people pinned stay in the sheets as last written; the next round writes the
automatic values over them. The catalog-updater function treats a missing
`service_catalog_sheet_pins` as no pins (PGRST202/42883), so it may stay deployed; the web's «Редагувати таблицю» then fails to
read and must be rolled back with the migration.

## 20261227900000 — the unfinished catalog creations say their name template

Replaces `public.list_my_unfinished_product_catalog_creations(uuid,uuid)` with the same read plus
one key, `nameTemplate`, copied from the creation's frozen request. Undo: re-run the function from
20261207370000 as `create or replace`. The web treats a missing `nameTemplate` as none and shows
the creation's row as `<video>_vN_catalog`; nothing else reads the key.

## 20261227800000 — quick catalogs reserve their variant numbers at admission

Adds `private.quick_catalog_variant_reservations`, the statement trigger
`reserve_quick_catalog_variants` on `private.quick_catalog_rows`,
`private.quick_reserved_catalog_variant`, widens `private.next_catalog_variant` to count live
quick reservations, and patches `private.catalog_image_begin_intent_legacy` to take a quick
row's reserved number. Roll back: drop the trigger and `private.reserve_quick_catalog_variants()`,
restore `private.next_catalog_variant` from 20261215100000, replace
`private.quick_reserved_catalog_variant(p_team,p_video,p_key),` with nothing in
`private.catalog_image_begin_intent_legacy`, then drop the function and the table. Intents
already begun keep their numbers; no data is lost.

## 20261228000000 — an invitation into a storage pilot space names the pilot

Replaces `public.accept_invitation(uuid,text)` with the same function, except that a refusal for
a Soty-storage pilot space whose invitee is not in the pilot says `R2_PILOT_REQUIRED` instead of
`SPACE_BLOCKED`. Undo: re-run the function from 20261207110000 as `create or replace`. Both codes
refuse the same request; only the message the invitee reads differs.

## 20261227600000 — a catalog may hold 2 500 products

Widens, from 400 to 2 500, every guard of a catalog's row count: fifteen check constraints on
twelve tables (`public.team_product_catalogs`, `public.team_catalog_update_attempts`, and in
`private`: `catalog_growth_video_recipes`, `catalog_publication_baseline_checks`,
`catalog_publication_target_segments`, `catalog_update_content_recipes`,
`catalog_updater_variant_requests`, `catalog_updater_variant_segments`,
`catalog_variant_round_snapshots`, `catalog_video_set_recipes`, `catalog_video_sets`,
`launch_catalog_video_segments`) and the same number inside the functions that carry it, each
patched at an anchored seam; three of them read the count as three digits of text and now read
four. The migration refuses a body it was not written against.

Also in it:

- `public.analytics_properties_are_safe_v2` is written out whole: the body of 20261221150000
  with `product_count` up to 10000 — a sanity range of the event, wider than the limit.
- `private.catalog_spread_images(jsonb,integer,jsonb)` is new, and
  `public.service_draw_product_catalog_images_v3` asks the shared pool for 400 pictures at most
  and repeats them down a longer catalog. The count of different videos and pictures
  (variations, creatives, variant sets) and the size of one pool draw stay at 400.
- `public.service_catalog_image_validate_rows_v2` is replaced whole: it checks each different
  picture once, 400 at a time, where it refused more than 400 rows.
- `public.service_admit_quick_catalogs` refuses a quick batch of more than 50 000 products
  together (no batch could reach that before, 100 catalogs of 400 being 40 000).

No table is rewritten and no row changes. With no catalog above 400 products everything behaves
as before.

Undo is only possible while no catalog holds more than 400 products — the old constraints do
not validate otherwise, and a catalog cannot be shortened by a migration. Check first:
`select count(*) from public.team_product_catalogs where product_count > 400`. If it is zero:
deploy the previous `drive-ops` and `catalog-updater` functions and the previous web (they
refuse a count above 400 before the database is asked); then restore the constraints and the
functions from the definitions the earlier migrations left, and drop
`private.catalog_spread_images`. If it is not zero, leave the database as it is and roll back
only the functions and the web: catalogs above 400 then stop updating
(`PROCESS_RESULT_UNCERTAIN`) until the new code is back, and nothing is lost.

## 20261228200000 — an R2 catalog's scheduled round skips the Drive video sets

Replaces `private.freeze_catalog_round_variant_profile()` with the same trigger function, except
that a round of an R2 space never takes `catalogVideoProtocolVersion` (its first read wanted a
Drive connection: SOURCE_CHANGED). Adds the trigger `space_publication_policy_verified` on
`private.catalog_video_publication_policies` (an R2 space's policy starts with
`legacy_delivery_unverified = false`) and releases the R2 jobs blocked as
`legacy_adoption_required` to `waiting` (one on production, 2026-12-05). Undo: re-run the
function from 20261207175000 as `create or replace`; drop the trigger and
`private.space_publication_policy_verified()`. The released jobs are not blocked again: a
released job publishes its link when due, which is what its policy asked for.

## 20261228400000 — a name colour belongs to the ad account, not to its row

Inserts one statement into `public.update_team_account_agent(uuid,uuid,text)`: when a row gets a
different ad account ID, every person's `team_account_preferences.name_color` of that row is set
to 0 and its `version` moves forward. Undo: remove that statement (from the comment «The colour
belongs to the ad account» to its semicolon) and re-create the function from the definition the
database then holds. Colours cleared in the meantime stay cleared; a person sets them again with
one click. No other table or function changes.

## 20261228500000 — R2 hover frames made again by a member's page

Adds `private.space_sprite_rebuilds`, the trigger `space_derivative_jobs_sprite_rebuild` on
`public.space_derivative_jobs`, and four service functions:
`public.service_claim_space_sprite_rebuild`, `public.service_space_sprite_rebuild_lease`,
`public.service_finish_space_sprite_rebuild`, `public.service_space_rebuilt_sprites`. A finished
job adds a second sprite row (`recipe_version` 2, key `…/2/sprite`); the recipe-1 sprite stays
as it was. Roll back: drop the trigger and its function, the four service functions, then the
table. The recipe-2 rows may stay: nothing reads them once the web stops asking
`/sprites/rebuilt`, and the sweeper purges them with their original. To drop them as well,
mark the `space_objects` rows of kind `derivative` with `recipe_version = 2` and variant
`sprite` as `purged` and let the sweeper remove their R2 objects. The space-storage function
answers `/sprites/*` with an RPC error once the functions are gone; the web treats that as
nothing to do.

## 20261228600000 — a failed sprite remake waits and comes back

Adds `next_attempt_at` to `private.space_sprite_rebuilds` (and keys its open index on it),
patches `public.service_claim_space_sprite_rebuild` (eight attempts, not three; a job waiting for
its time is not taken) and `public.service_finish_space_sprite_rebuild` (a failure is put back
1–256 minutes later; only the eighth, `DERIVATIVE_UNSUPPORTED` or `SOURCE_TOO_LARGE` is final),
and puts every `failed` job back in the queue. Undo: re-run both functions from 20261228500000 as
`create or replace`, recreate the index on `(team_id, created_at)`, drop the column. Jobs put
back stay pending; the old claim takes them in their first three attempts.

## 20261228700000 — a pool picture that failed its check is checked again in a minute

Patches `public.service_catalog_global_work` (action `probe`, failure branch): `next_probe_at`
is now one minute after a failed serving probe, not fifteen. Makes every active `unknown`
picture due at once. Undo: run the same replacement backwards (`'1 minute'` → `'15 minutes'`)
on the function's definition. Nothing else changes.

## 20261228800000 — a catalog sheet edit is one-off

Deletes every row of `public.team_catalog_sheet_pins` (the table stays) and replaces, as
`create or replace`, `private.catalog_sheet_value_ok` (adds `id` and `in stock`),
`private.restore_catalog_sheet_pins` (does nothing), `public.service_catalog_sheet_context`
(answers `pins: []`), `public.service_begin_catalog_sheet_edit` (pins nothing; `before` is empty;
`in stock` is written, not given back), `public.service_catalog_sheet_pins` (answers `[]`) and
`public.service_record_catalog_sheet_autos` (does nothing). Undo: re-run those functions from
20261227400000 as `create or replace`. The deleted pins do not come back: the cells stay in the
sheets as last written, and the next round writes the automatic values over them — what the owner
asked for. The web and edge functions of the previous build work against either version.

## 20261229100000 — quick catalogs claim within a budget of products in flight

Replaces `public.service_claim_quick_catalog_rows(uuid, integer, uuid)` with
`(uuid, integer, uuid, integer default null)` and adds `private.quick_catalog_row_products(jsonb)`.
Without the new argument the function claims and answers exactly as before (a JSON array), so an
Edge function older than this migration keeps working; the Edge function of this change passes
`p_product_budget` and reads `{rows, deferred}`, so **apply the migration before deploying
drive-ops**. Roll back: deploy the previous drive-ops first, then drop the 4-argument function,
recreate the 3-argument one from 20261226650000 with its grants (service_role only), and drop
`private.quick_catalog_row_products`. No data changes.

## 20261229000000 — the picture pool's draws wait their turn

Patches `public.service_catalog_global_allocate(uuid,uuid,uuid,uuid,integer,bigint,text,jsonb)` in
place: after the reuse branch a draw takes `pg_advisory_xact_lock` on
`catalog-global-draw:<environment>` with `lock_timeout` 6 s (then back to the function's 50 ms) and
restarts its 750 ms bound. No table or stored picture changes. Undo: re-run the definition the
function had before (pg_get_functiondef from a backup, or 20261208100000 with the pilot patches of
20261216100000 and 20261217100000) as `create or replace`. The functions' longer deadline
(`allocationQueueMs`) is harmless without it: a draw then simply never waits.

## 20261229200000 — an update may add up to 2 500 products, not 50

Widens `grow_count` on `public.team_catalog_update_profiles` and `public.team_catalog_updaters`
to 1–2 500, the growth recipe check to `base + 2500`, and patches the same bound (and the digit
count of the accepted number) in `public.patch_team_catalog_update_profile`,
`private.catalog_round_grow_count` and `public.set_team_catalog_updater_grow_count_as_actor`.
Undo: first `update … set grow_count = 50 where grow_count > 50` on both tables, then put the
three checks back to 50 and run the five replacements backwards. A catalog never holds more than
2 500 either way: the round clamps to it.

## 20261228900000 — a catalog being made keeps its big data beside its checkpoint

Adds `private.catalog_generation_intent_parts` (one row per intent and key: `sheetRows`,
`rowRecipe`, `images`, `texts`) and four functions: `private.catalog_intent_part_names`,
`private.catalog_intent_part`, `private.catalog_intent_full_checkpoint`,
`private.catalog_intent_store_parts`. Patches nine functions in place: the two checkpoint
writers (`service_checkpoint_catalog_intent`, `service_plan_catalog_resources`) store those keys
in the table, and every reader of them (`service_plan_catalog_resources`,
`catalog_baseline_video_rows`, `service_authorize_launch_permission_cleanup`,
`service_begin_initial_catalog_publication`, `service_catalog_publication_cells_context`,
`service_catalog_update_kept_ids`, `catalog_image_begin_intent_legacy`) reads them through
`catalog_intent_part` / `catalog_intent_full_checkpoint`.

Undo in this order, or catalogs being made lose their rows:

1. Put the parts back first:
   `update private.catalog_generation_intents i set checkpoint = private.catalog_intent_full_checkpoint(i.id, i.checkpoint) where exists (select 1 from private.catalog_generation_intent_parts p where p.intent_id = i.id);`
2. Re-create the nine functions from the definitions before this migration: replace each
   `private.catalog_intent_part(<row>.id, <row>.checkpoint, '<key>')` with
   `<row>.checkpoint->'<key>'`, `private.catalog_intent_part(known.id, known.checkpoint, 'images') is not null`
   with `known.checkpoint ? 'images'`, `private.catalog_intent_full_checkpoint(r.id,r.checkpoint)`
   with `r.checkpoint`, and each `(checkpoint-private.catalog_intent_part_names())||private.catalog_intent_store_parts(<intent>,checkpoint,<patch>)`
   with `checkpoint||<patch>`.
3. Drop the four functions, then the table.

Step 1 rewrites big checkpoints again (about 9 MB each at 2 500 products), so run it when few
catalogs are being made. Nothing outside the database changes; the Edge Functions read the
same checkpoint object before and after.

## 20261229110000 — quick catalog drains hand on to the next request

Replaces `public.service_claim_quick_catalog_rows(uuid, integer, uuid, integer)` in place (same
signature, same grants; the budgeted answer gains `nextDueInMs`), and adds
`private.quick_catalog_wakes` (one row) and `public.service_wake_quick_catalogs()` (service_role).
An older drive-ops ignores `nextDueInMs` and never calls the wake, so the migration can go first.
Roll back: deploy the previous drive-ops, drop `public.service_wake_quick_catalogs()` and
`private.quick_catalog_wakes`, and re-run the function body of 20261229100000. No data changes.

## 20261229300000 — a quick catalog batch says how long it took

Adds `private.quick_catalog_finished_at(uuid)` and puts `createdAt` / `finishedAt` into
`private.quick_catalog_receipt` and `finishedAt` into each entry of
`public.list_quick_catalog_attempts`. Undo: run both replacements backwards on the two
functions' definitions, then drop `private.quick_catalog_finished_at`. Pages without the fields
show no timer; nothing else reads them.

## 20261229500000 — an old Drive space says where it was moved

Adds the read-only `public.space_moved_to(uuid)`: for a member of a Drive space, the newest copy
run's target (id, name, and whether the asker is a member there), or null. Undo: drop the
function. The web shows no banner while it cannot read the answer.

## 20261229400000 / 20261229410000 — new spaces on Soty storage for everyone, per-owner limit

20261229400000 only adds the row `SPACE_LIMIT_REACHED` to `public.team_error_codes`; it stays.
20261229410000 adds `storage_r2_pilots.max_spaces` and `storage_r2_pilot_events.max_spaces`,
`private.r2_spaces_owned`, `private.r2_space_limit`, `public.service_create_r2_space_v2`,
`public.storage_r2_space_allowance`; replaces `private.space_capacity_bytes` (25 GB default, active
overrides only) and `public.service_create_r2_space` (anyone, under create_team's tariff rule;
pilots as before); patches `public.transfer_ownership` in place; and replaces
`admin_add_storage_r2_pilot(text,bigint)` by `(text,bigint,integer default null)` and
`admin_list_storage_r2_pilots()` by one with `max_spaces`, `owned_spaces`. Undo: re-create
`service_create_r2_space` from 20261226130000 and `space_capacity_bytes` from 20261226150000 (both
`create or replace`); re-create `transfer_ownership` from 20260801100000 (with any later patch);
drop the three-argument `admin_add_storage_r2_pilot` and the new `admin_list_storage_r2_pilots`
and re-create both from 20261226110000 with their grants; drop `service_create_r2_space_v2` only
after the space-storage function that calls it is rolled back too. The columns and helpers may
stay. Spaces already made on R2 by people without an override stay R2 spaces; with the old
capacity function they get 0 bytes of room (uploads refused) until an override is added.

## 20261229600000 — a Google Drive space's catalogs hold 400 products

Adds `private.catalog_product_cap` (2 500 in an R2 space, 400 in any other),
`private.catalog_copies_capped`, `private.catalog_request_capped`,
`private.launch_config_capped`, `public.service_cap_catalog_request` (service role), and three
triggers that bring a launch draft and launch defaults down to the cap:
`team_launches_cap_catalog`, `team_launch_defaults_cap_catalog`,
`team_launch_offer_defaults_cap_catalog`. Patches six functions in place:
`service_admit_quick_catalogs` (rows stored brought down), `service_begin_catalog_intent` (a new
creation above the cap refused), `capture_catalog_round_video_snapshot`,
`catalog_nonvideo_update_context`, `prepare_catalog_growth_video_recipe` (growth up to the cap)
and `set_team_catalog_updater_grow_count_as_actor` (grow count no higher than the cap).

Undo: drop the three triggers and their two functions; in the six functions put back the text
this migration replaced (each `private.catalog_product_cap(…)` back to `2500`, the
`greatest(c.product_count, …)` wrapper and the inserted refusal, grow-count line and admission
lines removed); then drop `public.service_cap_catalog_request` and the four private functions.
Nothing stored was rewritten, so no data needs to go back. The Edge Functions read the new
function only when it exists (PGRST202 reads as «as sent»), so they may stay.

## 20261229700000 — R2 re-stitch preparation is taken in turn

Adds `private.r2_restitch_preparation_leases` (RLS on, cleanup fence trigger),
`private.r2_restitch_profile_readable`, `private.write_material_restitch_prep` (the previous body of
`public.set_material_restitch_prep`), replaces `public.set_material_restitch_prep` with a wrapper
that refuses a write under another member's live lease in an R2 space, and adds
`public.r2_restitch_preparation_lease`. Undo: re-create `public.set_material_restitch_prep` from
`private.write_material_restitch_prep`'s body, then drop the lease function, the two private
functions and the table. Pages without the lease keep preparing one video at a time as before.

## 20261229710000 — a pilot R2 space is open to all its members

`private.team_workspace_allowed`: a pilot space is open while its owner is a pilot, whoever acts
(it was: while the acting member is a pilot). Undo: put back
`private.is_storage_r2_pilot_user(coalesce(auth.uid(), team.owner_id))` in the pilot branch.
Also forces RLS on `public.team_catalog_sheet_pins` (undo: `no force row level security`).

## 20261230300000 — a bulk launch's catalogs go on pass after pass

Adds `private.recovery_route_wakes` and `public.service_wake_launch_recovery(boolean, boolean)`.
Undo after 20261230310000's undo (its fan-out throttle keeps a row in the table):
`drop function public.service_wake_launch_recovery(boolean, boolean)`, then
`drop table private.recovery_route_wakes`. An Edge Function that still calls the wake reads the
missing function as «not woken» and the per-minute cron picks the rest up, as before.

**`private.wake_launch_recovery()` is the base function of 20261226920000: do NOT drop or
replace it.** This migration and the ones after it only call it, as 20261226920000's ready-video
wake and 20261229110000's quick hand-off do. Without it every such wake fails and a Launch waits
for the per-minute pass (beta, 2026-12-07: 45 and 57 s between stages, the safety net failing
with «function private.wake_launch_recovery() does not exist»).

## 20261230310000 — quick catalogs in several invocations, woken on their own route

Replaces `public.service_claim_quick_catalog_rows` (adds `p_room`) and
`public.service_wake_quick_catalogs` (adds `p_fan_out`, `p_invocations`; wakes `/drive-ops/quick-catalogs/drain`
instead of the recovery route), adds `private.wake_quick_catalog_drain()`. Undo after
20261230320000's undo (its triggers call the new wake): drop the 5-argument claim and the
`(boolean, integer)` wake, re-create both from 20261229110000 (4-argument claim, no-argument wake), drop
`private.wake_quick_catalog_drain()`, `delete from private.recovery_route_wakes where route =
'quick-fan-out'`. drive-ops may stay: a claim with `p_room` answered PGRST202 is sent again
without it, and a fan-out wake that fails reads as «not woken».

## 20261230320000 — a registered variation wakes the catalog waiting for it

Adds `private.wake_space_variant_waiters(uuid)`, the triggers
`space_variant_registered_wakes_waiters` on `private.space_catalog_variants` and
`catalog_registered_wakes_quick_row` on `private.catalog_generation_intents` with their two
functions, and the variant-registered branch of `public.service_settle_quick_catalog_row`
(`copy_turned_ready`). Undo: drop both triggers and the three functions, then re-create
`public.service_settle_quick_catalog_row` from `pg_get_functiondef` with the block this migration
inserted removed (from its `-- 20261230320000:` comment to the `);` closing that `exists`; the
body is otherwise 20261227500000's). Without them a waiting row is due again on its own 15 s
retry, as before; nothing stored changes.

## 20261230330000 — a quick row's lease is renewed and lasts 90 s

Adds `public.service_renew_quick_catalog_row(uuid, uuid, integer)` and turns the claim's lease
from 180 s to 90 s in place. Undo before drive-ops goes back to a version without renewal: put
`interval '180 seconds'` back in `public.service_claim_quick_catalog_rows` (pg_get_functiondef,
the one `lease_until = clock_timestamp() + interval '90 seconds'`), then drop the renewal
function. drive-ops may stay: it reads the missing function as «nothing to renew».

## 20261230340000 — every 10 s, due catalog work nothing is doing is woken

Adds `private.recovery_safety_net()` and the pg_cron job `soty-recovery-safety-net`
(`'10 seconds'`): it calls `private.invoke_catalog_updater_worker()` for catalog update rounds
that came due, `service_wake_quick_catalogs()` and `private.wake_launch_recovery()`. Undo:
`select cron.unschedule(jobid) from cron.job where jobname = 'soty-recovery-safety-net'`, then
`drop function private.recovery_safety_net()`. The per-minute `wishly-catalog-updater` stays
the fallback, as before; nothing else depends on the function. The functions it calls are not
its own and stay (`private.wake_launch_recovery()` is 20261226920000's).

## 20261230350000 — a copy turning ready wakes the route of what waits for it

Replaces the body of `private.catalog_video_r2_ready_wakes_waiters()` (same trigger, same
signature). Undo: run the `create or replace function private.catalog_video_r2_ready_wakes_waiters()`
of `20261226620000_catalog_copy_wake_spares_backoff.sql` again: the gates it opens are the same,
and its wake is `private.invoke_catalog_updater_worker()` for every copy. Nothing else depends on
the new body; it calls `service_wake_quick_catalogs(boolean, integer)` (20261230310000) and
`service_wake_launch_recovery` (20261230300000), so undo this before either of those.

## 20261230360000 — a copy turning ready wakes the Launch that waits for it

Replaces the body of `private.catalog_video_r2_ready_wakes_waiters()` again (same trigger, same
signature): `accepted` generations are opened too (a Launch waiting for its videos parks as
`accepted`/`catalog_planning`), the Launch route is also woken for one already due and free, and
the route's 2 s throttle is read before the recovery listing. Undo: run the
`create or replace function private.catalog_video_r2_ready_wakes_waiters()` of
`20261230350000_copy_ready_wakes_its_route.sql` again; a Launch waiting for a copy then waits for
the 10 s safety net (about 20 s on beta).

## 20261230370000 — a copy-worker kick starts each waiting copy, up to four in flight

Replaces the body of `public.service_catalog_video_r2_kick(text)` (same signature and grants):
`'claim'` invokes the worker once for each copy due and free, up to four with a live lease, more
than once at most every 2 s (route `'copy-fan-out'` of `private.recovery_route_wakes`). Undo:
`create or replace function public.service_catalog_video_r2_kick(p_route text default 'claim')
returns void language plpgsql security definer set search_path='' as $$ begin perform
private.invoke_catalog_video_r2_worker(p_route); end $$;` (20261207193000's body), then
`delete from private.recovery_route_wakes where route = 'copy-fan-out'`. The copies of one
pass then run one at a time again. `private.invoke_catalog_video_r2_worker(text)` is
20261207193000's and stays.

## 20261230380000 — a failed wake of the quick-catalog drain is said in the log

Replaces the body of `private.wake_quick_catalog_drain()` (same signature and grants): its
`exception when others` raises a warning with SQLSTATE and text instead of `null`, and a sync URL
that does not end in `/catalog-updater` is a warning too. Undo: run the
`create function private.wake_quick_catalog_drain()` of
`20261230310000_quick_catalog_drain_route.sql` again as `create or replace`. Nothing else
changes; the callers never see either version fail.

## 20261230600000 — a computer that went to sleep no longer spends a variant's retries

Patches `private.retry_failed_catalog_video_variant` at one seam: before the abandoned run is
failed, a run silent from the start (progress 0, no byte moved, no upload, no heartbeat later than
two minutes after its admission) is requeued under a new request id with `unstarted_requeues+1`
(bounded at 24; the column's check is widened from 8 to 24) and the answer `requeued`, instead of
a retry. Undo: remove the block marked `sleep_requeue` (from its comment to its `end if;`) and
re-create the function; to narrow the check back, first `update private.catalog_video_variants set
unstarted_requeues=8 where unstarted_requeues>8`. Nothing stored
needs to go back: a requeued variant is an ordinary queued one.

## 20261230620000 — a scheduled round no longer waits hours for a sleeping computer

Adds `private.catalog_variant_round_snapshots.video_deferred_at`, the function
`private.defer_catalog_round_videos(integer)` and the cron job `soty-catalog-round-video-deadline`
(every minute): a scheduled variant round with no variant heartbeat for 3 minutes after its first
10 (or 45 minutes whatever moves), or one never adopted for want of a computer, has its request
and sets cancelled and its regular write released with `video_deferred_at`. Patches at one seam
each: `public.service_complete_catalog_update` (a deferred round ends `partial` with
`round_due_at=null`), `public.service_list_catalog_variant_rounds` (`and not s.regular_released`)
and `public.service_adopt_catalog_variant_round` (`snap.regular_released or` → WRONG_STATE).
Undo: `select cron.unschedule('soty-catalog-round-video-deadline')`; drop the function; remove the
block from `if r.video_deferred_at is not null then` to its `end if;` in the complete function and
the two added conditions, and re-create the three functions. The column may stay (nothing reads it
then). Rounds already ended `partial` stay as they are: their catalog was updated, their video is
the previous one.

## 20261230610000 / 20261230630000 — the screens say when videos wait for a computer

Add `private.video_sets_computer(uuid,uuid[])`, `private.catalog_executor_seen_at(uuid,uuid,uuid)`
(an R2 space: its spare-video job and the space's live delegations), `private.space_sets_computer(uuid,uuid[])`
and `private.request_videos_computer(uuid,uuid,text)` (Drive or R2 sets of a creation), two partial indexes on `private.catalog_video_sets` (`catalog_video_sets_unfinished_catalog_idx`,
`catalog_video_sets_unfinished_executor_idx`), and patch at one seam each:
`private.catalog_manager_runtime` (`executor_seen_at`), `public.get_launch`
(`generation.computer`) and `private.quick_catalog_receipt` (each row's `computer`). All advisory.
Undo: re-create the three functions without the blocks marked `perf-pickup`, then drop the four
helper functions and the two indexes. Nothing stored changes.

## 20261230640000 — the deferred video catches up when the computer is back

Adds `private.catalog_variant_round_snapshots.catchup_of`, the BEFORE INSERT trigger
`catalog_round_video_catchup` on `public.team_catalog_update_attempts` (a no-op unless the
transaction-local setting `soty.catalog_video_catchup` is `on`), the function
`private.open_catalog_video_catchups(integer)` and the cron job `soty-catalog-round-video-catchup`
(every minute). Undo: `select cron.unschedule('soty-catalog-round-video-catchup')`; drop the
trigger and the two functions. The column may stay. A catch-up round already open finishes as an
ordinary scheduled round.

## 20261230650000 — a re-stitch job whose lease keeps lapsing waits before it is taken again

Adds `private.catalog_restitch_jobs.lease_lapses`, the BEFORE UPDATE trigger
`catalog_restitch_lease_lapses` (counts a lapsed lease taken over under a new token, resets when the
job leaves 'leased'), the function `private.catalog_restitch_lapse_pause(smallint)`, and patches
`public.service_claim_restitch_job` at one seam: a lapsed lease is claimable after
`catalog_restitch_lapse_pause(lease_lapses)` (0, then 1, 2, 4 … 30 minutes). Undo: re-create the
claim with `and (job.state='queued' or job.lease_expires_at <= clock_timestamp())`, then drop the
trigger and the two functions. The column may stay.

## 20261230660000 — manual and retry rounds stop waiting for a computer too

Re-creates `private.defer_catalog_round_videos` (manual/retry: 30 minutes with no variant beat, or 2
hours; scheduled unchanged) and patches `private.claim_catalog_updater_items` at one seam (marked
`-- 20261230660000`): a legacy round of any trigger takes the video it has after 30 minutes when no
copy runs, and after 2 hours regardless. Undo: re-apply the function from 20261230620000, and
re-create the claim with `or (coalesce(attempt.trigger_kind, 'unknown') not in ('manual', 'retry')`
in place of the two patched lines.

## 20261230670000 — launch and quick-catalog videos stop after a week without their computer

Adds `private.agent_silence_launch_stops`, `private.agent_silence_quick_stops`, the function
`private.stop_silent_launch_videos(integer)` and the cron job `soty-launch-videos-silent-week`, and
patches `public.get_launch` (`generation.stoppedFor`) and `private.quick_catalog_receipt`
(`stoppedFor` on a row) at one seam each, after the 20261230630000 seams. Undo:
`select cron.unschedule('soty-launch-videos-silent-week')`; re-create the two functions without the
`stoppedFor` blocks (or re-apply 20261230630000 over their 20261230620000-era definitions); drop the
function and the two tables. Generations and rows already stopped stay cancelled.

## 20261230680000 — an R2 variation whose computer slept mid-run keeps its attempt

Adds `private.space_catalog_variants.silent_requeues`, the function
`private.requeue_silent_space_variant(uuid,integer,uuid)`, and patches
`private.sweep_space_catalog_variant_runs` and `public.service_claim_space_catalog_variant` at one
seam each (a `perform private.requeue_silent_space_variant(…)` line marked `perf-pickup`): a run
failed for silence (AGENT_STALLED by the sweep, PROCESS_FAILED by the lapsed-lease loop) puts its
variation back on the same attempt under a new request id, 24 times at most, with
`silent_retry_at` set 0, 1, 2, 4 … 30 minutes ahead; a third seam in the claim's pick (`and
(v2.silent_retry_at is null or …)`) waits it out. Undo: re-create the two functions without those
lines, then drop the helper. The columns may stay. Variations already requeued
are ordinary pending ones.

A fourth seam patches `public.service_admit_space_catalog_variants`: a resumed creation's admission
compares the plan's ids with `coalesce(v.plan_request_id, v.request_id)` (the column keeps a
requeued variation's first request id). Leave this seam in place on undo while any variation has
`plan_request_id` set (`select count(*) from private.space_catalog_variants where plan_request_id
is not null`): without it such a creation is answered PROCESS_RESULT_UNCERTAIN when resumed.

## 20261230690000 — a quick batch stopped by a week without its computer stays in the history

Patches `public.list_quick_catalog_attempts` at three seams (marked `perf-pickup`): a left join of
`private.agent_silence_quick_stops`; a row stopped by the week counts in `total` and in the
`having` that drops a batch with no row of its own; the item gains `stopped`. Undo: in the
function's current definition, remove the left join, put both `count(*) filter (where r.state <>
'canceled' or x.attempt_id is not null)` back to `count(*) filter (where r.state <> 'canceled')`,
and remove the `stopped` column and its `'stopped', stopped,` key; `create or replace` it. Pages
ignore `stopped`; a batch the week stopped whole is then hidden again.

## 20261231700000 — a pilot space's members act on its storage while its owner is a pilot

Replaces `private.require_space_actor`: `R2_PILOT_REQUIRED` is judged by the space's owner
(`teams.owner_id`), as `private.team_workspace_allowed` does since 20261229710000, not by the acting
member. Undo: recreate the function from its production body before the change, saved in
`/Volumes/LaCie/DevData/Soty/fleur/b7-pilot-owner/rollback-20261231700000.sql`.

## 20261231730000 — a segment of several creatives may start past row 399

Replaces the `row_start` check of `private.launch_catalog_video_segments`,
`private.catalog_publication_target_segments` and `private.catalog_updater_variant_segments`:
`between 0 and 399` becomes `between 0 and 2499`, as 20261227600000 already set `row_count` and
`row_start + row_count` (production 2026-12-08: a Launch of three videos × 300 products failed every
generate on its third segment at row 600). Undo: put the three checks back to `between 0 and 399`
and delete the migration's row, in
`/Volumes/LaCie/DevData/Soty/fleur/b7-segments/rollback-20261231730000.sql`. The undo fails while
any segment starting past row 399 exists; such a catalog has to be removed first.

## 20261230900000 — a person's round of an R2 catalog takes its re-stitched video

Adds `private.catalog_has_linkable_spare`, `private.catalog_spare_source`,
`private.catalog_r2_spare_takes_video` and `private.catalog_r2_spare_owns_video`, and patches seven
functions at one seam each (marked `20261230900000`): `private.claim_catalog_updater_items`,
`public.service_catalog_publication_allows_legacy_write`, `public.service_begin_catalog_update_write`,
`public.service_space_catalog_variant_links`, `private.catalog_video_r2_reconcile`,
`public.service_catalog_video_r2_confirm_use`, `public.list_team_catalog_update_profiles`. Undo:
recreate the seven functions from their production bodies as they were before (saved with
`pg_get_functiondef` on 2026-12-08), then drop the four helpers. A catalog whose video a spare
took over keeps it (the old publication is not repeated by itself); publishing from the manager
again writes the old target back.

## 20261231100000 — «Перезаписати оригінал» in an R2 space

Adds `public.service_bind_space_process_source` and four private functions
(`space_upload_replacement`, `space_replacement_refusal`, `space_replace_material_object`,
`space_replacement_credit`), and replaces `public.service_space_process_source` (one more key,
`parentFolderId`), `public.service_admit_space_upload`, `public.service_complete_space_upload` and
`public.service_finalize_space_process_output` with bodies whose non-overwrite branch is the
previous one verbatim. Undo: deploy the space-storage function that refuses `versionOfMaterialId`
first (nothing then opens an overwrite run), re-create the four replaced functions from
20261226190000 (process source), 20261226150000 (admit), 20261226350000 (complete) and
20261226250000 (finalize), then drop the five new functions. Nothing stored changes shape: a
material that was overwritten keeps its new object, and an old object already queued for purge
stays queued — do not re-point a material at it.

## 20261231300000 — the catalog name shown during a launch is the name the catalog gets

Adds the nullable column `private.launch_catalog_name_reservations.name`,
`private.launch_frozen_catalog_name`, `public.service_launch_catalog_name` and
`public.service_freeze_launch_catalog_name`, and patches `public.get_launch` at one seam: the
stored name first, and no early name for a generation with a frozen catalog template and nothing
stored. Undo: deploy the drive-ops function without `launch-catalog-name.ts` first, then put the
seam back (`    if reserved is null and generation is not null then` alone, as 20261221100000
wrote it), drop the three functions and the column. Catalogs already made keep their names.

## 20261231400000 — an R2 overwrite keeps a catalog's video

Adds `private.space_material_in_live_catalog`, `public.service_space_material_in_live_catalog`
and `private.space_free_material_name`, and patches three bodies of 20261231100000 at one seam
each (marker `r2_overwrite_catalog`): `service_complete_space_upload` and
`service_admit_space_upload` keep an overwrite of a catalog's video beside it, and
`service_finalize_space_process_output` finalizes such a run as a copy. Undo: deploy the
space-storage function that does not call `service_space_material_in_live_catalog` first, then
take each seam back out (the inserted block in complete and in the admit's known-content branch;
`or private.space_material_in_live_catalog(...)` in the admit's quota credit; in finalize, put back
`if i.version_of_material_id is not null then` with its `WRONG_STATE` check), and drop the three
functions. Files already kept beside stay ordinary copies.

## 20261231500000 — an R2 catalog's copy waits for its round

Adds `private.catalog_video_r2_awaits_round` and patches
`public.service_catalog_video_r2_retire_orphans` at one seam: a ready copy of a live space file's
current content, whose file a live catalog links through another copy, is not an orphan. Undo:
deploy the catalog-updater function without `keptVideoCells` first (a round then confirms «drive»
again and releases the linked copy — only do this with no R2 catalog whose video changed), remove
the `and not private.catalog_video_r2_awaits_round(...)` line from the orphan loop, drop the
function. Waiting copies then retire after the usual grace.

## 20261231700000 — a pilot space's members act on its storage while its owner is a pilot

Replaces `private.require_space_actor`: `R2_PILOT_REQUIRED` is judged by the space's owner
(`teams.owner_id`), as `private.team_workspace_allowed` does since 20261229710000, not by the acting
member. Undo: recreate the function from its production body before the change, saved in
`/Volumes/LaCie/DevData/Soty/fleur/b7-pilot-owner/rollback-20261231700000.sql`.

## 20261231710000 — the catalog manager's snapshot within its time limit

Sets `private.catalog_round_sets(uuid)` to `rows 2`, and patches at anchored seams (marked
`20261231710000`) `public.list_team_catalog_manager_snapshot` (the video generation once a
catalog: `offset 0` in its lateral) and `public.list_team_catalog_update_profiles` (one
`jsonb_to_record` of the settings snapshot, one lateral look at the spare, the visible re-stitch
error asked only of a catalog with a job). Answers are unchanged. Undo: `alter function
private.catalog_round_sets(uuid) rows 1000;` and recreate the two functions from their production
bodies saved with `pg_get_functiondef` on 2026-12-08 (md5 `036d09ba…` and `90f72436…`).

## 20261231720000 — a settle whose reply was lost is answered again

Adds `private.recovery_settled_credentials` (a settle's replay record, 30 minutes) and patches at
anchored seams (marked `20261231720000`) `private.service_team_recovery_core` (a settled
credential answers `authorize_execute` and `settle` again while its operation is finished; a repeat
changes nothing) and `public.service_begin_team_recovery_execution` (a credential authorized only
from that record is refused `AUTH_REQUIRED`, as before). Undo: recreate the two functions from their
production bodies saved with `pg_get_functiondef` on 2026-12-08 (md5 `3ac42397…` and
`375468e5…`), then drop the table — all in
`/Volumes/LaCie/DevData/Soty/fleur/cedric-settle/rollback-20261231720000.sql`. A settle whose reply
is lost is then refused `AUTH_REQUIRED` again, as before.

## 20261231730000 — a segment of several creatives may start past row 399

Replaces the `row_start` check of `private.launch_catalog_video_segments`,
`private.catalog_publication_target_segments` and `private.catalog_updater_variant_segments`:
`between 0 and 399` becomes `between 0 and 2499`, as 20261227600000 already set `row_count` and
`row_start + row_count` (production 2026-12-08: a Launch of three videos × 300 products failed every
generate on its third segment at row 600). Undo: put the three checks back to `between 0 and 399`
and delete the migration's row, in
`/Volumes/LaCie/DevData/Soty/fleur/b7-segments/rollback-20261231730000.sql`. The undo fails while
any segment starting past row 399 exists; such a catalog has to be removed first.

## 20261231750000 — a catalog video part copied inside R2

`private.catalog_video_r2_parts` takes `verified_by = 'server_copy'` with a null `sha256` and a
quoted part MD5 as `etag`; `public.service_catalog_video_r2_part` takes such a part only for a copy
of a space file; `public.service_catalog_video_r2_verification_advance` holds each copied part's
digest to its ETag and, under `space-1`, the last MD5 to MD5 over the digests. Undo, in order:

1. Set `CATALOG_VIDEOS_R2_SERVER_COPY=off` and wait until no copy in `planned`, `uploading` or
   `verifying` holds a part with `verified_by = 'server_copy'`. The new function still finishes
   those copies; an older one cannot read a part without a SHA-256.
2. Re-create the two functions from `20261208130000` (part) and `20261226210000` (advance).
3. The relaxed constraints may stay: nothing writes a copied part any more. To tighten them too,
   delete the copied parts' rows first (only history once their copy is ready), then put back
   `sha256 not null` and the two checks (`verified_by in ('provider_checksum', 'readback')`,
   `sha256 ~ '^[0-9a-f]{64}$'`).
4. Delete the migration's row; only then deploy an older `catalog-video-r2`.

## 20261231760000 — a round no R2 spare serves neither orders one nor waits for it

Adds `private.catalog_r2_spare_unserved(uuid)` and patches two functions at one seam each (marked
`20261231760000`): `private.catalog_wants_restitch` (no spare is ordered for an R2 catalog of
several creatives or variations) and `private.claim_catalog_updater_items` (a person's round of
it is taken without waiting for a spare). Undo: take out of the two bodies as they are now
exactly the lines the migration put in — in the claim, the line
`or private.catalog_r2_spare_unserved(item.catalog_material_id) -- 20261231760000: …`; in
`catalog_wants_restitch`, the comment marked `20261231760000` and the line
`and not private.catalog_r2_spare_unserved(p_catalog)` — then drop the predicate. Do not recreate
the bodies from before: 1.8.2 also changes the claim (20261230660000), and an old body would undo
that. Roll back `20261231830000` first if it is applied. The script, which refuses when a line is
not found exactly once, is
`/Volumes/LaCie/DevData/Soty/fleur/bill-hotfix-20261231760000/rollback-20261231760000.sql`. The
migration writes no rows, so nothing else is to be put back; the next sync orders a spare for such
catalogs again.

## 20261231830000 — a person's round of an R2 catalog re-stitches each creative

Adds `round_catalog_id`/`round_segment` to `private.space_catalog_variant_sets` (a set made for a
catalog's round, no creation intent), the table `private.catalog_r2_slot_swaps`, ten functions
(`private.catalog_r2_round_*`, `private.queue_catalog_r2_round_sets`,
`private.confirm_catalog_r2_slot_swap`, `public.service_catalog_r2_slot_swap`), and patches nine
functions at marked seams (`20261231830000`): `private.queue_restitch_jobs`,
`public.service_claim_space_catalog_variant`, `private.space_catalog_variant_finalized`,
`private.claim_catalog_updater_items`, `public.service_catalog_publication_allows_legacy_write`,
`public.service_begin_catalog_update_write`, `public.service_complete_catalog_update`,
`private.catalog_video_r2_reconcile`, `public.list_team_catalog_update_profiles`. Undo, in order:

1. Deploy the `catalog-updater` edge from before this change (it asks for a swap only when the
   function exists).
2. Cancel the sets still being made (`state = 'canceled'` where `round_catalog_id` is set and no
   catalog owns them); their files stay as files of the space.
3. Put each patched seam back as it was, last first, in the bodies as they are now (not bodies
   saved from before: other migrations change some of these functions too), then drop the ten
   functions and the swap table. The script, which refuses when a patched fragment is not found
   exactly once, is
   `/Volumes/LaCie/DevData/Soty/fleur/bill-hotfix-20261231830000/rollback-20261231830000.sql`.
4. The two columns may stay. A catalog whose round already swapped keeps its new videos, sets and
   copies: nothing writes the old ones back.

## 20261231860000 — a deleted launch does not open by its address

Patches one function at a marked seam (`20261231860000`): `private.get_launch_pre_assignment`,
the innermost body of `public.get_launch`, reads the launch only when `archived_at is null`, so a
deleted launch (and any result of it) is refused NOT_FOUND. Undo: put the seam back — replace the
fragment that carries `20261231860000` by the one the migration found, in the body as it is now,
refusing when it is not found exactly once. The script is
`/Volumes/LaCie/DevData/Soty/fleur/kingsley-get-launch-860000/rollback-20261231860000.sql`.
Nothing else: the migration writes no rows, and no edge or web build depends on it.

## 20261231840000 — a growing round of an R2 catalog of one creative re-stitches too

Patches one function of `20261231830000` at a marked seam (`20261231840000`):
`private.catalog_r2_round_sets_wanted` lets a round that adds products ask for the sets when the
catalog has one segment. Undo, in order:

1. Deploy the `catalog-updater` edge of `20261231830000` (it refuses a growing swap: 'growth').
2. Put the seam back: replace the fragment that carries `20261231840000` by the one the migration
   found, in the body as it is now, refusing when it is not found exactly once. The script is
   `/Volumes/LaCie/DevData/Soty/fleur/bill-hotfix-20261231840000/rollback-20261231840000.sql`.
3. Nothing else: the migration writes no rows. A growing round already swapped keeps its new
   videos and its grown rows. Sets made for a growing round that has not swapped yet wait for the
   catalog's next person's round, as a set whose round went without it does (20261231830000); the
   growing round itself goes as before 20261231840000 (old video).

## 20261231800000 — the catalog manager finds every catalog's video set at once

Adds `private.catalog_registry_video_set_ids(uuid)` (each catalog's set, found the four ways
`catalog_registry_video_generation` looks, in its order, one pass over each source) and
`private.catalog_registry_video_generation_of(uuid, uuid, uuid)` (the generation's body after its
lookup, the set given); `private.catalog_registry_video_generation` keeps its lookup and answers
through it, and `public.list_team_catalog_manager_snapshot` finds the sets together. Answers are
unchanged. Undo: recreate `catalog_registry_video_generation` and the snapshot from their bodies
before the change, then drop the two functions — all in
`/Volumes/LaCie/DevData/Soty/fleur/bill-snapshot-hotfix/rollback-20261231800000.sql`. Undo
20261231810000 first if it is undone too.

## 20261231650000 — a draw of rows with different garment-and-colour pairs is set-based

Replaces the body of `public.service_catalog_global_allocate(uuid,uuid,uuid,uuid,integer,bigint,text,jsonb)`
(same signature, grants and settings). The row-by-row path and its 750 ms bound are gone; rows
are matched to pictures in one statement. A row whose pair no usable picture shows is
IMAGE_TEXT_PAIRING_CONFLICT; pictures held by other transactions are
GLOBAL_IMAGE_ALLOCATION_UNKNOWN; GLOBAL_IMAGE_POOL_UNAVAILABLE only when no usable picture is
left. Undo: run the function as `20261229000000_catalog_image_draw_waits_its_turn.sql` left it
(`pg_get_functiondef` of a database still on that version, or 20261208100000's body with
20261229000000's patch applied) as `create or replace`. Nothing is stored differently: recipes,
assignments, issued slots and the journal are written as before.

## 20261230695000 — the two functions of 20261230650000 are no one's to call

Revokes EXECUTE on `private.count_catalog_restitch_lease_lapses()` and
`private.catalog_restitch_lapse_pause(smallint)` from public, anon, authenticated and service_role.
The trigger and the security-definer callers (`service_claim_restitch_job`,
`requeue_silent_space_variant`) run them as before. Undo (not advised: it reopens them to anon):
`grant execute on function private.count_catalog_restitch_lease_lapses() to public;` and the same
for `private.catalog_restitch_lapse_pause(smallint)`.

## 20261231810000 — a 'source' catalog that grows gets its recipe with re-stitching on

Patches one fragment of `private.prepare_catalog_growth_video_recipe(uuid,text)`: the early return
for a re-stitching round is kept only when the catalog's publication target is not 'source'.
Production md5 of `pg_get_functiondef` before: `de2b8316aa6e4500ef97e3761c862c13`, after:
`f0c165f770b5c27df2f3c8c302bf7046` (applied to production 2026-12-09 08:44 UTC). Undo: replace the
two lines marked `20261231810000` with the original single line
`if coalesce((a.profile_snapshot->>'restitch')::boolean,false)or not coalesce((a.profile_snapshot->>'growProducts')::boolean,false)then return;end if;`
and run the body as `create or replace`. Not advised: such a round then fails with
CATALOG_PUBLICATION_PENDING without end. Growth recipes already written stay valid.

## 20261231850000 — a catalog made with re-stitching on seeds its update profile with re-stitching on

Patches one fragment of the trigger function `private.seed_catalog_update_profile()`: `restitch` is
seeded true when the space default is true OR the new catalog's settings snapshot carries
`restitchRequested: true` (written by the drive-ops edge when the catalog was made with re-stitching
on). Production md5 of `pg_get_functiondef` before: `9876983cf704925ac7261a4de2d61044`, after:
`43f6cba9d81adca883dc31df8921368b` (replay of the full chain on a disposable database, 2026-12-09;
the replay's body before the change equals production's). Undo: replace the two lines of the patched
fragment (the one marked `20261231850000`) with the original single line
`coalesce(updater.default_restitch, false) and private.catalog_multi_creative_kind(new.material_id) is distinct from 'image'`
and run the body as `create or replace`; the reverse script is `rollback-20261231850000.sql` in the
package. Profiles already seeded keep their value; the key left in settings snapshots is read by
nothing once the seam is back.

## 20261231870000 — a hidden file is never a picture of a re-stitch pool

Replaces `private.restitch_image_ok(text,bigint,text,text)` with one more condition: the name's last
path part must not start with a dot (`._*` AppleDouble from an unpacked zip's `__MACOSX` folder,
`.DS_Store`). Signature, `immutable`, search_path and grants are unchanged; no index or generated
column uses it. Undo: run the function as `20261029100000_restitch_sources.sql` defines it (section 3)
as `create or replace`, then the same `revoke`. Not advised: such files join the pools again and a
variation that draws one fails with RESTITCH_SCREEN_FETCH_FAILED. Nothing is stored differently.

## 20261231880000 — a round's dead or orphaned re-stitch set is closed; a round waiting on one ends «failed»

Adds `private.catalog_r2_round_set_failed(uuid)`, `private.catalog_open_round_started_at(uuid)` and
`private.close_catalog_r2_round_sets()`, and patches one fragment each (marker `20261231880000`) of
`private.claim_catalog_updater_items(text,integer,integer)` (calls the closer right after
`private.close_unreachable_catalog_rounds()`) and `private.queue_catalog_r2_round_sets(uuid)` (a set
with a variation out of attempts that was not made for the open round counts as stale). Each tick the
closer cancels a round's set in the making that has a failed variation or whose round has ended; the
round a failed set was made for ends «failed» with the run's error code (else PROCESS_FAILED), the
catalog's last error is set and the updater item's round is cleared; an open round whose set came from
an earlier round gets a fresh one. The migration runs the closer once on apply. Undo: remove the lines
marked `20261231880000` from both bodies (restoring `queue_catalog_r2_round_sets`' original
`and wanted.variant_count = variant_set.variant_count))` line) and run them as `create or replace`,
then drop the three functions. Not advised: a round waits for a dead set for good again («чекає
черги»), and every later round re-attaches to it. Rounds already closed stay «failed»; cancelled sets
keep their files as files of the space; rows in `private.settle_row_failures` with scope
`catalog_r2_round_set_failed` may be deleted.

## 20261231890000 — the catalog manager says how many of a round's re-stitched videos are ready

Patches two fragments of `public.list_team_catalog_manager_snapshot(uuid)` (marker
`20261231890000`): a `left join lateral … r` over the catalog's R2 round re-stitch sets in the
making, and `restitch_round` {ready, total} added to each catalog row (absent without such sets).
Reads only; nothing is written. Undo: remove the lateral join marked `20261231890000` and the
`||jsonb_strip_nulls(jsonb_build_object('restitch_round',r.progress))` after
`catalog_manager_runtime(…)`, and run the body as `create or replace`. A web that reads the key then
falls back to the stages it showed before.

## 20261231900000 — the admin's list of Soty storage limits with usage, changed in the row

Adds two functions and changes nothing else: `public.admin_list_storage_r2_pilots_v2()` (everyone
with an active override or an active R2 space, the limit in force and the ledger's usage) and
`public.admin_set_storage_r2_pilot(uuid,bigint,integer)` (the override set by account). Undo:
`drop function public.admin_list_storage_r2_pilots_v2(); drop function public.admin_set_storage_r2_pilot(uuid,bigint,integer);`
after the web that calls them is withdrawn. Overrides written through the second stay, as rows
written by `admin_add_storage_r2_pilot` do.

## 20261231910000 — the reconciliation claim hands out R2 catalogs' rounds too

Adds `public.service_claim_catalog_reconciliations_v2(integer)`: the same due rows, order, limit,
skip-locked and five-minute step as `service_claim_catalog_reconciliations`, plus the R2 rows
(no Drive connection, a feed in `team_product_catalogs`) with two more columns, `feed_id` and
`feed_revision`. The catalog-updater edge function reads such a round's feed back and settles it
through the unchanged `service_resolve_catalog_reconciliation`; it falls back to the first claim
on a database without this function. `service_claim_catalog_reconciliations` is not touched.
Undo: `drop function public.service_claim_catalog_reconciliations_v2(integer);` — an edge
function of this change then claims through the first function again (Drive only) and R2 rounds
wait as before; nothing is stored differently.

## 20261231911000 — a confirmation of pool picture uses waits its turn instead of timing out

Patches one fragment of `public.service_catalog_global_confirm(uuid,uuid,uuid)` (signature,
grants and `SET` clauses unchanged): before the first counter row of a call is locked, the call
takes the transaction-scoped advisory lock `hashtextextended('catalog-global-confirm',520)`,
waiting up to 6 s for it; every other wait keeps the 50 ms `lock_timeout`. md5 of
`pg_get_functiondef` before: `8bd945656c237b78ae6fe016e6f43064`, after:
`a8801dfbdd7b766fe20132355f69f508` (replay of the full chain on a disposable database,
2026-12-10). Undo: remove the six lines of the `if delta=0 then … end if;` block marked
`20261231911000` and run the body as `create or replace` (or run 20261208100000's body of the
function as `create or replace`). Counts, receipts and the journal are written as before in
both versions; without the turn, confirmations of a burst fail on each other's rows again.

## 20261231930000 — the catalog invoker counts only workers' leases

Patches one fragment each of `private.invoke_catalog_updater_worker()` and
`private.recovery_safety_net()`: the count of live leases behind the limit of twelve leaves out
`lease_owner like 'catalog-variants:%'` (a round waiting for its videos holds such a lease with
`lease_expires_at = 'infinity'`). Idempotent (the fragment carries the marker `20261231930000`); a
seam that moved raises `CATALOG_INVOKER_LEASE_SEAM_MOVED` / `CATALOG_SAFETY_NET_LEASE_SEAM_MOVED`
and changes nothing. Undo: remove the two lines marked `20261231930000` from each body and run it
as `create or replace` (in the invoker also restore the closing `) >= 12` on the line above). Not
advised: twelve catalogs waiting for a computer then stop every scheduled update again.

## 20261231931000 — a catalog's update round always ends

Adds `private.catalog_round_try_limit()`, `private.catalog_round_idle_limit(text)`,
`private.catalog_publication_held_by_person(uuid)`,
`private.catalog_round_last_life(timestamptz,timestamptz,jsonb,timestamptz)`,
`private.end_catalog_round(uuid,timestamptz,text,text,text)`,
`private.close_stalled_catalog_rounds(integer)`, the trigger `catalog_round_tries_reset` on
`public.team_catalog_updater_items` (function `private.reset_catalog_round_tries()`), the cron job
`soty-catalog-round-ends` (every minute), and re-creates
`public.service_retry_catalog_update(uuid,text,text,timestamptz)` with the fifth try as the last.
Undo, in this order: `select cron.unschedule('soty-catalog-round-ends');` then
`drop trigger catalog_round_tries_reset on public.team_catalog_updater_items;` then run the body of
`service_retry_catalog_update` from 20261203110000 (lines 786–806) as `create or replace`; the new
functions may stay (nothing calls them once the job and the seam are gone) or be dropped. Rounds
already ended stay ended: their attempts are `partial`, `failed` or `unknown` with an end, and
their items are free — nothing to restore. Not advised: the three production shapes (a verified
round whose video never comes, a round retried without end, a worker that keeps dying) stand again
and hold their catalogs' schedules.

One statement touches data, once: when the trigger is first created,
`private.forget_carried_catalog_round_tries()` sets `attempts = 0` on every item (the counter was
carried from round to round by variant rounds, and read as one round's tries it would end live
rounds on the first pass); an item that refuses the change (its catalog's video is being replaced)
is left as it is. Nothing to undo: the counter only limits tries, and each round under way gets
the whole ladder again.

## 20261231932000 — a re-stitch job stops after its fifth failure in a row

Adds the column `private.catalog_restitch_jobs.failed_tries` (smallint, default 0), the function
`private.catalog_restitch_try_limit()` and the trigger `catalog_restitch_tries_cap`
(`private.cap_catalog_restitch_tries()`), which sets `next_attempt_at = 'infinity'` on the fifth
failure in a row. Undo: `drop trigger catalog_restitch_tries_cap on private.catalog_restitch_jobs;`
then release the parked jobs:
`update private.catalog_restitch_jobs set next_attempt_at = clock_timestamp() where next_attempt_at = 'infinity';`
The column may stay (nothing else reads it). A person's own run of the catalog releases a parked
job without any of this.

## 20261231933000 — a catalog in the trash keeps its schedule on hold

Adds the table `private.catalog_schedule_holds`, the functions
`private.catalog_schedule_hold_reason(uuid)`, `private.settle_catalog_schedule_holds(integer)`,
`private.keep_deleted_catalog_schedule(uuid,uuid,text)` and
`public.list_team_catalog_schedule_holds(uuid)` (members with `view`), the cron job
`soty-catalog-schedule-holds` (every minute), and one seam in
`private.claim_catalog_updater_items(text,integer,integer)`: the loop that deletes the item of a
catalog that is not live hands the item's interval to the hold first. Needs 20261231931000
(`private.end_catalog_round`). Idempotent; a seam that moved raises
`CATALOG_CLAIM_SCHEDULE_HOLD_SEAM_MOVED`.
Undo: `select cron.unschedule('soty-catalog-schedule-holds');` — holds then neither appear nor
resume; and in the body of `claim_catalog_updater_items` remove the two lines marked
`20261231933000` and `, item.update_interval` from the `returning` above them, then run it as
`create or replace`. To give the held schedules back before dropping anything, restore the trashed sources or
re-insert the items by hand:
`insert into public.team_catalog_updater_items (catalog_material_id, team_id, update_interval, next_run_at) select catalog_material_id, team_id, update_interval, clock_timestamp() + private.catalog_updater_interval(update_interval) from private.catalog_schedule_holds on conflict (catalog_material_id) do nothing;`
followed by `select private.sync_catalog_updater(team_id)` for each team (a catalog still in the
trash then fails `SOURCE_CHANGED` at every slot, as before). The web build that reads
`list_team_catalog_schedule_holds` shows no note when the function is missing; keep the function
while that build is live.

## 20261231934000 — a round under a person's publication hold does not re-stitch

Adds `private.keep_held_catalog_round_video(uuid)`, `private.catalog_round_needs_its_set(uuid)`
and two seams. In `public.service_adopt_catalog_variant_round(uuid,uuid,uuid,uuid,uuid)`: a round
of a catalog whose video publication a person holds is released for the ordinary write with its
video deferred (`regular_released`, `video_deferred_at`), and its attempt carries
`actual_changes._videoKeptReason = 'PUBLICATION_HELD'`; a round that adds products on a video-set
target is adopted as before. In `private.open_catalog_video_catchups(integer)`: the catch-up
leaves a catalog under a person's hold alone. Needs 20261231931000
(`private.catalog_publication_held_by_person`). Idempotent; a seam that moved raises
`CATALOG_ADOPT_HOLD_SEAM_MOVED` / `CATALOG_CATCHUP_HOLD_SEAM_MOVED`. Undo: remove the three lines
marked `20261231934000` from the body of `service_adopt_catalog_variant_round` and the two from
`open_catalog_video_catchups`, and run each as `create or replace`. A held catalog's rounds
then re-stitch again, copy the hold into their request and end `partial` a minute after the table
is written (20261231931000), instead of at the write. Rounds already ended keep their result; the
key in `actual_changes` is read only by the web build that shows the reason.

## 20261231934500 — a round is not handed to a computer silent for two hours

Adds `private.catalog_executor_silence_limit()`,
`private.catalog_executor_last_seen(uuid,uuid,uuid)`,
`private.note_catalog_round_computer_silent(uuid)`, `private.catalog_video_kept_note(uuid,uuid)`
and three seams: `public.service_adopt_catalog_variant_round(uuid,uuid,uuid,uuid,uuid)` counts as
executors only computers seen within the limit; `private.defer_catalog_round_videos(integer)`
writes `actual_changes._videoKeptReason = 'COMPUTER_SILENT'` (and `_computerSeenAt`) on a round it
defers while its computer is silent; `private.catalog_manager_runtime(uuid,uuid,uuid)` gives the
row `video_kept`. Idempotent; a seam that moved raises `CATALOG_ADOPT_EXECUTOR_SEAM_MOVED`,
`CATALOG_DEADLINE_REASON_SEAM_MOVED` or `CATALOG_RUNTIME_VIDEO_KEPT_SEAM_MOVED`. Undo, each
independent of the others: in `service_adopt_catalog_variant_round` remove the comment line marked
`20261231934500` and the condition
`and private.catalog_executor_last_seen(…)>clock_timestamp()-private.catalog_executor_silence_limit()`
from the statement under it; in `defer_catalog_round_videos` and `catalog_manager_runtime` remove
the two lines marked `20261231934500`; run each as `create or replace`. To change only the limit,
re-create `private.catalog_executor_silence_limit()` with another interval. Rounds already ended
keep their result; the keys in `actual_changes` and the row's `video_kept` are read only by the
web build that shows the reason, and an older build ignores them.

## 20261231934600 — a cancelled video set says when it was cancelled

Adds the trigger `catalog_video_set_cancel_time` on `private.catalog_video_sets`
(`private.stamp_catalog_video_set_cancel()`): the step into `cancel_requested` or `canceled` sets
`updated_at` when the statement did not. Undo:
`drop trigger catalog_video_set_cancel_time on private.catalog_video_sets;` — cancelled sets then
keep the `updated_at` they had, as before. Rows are not rewritten either way.

## 20261231934700 — a round that needs its own video set ends at the video deadline

Adds `private.catalog_round_computer_seen(uuid)`, `private.catalog_round_set_verdict(uuid)`,
`private.catalog_round_keeps_its_time(uuid)`, `private.end_catalog_round_without_its_set(uuid)`
and two seams in `private.defer_catalog_round_videos(integer)`: a round that adds products on a
video-set target is left out of the deadline's list while its computer is there and its time is
not over, and otherwise ends `failed` with its reason (`AGENT_STALLED`, the computer's own block
code, `AGENT_REQUIRED`, `AGENT_ID_CONFLICT`, `AGENT_UPDATE_REQUIRED` or `PROCESS_FAILED`; in
`actual_changes._videoKeptReason`: `COMPUTER_SILENT` or `VIDEO_NOT_READY`) instead of being
released for an ordinary write that cannot be made. Needs 20261231934000
(`private.catalog_round_needs_its_set`) and 20261231934500
(`private.catalog_executor_last_seen`). Idempotent; a seam that moved raises
`CATALOG_DEADLINE_OWN_SET_SEAM_MOVED`. Undo: remove the ten lines marked `20261231934700` from the
body of `defer_catalog_round_videos` (the comment and the condition under it in the list's
`where`; the comment and the `if … end if;` block under it in the loop) and run it as
`create or replace`. Such rounds are then released without their set again and end `failed`
`CATALOG_PUBLICATION_PENDING` after five tries. The four functions may stay. Rounds already ended
keep their result.

## 20261231935000 — a creation the server closes says why

Adds the table `private.creation_closures`, the view `public.analytics_catalog_creation_closures`
(select for `wishly_analytics_ro` only), the functions `private.creation_origin(uuid,uuid,text)`,
`private.launch_creation_stop_code(text)`, `private.creation_close_plan(uuid,text)`,
`private.close_catalog_creation(uuid,text,text)` and `private.creation_closure_answer(uuid,boolean)`,
and patches one seam of `public.service_read_space_catalog_variants(uuid,uuid,text)`: the answer
gains `cancelCode` when the creation is canceled and a closure is recorded. Nothing calls the closer
until 20261231936000, 20261231937000 or 20261231939000 is applied. Undo (after undoing those three):
remove the two lines marked `catalog-flow 2.2` from the read (its last expression ends
`else '{}'::jsonb end;` again) and run the body as `create or replace`; then
`drop view public.analytics_catalog_creation_closures;`, drop the five functions and
`drop table private.creation_closures;`. An older web ignores `cancelCode`; a web that reads it
shows «Catalog creation canceled.» without a reason once the key is gone.

## 20261231936000 — a creation whose re-stitched video failed for good is closed at once

Adds `private.close_failed_space_creation_videos(integer)` and the cron job
`soty-catalog-creation-failed-videos` (every minute). Undo:
`select cron.unschedule(jobid) from cron.job where jobname = 'soty-catalog-creation-failed-videos';`
then `drop function private.close_failed_space_creation_videos(integer);`. Creations already closed
stay closed (their reservations are `canceled`, quick-catalog rows `failed`, launch generations
`interrupted` with the video's code — a launch can be retried); nothing reopens them. Without the
job such creations stand `interrupted` without a code again.

## 20261231937000 — an abandoned reservation is released

Adds the index `private.catalog_generation_unfinished_reservations`, the function
`private.close_stale_catalog_reservations(integer,interval)` and the cron job
`soty-catalog-creation-stale-reservations` (every five minutes). Undo:
`select cron.unschedule(jobid) from cron.job where jobname = 'soty-catalog-creation-stale-reservations';`
then `drop function private.close_stale_catalog_reservations(integer,interval);` and
`drop index private.catalog_generation_unfinished_reservations;`. Reservations already released stay
`canceled`; nothing had been made for them.

## 20261231938000 — a quick-catalog row cannot wait for ever on nothing

Adds the columns `yields` and `idle_since` to `private.quick_catalog_rows`, the function
`private.quick_catalog_idle_limit()` and patches three anchors of
`public.service_settle_quick_catalog_row(uuid,integer,uuid,text,boolean,boolean,boolean)`: a wait is
counted, and one with nothing being made for the row for two hours ends it `failed` with
LAUNCH_RESULT_UNCERTAIN. Undo: in the function remove the declaration `videos_wait boolean;`, the
block that begins `-- catalog-flow 2.3` and ends at its `end if;`, and the two lines `yields = …` and
`idle_since = …` of the yield's update, and run the body as `create or replace`; then
`drop function private.quick_catalog_idle_limit();`. The two columns may stay (nothing else reads
them); to remove them: `alter table private.quick_catalog_rows drop column yields, drop column idle_since;`.
Rows already ended stay `failed`.

## 20261231939000 — unclaimed first videos of an R2 space are stopped like a Drive space's

Adds `private.unclaimed_creation_video_origins()`,
`private.settle_unclaimed_space_creation_videos(integer)` and the cron job
`soty-space-creation-unclaimed-videos` (every five minutes). Undo:
`select cron.unschedule(jobid) from cron.job where jobname = 'soty-space-creation-unclaimed-videos';`
then drop the two functions. Creations already closed stay `canceled`. Without the job a creation
with re-stitching that no computer takes waits without end again.

## 20261231939500 — the same rule for launches and quick catalogs

Redefines `private.unclaimed_creation_video_origins()` to answer `{standalone,quick,launch}`. This
reverses the decision of 2026-12-07 recorded in 20261230670000 (a launch's and a quick catalog's
videos wait for their computer up to a week). Undo, which restores that decision:
`create or replace function private.unclaimed_creation_video_origins() returns text[] language sql stable set search_path = '' as $$ select array['standalone']::text[] $$;`
Launches already stopped stay `interrupted` with AGENT_REQUIRED and can be retried; quick-catalog
rows already ended stay `failed`.

## 20261231939600 — a launch's and a quick catalog's videos close after thirty silent minutes

Replaces 20261231939500: `private.unclaimed_creation_video_origins()` answers `{standalone}` again.
Adds the column `private.creation_closures.reopened_at`, the functions
`private.creation_videos_silence()`, `private.creation_retry_keep()`,
`private.creation_videos_quiet_since(uuid)`, `private.stop_quick_creation_wait(uuid, text)`,
`private.close_silent_creation_videos(integer)` and `public.retry_quick_catalog_row(uuid, uuid, integer, uuid)`,
the cron job `soty-creation-videos-silent` (every five minutes), and two seams: the `retry` key of
`private.quick_catalog_receipt(uuid)` and the «kept for a week» check of
`private.creation_close_plan(uuid, text)`. Undo, in this order:
`select cron.unschedule(jobid) from cron.job where jobname = 'soty-creation-videos-silent';` —
with the job gone nothing is closed for silence any more, and launches and quick catalogs wait for
their computer up to a week as before (20261230670000). The rest may stay; to remove it, take
`pg_get_functiondef` of the two seamed functions, cut the `'retry', … ,` key and the
`if v_row_state = 'failed' and exists (… creation_retry_keep …) then return null; end if;` block,
run each as `create or replace`, then drop the six functions and the column. Launches already
stopped stay `interrupted` with AGENT_REQUIRED and can be retried; quick-catalog rows already
stopped stay `failed`, and without `retry_quick_catalog_row` they are started over as a new batch.

## 20261231940000 — a stale scheduled publication is published again by itself (catalog-flow 2.6)

Adds two columns to `private.catalog_video_publication_jobs` (`stale_retries smallint not null
default 0`, 0–3; `stale_retried_at timestamptz`), `private.retry_stale_catalog_publications(integer)`
(no grants) and the cron job `soty-catalog-stale-publication-retry` (every 10 min), and patches two
fragments of `private.settle_catalog_stuck_shapes(integer)`: the day a job is given counts from its
last self-retry too (`coalesce(j.stale_retried_at,j.created_at)` in the `greatest(...)`), and the
line `and not exists(select 1 from private.catalog_publication_cell_writes w where w.job_id=j.id)`
is replaced by a comment, so a prepared job nobody dispatched is closed like any other. Undo:
`select cron.unschedule(jobid) from cron.job where jobname='soty-catalog-stale-publication-retry';`,
`drop function private.retry_stale_catalog_publications(integer);`, and restore the two fragments of
the sweep (remove `,coalesce(j.stale_retried_at,j.created_at)`; put the `not exists` line back) as
`create or replace`. The columns may stay; nothing else reads them. Jobs already sent back are
ordinary `retry_wait` jobs.

## 20261231941000 — a reconciliation nobody can confirm ends after a day

Adds `readback_checks integer not null default 0` to `private.catalog_update_reconciliations`,
replaces `public.service_claim_catalog_reconciliations_v2(integer)` (same signature, grants and
rows; it also counts `readback_checks`), adds `private.close_overdue_catalog_reconciliations(integer)`
(no grants) and the cron job `soty-catalog-overdue-reconciliations` (every 10 min). A legacy
reconciliation (no publication job) older than 24 h with at least 12 readbacks and no live lease
is deleted, its round's attempt ends `failed` / `PROCESS_RESULT_UNCERTAIN`, and the item is freed
(`reconciliation_required=false`, `round_due_at=null`). Undo: unschedule the cron job, drop the
function, and run 20261231910000's body of the v2 claim as `create or replace`. The column may
stay. Rounds already closed stay closed (their next round has run since).

## 20261231941500 — `unchanged` replays a round after a failed round's pauses

Patches one fragment of `private.catalog_image_resolve_reconciliation_v1(uuid,uuid,text,text)`
(the legacy resolve; signature and grants unchanged): on `unchanged` the item keeps its `attempts`
and `next_attempt_at` is now + 0 s / 1 min / 5 min / 15 min for attempts ≤1 / 2 / 3 / more,
instead of now with `attempts = 0`. Undo: put back
`set reconciliation_required = false, next_attempt_at = clock_timestamp(),` / `attempts = 0`
(20261203110000) in place of the marked fragment and run the body as `create or replace`.

## 20261231941600 — a Drive round handed back by a tick without Drive is handed back an hour at most

Adds `drive_handback_round timestamptz` and `drive_handbacks smallint not null default 0` to
`public.team_catalog_updater_items` and `public.service_hand_back_catalog_update(uuid,text,timestamptz,integer)`
(service_role). Undo: `drop function public.service_hand_back_catalog_update(uuid,text,timestamptz,integer);`
after an edge function that defers with `service_defer_catalog_update` is deployed; the columns
may stay.

## 20261231942000 — a delivered readback is settled whatever the pictures' readiness now

Patches `private.publication_legacy_resolve_catalog_reconciliation(uuid,uuid,text,text)` (three
fragments: on `delivered` it sets the transaction-local `soty.catalog_readback_delivered` to the
catalog id; a refusal of `validate_uses_v3` or `validate_rows_v2` with a code `GLOBAL_IMAGE_*`,
`IMAGE_*` or `CATALOG_IMAGE_*` is a warning, not an error; a failing `finalize_uses_v3` is a
warning) and `private.nonvideo_legacy_complete_catalog_update(uuid,text,integer,uuid,integer,jsonb)`
(one fragment: it skips `validate_rows_v2` while that setting names the catalog) and
`public.service_complete_catalog_update(uuid,text,integer,uuid,integer,jsonb)` (one fragment, the
same condition in its native non-video branch of a video round). Signatures and grants unchanged.
Undo: run 20261217110000's version of the resolve (20261206152000's body with `_v3` names),
20261206152000's body of the image completion wrapper and 20261207177000's body of the public
completion as `create or replace`. Rounds settled meanwhile keep their result.

## 20261231942100 — a delivered readback marks pictures it did not check again

Patches five fragments of `private.publication_legacy_resolve_catalog_reconciliation(uuid,uuid,text,text)`
(signature and grants unchanged): when one of the picture checks 20261231942000 turned into a
warning refused, the settled round's attempt gets `_picturesUnverified: true` in
`actual_changes`. Undo: run the resolve as 20261231942000 left it (`create or replace`, without
the `unverified` variable and its update). The marks already written may stay: nothing but
analytics reads them.

## 20261231943000 — a pool of refused pictures fails the variation; a cancelled set frees its leases

Adds the nullable column `private.space_catalog_variants.failure_code` (with the check
`space_catalog_variants_failure_code_check`), `public.service_fail_space_catalog_variant_job(uuid,
uuid, bytea, text)`, `private.space_catalog_variant_set_canceled_releases()` with the trigger
`space_catalog_variant_sets_canceled_releases` on `private.space_catalog_variant_sets`, and
`public.restitch_pool_refused(uuid, text, text, jsonb)`; patches one fragment of
`private.close_catalog_r2_round_sets()` (marker `20261231943000`: the failed variation's own
`failure_code` before its run's error code, `left join` on the run). On apply, leases held by
variations of cancelled sets with no run working are released. Undo: deploy the space-storage
function of the previous release first (it calls the new service function and falls back to the
hour-long hold when it is missing), then restore the fragment as 20261231880000 wrote it and run the
body as `create or replace`, `drop trigger space_catalog_variant_sets_canceled_releases on
private.space_catalog_variant_sets`, and drop the three functions. The column may stay (nothing
else reads it); dropping it is a `-- soty:cleanup` migration. Not advised: a pool whose every
picture the computer refused holds the round's variations for an hour a time again, and the round
ends «partial» after half an hour with no reason. Variations already failed this way stay failed
(attempt 3); released leases stay released.

## 20261231945000 — a preparation record is kept only when it describes its own video

Adds the trigger function `private.restitch_prep_describes_material()` and the trigger
`restitch_prep_describes_material` (before insert, before update of `source_profile` or
`drive_version`) on `public.team_material_restitch_prep`: a row whose profile names another byte
count than its material has (the committed R2 object, else `team_materials.size_bytes`) is not
written, and a warning `RESTITCH_PREP_OTHER_FILE` names the material. Rows without a profile,
profiles without `sizeBytes` and materials of unknown size are written as before. No row is
changed or removed by the migration. Undo:
`drop trigger restitch_prep_describes_material on public.team_material_restitch_prep;` then
`drop function private.restitch_prep_describes_material();`. Not advised while agents before
1.8.2 are installed: two of their re-stitches running at once again store one video's profile as
another's, and every background re-stitch of that video then fails (STITCH_AUDIO_MISMATCH) or
hangs. Records written while the trigger was on stay valid.

## 20261231948000 — a run that failed on the computer is reported, not left open

Patches one fragment of `private.service_team_recovery_before_automatic(text,bytea,jsonb)` (the
`report_failure` step of a settle, marked `20261231948000`): beside the three picture codes it takes
the failures of the run itself (RECOVERY_RUN_FAILURE_CODES of `packages/shared/src/team/recovery.ts`),
and one of those that `public.team_error_codes` does not hold closes the run as `PROCESS_FAILED`
(the three picture codes are written as before). Every
guard of the report is unchanged. Undo, after team-recovery is back on the build that sends only the
three picture codes (otherwise it answers `DRIVE_UNAVAILABLE` for the others): replace the fragment
from the marker line to the `end if;` that follows `code:='PROCESS_FAILED';` with the original three
lines

```sql
 if code is null or code not in ('RESTITCH_SCREEN_FETCH_FAILED','RESTITCH_SCREEN_UNAVAILABLE','RESTITCH_SCREEN_UNSUPPORTED') then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
```

and run the body as `create or replace`. A computer of the build that reports those failures then
gets `INVALID_INPUT` for them and settles the job without the code, as it does on any server from
before this migration; runs already closed stay closed.

## 20261231949000 — the picture pool proves its serving on every tick; one failed probe run is no longer a strike

Adds `private.catalog_global_images.probe_failures` (smallint, default 0) and patches four fragments
of `public.service_catalog_global_work(text,text,jsonb)` and one of
`private.invoke_catalog_global_images_worker()`: candidates when serving is older than 15 s (was
60 s) or a picture has a failed run; a ready picture with one failed run is probed first; a success
sets `probe_failures=0` and the next probe in 25 s (was 60 s); a failed run of a ready picture with a
valid content proof keeps it ready (`probe_failures=1`, next probe in 10 s), a second in a row sets
it unknown as before; the worker call times out after 10 s (was 65 s). Undo: replace each fragment
back (`interval '15 seconds' or z.probe_failures>0` → `interval '60 seconds'`; drop the
`(z.state='ready' and z.probe_failures>0) desc,` order term; `probe_failures=0,` and
`interval '25 seconds'` → `interval '60 seconds'` in the success update; the failure update back to
`set state='unknown',next_probe_at=clock_timestamp()+interval '1 minute' where id=i.id`;
`timeout_milliseconds:=10000` → `65000`) and run each body as `create or replace`. The column can
stay: nothing else reads it. Not advised: serving is then proven every 80–100 s against a 120 s
window again, and one passing network fault refuses every catalog holding a picture.

## 20261231949100 — a catalog Launch waits for the picture pool instead of stopping

Adds `public.team_launch_generations.pool_waits` (smallint, default 0), the trigger
`launch_generation_retry_resets_pool_waits` (resets it when `attempt_no` changes) with
`private.reset_launch_pool_waits()`, the function
`public.service_wait_launch_generation_for_images(uuid,uuid,uuid,text,text,text)` (service_role),
and patches one fragment of `public.service_list_launch_catalog_recovery(integer)`: a generation
with `pool_waits between 1 and 20` and code GLOBAL_IMAGE_READINESS_UNKNOWN or
GLOBAL_IMAGE_ALLOCATION_UNKNOWN is taken up again. Undo: remove the added
`or (g.pool_waits between 1 and 20 and g.safe_error_code in(...))` term and run the body as
`create or replace`; drop the trigger, then the two functions (the drive-ops edge falls back to
`service_interrupt_launch_generation` when the wait is missing). The column can stay. Deploy order:
database, then the drive-ops edge, then the web.

## 20261231960000 — a member's own catalog name template

Adds `private.personal_catalog_name_template(jsonb)` (the same validator as the space's catalog
template, plus an 8 KiB cap), redefines `public.service_accept_launch_generation_before_video` (the
body of 20261226510000 plus the own template: checked before admission, frozen into
`private.launch_name_template_snapshots.catalog` in place of the space's, and a snapshot written for
a space without saved templates when one is sent) and patches three fragments of
`public.service_admit_quick_catalogs(uuid,uuid,uuid,jsonb)` (marked `20261231960000`: the check, the
key dropped from the stored request, `coalesce(..., t.catalog)` in the name snapshot). Undo: run the
`before_video` body of 20261226510000 as `create or replace`; in the quick catalog body put back
`'catalog', t.catalog,`, `private.catalog_request_capped(request, private.catalog_product_cap(p_team)) || jsonb_build_object('nameSnapshot', jsonb_build_object(`
and remove the three lines of the check; then drop the function. Snapshots and rows already written
keep the own template they were made with; nothing else reads the key.

## 20261231970000 — a held video link is said in the catalog manager's row

Patches three fragments of `private.catalog_registry_video_publication(uuid,uuid)` (marked
`20261231970000`): `waiting_for_videos` is false for a held policy; the job join also takes the
current job of a held policy (`j.state = 'held'`, same revision); the filter also passes a held
policy whose target `catalog_publication_target_observation` does not call `unavailable`. Other
answers are unchanged. md5 of `pg_get_functiondef` before: `d9a23d6e4368aad3151bacd9fb5eac18`, after:
`1463c5eca1a651f11d5d1177c0055522` (replay of the full chain on a disposable database, 2026-12-10;
production's body was not readable from the read-only role). Undo: put back the three original fragments —
`'waiting_for_videos', coalesce(`, `and j.state not in ('published', 'superseded', 'held')` and
`and (p.mode = 'scheduled' or j.state in ('blocked', 'unknown'))` — and run the body as
`create or replace`, or re-run section 4 of `20261224230000`. Not advised: a held link is then
again invisible in the manager. The web reads the held row as it reads any timeless row; an older
web shows nothing for it.

## 20261231990000 — a scheduled round of an R2 catalog re-stitches as a person's round does

Applies after 20261231880000 (hotfix) and 20261231931000..20261231934700
(fix/catalog-round-sweeper); it stops with `MIGRATION_ORDER` without them. Adds one nullable
column, `private.space_catalog_variant_sets.round_kept_at`, and twelve functions:
`private.catalog_r2_round_awaits_sets(uuid)`, `catalog_r2_round_beat(uuid)`,
`catalog_r2_round_member(uuid)`, `catalog_r2_round_computer_seen(uuid)`,
`catalog_r2_round_set_verdict(uuid)`, `cancel_catalog_r2_round_sets(uuid)`,
`catalog_r2_round_set_kept(uuid)`, `defer_catalog_r2_round(uuid,text,timestamptz,boolean)`,
`defer_catalog_r2_round_videos(integer)`, `note_catalog_r2_round_video_kept(uuid)`,
`open_catalog_r2_round_sets(uuid)`, `note_held_catalog_r2_rounds()`. Patches one anchored fragment
in each of ten functions; every added fragment carries the mark `20261231990000`:

- `private.catalog_r2_round_sets_wanted(uuid)` and `private.catalog_r2_spare_takes_video(uuid)`:
  the line `and attempt.trigger_kind in ('manual', 'retry')` is gone (in the first, the lines about
  `_videoDeferredAt` and a held policy stand in its place);
- `private.catalog_r2_round_actor(uuid)`: the two-hour silence limit after the `private.can` line;
- `private.claim_catalog_updater_items(text,integer,integer)`: the line
  `and not private.catalog_r2_round_awaits_sets(item.catalog_material_id)`;
- `private.close_catalog_r2_round_sets()`: a set whose round is over is passed over while
  `catalog_r2_round_set_kept` says so;
- `private.defer_catalog_round_videos(integer)`: the guarded call of
  `defer_catalog_r2_round_videos` before `return done;`;
- `private.queue_catalog_r2_round_sets(uuid)`: the call of `note_catalog_r2_round_video_kept`;
- `public.service_claim_catalog_updater_items(text,integer,integer)`: the statement
  `select private.note_held_catalog_r2_rounds();`;
- `public.service_open_catalog_updater_rounds()`: the call of `open_catalog_r2_round_sets`;
- `private.catalog_video_kept_note(uuid,uuid)`: the R2 alternative inside the `coalesce`.

It may be applied again at any time, also after 20261231991000–20261231995000: none of them
redefines a function it creates.

Undo, in this order (the reverse of the dependencies), after 20261231995000..20261231991000 are
undone: in each of the ten functions put the original fragment back and run the body as
`create or replace` — for the two predicates restore
`and attempt.trigger_kind in ('manual', 'retry')` in place of the marked lines; in
`close_catalog_r2_round_sets` the condition is again
`or private.catalog_open_round_started_at(variant_set.round_catalog_id) is null)`; for the other
seven delete the marked lines (in `catalog_video_kept_note` the `coalesce` ends again with
`where n.attempt_id = a.attempt_id), false) then`). Then drop the twelve functions. The column may
stay (nothing else reads it); a set left with `round_kept_at` and no round open is cancelled by
the next pass of 20261231880000. Not advised: a scheduled round of an R2 catalog with a
publication policy then keeps its video on every run («partial», `videoReplaced = false`), as
before. The keys `_videoDeferredAt`, `_videoKeptReason` and `_computerSeenAt` already written to
`team_catalog_update_attempts.actual_changes` stay and are read as before by
`catalog_video_kept_note`.

## 20261231991000 — an R2 catalog of several video creatives adds products with its re-stitches

Applies after 20261231990000; it stops with `MIGRATION_ORDER` without it. Adds
`private.catalog_grows_several_creatives(uuid,boolean)` and
`private.claimed_catalog_r2_round_grows(uuid,boolean)`; redefines nothing. Turns `grow_products` off in the
profiles of R2 catalogs of several videos whose re-stitching is off (a data change: no round could
serve that flag). Patches anchored fragments, each marked `20261231991000`:

- `public.patch_team_catalog_update_profile(uuid,uuid,bigint,jsonb)`, two fragments: the refusal of
  `growProducts` for several creatives (now only when `catalog_grows_several_creatives` says no),
  and the `grow_products = …` line of the update (off when re-stitching goes off);
- `private.catalog_r2_round_sets_wanted(uuid)`: the one-creative limit of 20261231840000 is gone;
- `public.service_claim_catalog_updater_items(text,integer,integer)`: the `grow_products` column
  goes through `claimed_catalog_r2_round_grows`.

Undo, in this order: turn «add products» off where the old rule forbids it
(`update public.team_catalog_update_profiles set grow_products = false where grow_products and private.catalog_multi_creative_kind(catalog_material_id) is not null;`),
put the four original fragments back and run each body as `create or replace` (in the profile
function `or p_patch->'growProducts' = 'true'::jsonb` ends the first line again and the update line
is the single `grow_products = coalesce((p_patch ->> 'growProducts')::boolean, profile.grow_products),`;
in `catalog_r2_round_sets_wanted` the two lines of 20261231840000 come back:
`and (not coalesce((attempt.profile_snapshot ->> 'growProducts')::boolean, profile.grow_products, false)`
`or (select count(*) from private.catalog_r2_round_segments(p_catalog)) = 1))`; in the claim the
column is again the bare
`coalesce((attempt.profile_snapshot ->> 'growProducts')::boolean, profile.grow_products),`), then
drop the two added functions. The catalog-updater edge
of the same commit must go back first or with it: alone it would only refuse to grow such a
catalog (MULTI_CREATIVE_UNSUPPORTED), as before. Products already added stay; their catalogs read
as blocks of creatives as before. The flags turned off by the data change are not turned back on:
which ones were on is not recorded, and the old rule forbade them anyway.

## 20261231992000 — a scheduled round of an R2 catalog is written although its re-stitch failed

Applies after 20261231990000; it stops with `MIGRATION_ORDER` without it. Adds
`private.defer_failed_catalog_r2_round(uuid,text)` and patches one anchored fragment of
`private.close_catalog_r2_round_sets()`, marked `20261231992000`: the branch for a round the
schedule opened, before the branch that ends the round `failed`.

Undo: in `close_catalog_r2_round_sets` delete the marked branch so that the condition starts again
with `if v_failed and v_attempt is not null` followed by the `started_at` comparison, run the body
as `create or replace`, then drop the added function. A scheduled round whose own set has a
variation out of tries then ends `failed` again, at every slot. The key `_restitchFailedAt`
already written to `actual_changes` stays; only 20261231994000 reads it.

## 20261231993000 — the re-stitches an R2 catalog no longer uses go to the trash

Applies after 20261231830000; it stops with `MIGRATION_ORDER` without it. Adds
`private.trash_catalog_variant_set_outputs(uuid)`,
`private.try_trash_catalog_variant_set_outputs(uuid)`, the trigger function
`private.space_catalog_variant_set_left()` with the trigger
`space_catalog_variant_sets_left_trash` on `private.space_catalog_variant_sets`, and patches one
anchored fragment of `private.space_catalog_variant_finalized(uuid,uuid)`, marked `20261231993000`.
For a cancelled set a round asked for, the trash function first gives up the round's claim on the
public copies of what the set made (rows of `private.catalog_video_r2_uses`, unless a swap being
written lists the video); a copy nobody uses then retires after its grace window, by the trigger
that table always had.

Undo: `drop trigger space_catalog_variant_sets_left_trash on private.space_catalog_variant_sets;`,
delete the marked lines from `space_catalog_variant_finalized` and run its body as
`create or replace`, then drop the three functions. Replaced and cancelled re-stitches then stay
as files of the space again, and a cancelled set's claims on public copies stay until the
catalog's next swap, as before. No file is deleted by this migration, so nothing has to be brought
back: a file it moved is in the trash of its space and can be restored there for 30 days
(`lifecycle = 'trashed'`, the ordinary trash). The public copies it released belonged to videos no
table was ever given: a cancelled set is not written.

## 20261231994000 — a scheduled round re-stitches at most once in 24 hours, and only on a change

Applies after 20261231991000 and 20261231992000; it stops with `MIGRATION_ORDER` without them.
Adds the column `private.catalog_video_r2_config.scheduled_restitch_interval`
(`interval not null default '24 hours'`), the partial index
`public.team_catalog_update_attempts_restitched`, and six functions:
`private.catalog_scheduled_restitch_interval()`, `catalog_restitch_basis(uuid)`,
`catalog_last_restitch(uuid,timestamptz)`, `scheduled_restitch_stays(uuid,text)`,
`settle_catalog_restitch(uuid)`, `settle_scheduled_catalog_restitches()`. Patches one anchored
fragment in each of three functions, marked `20261231994000`:

- `private.queue_catalog_r2_round_sets(uuid)`: the guarded call of `settle_catalog_restitch` after
  the first line;
- `private.catalog_r2_spare_takes_video(uuid)`: not a scheduled round with `_videoDeferredAt`;
- `public.service_claim_catalog_updater_items(text,integer,integer)`: the statement
  `select private.settle_scheduled_catalog_restitches();` before the held note of 20261231990000.

To change the interval no rollback is needed:
`update private.catalog_video_r2_config set scheduled_restitch_interval = interval '12 hours' where singleton;`
(`interval '0'` lifts rule (a); rule (b), «nothing changed», stays).

Undo: delete the marked lines from the three functions and run each body as `create or replace`,
drop the six functions and the index. The column may stay. Scheduled rounds then re-stitch at
every slot again (20261231990000). The keys `_restitchBasis`, and `_videoKeptReason` with
`RESTITCH_INTERVAL` or `RESTITCH_UNCHANGED`, already written to `actual_changes` stay and are read
by nothing else.

## 20261231995000 — a person's re-stitches first; the safety net and the computer of a scheduled round

Applies after 20261231990000; it stops with `MIGRATION_ORDER` without it. Adds the partial index
`public.team_catalog_update_attempts_by_hand` and patches one anchored fragment in each of three
functions, marked `20261231995000`:

- `public.service_claim_space_catalog_variant(uuid,uuid,bytea,integer)`: the `order by` of the
  pick (a person's round before the schedule's);
- `private.recovery_safety_net()`: the line
  `and not private.catalog_r2_round_awaits_sets(i.catalog_material_id)` in the second probe;
- `private.catalog_r2_round_actor(uuid)`: one key of the `order by` before the first.

Undo: in the claim the pick is ordered again by the single line
`order by s2.round_catalog_id is not null, s2.created_at, s2.id, v2.ordinal -- 20261231830000: creations first`;
delete the marked lines from the other two; run each body as `create or replace`; drop the index.
Independent of the other migrations of this group except 20261231990000.

## 20261231971000 — a quick catalog stopped for silence is shown as made once its creation finishes

Adds `private.settle_late_registered_quick_rows(uuid)`, the trigger
`catalog_registered_settles_stopped_quick_row` on `private.catalog_generation_intents` (after the
state becomes `registered`) and the cron job `soty-quick-late-registered` (every two minutes).
They move a quick-catalog row that stands `failed`/`AGENT_REQUIRED` under a `no_computer` closure to
`ready` with the catalog its creation registered; no other row and no other table is written.
Undo: `drop trigger catalog_registered_settles_stopped_quick_row on private.catalog_generation_intents;`,
`select cron.unschedule('soty-quick-late-registered');`, then drop the two functions. Rows already
moved to `ready` keep their catalog (it exists); putting them back to `failed` would show a made
catalog as a failure again and is not advised.

## 20261231980000 — a launch editor can ask whether another person saved its settings meanwhile

Adds one read-only function, `public.get_launch_draft_other_writers(uuid,uuid,text)`, executable by
`authenticated` only. It reads `public.team_launch_requests` ('draft-save' rows of the launch after
the given version, by an actor other than the caller) and returns `{others: boolean}`; it writes no
rows and changes no other function. Undo:
`drop function public.get_launch_draft_other_writers(uuid,uuid,text);`. A web build that calls it
treats a missing function as «no one else» and keeps saving, without the one-line field note.

## 20261231920000 — Vady: the detector's tables, its pass, statuses and read-only views

Adds `private.vady_classes`, `public.vady_findings`, `public.vady_finding_subjects`,
`private.vady_events`, `private.vady_runs`, `private.vady_settings` (all under forced row security,
no policy, no grant), the functions `private.vady_fingerprint`, `vady_apply`, `vady_heal_class`,
`vady_run_checks`, `vady_mark_notified`, `vady_set_status`, the view
`private.vady_pending_notifications` and the SELECT-only views `public.analytics_vady_findings`,
`_finding_subjects`, `_events`, `_runs`, `_classes` (granted to `wishly_analytics_ro` alone). Nothing
that existed is changed and no product code reads any of it, so there is nothing to undo for the
product. To stop the detector, unschedule the two jobs of 20261231921000; the tables may stay.
Removing it altogether (only after 20261231922000 and 20261231921000 are undone): drop the five
`analytics_vady_*` views, `private.vady_pending_notifications`, the six functions, then the tables
`vady_finding_subjects`, `vady_events`, `vady_findings`, `vady_runs`, `vady_settings`,
`vady_classes` in that order. Findings, statuses and the journal are lost with them; the
attachment-cleanup inventory (`private.task_cleanup_coverage_verified()`) stays true either way.

## 20261231921000 — Vady: the heartbeat and the two scheduled jobs

Adds `private.vady_heartbeat()` and schedules `soty-vady-checks` (every 5 minutes,
`private.vady_run_checks()` under a 30 s statement timeout) and `soty-vady-heartbeat` (every 15
minutes). Undo: `select cron.unschedule('soty-vady-checks'); select cron.unschedule('soty-vady-heartbeat');`
then `drop function private.vady_heartbeat();`. With the jobs gone nothing writes to the Vady
tables; what they hold stays readable. A pass that is running when its job is unscheduled ends on
its own within its timeout.

## 20261231922000 — Vady: the class catalog.r2_reconciliation_stuck

Adds `private.vady_check_catalog_r2_reconciliation_stuck()` (reads
`team_catalog_updater_items`, `teams`, `catalog_update_reconciliations`, `team_product_catalogs`,
`team_catalog_update_attempts`; writes nothing) and its row in `private.vady_classes`. To silence
the class without removing it: `update private.vady_classes set enabled = false where class =
'catalog.r2_reconciliation_stuck';` — its open finding stays as it was. Undo: delete the class's
findings (`delete from public.vady_findings where class = 'catalog.r2_reconciliation_stuck';`),
then the row in `private.vady_classes`, then drop the function. No catalog, round or
reconciliation row is touched by the check or by its removal.

## 20261231923000 — Vady: the catalog watchdog's round checks (C01–C05, C12, C17)

Adds `private.vady_catalog_live`, `private.vady_key`, `private.vady_catalog_failure_tails`,
`private.vady_catalog_video_stale` and six checks — `vady_check_catalog_attempt_stuck`,
`_schedule_not_opened`, `_schedule_slots_missed`, `_no_recent_success`, `_consecutive_failures`,
`_video_not_refreshed` — with their six rows in `private.vady_classes`. They only read
(`team_catalog_updater_items`, `team_catalog_update_attempts`, `team_product_catalogs`,
`team_catalog_update_profiles`, `team_materials`, `catalog_restitch_jobs`, `catalog_settings_journal`).
To silence a class: `update private.vady_classes set enabled = false where class = '<class>';`.
Undo (after 924000–927000, which use `vady_catalog_live` and `vady_key`): delete the classes'
findings (`delete from public.vady_findings where class in (…)`), their rows in `vady_classes`,
then drop the ten functions. No product row is touched by the checks or by their removal.

## 20261231924000 — Vady: links, videos and the desktop's work (C07–C09)

Adds `private.vady_check_catalog_publication_overdue`, `_video_work_unfinished`,
`_agent_work_waiting` and the classes `catalog.publication_overdue`, `catalog.video_work_unfinished`,
`catalog.agent_work_waiting`. Read-only (publication policies and jobs, video sets, round video
requests, video replacements, R2 copies, restitch jobs, recovery delegations; the claim blockers
only for the catalogs reported). Undo: delete the three classes' findings, their rows, drop the
three functions.

## 20261231925000 — Vady: the other background queues (C06, C10, C11, C13, C14)

Adds `private.vady_fingerprint_key` and `vady_check_catalog_retry_storm`, `_creation_stuck`,
`_creation_failed`, `_new_error_fingerprint`, `_sync_stuck`, `_trash_operation_stuck` with their six
classes. They read the analytics projections of those queues and `public.analytics_events`, and
write nothing. Undo: delete the six classes' findings, their rows, drop the seven functions.

## 20261231926000 — Vady: a schedule on a trashed catalog (C15); C16 joined into the first class

Adds `private.vady_check_catalog_trashed_but_scheduled` and its class, replaces the body of
`private.vady_check_catalog_r2_reconciliation_stuck` (R2 cause and threshold unchanged; Drive
catalogs parked over 30 minutes become the cause `drive_reconciliation`) and the class's title.
Undo: delete the findings of `catalog.trashed_but_scheduled` and its row, drop its function;
restore the 20261231922000 body of the reconciliation check and its title, then
`delete from public.vady_findings where class = 'catalog.r2_reconciliation_stuck' and cause_key =
'drive_reconciliation';`.

## 20261231927000 — Vady: space.background_status_mismatch

Adds `private.vady_check_space_background_status_mismatch` and its class: an R2 space whose desktop
reported needs_agent_setup / AUTH_REQUIRED for 30+ minutes while it has live schedules and no
other working delegation. Reads `team_recovery_delegations`, `teams`, the schedule items and
profiles; writes nothing. Undo: delete the class's findings, its row, drop the function.

## 20261231928000 — Vady: the catalog updater's tick that answers 200 and skips work

Adds `private.vady_catalog_updater_ticks`, `private.vady_catalog_updater_tick_state` and the checks
`vady_check_catalog_updater_tick_degraded` / `_drive_down` with their two classes. They read
`net._http_response` of the last 30 minutes (nothing where pg_net is absent) and write nothing.
Undo: delete the two classes' findings, their rows in `private.vady_classes`, drop the four
functions.

## 20261231928500 — Vady: catalog.restitch_prep_mismatch

Adds `private.vady_check_catalog_restitch_prep_mismatch` and its class: preparation records whose
profile size is not the material's own, and spaces whose desktops keep journaling
`restitch_prep_rejected`. Reads `team_material_restitch_prep`, `team_materials`, `space_objects`,
`team_recovery_delegations` and `agent_journal_records` (by installation and time); writes nothing.
Undo: delete the class's findings, its row in `private.vady_classes`, drop the function.

## 20261231929100 — Vady phase 2: the written report and the wake-up of /vady/tick

Adds `private.vady_tick_candidates`, `_budget`, `_drill`, `_drill_catalog_attempts`,
`_drill_catalog_r2_reconciliation_stuck`, `_drill_catalog_consecutive_failures`,
`_drill_catalog_attempt_stuck`, `_packet`, `_record_attempt`, `_save_report`, `_tick_begin`,
`_tick_end`, `_endpoint`, `_invoke_tick`, `_run_pass` and the service-key doors
`public.service_vady_tick_begin`, `_tick_end`, `_packet`, `_record_attempt`, `_save_report`; points
the cron job `soty-vady-checks` at `private.vady_run_pass()`. Journal kinds `report_attempt`,
`report`, `tick_begin`, `tick_end`, `budget_exhausted` are new rows in `private.vady_events`; no
column or table changes. Undo: reschedule the job with `select private.vady_run_checks()` (same
`set statement_timeout = '30s'` prefix, `*/5 * * * *`), drop the twenty functions above, optionally
`delete from private.vady_events where kind in ('report_attempt','report','tick_begin','tick_end','budget_exhausted')`
and clear `owner_line, report_md, report_json, report_model, report_hash, report_at` of the findings.

## 20261231929200 — Vady phase 3: the owner's chat, sending and the agent's door

Adds the columns `public.vady_findings.notify_claimed_at` and `private.vady_settings.test_requested_at`,
`test_claimed_at`, `budget_claimed_at`; the functions `private.vady_connect_begin`, `_connect_redeem`,
`_message`, `_deliverable`, `_budget_notice_due`, `_delivery_due`, `_claim_delivery`,
`_delivery_done`, `_owner_action`, `_agent`, `_heartbeat_pass` and the service-key doors
`public.service_vady_connect_begin`, `_connect_redeem`, `_claim_delivery`, `_delivery_done`,
`_owner_action`, `_agent`. Replaces `private.vady_invoke_tick` (wakes the function for a message
alone) and `private.vady_set_status` («later» asked again after it ran out postpones again), and
points the cron job `soty-vady-heartbeat` at `private.vady_heartbeat_pass()`. Journal kinds
`telegram_connected`, `test_sent`, `budget_notified` are new rows.

To stop messages without removing anything: `update private.vady_settings set tg_chat_id = null;`
(and `agent_token_sha256 = null` to shut the agents' door). Undo: redeploy the edge function of
phase 2; reschedule the heartbeat with `set statement_timeout = '15s'; select private.vady_heartbeat()`;
restore `vady_invoke_tick` from 20261231929100 and `vady_set_status` from 20261231920000; drop the
seventeen functions and the four columns. The webhook is removed by revoking the bot's token in
@BotFather.

## 20261231929300 — Vady phase 3: the admin screen's calls

Adds `private.vady_admin_row` and `public.admin_vady_findings`, `admin_vady_finding`,
`admin_vady_set_status`, `admin_vady_state`, `admin_vady_send_test` (each checks
`public.is_admin()`; `authenticated` alone may execute). Undo: drop the six functions, after the
web build that calls them is gone. Nothing else is touched.

## 20261231929400 — Vady phase 4a: the daily and weekly summaries, quiet closing

Adds `private.vady_digests` and `private.vady_close_quiet`, `_digest_slots`, `_digest_data`,
`_digest_settle`, `_digest_due`, `_claim_digests`, `_digest_done`, with the service-key doors
`public.service_vady_claim_digests` and `_digest_done`. Replaces `private.vady_delivery_due` and
`private.vady_invoke_tick` (the pass now also closes quietly, opens the summary slots and wakes the
function while one is unsent) and adds the journal kinds `quiet_closed` and `digest_sent` to
`public.analytics_vady_events`. No finding's status or text is changed.

To stop the summaries alone without removing anything: `create or replace function
private.vady_digest_slots(p_now timestamptz) returns table(kind text, period date) language sql
stable security definer set search_path = '' as 'select null::text, null::date where false';`.
Undo, in this order: redeploy the previous `vady` edge function (the newer one only logs
`vady digest claim failed` when the doors are gone); restore `vady_delivery_due` and
`vady_invoke_tick` from 20261231929200 and the view from 20261231920000 (drop and create it, with
its revoke and grant); drop the two service doors, the seven functions and the table; optionally
`delete from private.vady_events where kind in ('quiet_closed','digest_sent');`.

## 20261231929700 — Vady: thresholds under the catalog lane's self-healing

Adds `private.vady_waiting` and `private.vady_ripe`, `vady_self_heals`, `vady_round_healing`, and
replaces eight checks: `vady_check_catalog_attempt_stuck`, `_schedule_not_opened`,
`_schedule_slots_missed`, `_no_recent_success` (20261231923000), `_publication_overdue`,
`_video_work_unfinished`, `_agent_work_waiting` (924000) and `_trashed_but_scheduled` (926000); the
publication and trash checks are now `volatile` plpgsql. It retitles `catalog.attempt_stuck`. No
product table is read differently by the product, none is written. Without the catalog-flow
mechanisms the checks behave as before, so removing it is needed only to go back to the old
thresholds while those mechanisms are there. Undo: re-run the eight function bodies from
20261231923000, 924000 and 926000 as `create or replace function` (the replacement restores
`stable` and `language sql`), restore the title
(`update private.vady_classes set title_uk = 'Оновлення каталогу висить понад 2 год і не закривається'
where class = 'catalog.attempt_stuck';`), then drop `vady_round_healing`, `vady_ripe`,
`vady_self_heals` and `vady_waiting`.

## 20261231929750 — Vady: catalog.creation_closed_while_agent_working

Adds `private.vady_check_catalog_creation_closed_while_agent_working` and its class. It only reads
(closures of 20261231935000 if the table is there, variant sets, the agent journal). To silence:
`update private.vady_classes set enabled = false where class =
'catalog.creation_closed_while_agent_working';`. Undo: delete the class's findings, its row in
`private.vady_classes`, drop the function, redeploy the `vady` function without its dossier.

## 20261231929000 — the read-only analytics role can read the three views it was granted

Adds `grant execute` to `wishly_analytics_ro` on `private.space_capacity_bytes(uuid)` (read by
`analytics_space_storage`) and `private.catalog_video_r2_size_bucket(bigint)` (read by
`analytics_catalog_video_r2_copies`), and makes `private.catalog_creative_diagnostics_v1(jsonb)`
(read by `analytics_catalog_generations`) `security definer`: its body calls
`private.catalog_diagnostic_int_v1`, which the reader could not resolve without USAGE on schema
private. The function is immutable, reads no table, keeps `search_path = ''`, is revoked from
PUBLIC, anon and authenticated, and only this view calls it. The role gets no USAGE on private.
Undo (not advised: the three views fail for the analytics CLI again):
`alter function private.catalog_creative_diagnostics_v1(jsonb) security invoker;`
`revoke execute on function private.space_capacity_bytes(uuid) from wishly_analytics_ro;`
`revoke execute on function private.catalog_video_r2_size_bucket(bigint) from wishly_analytics_ro;`

## 20270101100000 — a scheduled round may re-stitch at every slot, never two at once

Sets `private.catalog_video_r2_config.scheduled_restitch_interval` to zero (default too, only where it
was still the default 24 hours), redefines `private.catalog_scheduled_restitch_interval()` (fallback
zero) and `private.scheduled_restitch_stays(uuid, text)` (adds `RESTITCH_IN_PROGRESS`; a failed
re-stitch waits at least 90 minutes). Nothing is deleted. Undo: re-run the two function bodies of
20261231994000 as `create or replace function`, then
`alter table private.catalog_video_r2_config alter column scheduled_restitch_interval set default interval '24 hours';`
`update private.catalog_video_r2_config set scheduled_restitch_interval = interval '24 hours' where singleton;`
Attempts that ended with `_videoKeptReason = 'RESTITCH_IN_PROGRESS'` stay as history.

## 20270101200000 — Google-space synchronisation off (1.8.5)

Adds `private.drive_catalog_sync_off()` and `private.drive_catalog_sync_off(uuid)` and re-creates four
functions from their production bodies of 2026-12-12 with marked lines: `public.service_claim_catalog_sync_work`
(returns nothing before it calls `private.claim_catalog_sync_jobs`, so nothing is leased and no queue row
is changed), `public.wake_team_catalog_sync` (false for a space on `storage_backend = 'drive'`),
`public.request_team_catalog_resync(uuid,text)` and `public.request_team_folder_resync(uuid,text,text)`
(one neutral row, nothing queued), `public.get_team_folder_resync_status` ('succeeded' for such a space) and
`private.invoke_catalog_sync_worker` (the line `and not private.drive_catalog_sync_off(connection.team_id)` in its first probe). Nothing is deleted; the cron `wishly-catalog-sync` and `private.invoke_catalog_sync_worker`
are not touched. Jobs in `private.catalog_sync_jobs` keep their state and resume when the claim works again;
their old `next_attempt_at` is in the past, so every pending incremental job is taken at once and the first
read of each space is a full catch-up from its stored cursor.
Undo (a space on Google then syncs again at the next tick): in `wake_team_catalog_sync`, the two resync
functions, the status function and the invoker delete the lines marked `20270101200000` and run the body as `create or replace`; put the claim
function back as
`create or replace function public.service_claim_catalog_sync_work(p_worker text, p_limit integer default 1, p_lease_seconds integer default 180) returns table(job_id uuid, connection_id uuid, phase text, cursor jsonb, folder_queue jsonb, attempts integer, team_id uuid, credential_id uuid, root_folder_id text, root_resource_key text, drive_id text, drive_kind text, job_kind text, lease_epoch bigint, bootstrap_required boolean) language sql security definer set search_path = '' as $$ select j.id, j.connection_id, j.phase, j.cursor, j.folder_queue, j.attempts, c.team_id, c.credential_id, c.root_folder_id, c.root_resource_key, c.drive_id, c.drive_kind, j.job_kind, j.lease_epoch, a.bootstrap_required from private.claim_catalog_sync_jobs(p_worker, p_limit, p_lease_seconds) j join public.team_drive_connections c on c.id = j.connection_id join private.catalog_sync_authority a on a.connection_id = j.connection_id; $$;`
then `drop function private.drive_catalog_sync_off(uuid); drop function private.drive_catalog_sync_off();`.
The production bodies as read are kept in `fleur/drive-sync-off/prod-defs/`. A quicker way to switch it back on
without a migration is not offered on purpose: the setting `soty.drive_catalog_sync` exists for test databases.

## 20261231996920 — Vady: a notification when a finding becomes approved

Adds `private.vady_notify_approved()` and the trigger `vady_findings_notify_approved` on
`public.vady_findings` (after an update of `status`, only when the new status is `approved` and the
old one was another): it calls `pg_notify('vady_approved', <finding id>)`. It changes no row and no
status. Undo: `drop trigger vady_findings_notify_approved on public.vady_findings; drop function
private.vady_notify_approved();`. The local listener (`scripts/vady-listen.mjs`) then hears nothing
and must be stopped (`launchctl bootout`, docs/ANALYTICS_CLI.md).

## 20261231996930 — Vady: the report in Telegram, and a card that follows the work

Adds the column `public.vady_findings.tg_card_status` (backfilled from `status` for findings that
have a Telegram message), `private.vady_report_data`, `vady_report`, `vady_card`, `vady_cards_stale`,
`vady_card_done` and their `public.service_vady_*` doors (service role only), and re-creates
`private.vady_delivery_due` (as 20261231929400 plus «a stale card») and
`public.admin_vady_set_status` (as 20261231929300 plus waking the function after a change). Undo:
re-run those two bodies from 20261231929400 and 20261231929300 as `create or replace function`, then
drop the four `service_vady_*` doors, the five private functions and the column. The edge function
must be redeployed from before this change first: it calls the doors.

## 20261231996000 — Vady: a kept video is not a failure; R2 has no restitch job to blame

Two helpers (`private.vady_neutral_kept_reasons`: RESTITCH_IN_PROGRESS, RESTITCH_UNCHANGED,
RESTITCH_INTERVAL, COMPUTER_SILENT, VIDEO_NOT_READY, PUBLICATION_HELD, RESTITCH_STORAGE_FULL;
`private.vady_round_kept_neutral(result, actual_changes)`, which also requires no
`_restitchFailedAt`) and two `create or replace function` (`private.vady_catalog_failure_tails`,
`private.vady_check_catalog_video_not_refreshed`), same signatures, no table touched. The tail of
attempts no longer counts a `partial` round with `actual_changes._videoKeptReason` in that list,
and counts it as the last success; C17 names the R2
cause `partial:no_video_replacement`. Undo: re-run the two function bodies from
20261231923000 as `create or replace function` (without the `or replace` they are the ones
`create function` made). Findings open under either cause clear and reopen under the other on the
next pass; nothing else needs undoing. After the undo drop `private.vady_round_kept_neutral(text, jsonb)` and `private.vady_neutral_kept_reasons()`.

## 20261231996950 — Vady: Drive spaces are frozen, four classes stop reporting them

Adds `private.vady_drive_space(uuid)` and re-creates the checks of `catalog.creation_stuck`,
`catalog.trash_operation_stuck` (bodies of 20261231925000), `catalog.video_work_unfinished` and
`catalog.agent_work_waiting` (bodies of 20261231929700) with one added condition each. Nothing is
written or deleted. Undo: re-run those four bodies from their migrations as `create or replace
function`, then `drop function private.vady_drive_space(uuid)`. Findings of Drive spaces then
return on the next pass (as new).

## 20261231996960 — Vady: a generation of a trashed video is not a failure

One `create or replace function` (`private.vady_check_catalog_creation_failed`), same signature.
Undo: re-run the body from 20261231925000 as `create or replace function`. A `NOT_FOUND`
generation of a trashed video is then reported again within 24 hours of its last update.

## 20261231996800 — Vady: 14-day retention of its own data

Adds `private.vady_retention(integer, integer, timestamptz)` and the cron job
`soty-vady-retention` (daily, 03:17 UTC). It deletes pass records older than 14 days, findings
cleared for more than 14 days (never open ones, never `approved`, `in_progress` or a running
`later`; their subjects cascade), journal lines without a finding older than 14 days (cost and
budget lines kept until the month before the current one begins; 'installed' and
'telegram_connected' for good) and digests of periods older than 14 days, in batches of 1 000 with
`for update skip locked`, at most 50 batches per table per run. One journal line of kind
`retention` per run holds the counts. A finding that comes back after 14 days opens a NEW finding
(`new`, no `reopened_count`, no memory of `fixed` or `ignored`).
Stop: `select cron.unschedule('soty-vady-retention');`. Undo: that, then
`drop function private.vady_retention(integer, integer, timestamptz);`. Rows already removed are
not restored; they were history only.

## 20261231996900 — Vady: the detector every 10 minutes, the heartbeat every 30

Reschedules `soty-vady-checks` (`*/5` to `*/10`) and `soty-vady-heartbeat` (`*/15` to `*/30`) with
their commands unchanged, and re-creates `private.vady_heartbeat` with `silent_after` 30 minutes
(it was 20). The CLI (`scripts/analytics/vady.ts`) reads the same 30 minutes. Undo: schedule the two
jobs back with `cron.unschedule` and `cron.schedule` (`'*/5 * * * *'`,
`set statement_timeout = '30s'; select private.vady_run_pass()`; `'*/15 * * * *'`,
`set statement_timeout = '15s'; select private.vady_heartbeat_pass()`), re-run the body of
`private.vady_heartbeat` from 20261231921000 as `create or replace function`, and set
`SILENT_AFTER_MS` in `scripts/analytics/vady.ts` back to 20 minutes.

## 20261231996970 — Vady: only what we can fix (a silent computer and the person's own move are not findings)

Adds `private.vady_agent_online(uuid, interval)` (a delegation of the space, not revoked or
expired, claimed or probed within 30 minutes) and `private.vady_user_failure_codes()` (SOURCE_CHANGED, NEEDS_REAUTH,
PERMISSION_DENIED), and re-creates six checks with the same signatures: the failure tails of
C05/C17, C04 no_recent_success, C09 agent_work_waiting (only `queue_blocked`, only with an online
agent), C08 video_work_unfinished (the computer's own work only while it is online), C10
creation_stuck (not while the computer is off and videos are being made) and creation_failed (not
the person's codes). Findings already open for such subjects clear on the next pass by the
ordinary rule; none is deleted. Undo: re-run the bodies of those six from 20261231996000 (the
tails), 20261231929700 (C04), 20261231996950 (C09, C08, creation_stuck) and 20261231996960
(creation_failed) as `create or replace function`, then drop the two new functions.
Findings the filters had hidden then return as new on the next pass.

## 20261231996980 — Vady: Drive spaces are left out of catalog.sync_stuck

One `create or replace function` (`private.vady_check_catalog_sync_stuck`), same signature, plus
`and not private.vady_drive_space(team)` (20261231996950). Undo: re-run the body from
20261231925000 as `create or replace function`; the Drive findings return on the next pass.

## 20261231996985 — Vady: Google (Drive) spaces are not served by any check

One `create or replace function` (`private.vady_apply`), same signature: the body of
20261231920000 plus a filter that drops the rows of a check whose `team_id` is a space with
`storage_backend = 'drive'` (rows without team_id are kept). Undo: re-run the body from
20261231920000 as `create or replace function`. Findings the filter cleared return as new (or
reopen, if the gap was an hour or more) on the next pass if their Drive rows are still reported.
No data is deleted by this migration.

## 20261231996990_vady_updater_tick_drive_down_off

`update private.vady_classes set enabled = true where class = 'catalog.updater_tick_drive_down';` — the class, its check and its dossier are untouched. A finding of this class that was open stays as the pass left it (no pass runs a disabled class).

## 20261231999000 — material tags: the dictionary's third set and the links

Widens `team_labels_scope` to `('task','agent','material')`, adds
`public.team_material_label_links` (policy, column grant, `task_cleanup_reference_fence`,
realtime publication), `private.team_material_label_ids(uuid)` and
`public.set_team_material_labels(uuid,uuid[],uuid[],uuid[])`, and replaces
`list_team_labels` and `create_team_label` (the 20260906220000 bodies plus the third set).
Undo, after the web no longer calls it and after the undos of 982000-985000 below: run those two
functions' 20260906220000 bodies as `create or replace`; drop `set_team_material_labels` and
`team_material_label_ids`; `alter publication supabase_realtime drop table
public.team_material_label_links;`; drop the table; `delete from public.team_labels where scope =
'material';`; drop the constraint and add it back as `check (scope in ('task','agent'))`. This
loses the tags people hung; colour dots and the old free text are untouched in team_materials.
Hiding the feature in the web is the better rollback: the tables cost nothing while unused.

## 20261231999100 — colour dots and free-text tags become material tags (data)

Adds `private.migrate_material_marks()` and runs it once: inserts material-set rows into
`team_labels` and rows into `team_material_label_links`; `team_materials` is not written. It is
idempotent (a second run adds nothing and returns `textTagsLeft`/`marksLeft`, what stayed only
in the column because a space was at 60 tags). Undo: `delete from public.team_labels where scope
= 'material' and ...` removes them with their links; once people tag by hand, migrated and hand
tags cannot be told apart, so prefer leaving them. Then `drop function
private.migrate_material_marks();`.

## 20261231999200 — material tags in the folder page, tree and list functions

Patches `list_team_folder_page` and `private.space_list_folder_page` (one `'labels'` key each,
marked by `team_material_label_ids`), and drops and recreates `list_team_folder_tree`,
`private.space_list_folder_tree` and `list_team_materials` with a `labels uuid[]` column. Undo:
remove the added `'labels', private.team_material_label_ids(page.id),` line from the two page
functions and run them as `create or replace`; drop the three recreated functions and run their
previous definitions (20261226120000; the R2 tree from 20261226420000) with their grants. A web
build treats a missing `labels` as no tags, so this undo is rarely needed.

## 20261231999300 — material tags in search

Replaces `public.search_materials` (the 20261226460000 body plus: a tag's name matches, the
`label` filter, `labels` on each row, `labelFacets` beside `facets`). Undo: run section 1 of
`20261226460000_space_storage_search.sql` as `create or replace`. A web build sending
`filters.label` to the old body gets `INVALID_INPUT`, so remove the filter from the web first.

## 20261231999400 — material tags follow copies and processing results

Adds `private.copy_material_labels(uuid,uuid)`, `private.inherit_material_labels()` with the
trigger `team_material_links_inherit_labels` (after insert on `team_material_links`, skipped
during a space copy), and patches `service_mutate_space_materials` (copy branch),
`service_clone_material_extras`, `private.space_copy_finalize` and `private.space_copy_counts`.
Undo: `drop trigger team_material_links_inherit_labels on public.team_material_links;`, remove
the added `copy_material_labels` lines and the finalize/count blocks from the four functions
(`pg_get_functiondef`, run as `create or replace`), then drop the two helpers. Links already
copied stay and are harmless. `scripts/lib/space-copy/plan.mjs` tolerates the missing count.

## 20270102100000 — closing a creation keeps a failed row's time

Patches `private.close_catalog_creation`: a quick row that is already `failed` keeps its
`updated_at`. Undo: in `pg_get_functiondef` of the function put `updated_at = clock_timestamp()`
back in place of the `case` expression and run it as `create or replace`. No data changes.

## 20270102110000 — a waiting creation is not a Vady failure

Replaces `private.vady_check_catalog_creation_failed()`: a code-less `interrupted` creation is
counted only once it is over an hour old. Undo: run the function from 20261231996970 as
`create or replace`. No data changes.

## 20270103100000 — the derivative claim counts what is left

Replaces the body of `public.service_claim_space_derivative_jobs`: the answer carries
`remaining` beside `jobs`. Nothing is stored. Undo: run that function from
`20261226350000_space_storage_derivatives.sql` as `create or replace`; the agent then shows
previews without «N of M».

## 20270103110000 — a publication after a round's re-stitch is no longer blocked

Patches `public.service_space_catalog_publication_context` and
`private.space_catalog_creatives_publication_context` for sets a round made, adds
`private.space_round_set_sources`, and sets the R2 publication jobs that were blocked with no
reason back to `waiting`. Deploy `catalog-updater` BEFORE this migration: the new writer keeps the
rows' links when the context says `keepLinked`; the old one would refuse a context of several
variations without a plan. Undo: run both functions from
`20261226330000_space_storage_catalog_scheduled_creatives.sql` as `create or replace`, then drop
`private.space_round_set_sources`; the requeued jobs block again on their next claim.

## 20270103120000 — a blocked publication keeps its reason

Adds `public.service_note_catalog_publication_block`, which the publication lane of
`catalog-updater` calls after it blocks a job. Either deploy order works: without the function the
call fails and is ignored. Undo: `drop function public.service_note_catalog_publication_block`;
new blocks then have no reason, as before.

## 20270103130000 — «no successful update» counts from the schedule

Replaces `private.vady_check_catalog_no_recent_success`: a catalog is overdue only that long after
its schedule was last turned on or changed. No data changes. Undo: run the function from
`20261231996970_vady_only_what_we_can_fix.sql` as `create or replace`.

## 20270104100000 — auto-inserts are paid in чарунки

Widens `private.ai_credit_ledger_feature_check` and the feature list of
`public.service_ai_credit_debit` with `'video_inserts'` (the body is otherwise the one of
`20261223170000`). Adds `private.video_inserts_plans` (one row per paid job key, RLS forced, no
grants) and four functions executable by `service_role` only:
`public.service_video_inserts_plan_claim(uuid,text,integer)`,
`public.service_video_inserts_plan_finish(text,jsonb)`,
`public.service_video_inserts_plan_fail(uuid,text)` and
`public.service_video_inserts_plan_release(uuid,text)`. No existing row is written. Undo: drop the
four functions and the table, then re-run the debit body of `20261223170000` as
`create or replace`. Leave the widened ledger check in place while any `video_inserts` row exists;
narrowing it would fail on those rows.

## 20270105200000 — a retry takes over the same person's stalled run of the same file

Adds `public.service_release_own_process_reservation(uuid, uuid, uuid, uuid, text)` (service
role only), called by `drive-ops/process/start` when its output name is held: a manual run
(bare-UUID key) of the same actor, source, destination and name that has not started writing to
Drive is cancelled as `cancel_team_operation` cancels it, and the start is tried once more. No
table or column. Undo with `drop function public.service_release_own_process_reservation(uuid,
uuid, uuid, uuid, text)` after the edge function stops calling it (an older edge function never
does): a retry within 30 minutes of a run lost on the network is refused with NAME_CONFLICT
again.

## 20270108100000 — the end of a re-stitched video may be a video (086)

Adds `end_kind text not null default 'image' check (end_kind in ('image','video'))` to
`team_restitch_defaults` and `team_member_restitch_preferences`; replaces `set_restitch_defaults`,
`set_member_restitch_defaults` (read and store `endKind`), `private.effective_restitch_defaults_json`
(adds `'endKind','video'` only for a video end in an R2 space; a picture end leaves the settings and
their digest as they were) and `private.replace_restitch_sources` (a video file may be a source of the
`end` slot of an R2 space) by anchored replacements; adds the helper `private.restitch_patch_once`.
Every existing row reads `image`, so nothing changes until a person picks the video. Undo: first set
every `end_kind` back (`update … set end_kind = 'image'`) and remove video files from `end` sources;
then run the bodies from before this migration as `create or replace`
(`set_restitch_defaults`, `set_member_restitch_defaults` and `effective_restitch_defaults_json` from
`20261224271000_restitch_defaults_duration_range.sql` and `20261224170000_restitch_builtin_defaults.sql`;
`replace_restitch_sources` from `20261029100000_restitch_sources.sql` with the R2 patch of
`20261226950000_r2_restitch_pool_and_prepare.sql`); then
`alter table … drop constraint …_end_kind_check, drop column end_kind` on both tables and
`drop function private.restitch_patch_once(text, text, text)`. An older web or agent never writes
`endKind`; undoing without resetting the rows would leave video ends the old functions cannot read
(the old `effective_restitch_defaults_json` simply ignores the column).

## 20270108110000 — the pool of videos a re-stitched video may end with (086)

Adds `private.restitch_global_videos` (Soty's shared pool, bytes under `tail/v1/<id>` in the space
bucket), `private.restitch_tail_tickets`, `private.restitch_video_ok`,
`private.restitch_pool_videos_r2(team, user)`, `public.restitch_pool_videos(team, scope)`,
`public.service_draw_restitch_tail_videos`, `public.service_draw_global_restitch_tail_video`,
`public.service_issue_restitch_tail_ticket`, `public.service_take_restitch_tail_ticket`,
`public.admin_restitch_global_videos` (service role only), and two anchored replacements:
`private.effective_restitch_defaults_json` counts a pool that holds videos as the end's own pool for
a video end, and `private.draw_restitch_screens_for` does not refuse a draw with no picture when the
end is a video. Deploy `space-storage` and `team-recovery` AFTER this migration (they call the new
functions only for a video end). Undo: redeploy the functions without the tail code, then
`drop function` the nine functions above and `drop table private.restitch_tail_tickets,
private.restitch_global_videos`; run the two replaced functions' previous bodies
(`effective_restitch_defaults_json` as `20270108100000` leaves it, `draw_restitch_screens_for` from
`20261029100000_restitch_sources.sql` with its later patches) as `create or replace`. The shared pool's bytes stay in the
bucket until the operator deletes `tail/v1/`.

## 20270108120000 — analytics projection of the tail video pool (086)

Adds the view `public.analytics_restitch_global_videos` only. Undo: `drop view if exists
public.analytics_restitch_global_videos`. The `tail-videos` command then reports the pool as
unsupported; nothing else reads the view.

## 20270109100000 — clip facts for the Studio in one call

Adds `public.space_clip_facts(uuid, uuid[])` (length, frame size, content id, name and note of up
to 500 live files). No existing object or row is touched. Undo: `drop function
public.space_clip_facts(uuid, uuid[]);`. A web build that finds the function missing
(PGRST202) remembers it for the session and reads each clip as before, so dropping it is safe.

## 20270110100000 — one register of paid AI features, one journal of their jobs

Adds `private.ai_features` (names; the ledger's `feature` check became a foreign key to it) and
`private.ai_jobs` (one row per paid job key, RLS forced, no grants) with four functions executable
by `service_role` only: `public.service_ai_job_claim(uuid,text,text,integer)`,
`public.service_ai_job_finish(text,jsonb)`, `public.service_ai_job_fail(uuid,text)` and
`public.service_ai_job_release(uuid,text)`. `public.service_ai_credit_debit` asks the register
instead of a list in its body. Rows of `private.video_inserts_plans` are copied; that table and
its functions stay, so the edge function deployed before this one keeps working. Undo: deploy the
previous `inserts-plan`, drop the four functions and `private.ai_jobs`, put the ledger's check
back (`feature in ('transcript_translation', 'launch_assistant', 'video_inserts')`), re-run the
debit body of `20270104100000`, then drop `private.ai_features`. With rows of a later feature in
the ledger, keep the register and its foreign key.

## 20270111100000 — a person's Studio projects on the server

Adds `private.studio_projects` (one row per project of one person in one space, RLS forced, no
grants), its sequence, and the functions `public.studio_projects(uuid,uuid,bigint)`,
`public.studio_project(uuid,uuid,text)`,
`public.studio_project_save(uuid,uuid,text,bigint,text,text,text,text)` and
`public.studio_project_remove(uuid,uuid,text,text)` behind `private.studio_projects_guard(uuid,uuid)`.
No existing object or row is touched. Undo: drop the five functions, the table and the sequence. A
web build that finds the functions missing (PGRST202) keeps the projects in the browser alone, as
before. Every browser keeps its own copy, so dropping the table loses only what a person has not
opened on the computer they are at.

## 20270112100000 — a paid AI job whose run died is refunded by itself

Adds `private.refund_stale_ai_jobs(integer,interval)`, the index `private.ai_jobs_running` and the
cron job `soty-ai-jobs-stale-refund` (every five minutes). No existing object or row is changed.
Undo: `select cron.unschedule('soty-ai-jobs-stale-refund');`, drop the function and the index. What
was refunded stays refunded; a job that dies afterwards is refunded only when its key is claimed
again, as before.

## 20270119800000 — ready copies of the shared tail videos

Adds `private.restitch_tail_copies` and `private.restitch_tail_copy_demand` (no jsonb, no material
reference: outside the cleanup fence's inventory), `private.restitch_tail_copies_json(uuid)`,
`public.service_take_restitch_tail_copy_ticket(bytea, uuid, boolean)`,
`public.service_report_tail_copy_demand(bytea, text)` and `public.admin_restitch_tail_copies(text,
jsonb)` (service role), patches `public.service_draw_restitch_tail_videos` (marker
`tail_copies_0119`: each shared candidate carries `copies`), redefines
`public.service_draw_global_restitch_tail_video` (the same, plus `copies`) and
`public.admin_tail_pool` (`copies`; `retire` also retires the video's copies). Deploy
`space-storage` AFTER this migration. Undo: redeploy `space-storage` without the copy routes;
re-run `service_draw_global_restitch_tail_video` and `admin_tail_pool` as 20270108110000 and
20270119100000 leave them; remove the `'copies', …` key from the draw (`pg_get_functiondef` +
`replace`); drop the four functions and the two tables. Agents then encode every tail as before.
The objects under `tail/c1/` stay in R2 until removed by hand.

## 20270119100000 — the shared tail pool from the admin page (086 follow-up)

Adds the optional columns `name` and `poster` (a JPEG data URL of at most 96 KiB) with their checks
to `private.restitch_global_videos`, replaces `public.admin_restitch_global_videos` (`add` stores
both when given, `list` returns `name`; nothing else changed) and adds
`public.admin_tail_pool(text, jsonb)` for `authenticated`, gated by
`private.catalog_global_operator`. Deploy `space-storage` (the `/tail-pool/*` routes) AFTER this
migration. Undo: redeploy `space-storage` without the routes, `drop function
public.admin_tail_pool(text, jsonb)`, run `admin_restitch_global_videos` as `20270108110000`
leaves it, then drop the two constraints and the two columns. Videos added from the page stay in
the pool; only their names and posters go.

## 20270106100000 — a retry of a stopped R2 Launch renews the variations out of attempts

Adds `private.renew_exhausted_launch_space_variants(uuid, uuid)` (no grants) and patches
`public.retry_launch_generation` to call it before it signals the Launch. Only a person's
«Повторити» reaches it: every variation of the generation's R2 sets that used up its three
attempts without output and without a verdict on its input (`failure_code`) gets a new request
and `attempt = 0`; the plan keeps the original request in `plan_request_id`. No table or column.
Undo: remove `perform private.renew_exhausted_launch_space_variants(p_team,g.id);` from the
function's body (`pg_get_functiondef` + `replace`, as the migration does), then `drop function
private.renew_exhausted_launch_space_variants(uuid, uuid)`. Rows already renewed stay renewed:
they are ordinary pending variations and run or fail like any other.

## 20270113100000 — the next video of an R2 catalog with a publication is made before its round

Adds `private.catalog_r2_spare_made_ahead(uuid)` (no grants) and patches one condition of
`private.catalog_restitch_job_blockers`. No table or column. Undo: in the function's body
(`pg_get_functiondef` + `replace`, as the migration does) put back
`or exists(... catalog_video_publication_policies ...)` in place of the `or(exists(...) and not
private.catalog_r2_spare_made_ahead(p_catalog))`, then `drop function
private.catalog_r2_spare_made_ahead(uuid)`. Spares already made stay and are taken by rounds.

## 20270113110000 — a sleeping computer is not a failed creation

Replaces `private.vady_check_catalog_creation_failed`. Undo: run the `create or replace function`
of 20270102110000 again, then `drop function private.vady_closed_for_no_computer(uuid)`.

## 20270118100000 — 087 Uploads: Meta catalog publish

Adds `private.meta_upload_enrollment`, `private.meta_connections` (token in Vault),
`private.meta_catalog_uploads`, the view `private.meta_ready_catalogs`,
`public.service_meta_upload` and `'team_uploads'` in `analytics_properties_are_safe_v2`.
Undo: delete the function `meta-uploads` first, then `drop function public.service_meta_upload(uuid,uuid,text,uuid,uuid,text,uuid,text);`,
delete the Vault secrets named by `private.meta_connections.vault_secret_id`, drop the view and
the three tables. Leave `'team_uploads'` in the analytics guard: it only widens an enum.

## 20270118110000 — 087 Uploads: connection link

Adds `private.meta_connect_links`, `meta_connections.meta_user`, `public.service_meta_connect`
and replaces `public.service_meta_upload` (adds `link`, `identify`). Undo: drop
`public.service_meta_connect(text,text,text,text,text)` and `private.meta_connect_links`; run the
20270118100000 body of `service_meta_upload`; the column can stay.

## 20270118120000 — guest space on sign-up

Adds `private.guest_space_settings`, `private.guest_spaces`, `private.create_guest_space(uuid)`,
`private.profile_guest_space()` and the trigger `profiles_guest_space` on `public.profiles`.
Stop it without a rollback: `update private.guest_space_settings set enabled = false;`.
Undo: `drop trigger profiles_guest_space on public.profiles;` then drop the two functions and
the two tables. Guest spaces already made stay ordinary pilot spaces (their `storage_r2_pilots`
rows are 300 MB, one space) and keep Uploads through `private.meta_upload_enrollment`.

## 20270118200000 — a creation the person canceled is not a failure (Vady b83e5bc4)

Forward-only: replaces `private.vady_check_catalog_creation_failed` (adds one exclusion) and adds
`private.vady_canceled_by_person`. To go back, re-apply the function body of
`20270113110000_vady_a_sleeping_computer_is_not_a_failed_creation.sql`; the helper may stay (unused,
no data).

## 20270118300000 — an orphaned page run is taken again; «Cancel» takes the videos down (Vady b83e5bc4)

Forward-only. Adds `private.space_variant_orphan_silence`, `private.space_catalog_variant_run_orphaned`,
one `when` branch in `private.sweep_space_catalog_variant_runs` and one `perform` in
`public.cancel_quick_catalog_attempt`, and cancels once the variation set of the creation 4985f539.
To go back: re-create the two functions without those lines (the earlier bodies are in
`20261226290000`, `20261230680000`, `20261226830000` for the sweep and `20261226560000` for the cancel).
The one-time cancel is data and is not undone (the creation was the person's canceled one).

## 20270118400000 — a page run is marked alive when its source is read (Vady b83e5bc4, follow-up)

Forward-only. One block added to `private.consume_team_transfer_grant`: a `process_input` ticket also
touches `team_operations.updated_at` of its open operation. To go back, re-create the function from
`20261207090000_retire_translation.sql` (the body without that block). Nothing else is changed.

## 20270118500000 — a creation tried again is not a failure (Vady 253bb008)

Forward-only. Adds `private.vady_quick_row_retrying(uuid)` and re-creates
`private.vady_check_catalog_creation_failed` with one more clause. To go back, re-create the check from
`20270118200000_vady_a_creation_the_person_canceled_is_not_a_failure.sql`; the helper may stay (nothing else calls it).

## 20270119500000 — the allowance says who may create a space (beta, student's create-space step)

Forward-only. Adds `private.may_create_r2_space(uuid)` and re-creates `public.storage_r2_space_allowance()` with one
more key, `canCreate`. To go back, re-create the function from `20261229410000_r2_spaces_per_owner_limit.sql`; the
helper may stay (nothing else calls it). Nothing in the creation path changes.

## 20270119600000 — «Cancel» of one quick-catalog row takes its videos down (beta 2026-12-19)

Forward-only. Adds `private.cancel_waiting_creation_video(uuid, integer)` and one call to it in
`public.cancel_quick_catalog_row`. To go back, re-create that function from
`20261226650000_quick_catalog_row_cancel_and_list.sql`; the helper may stay (nothing else calls it).

## 20270120100000 — the paid step «find inserts» (088)

Forward-only. Adds one row, `reinsert_find`, to `private.ai_features`. To go back, delete that row only while no
`private.ai_credit_ledger` or `private.ai_jobs` row names it (the foreign key refuses otherwise); leaving it is harmless.

## 20270120200000 — a catalog's video takes a new version from the Studio (088, wave 3)

Additive: one table, seven functions, one cron job; no existing function is changed. To go back, in this order:
`select cron.unschedule('soty-catalog-reinsert-settle');` then drop `public.service_settle_catalog_reinserts(integer)`,
`public.service_decline_catalog_reinsert(uuid,uuid,uuid)`, `public.service_accept_catalog_reinsert(uuid,uuid,uuid,text)`,
`public.service_read_catalog_reinserts(uuid,uuid,uuid[])`, `public.service_register_catalog_reinsert(uuid,uuid,uuid,uuid,uuid,uuid)`,
`private.catalog_reinsert_settle(uuid)`, `private.catalog_reinsert_targets(uuid,uuid)`,
`private.catalog_reinsert_trash_file(uuid,uuid)`, `private.space_exchange_material_objects(uuid,uuid,uuid,text)` and the table
`private.catalog_reinsert_candidates`. What an accept already did stays: the video keeps the new content (an ordinary file
content), the old version stays in the trash (restorable as any trashed file), and the catalogs keep the copies they
link. A candidate still `accepted` at that moment has its publication already saved; only the confirmation of its copy
(the settle) is lost, and the copy is kept by `private.catalog_video_r2_awaits_round` until a round or the reconcile
lane confirms it. Edge: drop the four `/catalog-reinsert/*` routes (`space-storage/catalog-reinsert.ts`) first.

## 20270120300000 — the reinsert settle and catalogs that re-stitch (088, after review)

Replaces only the 088 functions of 20270120200000 (`private.catalog_reinsert_targets`, register, read, accept, decline,
`private.catalog_reinsert_settle`, `public.service_settle_catalog_reinserts`), widens two checks of
`private.catalog_reinsert_candidates` by the state `lapsed`, adds the column `accepted_by`, the index
`catalog_reinsert_candidates_settle_order` and `private.catalog_reinsert_open_round(uuid,uuid,uuid)` (the settle opens a
round-lane catalog's round through `public.run_team_catalog_update_now` for the person who accepted).
To go back: re-run the function bodies of sections 3–8 of 20270120200000 as `create or replace` (unchanged), then drop
`private.catalog_reinsert_open_round(uuid,uuid,uuid)`; keep the column `accepted_by`, the two widened checks and the index: the old functions never write `lapsed` and the old read does not select it, so a lapsed
candidate stays closed and invisible (the old checks could not hold it — an accepted candidate has no other closed state).
What already happened stays: a spare an accept set aside is retired and cleaned up as any retired spare (the next round
asks for a new one), a set taken off its round stays cancelled, a `confirmedAt` or `roundAskedAt` in `targets` is ignored by the old settle, a round it opened runs as any
person's «Update now».
No edge change.

## 20270121100000 — «Запам'ятати час» for a deferred video link, per person (owner 2026-12-20)

Additive. Adds `public.user_catalog_publication_time` and `public.get_catalog_publication_time()` /
`public.set_catalog_publication_time(boolean, text)`, and fills one row (remember on, the time of
the latest scheduled publication) for every person who scheduled one before. To go back:
`drop function public.set_catalog_publication_time(boolean, text); drop function
public.get_catalog_publication_time(); drop table public.user_catalog_publication_time;` — the web
then falls back to the time kept in the browser.

## 20270122100000 — a task's brief may be 10 000 characters (089)

Widens `team_tasks_note_check` from 2 000 to 10 000 and re-creates `public.create_team_task` and
`public.update_team_task` with the same figure and nothing else changed.
To go back: re-run the bodies of `create_team_task` (20260916150000) and `update_team_task` (20260916140000).
Keep the widened check: a brief longer than 2 000 written meanwhile would fail a narrower one, and the old web
never writes over 2 000 by itself. With the old functions back, such a brief stays readable and its other fields
editable; only a new brief over 2 000 is refused.
No edge change.

## 20270122200000 — a task says who gave it and when; my open tasks (089)

Additive: two nullable columns on `public.team_tasks` (`assigned_at`, `assigned_by`), the trigger
`stamp_team_task_assignment` with `private.stamp_team_task_assignment()`, and `public.my_open_team_tasks(uuid)`.
To go back: drop `public.my_open_team_tasks(uuid)`, the trigger and its function; keep the two columns (the old
functions return the row with them and the old web ignores what it does not know). The old web never calls the
new function.
No edge change.

## 20270122300000 — the work started from a task is written down against it (089)

Additive: `public.team_task_quick_catalogs` and `public.team_task_launches` (both fenced by
`task_cleanup_reference_fence`, no policies — read only through the functions), and
`public.link_team_task_work(uuid, uuid, uuid, uuid)`, `public.list_team_task_work(uuid, uuid)`,
`public.list_team_work_tasks(uuid, uuid[], uuid[])`.
To go back: drop the three functions; the two tables may stay (nothing else reads them) or be dropped — they hold
only links, and every row goes with its task, its attempt or its launch. The old web never calls the functions.
A task moved to «in progress» by a link stays there.
No edge change.

## 20270123100000 — the update choice of the creation window seeds the profile and the schedule (091)

Replaces the body of the trigger function `private.seed_catalog_update_profile()` (same signature, security
definer, `search_path = ''`). New: a catalog whose settings snapshot carries `updateRequested` (written by the
drive-ops edge from the request's `updateProfile`) is seeded from that choice — only when its creator may
`process` — and `updateInterval` writes the catalog's `team_catalog_updater_items` row. In a space on a tariff pause
`private.can` is false, so the choice is ignored there. A snapshot without the key seeds exactly as before.
To go back: `create or replace` the function with the previous body (md5 of `pg_get_functiondef` on the beta before
this migration: `43f6cba9d81adca883dc31df8921368b`):

```sql
begin
  insert into public.team_catalog_update_profiles (
    catalog_material_id, team_id, refresh_images, refresh_texts, grow_products, grow_count, change_ids,
    random_link_variation, restitch
  )
  select new.material_id, new.team_id,
         coalesce(updater.refresh_images, true) and private.catalog_multi_creative_kind(new.material_id) is null,
         coalesce(updater.refresh_texts, true),
         coalesce(updater.grow_products, false) and private.catalog_multi_creative_kind(new.material_id) is null,
         case when coalesce(updater.grow_products, false) and private.catalog_multi_creative_kind(new.material_id) is null
              then updater.grow_count end,
         coalesce(updater.change_ids, true),
         coalesce(updater.random_link_variation,
                  new.settings_snapshot -> 'randomLinkVariation' <> 'false'::jsonb, true) and private.catalog_multi_creative_kind(new.material_id) is null,
         (coalesce(updater.default_restitch, false)
           or coalesce(new.settings_snapshot -> 'restitchRequested' = 'true'::jsonb, false)) -- 20261231850000
         and private.catalog_multi_creative_kind(new.material_id) is distinct from 'image'
  from (select 1) as seed
  left join public.team_catalog_updaters as updater on updater.team_id = new.team_id;
  return new;
end;
```

Profiles and schedule rows already written keep their values. Order of rollout: migration → edge → web.
An edge that sends the key to an old trigger is harmless (the key is ignored). Roll the edge back only together
with the web, and only after the queue of quick catalogs is empty: saved requests carrying `updateProfile`
(`private.quick_catalog_rows.request`, and the payload of launch intents) are parsed again by the worker, and
the old parser refuses the unknown key with `INVALID_INPUT`, so those rows would fail for good.

## 20270125100000 — a catalog takes another video of the space (088 / 091)

Adds `private.catalog_video_swaps`, `private.catalog_reinsert_catalog_blocker(uuid,uuid,uuid)`,
`private.catalog_reinsert_round_due(jsonb)`, `private.catalog_reinsert_round_stopped(uuid,timestamptz)`,
`private.catalog_reinsert_round_free(uuid,uuid)`, `public.service_swap_catalog_video(uuid,uuid,uuid,uuid,uuid)`,
`private.catalog_video_swap_settle(uuid)`, `private.catalog_video_swap_published_copy(uuid,uuid,uuid)`,
`private.catalog_video_swap_drop_held_use(uuid,uuid,uuid)`, `public.service_settle_catalog_video_swaps(integer)`, the trigger
`catalog_video_swaps_release_team` on `public.teams` with its function, and the cron
`soty-catalog-video-swap-settle`; replaces three functions of 088 (`private.catalog_reinsert_targets`,
`public.service_read_catalog_reinserts`, `private.catalog_reinsert_settle` — the last only asks for a round again where it
asked once, and does not wait for a catalog whose round a person stopped).
To go back, wait first: stop accepting (edge — drop the route `/catalog-reinsert/swap` in
`space-storage/catalog-reinsert.ts`), then leave the cron running until `select count(*) from private.catalog_video_swaps
where state = 'accepted'` is 0 (a day at most: a swap lapses after 24 hours) and `... where hold_material_id is not null` is 0. The cron is what finishes a swap, and nothing else does all of it: a catalog with a publication has its new video's use
confirmed and its old one dropped only by the settle; a catalog on the round lane with no schedule gets its round only from
the settle; the files of the sets taken off are sent to the trash only by the settle. A row that still holds a file after a
day names a catalog whose feed no round has rewritten: run «Update now» on it (or accept that its old video's file may be
deleted for good, and the feed's rows may link a deleted copy until its next round).
Then `select cron.unschedule('soty-catalog-video-swap-settle')`, re-run `private.catalog_reinsert_targets`,
`public.service_read_catalog_reinserts` and `private.catalog_reinsert_settle` from 20270120300000 (the latest body of all
three) as `create or replace` (unchanged), drop the trigger `catalog_video_swaps_release_team` on `public.teams` and its
function, the five new functions of the swap, `private.catalog_reinsert_catalog_blocker` and the three
`private.catalog_reinsert_round_*`, then the table.
What already happened stays, and needs nothing: a swapped catalog is an ordinary catalog of its new video (its
`companion_of`, `video_material_id`, links, its one creative's `materialId`, its publication target all name it), a spare
set aside is retired and cleaned up as any retired spare, a set taken off the catalog stays cancelled. One trace does not
go with the table: a catalog that a swap left half-way (lapsed, and never updated since) may still have its use of the old
video's copy, and the restored `catalog_reinsert_targets` lists it under that video again — «Update now» on it drops the
use. To put a catalog back on its old video, swap it back before the rollback.

## 20270126100000 — «Change content» of an R2 catalog: link, prices, texts, with undo (091 wave 5)

Additive: `private.catalog_content_changes` (journal, RLS forced, fenced by `task_cleanup_reference_fence`,
30 days), the view `public.analytics_catalog_content_changes` (no values: no before/after/params), the private
helpers `private.catalog_content_*` and `private.expire_catalog_content_changes(integer)`, the service-role
functions `service_catalog_content_context`, `service_begin_catalog_content_change`,
`service_begin_catalog_content_undo`, `service_settle_catalog_content_change`, `service_catalog_content_status`,
`service_due_catalog_content_changes`, and the cron job `soty-catalog-content-expire` (where pg_cron is).
No existing function is changed.
To go back, in this order: deploy the edge without the `/catalogs/content/*` routes (or leave it: without the
functions its routes answer an error and the background pass treats the missing `service_due_…` as nothing);
release the catalogs a change still holds —
`update public.team_catalog_updater_items set lease_owner = null, lease_expires_at = null where lease_owner like 'catalog-content:%';`
— then `select cron.unschedule('soty-catalog-content-expire')`, drop the view, the service functions, the
private helpers and the table. Records a change wrote stay as written (they are ordinary records; the next round
builds the feed from them). An undo is no longer possible once the journal is dropped.

## 20270127100000 — «Change content» after the live check: settled repeats answer at once; a truthful receipt (091 wave 5)

Replaces four functions of 20270126100000 (anchored on lines only its bodies hold) and nothing else:
`private.catalog_content_receipt` (`undoable` false with `undoBlocked` — `gone` / `changed_later` — when an
undo would be refused), `private.catalog_content_hold` (waits at most 5 s for the catalog's row, then
«updating»), `public.service_begin_catalog_content_change` and `public.service_begin_catalog_content_undo`
(a settled change or undo answers `{state:'done', receipt}` from the journal before any lock).
To go back: re-run those four bodies from 20270126100000. The edge of this wave reads both answers; an older
edge treats `done` as an unknown answer (INVALID_RESPONSE) — deploy the edge with the migration.
No table, grant or job changes.

## 20270128100000 — foreign keys onto team_materials get indexes (deleting for good took a second per file)

Only adds indexes; no data, column, constraint or function changes. To reverse, drop them: for each
`<table>_<column>_ix` the migration creates (25, all partial: `where <column> is not null`),
`drop index if exists <schema>.<table>_<column>_ix;`. The only effect is that deleting a material goes
back to reading the referencing tables in full.

## 20270128200000 — a tool run nobody finishes is closed

```sql
select cron.unschedule('soty-abandoned-process-operations');
drop function private.settle_abandoned_process_operations(integer);
drop function private.process_operation_abandonment(uuid);
```

Rows it already closed (state `canceled` with `ABANDONED_BEFORE_AGENT` / `ABANDONED_DURING_UPLOAD`, or, for a catalog re-stitch, `failed` with `LEASE_EXPIRED`) stay closed: they were not running anything.

## 20270128300000 — index on catalog_global_assignments(alias_id, image_id) (the image plan read the whole table)

Only adds an index; no data, column, constraint or function changes. To reverse:
`drop index if exists private.catalog_global_assignments_alias_id_ix;`. The only effect is that
`service_catalog_global_alias_plan` goes back to reading the whole table for each call.

## 20270128400000 — two small indexes for the Vady checks (the pass read 257 MB per call)

Only adds indexes; no data, column, constraint or function changes. To reverse:
`drop index if exists public.analytics_events_error_created_cover_ix;` and
`drop index if exists public.agent_journal_records_prep_rejected_ix;`. The only effect is that
`catalog.new_error_fingerprint` and `catalog.restitch_prep_mismatch` go back to the large reads.

## 20270128500000 — analytics_events kept 30 days, clean-up in bounded portions

Only replaces a function body and two cron schedules; no table, column or constraint changes. To
reverse the retention itself: `select cron.schedule('analytics-retention', '15 3 * * *', $$select
private.purge_analytics_events(90)$$);`, `select cron.unschedule('analytics-retention-vacuum');`, and
put back the body from 20261124100000 (`create or replace function private.purge_analytics_events`).
Also `drop index if exists public.agent_journal_records_recorded_at_ix;`.
Events already removed are not restored: their daily totals stay in `public.analytics_daily_events` and `public.analytics_daily_tool_outcomes`.

## 20270128700000 — ⌘K and the Studio as a screen in analytics (092 wave 3)

Replaces `public.analytics_properties_are_safe_v2(jsonb)`: `team_studio` joins `nav_from_screen` /
`nav_to_screen`, and the number `result_position` (1..100) is allowed. One base: the guard every
database holds since 087 — 20261227600000's body with `team_uploads` in both screen lists, from
`20270118100000_meta_catalog_uploads.sql`. `team_uploads` stays.

Any other guard raises `ANALYTICS_GUARD_CHANGED` and nothing changes. Running it again changes
nothing. Apply the file in one transaction: it keeps the guard it ran over in a transaction-local
setting.

To go back, roll the web back first (a build that sends `team_studio` or `result_position` would
then have those events refused). Then, in one transaction, rebuild the guard from its current
definition with the three edits undone:

```sql
do $x$ begin execute replace(replace(replace(
  pg_get_functiondef('public.analytics_properties_are_safe_v2(jsonb)'::regprocedure),
  $q$,'team_studio'$q$, ''),
  $q$,
        'result_position'
      ])$q$, $q$
      ])$q$),
  $q$,
        ('result_position', 1, 100)
      ) as bound$q$, $q$
      ) as bound$q$); end $x$;
```

Events already stored keep their values.

## 20270129100000 — which stretch of a video its sprite covers (Studio, 087)

Adds `public.space_objects.sprite_span_ms` and `public.space_uploads.media_sprite_span_ms` (nullable,
0…604800000), changes four live functions by anchored text replacement
(`private.space_put_media_facts`, `service_declare_space_upload_derivatives`,
`service_complete_space_upload`, `service_finish_space_sprite_rebuild`) and replaces
`public.space_clip_facts` with the same function plus a last column `sprite_span_ms`.
To go back: re-create `space_clip_facts` from 20270109100000 (`drop function public.space_clip_facts(uuid,
uuid[])` first, same grants), then in the four functions delete the lines that mention `v_span`,
`media_sprite_span_ms`, `sprite_span_ms` or `spriteSpanMs` (take each body from `pg_get_functiondef` and
re-run it), then drop the two columns. Nothing reads the columns but the Studio, which treats a missing
span as «the whole length», so leaving everything in place is also safe. Old pages and an old edge
send no span and nothing fails.

## 20270202200000 — referral bonus account: 30-day hold, USDT payout and spend-in-Soty requests (093 W6)

Adds `referral_settings.min_payout_usd` / `payouts_enabled`, sets `hold_days` to 30 (default and row),
moves the `confirm_after` of existing accruals to payment date + 30, creates `public.referral_requests`
(kind `usdt` | `soty`, done by hand by an administrator), `private.referral_available`, the functions
`request_referral_payout`, `request_referral_spend`, `admin_list_referral_requests`,
`admin_decide_referral_request`, and re-creates `my_referrals` whole. To go back: re-run `my_referrals`
from 20270201600000, drop the four new public functions and `private.referral_available`, `drop table
referral_requests`, drop the two settings columns and `referral_settings_min_payout_check`, set
`hold_days` back to 14 (and its default). Only do this while no request exists: a done request is a
record of money sent or a plan switched on. The old web ignores the new fields, so leaving everything
in place is safe.

## 20270203110000 — revoking background work closes its open operations

Re-creates `public.revoke_team_recovery(uuid, uuid)` (same signature, grants and answer) so that it
retires each live delegation through `private.retire_team_recovery_delegation`, the path the
agent's `disconnect` already takes: the delegation's pending/running `process` operations are
canceled at once instead of waiting for the agent. No data or contract changes. To go back: re-run
the function body from `20261206100000_team_recovery_delegation.sql` as `create or replace function`
with the same `revoke`/`grant` lines. Operations already canceled stay canceled, as after a disconnect.

## 20270216100000 — how insistently pages remind to update Soty (098)

Adds the one-row table `public.app_update_settings` and the functions `public.app_update_policy()`
(any signed-in page) and `public.admin_set_app_update_policy(text, integer)` (administrators).
Nothing existing changes. To go back: drop the two functions, then the table. A page that finds no
function reminds by its built-in defaults, so either order with the web is safe.

## 20270225100000, 20270225200000 — payments core, switched off (099)

Adds `private.billing_providers|settings|price_rules|storage_points|cell_packs|invoices|payments|credits|scheduled|journal`,
`space_tariffs.extra_storage_gb` and `helper_seats`, `seat_kind` of `team_members` and `team_invitations`,
`tariff_payments.billing_payment_id`, the source `paid`, the event kinds `paid` / `refunded` / `switched`, the
`billing_*`, `service_billing_*` and `admin_*_billing_*` functions, the `soty-billing-expire`,
`soty-billing-finish` and `soty-billing-switch` jobs and the trigger `space_tariffs_drop_unpaid_storage`. Re-creates `admin_record_tariff_payment` (the body moved
to `private.record_tariff_payment`) and `private.space_capacity_bytes`.
Also re-creates `admin_void_tariff_payment` (refuses a provider's payment) and `private.r2_space_limit`
(a paid subscription without a space opens one more), and adds the trigger `teams_bind_paid_pilot_space`:
to go back, their bodies are in 20270201600000 and 20261229410000. `private.space_tariff_snapshot` and
`admin_undo_space_tariff_event` now carry `extraStorageGb`: their bodies are in 20261207110000, and they
go back before the column `extra_storage_gb` is dropped. `private.space_tariff_reference_lost`: body in 20261206141000. `space_tariffs_unbound_email_idx` lost the plans that had a space
(`and bound_at is null`): to go back, first end all but one waiting plan of an email, or the old index does not build, then re-create it as in 20261130100000. `private.has_guest_limit` goes after the functions that ask it. And `transfer_ownership` calls
`private.r2_space_ordinary_limit`: put `private.r2_space_limit` back in it before dropping that one.
To stop new payments: `update private.billing_settings set enabled = false`. Money for invoices that
exist is still processed, and a plan bought ahead still begins; do not drop anything while an invoice is `open`, `processing` or `review`.
Also re-creates `private.team_seat_limit` (body in 20261207110000) and `private.ai_daily_grant` (20270201700000),
and edits `admin_update_space_tariff` in place (its plan check, 20261207110000).

To go back while there is no invoice, payment or journal row: the web and the edge first, then
`supabase/rollback/20270225_billing.sql` with `psql -v ON_ERROR_STOP=1`, as the role that applied the migrations.
It takes back all four migrations of 099 (20270225050000 with its error code, 100000, 200000 and 300000 with its two
views) in one transaction, with every body named above, and their rows in `supabase_migrations.schema_migrations`.
Where 20270309100000 stands, `private.space_tariff_reference_lost` and `space_tariffs_unbound_email_idx` are its own
as well, word for word: the file leaves them, and two waiting plans of one email are no reason to refuse.
It refuses, and changes nothing, while there is a record of money, while two plans of one email wait for a space, or
while a function that stays names something of 099. `tests/billing-rollback.test.ts` applies, rolls back and compares.
Before applying 099 anywhere, save the bodies that database has of the eleven functions above: the file restores the
line's, and that database may be ahead of the line. After a real payment leave everything in place: the rows are the
record of money.

## 20270217100000 — «Change content»: find → replace everywhere; an undo keeps «refresh texts» off under a later change (091 wave 5b)

Edits eight functions of 20270126100000 / 20270127100000 in place (each on a line that occurs once; a moved
body refuses the migration) and widens the `kind` check of `private.catalog_content_changes` with `find`.
Nothing else: no table, column, grant or job. The previous edge and web read its answers as before (a receipt
gains `action`, which they ignore). Deploy the migration before the edge (both `drive-ops` and `catalog-updater`:
they share the file), the edge before the web: `find` is an
unknown kind to the older ones. To go back: re-run the bodies of `private.catalog_content_receipt` and the two
`service_begin_*` functions from 20270127100000, and of `private.catalog_content_projection`,
`private.catalog_content_write`, `private.catalog_content_plan`, `private.catalog_content_link_ok` and
`public.service_catalog_content_context` from 20270126100000, as
`create or replace function`. Leave the check as it is: `find` changes already in the journal must stay
readable, and they can no longer be undone.

## 20270210100000 — the paid steps of the landing editor (097)

Forward-only. Adds two rows, `landing_analyze` and `landing_translate`, to `private.ai_features`. To go back,
delete them only while no `private.ai_credit_ledger` or `private.ai_jobs` row names them (the foreign key
refuses otherwise); leaving them is harmless.

## 20270210200000 — the landing editor in product analytics (097)

Adds `landing-editor` to the tools `public.analytics_properties_are_safe_v2` accepts. To go back, replace the
function with the body it had before, from the newest earlier migration that writes it; events of the editor are
then refused, and nothing else changes. Leaving it is harmless.

## 20270214100000 — a given-up creation holds a video no more; swaps settle within ten seconds (088)

Re-creates `private.catalog_reinsert_targets(uuid, uuid)` (same signature and grants; `creating` now needs a live
lease, a step within 24 hours or an unfinished video set) and reschedules `soty-catalog-video-swap-settle` and `soty-catalog-reinsert-settle`
to every ten seconds, idle but for one run a minute while nothing is accepted. No data changes. To go back: re-run
that function from 20270125100000 as `create or replace`, and `cron.schedule` both jobs with `* * * * *` and their
old commands (20270120200000, 20270125100000).

## 20270215100000 — a task and a launch on an agent are made once per request

Adds `create_team_task_once` and `add_team_agent_run_once` beside the functions they call, and their receipts. A web
that does not find them calls `create_team_task` and `add_team_agent_run` as before, so leaving them is harmless and
no web has to go back first. To go back:

```sql
drop function if exists public.create_team_task_once(uuid, uuid, text, text, uuid, uuid);
drop function if exists public.add_team_agent_run_once(uuid, uuid, uuid, text);
drop function if exists private.write_once_begin(uuid, uuid, uuid, text);
drop function if exists private.write_once_end(uuid, uuid, uuid, text, uuid);
drop table if exists private.write_once_receipts;
```

## 20270218100000 — the tariff reply says whether a paid tariff is current

Re-creates `private.team_tariff_json(uuid, uuid)` with one more key, `current`. A web without it
reads the state instead. To go back: re-run the function body from
`20261206141000_tariff_time_seam.sql`.

## 20270220100000 — the cron-history cleaner reads the expired end of the key

Replaces the body of `private.cleanup_cron_history(integer)`: same signature, lock, answer, grants and
job (`soty-cron-history-retention`); it removes the same rows and no longer reads the whole history. No
table, column, index or grant changes. To go back, run the previous body (20261202110000); nothing else
is needed, and either body can follow the other at any time. If pg_cron is ever re-created with its old
history kept, `runid` starts again below it and the new body does not reach the old rows; once, by hand:
`delete from cron.job_run_details where end_time < now() - interval '7 days' and status in ('succeeded', 'failed')`.

```sql
CREATE OR REPLACE FUNCTION private.cleanup_cron_history(p_limit integer DEFAULT 500)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  removed integer;
  cutoff timestamptz := pg_catalog.clock_timestamp() - interval '7 days';
begin
  if pg_catalog.to_regclass('cron.job_run_details') is null then return 0; end if;
  -- Managed cron history may permit SELECT/DELETE without UPDATE, which
  -- SELECT FOR UPDATE would require. Serialize this cleaner without that grant.
  if not pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended('soty:cron-history-retention', 0)
  ) then return 0; end if;
  with victims as (
    select d.runid from cron.job_run_details d
    where d.end_time < cutoff
      and d.status in ('succeeded', 'failed')
    -- pg_cron owns this managed table. Reuse its runid primary key rather
    -- than requiring ownership to create an additional extension-table index.
    order by d.runid
    limit least(greatest(coalesce(p_limit, 500), 1), 500)
  )
  delete from cron.job_run_details d using victims v
  where d.runid = v.runid and d.end_time < cutoff and d.status in ('succeeded', 'failed');
  get diagnostics removed = row_count;
  return removed;
end;
$function$;
```

## 20270220110000 — the catalog tick reads open work only

Five partial indexes, three listings/probes rewritten with the same answers, and the sweep of unused
re-stitched copies moved from `private.invoke_catalog_updater_worker()` to the job
`soty-restitch-copies-retirement` (every ten minutes, `private.sweep_unused_restitch_copies()`: up to ten
of the passes of 25 the invoker made each minute). No contract, data, table or column
changes, so the previous edge and web work with either side.

To go back, in this order. First the sweep: put the block back into the invoker, then stop the job (the
other way round the copies would wait). The anchor is the comment the migration left:

```sql
begin;
do $x$
declare
  body text;
  mark constant text := '  -- 20270220110000: unused re-stitched copies are swept by the job soty-restitch-copies-retirement.';
begin
  select pg_get_functiondef('private.invoke_catalog_updater_worker()'::regprocedure) into body;
  if strpos(body, mark) = 0 then raise exception 'CATALOG_INVOKER_COPY_SWEEP_MARK_MOVED'; end if;
  execute replace(body, mark, $block$  begin
    perform private.retire_unused_restitch_copies();
  exception when others then
    -- Housekeeping must not prevent dispatch of accepted work.
    null;
  end;$block$);
end;
$x$;
select cron.unschedule(jobid) from cron.job where jobname = 'soty-restitch-copies-retirement';
drop function if exists private.sweep_unused_restitch_copies();
commit;
```

Then the three previous bodies (each may also be put back alone; grants stay as they are):

```sql
CREATE OR REPLACE FUNCTION public.service_list_initial_catalog_recovery(p_limit integer DEFAULT 3)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_limit is null or p_limit not between 1 and 3 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return coalesce((
    with candidates as materialized (
      -- Cheap columns first. An intent's checkpoint averages ~100 kB compressed, and every
      -- read of it is a detoast, so only the few intents that can still owe a check read it.
      select i.id, i.team_id, i.actor_id, i.request_key, i.next_attempt_at, i.state, i.created_at,
             i.request_payload->>'restitchEnabled' as restitch,
             i.request_payload#>>'{videoPublication,mode}' as publication_mode
        from private.catalog_generation_intents i
       where i.request_payload->>'catalogVideoProtocolVersion' = '1'
         and i.request_key ~ '^product-catalog:[0-9a-f-]{36}$'
         and (
           (i.state in ('interrupted', 'create_started', 'created', 'finalized')
             and i.next_attempt_at <= statement_timestamp()
             and (i.lease_expires_at is null or i.lease_expires_at <= statement_timestamp()))
           or (
             i.state = 'registered'
             and not exists (
               select 1 from private.catalog_initial_publication_reverify r
                where r.intent_id = i.id
                  and (r.exhausted_at is not null or r.retry_after > statement_timestamp()))
             and (
               exists (
                 select 1
                   from private.catalog_initial_publication_checks ic
                   join private.catalog_video_publication_jobs j on j.id = ic.job_id
                  where ic.intent_id = i.id and ic.state = 'reading'
                    and j.state = 'blocked' and j.blocked_reason = 'legacy_adoption_required')
               or (
                 i.created_at > statement_timestamp() - interval '7 days'
                 and not exists (
                   select 1 from private.catalog_initial_publication_checks ic where ic.intent_id = i.id)
               )
             )
           )
         )
    ),
    owed as materialized (
      select c.*
        from candidates c
        join private.catalog_generation_intents i on i.id = c.id
        left join lateral (
          select jsonb_typeof(i.checkpoint->'initialVideoPlan') as plan_type,
                 case when i.checkpoint->>'materialId'
                           ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                      then (i.checkpoint->>'materialId')::uuid end as material_id
           where c.state = 'registered'
        ) ck on true
       where c.state <> 'registered'
          or (
            -- private.initial_publication_reverify_owed (20261207280000), by column; the
            -- pacing and the parts without the checkpoint were already asked above.
            ck.plan_type = 'object'
            and ck.material_id is not null
            and exists (
              select 1 from public.team_materials m
               where m.id = ck.material_id and m.team_id = c.team_id and m.lifecycle = 'active')
            and (
              exists (
                select 1
                  from private.catalog_initial_publication_checks ic
                  join private.catalog_video_publication_jobs j on j.id = ic.job_id
                 where ic.intent_id = c.id and ic.state = 'reading'
                   and j.state = 'blocked' and j.blocked_reason = 'legacy_adoption_required')
              or (
                c.created_at > statement_timestamp() - interval '7 days'
                and not exists (
                  select 1 from private.catalog_initial_publication_checks ic where ic.intent_id = c.id)
                and not exists (
                  select 1 from private.catalog_video_publication_policies p
                   where p.catalog_material_id = ck.material_id)
              )
            )
          )
    ),
    listed as (
      select o.team_id, o.actor_id, o.request_key, o.next_attempt_at, o.id,
             (o.state = 'registered') as reverify
        from owed o
       where not private.space_is_r2(o.team_id)
         and private.can(o.team_id, 'view', o.actor_id)
         and private.can(o.team_id, 'upload', o.actor_id)
         and (o.restitch = 'false' or private.can(o.team_id, 'process', o.actor_id))
         and (
           o.restitch = 'false'
           or o.publication_mode = 'scheduled'
           or exists (
             select 1 from private.catalog_video_sets s
              where s.catalog_intent_id = o.id and s.team_id = o.team_id
                and s.actor_id = o.actor_id and s.state = 'ready')
         )
       order by (o.state = 'registered'), o.next_attempt_at, o.id
       limit p_limit
    )
    select jsonb_agg(
             jsonb_build_object('teamId', x.team_id, 'actorId', x.actor_id, 'idempotencyKey', x.request_key)
             order by x.reverify, x.next_attempt_at, x.id)
      from listed x
  ), '[]'::jsonb);
end;
$function$;

CREATE OR REPLACE FUNCTION public.service_list_space_catalog_completions(p_limit integer DEFAULT 3)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_limit is null or p_limit not between 1 and 3 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('teamId', x.team_id, 'actorId', x.actor_id, 'idempotencyKey', x.request_key)
             order by x.next_attempt_at, x.id)
    from (
      select i.id, i.team_id, i.actor_id, i.request_key, coalesce(i.next_attempt_at, '-infinity') as next_attempt_at
      from private.space_catalog_variant_sets s
      join private.catalog_generation_intents i on i.id = s.catalog_intent_id
      where s.state = 'preparing'
        and i.team_id = s.team_id and i.actor_id = s.actor_id
        and i.request_key ~ '^product-catalog:[0-9a-f-]{36}$'
        and i.request_payload ->> 'catalogVideoProtocolVersion' = '1'
        and i.state in ('interrupted', 'create_started', 'created', 'finalized')
        and coalesce(i.next_attempt_at, '-infinity') <= statement_timestamp()
        and (i.lease_expires_at is null or i.lease_expires_at <= statement_timestamp())
        and private.space_is_r2(i.team_id)
        and private.can(i.team_id, 'view', i.actor_id)
        and private.can(i.team_id, 'upload', i.actor_id)
        and private.can(i.team_id, 'process', i.actor_id)
        and private.space_catalog_variant_progress(s.id) ->> 'state' = 'ready'
      order by coalesce(i.next_attempt_at, '-infinity'), i.id
      limit p_limit
    ) x
  ), '[]'::jsonb);
end;
$function$;

CREATE OR REPLACE FUNCTION private.quick_catalog_cleanup_due()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from private.quick_catalog_attempts a
    join private.quick_catalog_rows r on r.attempt_id = a.id and r.team_id = a.team_id
    join private.catalog_generation_intents i on i.team_id = a.team_id and i.actor_id = a.actor_id
      and i.request_key = 'product-catalog:' || r.child_key and i.state = 'registered'
    join public.team_product_catalogs c on c.team_id = i.team_id
      and c.material_id = case
        when i.result#>>'{catalog,materialId}' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (i.result#>>'{catalog,materialId}')::uuid
      end
    join public.team_materials m on m.id = c.material_id and m.team_id = c.team_id
    join public.teams t on t.id = m.team_id and t.storage_backend = 'r2'
    where (a.canceled_at is not null or r.canceled_at is not null)
      and m.connection_id is null and m.lifecycle = 'active'
  )
$function$;
```

The indexes can stay: nothing depends on them. To drop them, outside a transaction, one at a time:

```sql
drop index concurrently if exists private.catalog_generation_intents_open_idx;
drop index concurrently if exists private.catalog_generation_intents_registered_recent_idx;
drop index concurrently if exists private.space_catalog_variant_sets_preparing_idx;
drop index concurrently if exists private.catalog_video_sets_cancel_requested_idx;
drop index concurrently if exists private.process_upload_ownership_unpublished_idx;
```

## 20270311100000_launch_video_end_choice.sql

Roll the web, drive-ops and space-storage back first: all three call functions dropped here, and with the comparison below, a drive-ops that reads an absent
`restitchTail` as a picture has its Launches refused in a space whose end is a video. After this a
Launch with «Зашити відео» stops starting again in a space whose end is a picture, and a profile
with a video end cannot be saved. Profiles already saved with `restitchTail` keep it; the next save
of such a profile is refused until the key is taken out.

An older drive-ops drops a named picture when it reads a Launch, and then every start from the list
is refused with `LAUNCH_VERSION_CONFLICT`: run this as soon as drive-ops is back. Its first
statement takes the name out of the drafts; without it a picture is what they mean anyway. A page
opened before the web went back can still write one: run that statement again a day later.

```sql
update public.team_launches set draft_config = draft_config #- '{catalog,restitchTail}'
 where draft_config #>> '{catalog,restitchTail}' = 'image';
do $rollback$
declare
  d text;
begin
  d := pg_get_functiondef('public.service_accept_launch_catalog_video_generation(uuid,uuid,uuid,text,text,text,jsonb,jsonb,jsonb,jsonb)'::regprocedure);
  if strpos(d, 'launch_video_end_allowed') = 0 then raise exception 'LAUNCH_VIDEO_END_NOT_APPLIED'; end if;
  d := replace(d,
    $s$base:=private.effective_restitch_defaults_json(p_team,p_actor,coalesce(settings->>'endKind','image'));$s$,
    $r$base:=private.effective_restitch_defaults_json(p_team,p_actor);$r$);
  execute replace(d,
    $s$(settings-'updatedAt'-'updatedBy'-'builtin'-'endKind') is distinct from (base-'updatedAt'-'updatedBy'-'builtin'-'endKind') or not private.launch_video_end_allowed(p_team,settings->'endKind',private.effective_restitch_defaults_json(p_team,p_actor)->'endKind',p_config#>'{catalog,restitchTail}')$s$,
    $r$(settings-'updatedAt'-'updatedBy'-'builtin') is distinct from (base-'updatedAt'-'updatedBy'-'builtin')$r$);
  d := pg_get_functiondef('private.validate_launch_defaults_row()'::regprocedure);
  execute replace(d,
    $s$'videoPublication','restitchTail')) or (c ? 'restitchTail' and c->'restitchTail' not in ('"image"'::jsonb,'"video"'::jsonb)) or not private.launch_profile_catalog_video_valid(c)$s$,
    $r$'videoPublication')) or not private.launch_profile_catalog_video_valid(c)$r$);
  d := pg_get_functiondef('private.effective_restitch_defaults_json(uuid,uuid,text)'::regprocedure);
  d := private.restitch_patch_once(d, 'p_actor uuid, p_end text)', 'p_actor uuid)');
  execute private.restitch_patch_once(d,
    $s$  -- The end chosen for this video, over the member's own; null keeps theirs.
  if p_end = 'image' then
    base := base - 'endKind';
  elsif p_end = 'video' and private.space_is_r2(p_team) then
    base := base || jsonb_build_object('endKind', 'video');
  end if;
$s$, '');
end
$rollback$;
drop function private.launch_video_end_allowed(uuid, jsonb, jsonb, jsonb);
drop function private.effective_restitch_defaults_json(uuid, uuid, text);
drop function public.service_restitch_settings_for_end(uuid, uuid, text);
drop function public.service_draw_restitch_screens_for_settings(uuid, uuid, jsonb, uuid[]);
drop function public.draw_restitch_screens_for_end(uuid, text, uuid[]);
drop function private.restitch_pool_user(uuid, uuid);
```

## 20270311110000_launch_carries_manual_edits.sql

Roll the web back first, or its «Перенести» is accepted and does nothing. Revisions already written
with carried edits stay as they are: every reader takes `result_overrides` from any revision.

```sql
do $rollback$
declare
  d text := pg_get_functiondef('public.service_accept_launch_generation_unfenced(uuid,uuid,uuid,text,text,text,jsonb,jsonb,jsonb)'::regprocedure);
begin
  if strpos(d, 'launch_carried_overrides') = 0 then raise exception 'LAUNCH_CARRY_NOT_APPLIED'; end if;
  execute replace(replace(d,
    'config,sources,original_url,generated_url,sub_values,result_overrides,created_by)',
    'config,sources,original_url,generated_url,sub_values,created_by)'),
    $s$p_preview->'subValues',private.launch_carried_overrides(p_preview->'carryOverrides',(p_config->>'campaignCount')::integer),p_actor);$s$,
    $r$p_preview->'subValues',p_actor);$r$);
end
$rollback$;
drop function private.launch_carried_overrides(jsonb, integer);
```

## 20270311120000_launch_draft_snapshots.sql

Roll the web back first: its «History» and «Restore» call both functions. The kept drafts are lost;
launches, their versions and their current settings are not touched.

```sql
drop function public.keep_launch_draft(uuid, uuid);
drop function public.list_launch_draft_snapshots(uuid, uuid);
drop table private.launch_draft_snapshots;
```

## 20270311130000_a_new_catalog_finds_its_intent_by_index.sql

Stores nothing; nothing calls it by name. Put the function back as 20261207172000 made it (its grants
stay). After this a new catalog again reads every intent of its space, and a space with hundreds of
catalogs cannot make one within the 8 s a call may take.

```sql
create or replace function private.seed_new_catalog_profile_variant_count()returns trigger language plpgsql security definer set search_path='' as $$
declare accepted integer;
begin
 if new.video_variant_count=1 then
  select(i.request_payload->>'videoVariationCount')::integer into accepted from private.catalog_generation_intents i join public.team_product_catalogs c on c.material_id=new.catalog_material_id and c.team_id=new.team_id where i.team_id=new.team_id and i.state='registered'and i.request_payload->>'catalogVideoProtocolVersion'='1'and coalesce(i.checkpoint->>'materialId',i.result#>>'{catalog,materialId}')=new.catalog_material_id::text and(i.request_payload->>'videoVariationCount')::integer between 1 and c.product_count order by i.updated_at desc limit 1;
  if accepted is not null then new.video_variant_count:=accepted;end if;
 end if;
 return new;
end;$$;
```

## 20270301100000 — a paid AI job charges only for the units not paid for yet

Adds the columns `subject` and `units` (both empty in every existing row), the check `ai_jobs_units_check`
and the index `private.ai_jobs_subject` to `private.ai_jobs`, and
`public.service_ai_job_claim_units(uuid,text,text,text,integer,integer,integer,integer)` (service role only).
No existing function is changed, so the `inserts-plan` deployed before it keeps working. Undo: deploy the
previous `inserts-plan` first, then drop the function, the index, the check and the two columns. What was
charged stays charged; one variation more is again priced as a new job.

## 20270303100000 — a computer busy in one space is not silent in the person's others

Stores nothing. Put the function back as 20261231934500 made it (its grants stay):

```sql
create or replace function private.catalog_executor_last_seen(
  p_team uuid, p_actor uuid, p_installation uuid
) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select greatest(
    (select max(greatest(coalesce(d.last_claim_at, '-infinity'), coalesce(d.last_probe_at, '-infinity'),
                         coalesce(d.last_rotation_at, '-infinity'), d.created_at))
       from private.team_recovery_delegations as d
      where d.team_id = p_team and d.actor_id = p_actor and d.revoked_at is null
        and (p_installation is null or d.installation_id = p_installation)),
    (select max(v.heartbeat_at)
       from private.catalog_video_sets as s
       join private.catalog_video_variants as v on v.video_set_id = s.id and v.state = 'working'
      where s.team_id = p_team and s.actor_id = p_actor
        and s.state in ('accepted', 'preparing', 'unknown')
        and (p_installation is null or s.executor_id = p_installation)))
$$;
```

## 20270228100000 — nobody gives in a space more than they hold

Reverse steps, in this order, inside one transaction. They bring back the hole: anyone with
"Manage members" can make themselves an admin. Reverse 20270228110000 first: it calls the rule.

1. Run again the previous bodies of the ten functions, from the files that own them:
   `public.update_membership` and `public.remove_member` from 20260801100000,
   `public.resend_invitation` from 20261130100000, `public.create_invitation`,
   `public.service_direct_add_registered_member` and `private.revoke_departed_inviter_links` from
   20261207110000 (each as `create or replace`), `public.accept_invitation` from 20261228000000,
   `private.team_invitation_identity_matches`, `public.revoke_invitation` and
   `public.decline_invitation` from 20260801095000.
2. Only then drop what is new, the rule they called last:

```sql
drop trigger if exists revoke_former_owner_links on public.teams;
drop function if exists private.revoke_former_owner_links();
drop function if exists private.membership_only_lowers(uuid, uuid, text, jsonb);
drop function if exists private.member_authority_covers(uuid, uuid, text, jsonb);
drop function if exists private.member_role_within(uuid, uuid, text);
```

The migration revokes, once, the pending invitations their inviter could not write under the rule.
Those, and the ones revoked since because their inviter was lowered or handed the space over, stay
revoked; send them again.

## 20270228110000 — what an invitation link means to the person who opened it

```sql
drop function if exists public.read_linked_invitation(uuid);
```

Reads only, no data. A page that asks for it and does not find it says one general sentence.

## 20270228120000 — keys stay on the server, a link takes "Download", erasing takes "Delete"

Roll the web back first, the database second (and forward the other way round: the database, then
the web). The new page reads `list_team_account_two_factor_accounts` together with the accounts:
without it the Accounts page, the account picker in tasks and the account search in the palette
fail for everybody.

Reverse steps, inside one transaction. They hand every 2FA key of a space to all its members again.

1. Run again the previous bodies (each as `create or replace`):
   `public.list_team_account_two_factor_seeds` from 20260929100000,
   `public.space_share_link_get_or_create` from 20270105100000, `public.delete_team_account` and
   `public.delete_team_account_agent` from 20260905100000 with
   `perform private.account_workspace_lock(p_team, auth.uid());` first in the body (20261202142000),
   `public.delete_team_label` from 20260906220000.
2. Drop what is new, once no page of the new web is served:

```sql
drop function if exists public.list_team_account_two_factor_accounts(uuid);
drop function if exists public.get_team_account_two_factor_code(uuid, uuid);
drop function if exists public.get_team_account_two_factor_seed(uuid, uuid);
drop function if exists private.totp_code(text, timestamptz);
drop function if exists public.list_removed_team_labels(uuid, text);
drop function if exists public.restore_team_label(uuid, uuid);
drop function if exists public.erase_removed_team_label(uuid, uuid);
```

Leave `private.removed_labels`: it is the only copy of the tags removed since. Stored keys and
issued links are not touched either way.

## 20270310100000 — closing public links

Additive. Drop the functions; a page that asks for them then
shows no mark and says one general sentence on "Close link":

```sql
drop function if exists public.space_share_links_close(uuid, uuid[], uuid, boolean);
drop function if exists public.space_share_links_count(uuid, uuid[]);
drop function if exists public.space_share_links_open(uuid, uuid[]);
drop function if exists private.space_share_links_caller(uuid, uuid[]);
drop function if exists private.space_share_tokens_in_ads(uuid);
drop function if exists private.space_share_links_held(uuid, uuid[]);
```

Leave the columns `revoked_by` and `close_request`, their indexes and every `revoked_at`: a link a
person closed has to stay closed. Never set `revoked_at` back to null: it would open addresses that
people were told are dead.

## 20270314100000 — public links give a ready clean copy

Forward: the database, then `space-storage-sweeper`, then the website, then `space-storage`, then
wait until `npm run analytics -- space-storage` shows `public_links.queued` = 0, and only then the
files host (Worker). The website goes before `space-storage` because the former one takes the answer
`preparing` for a failure; a tab that stayed open says so until it is reloaded. Back: the Worker
first, then `space-storage` and the website, then the first statements below; the sweeper only when
no copy is left, and the rest of the database last. The former sweeper does not know the address of
a clean copy and refuses to delete it (`INVALID_INPUT`, seen on the beta). The former Worker asks
`service_space_share_resolve`, which is still there, and cleans on the way out by itself.

First stop the new work, and let the copies go while the new `service_claim_space_object_purges`
still stands: the former one takes a copy of a living file for wanted and keeps it.

```sql
select cron.unschedule('soty-space-share-copies');
drop trigger if exists space_share_link_issued on public.space_share_links;
drop trigger if exists space_share_links_closed on public.space_share_links;
drop trigger if exists space_share_links_gone on public.space_share_links;
drop trigger if exists space_share_content_changed on public.team_materials;
drop trigger if exists space_share_content_gone on public.team_materials;
drop trigger if exists space_share_file_restored on public.team_materials;
update public.space_share_links set previous_object_id = null where previous_object_id is not null;
delete from private.space_share_files;
with gone as (
  update public.space_objects set state = 'purge_pending'
  where variant = 'clean' and state <> 'purged' returning id, team_id, r2_key)
insert into public.space_object_purges (object_id, team_id, r2_key, due_at, reason, attempts)
select id, team_id, r2_key, now(), 'orphan', 1 from gone
on conflict (object_id) do update set state = 'due', due_at = now(), next_attempt_at = now(), attempts = 1;
```

`attempts = 1` says that a deletion has begun, so nothing takes the copy back. When this
is 0, put the former sweeper back and go on:

```sql
select count(*) from public.space_objects where variant = 'clean' and state <> 'purged';
```

Then:

```sql
drop view if exists public.analytics_space_share_files;
drop function if exists public.service_space_share_open(text);
drop function if exists public.service_claim_space_share_file();
drop function if exists public.service_space_share_file_progress(uuid, uuid, text, boolean);
drop function if exists public.service_finish_space_share_file(uuid, uuid, text, bigint, text);
```

Then run again the bodies of `public.service_claim_space_object_purges` and
`private.invoke_space_storage_sweeper` from 20261226380000 as `create or replace`, and drop
`private.space_share_tick()`, `private.space_share_link_issued()`,
`private.space_share_links_closed()`, `private.space_share_content_changed()`,
`private.space_share_file_restored()`,
`private.space_share_settled(uuid)`, `private.space_share_release(uuid[])`,
`private.space_share_ask(uuid, integer)`, `private.space_share_wake()`,
`private.space_share_has_work()`, `private.space_share_pause(integer)`,
`private.space_share_copy(uuid)`, `private.space_share_held(uuid)`.

Keep the variant `clean` in the check and the column `previous_object_id`: rows use them. The private
tables `space_share_files` and `space_share_unranked` may stay or go; before the migration is run
again they have to go, for it creates them.

## 20270305130000 — a quick batch waits for its space

Undo in one transaction: reverse the seven pieces its `$patch$` block lists (each `new` text back to
its `old`; the claim has its piece three times), then
`drop function if exists private.wake_space_quick_catalogs(uuid);`. No row changed when it was applied.
Rows admitted meanwhile keep the sender's day in `nameSnapshot.date`, which every worker reads. Undone,
a row made while its space is closed ends `failed` with PERMISSION_DENIED again.

## 20270305120000 — picture catalogs are live

Undo first of the three. Re-run the bodies of `private.live_product_catalogs`,
`private.catalog_schedule_hold_reason`, `private.settle_catalog_schedule_holds` (20261231933000 or the
last migration that names each), `private.vady_catalog_live` and `private.catalog_settings_observation`,
then `drop view private.live_catalog_sources;`. No row changed when it was applied. After the undo the
next minute's pass holds the schedules of picture catalogs again (`source_unavailable`); the hold keeps
the interval, so nothing is lost.

## 20270305110000 — a paused round outlives the sweepers

In `service_sweep_catalog_updater_rounds`, `private.settle_catalog_round_limits`,
`private.settle_catalog_stuck_shapes` and `private.vady_check_catalog_attempt_stuck` remove the
conditions that name `private.catalog_round_paused_by_tariff`; in `private.dispatch_workspace_recovery`
drop `entry.kind='catalog_round' and` before the attempts check and set `round_due_at=entry.round_due_at`
again; then drop the function. No row changed. Undone, a space closed in the middle of a round loses
that catalog's schedule when it is paid for.

## 20270305100000 — an R2 publication waits and returns

Undo in one transaction: reverse the fourteen pieces its `$patch$` block lists (each `new` text back to
its `old`), then

```sql
drop function if exists private.requeue_space_catalog_publications(uuid);
drop function if exists private.space_catalog_publication_parked(uuid);
update private.catalog_video_publication_jobs set preparation_error_code = null, preparation_error_at = null
 where preparation_error_code = 'STORAGE_QUOTA_EXCEEDED';
```

and put the check `catalog_video_publication_jobs_preparation_error_code_check` back without
`STORAGE_QUOTA_EXCEEDED`. Keep the change of 20270221110000 in
`private.space_catalog_publication_claimable`: patch the body, do not re-run an old one. The page that
reads `waitReason` works without it. Undone, the due jobs of closed R2 spaces are blocked again.

## 20270320100000, 20270320110000, 20270320120000, 20270320130000, 20270320140000, 20270320150000, 20270320160000 — a space as a folder

Additive: three triggers on `team_materials`, one on `team_members`, `teams`, `profiles`,
`team_product_catalogs` and `private.catalog_video_r2_uses`, ten private tables, eighteen
`service_space_folder_*` functions, one policy on `realtime.messages`, two
`cron` jobs, one class of Vady (`storage.folder_audit`), and `'folder'` among the values
`space_uploads.ingress` may have. Off for every space until `service_space_folder_enable(team, true)`.

If the push stops with `canceling statement due to lock timeout`, a long transaction was writing one of these
tables. The file that stopped has left nothing and is not in the history, the ones before it are there whole:
find the transaction in `pg_stat_activity` (the oldest `xact_start`) and repeat the same push. Do not raise
the limit: while a trigger waits, every writer of the table waits behind it.

To switch it off for one space: `select public.service_space_folder_enable(team, false)`. Its
computers are closed with `FOLDER_OFF`, the channel gets a new name and the uploads under way are over in
the same transaction; the sweeper of the web gives their room back within a minute or two. For all
spaces: the same over `private.space_folder_flags where enabled`, one space per transaction.

To take the cost and the risk off writers without a release (the journal then lies, so every stream
must be retired before the triggers come back; Vady reports them as `trigger_off` until then):

```sql
drop trigger space_folder_track_insert on public.team_materials;
drop trigger space_folder_track_update on public.team_materials;
drop trigger space_folder_track_delete on public.team_materials;
drop trigger space_folder_member_rights on public.team_members;
drop trigger space_folder_team_rights on public.teams;
drop trigger space_folder_profile_rights on public.profiles;
drop trigger space_folder_catalog_video on public.team_product_catalogs;
drop trigger space_folder_catalog_use on private.catalog_video_r2_uses;
drop policy space_folder_listen on realtime.messages;
```

The daily cleaning alone, if it is the one that is in the way: nothing breaks without it, the tables
only grow.

```sql
select cron.unschedule('soty-space-folder-cleaning');
```

The nightly audit alone: it only reads the journal and writes down what is wrong, so nothing of the folder
depends on it. Its class goes silent with it, or it would say `audit_late` after three days.

```sql
select cron.unschedule('soty-space-folder-audit');
update private.vady_classes set enabled = false where class = 'storage.folder_audit';
```

What the audit has found is mended by building the journal of that space anew: switch it off, repeat
`select private.space_folder_retire('<team>')` until it says `retired`, switch it on. Its computers have to
open the folder again.

To let the computers read and change nothing, without a release:

```sql
revoke execute on function public.service_space_folder_create(text, text, text, uuid, text) from service_role;
revoke execute on function
  public.service_space_folder_update(text, text, text, uuid, text, uuid, bigint) from service_role;
revoke execute on function public.service_space_folder_upload(
  text, text, text, uuid, text, bigint, text, text, timestamp, jsonb, uuid, text, boolean) from service_role;
revoke execute on function
  public.service_space_folder_upload_finish(text, text, uuid, jsonb, uuid, text) from service_role;
revoke execute on function
  public.service_space_folder_trash(text, text, text, uuid, text, jsonb, integer) from service_role;
revoke execute on function
  public.service_space_folder_restore(text, text, text, jsonb, text) from service_role;
```

The last but one of these alone, if only the deleting is in doubt: everything else goes on, and a file deleted on
a disk stays in the space until the grant is back. What a folder has thrown away lies in the ordinary trash of the
space, for the ordinary seven days, and comes back from there in the web like anything else; all that one gesture
threw away is in `private.space_folder_trashed` under one `gesture`.

An upload that was under way keeps its room until its term is over; then the sweeper of the web
(`service_expire_space_uploads`) closes it as any other.

They then hear `500`, keep what a person did and ask again; a grant brings it back. What was changed from
a folder is an ordinary change of the space, and nothing has to be undone.

Then, when nothing calls the edge function, unschedule both jobs and take the class out of Vady, its
dossier `supabase/functions/vady/dossiers/storage.folder_audit.md` with it:

```sql
delete from public.vady_findings where class = 'storage.folder_audit';
delete from private.vady_classes where class = 'storage.folder_audit';
drop function private.vady_check_storage_folder_audit();
```

`public.restore_space` writes to `private.space_folder_trashed` since 20270320160000. Before that table goes, create
the function anew from 20270309100000 (section 3), or no deleted space can come back.

After that drop the `service_space_folder_*` functions, the `private.space_folder_*` functions, the type
`private.space_folder_spot` and the tables `private.space_folder_streams`, `_commits`, `_entries`, `_ops`,
`_uploads`, `_mounts`, `_flags`, `_audits`, `_drift`, `_trashed`. Leave the
check of `space_uploads.ingress` as it is: rows with `'folder'` stay after the folder is gone. No other data depends on them: the tables hold a copy of the tree
and the hashes of the tokens and of the hardware numbers, nothing that a person made.

### After the database was restored from a copy

The journal counts on from the copy, so the cursors of the computers point into a history that is no
longer there. Before the edge function is started again, and once:

```sql
select private.space_folder_new_epoch();
```

It gives every space a new epoch and its channel a new name, and answers with the number of spaces.
Each computer then gets `410` with an epoch it does not know, puts aside what it has and builds its
folder anew; nothing on a disk is deleted. Without this query a computer goes on from its old cursor:
it deletes files that Soty has and shows files that Soty has not.

After it, switch no folder off, take nobody out of a space and give nobody a lesser role until the
computers have been heard. A computer that asks and is told `403` instead of `410` compares the `epoch` in
that answer with the one it knows, and still puts aside what is only on its disk. One that asks nobody
cannot: signing out without a network trusts the mirror of the computer, which believes that Soty has files
the copy has not, and deletes them. How many have not asked yet:

```sql
select count(*) from private.space_folder_mounts m
  join private.space_folder_streams s on s.team_id = m.team_id
 where m.state = 'active' and m.asleep_at is null and m.channel_epoch < s.channel_epoch;
```

It never reaches zero while a computer is switched off, so settle on a day and not on the number.

## 20270325140000 — a place of the atlas has a list of videos

Roll the web back first: a build with lists calls the new functions. The build before them works on
this database as it is, so undoing is only for removing the feature. In one transaction, drop what is
new, keep one video a place (its first), and give the table its old key back:

```sql
drop function if exists public.knowledge_guide_list();
drop function if exists public.knowledge_video_watched(integer, integer);
drop function if exists public.admin_list_knowledge_place_videos();
drop function if exists public.admin_save_knowledge_place_video(integer, text, text, integer, text, text);
drop function if exists public.admin_remove_knowledge_place_video(integer);
drop function if exists public.admin_order_knowledge_place_videos(text, integer[]);
drop table if exists public.knowledge_video_progress;
delete from public.knowledge_videos v using public.knowledge_videos f
 where f.place = v.place
   and (f.youtube_id is null, f.position, f.id) < (v.youtube_id is null, v.position, v.id);
update public.knowledge_videos v set version = greatest(k.version, 1)
  from public.knowledge_places k where k.place = v.place;
drop index public.knowledge_videos_place_youtube_key;
alter table public.knowledge_videos drop constraint knowledge_videos_pkey;
alter table public.knowledge_videos drop column id, drop column position,
  drop column title_uk, drop column title_en;
alter table public.knowledge_videos add primary key (place);
```

Then re-run the bodies of `knowledge_guide_state` and `knowledge_guide_mark` (20270129410000),
`admin_set_knowledge_video` and `admin_list_knowledge_videos` (20270129400000), and:

```sql
drop function if exists private.save_knowledge_video(integer, text, text, integer, text, text);
drop function if exists private.knowledge_place_progress(uuid, text);
drop function if exists private.knowledge_watch(uuid, integer, integer);
drop function if exists private.knowledge_place_row(uuid, text, integer);
drop function if exists private.knowledge_videos_for(uuid);
drop function if exists private.knowledge_place_settle(text);
alter table public.knowledge_places drop column version;
alter table public.knowledge_guide_progress drop column dismissed_by_person;
```

What is lost: every video after a place's first, the titles, and who watched which video. The new
places can stay: a place without a video is not shown to anyone.

## 20270331100000 — the team's pool

Before it, while people work, `supabase/prefill/20270331100000_team_pool_shares.sql` may write whose every
file is (`psql -X -v ON_ERROR_STOP=1 -f`, its own connection): two empty columns and batches of 500. The
migration ends the same without it and only holds its locks longer; past two seconds it is cancelled whole.
Taken back before the migration by `supabase/rollback/20270331100000_team_pool_shares_prefill.sql`, which
refuses after it. `tests/team-pool-prefill-sql.test.ts` compares both ways row by row.

`supabase/rollback/20270331100000_team_pool_shares.sql` with `psql -v ON_ERROR_STOP=1`, as the role that
applied the migration; later migrations of the pool go back before it, and it goes back before 099
(`20270225*`), whose functions it asks. One transaction: it puts the five
functions edited in place back word for word (`service_admit_space_upload`,
`service_catalog_video_r2_resolve`, `service_reserve_space_creative_image`,
`private.space_catalog_copy_ledger`, `private.scheduled_restitch_stays`), drops the triggers, functions,
four tables and five columns, and refuses while a function that stays names one of them. Lost: the shares
and seats given by hand, who runs a pool, whose helper is whose. No file and no plan changes.
Where the space is a folder on a computer (`20270320140000`), its `service_space_folder_upload` is the sixth
function put back; that piece alone, while this migration stands, goes in again with
`select private.pool_patch_folder_upload();`.
`tests/team-pool-existing-sql.test.ts` applies it over a team with files, takes it back and compares;
`tests/team-pool-folder-order.test.ts` does so with the folder, whichever came first.
The pool holds only while paying is open: `update private.billing_settings set enabled = false` gives every
space its one limit back at once, but stops new payments too.

## 20270331110000 — who runs the team's pool

The web and the `team-invitations` function go back first: they call what this one brought. Then
`supabase/rollback/20270331110000_team_pool_manage.sql` with `psql -v ON_ERROR_STOP=1`, as the role that
applied the migration, and before `20270331100000`. One transaction: it puts the four functions edited in
place back word for word (`get_space_storage_summary`, `get_catalog_storage_breakdown`,
`list_space_storage_items`, `service_direct_add_registered_member`), drops the triggers, functions, three
tables and the index, and refuses while a function that stays names one of them. Lost: open requests, the
colours of the buyers and the journal of who gave what to whom. The shares stay and hold, and every member reads the numbers of the
whole space again. `20270331090000` (error codes) stays: rows nobody reads.

## 20270331120000 — a catalog that will not fit is told before it starts

`supabase/rollback/20270331120000_team_pool_catalog_room.sql` with `psql -v ON_ERROR_STOP=1`, as the role
that applied the migration, and before `20270331110000`. One transaction: it puts
`service_admit_quick_catalogs` back word for word, drops the trigger on `catalog_generation_intents`, five
functions and the view `analytics_team_pools`, and refuses while a function that stays names one of them.
Nothing written is lost. The edge may stay ahead: it only passes on numbers a refusal may carry.

## 20270403100000 — чарунки for a watched video never burn

One check on `private.ai_credit_bonuses`; nothing reads it. Without it the atlas still gives its cells
with no last day.

```sql
alter table private.ai_credit_bonuses drop constraint if exists ai_credit_bonuses_watched_stay_check;
```

## 20270401100000 — чарунки for a watched video

To stop paying, nothing is rolled back: `update private.ai_settings set knowledge_reward_enabled =
false where id;`. The atlas says nothing of чарунки from the next opening on, what is watched is
still written down, and switching it on again pays for it. `knowledge_reward_cells` is the size.

To remove the feature, roll the web back first (this build reads `knowledge_atlas_open`, the one
before it reads `knowledge_guide_list`, which stays). The cells already given stay with people: they
are ordinary rows of `private.ai_credit_bonuses`.

```sql
begin;
drop function if exists public.knowledge_video_played(integer, integer, integer[], boolean);
drop function if exists public.knowledge_atlas_open();
drop function if exists private.knowledge_reward_json(uuid, integer);
drop function if exists private.knowledge_reward_settle(uuid);
drop function if exists private.knowledge_reward_cells(uuid);
drop function if exists private.knowledge_video_needs(integer);
drop table if exists private.knowledge_video_rewards;
drop table if exists private.knowledge_video_views;
alter table private.ai_settings
  drop column if exists knowledge_reward_enabled,
  drop column if exists knowledge_reward_cells;
commit;
```

Applied again after that, the migration forgets who was paid: everybody could earn each video once
more. Keep a copy of `private.knowledge_video_rewards` if it is to come back.

## 20270402100000 — the Telegram support bot

It starts off; to stop it, switch it off and leave the rest:

```sql
update private.support_settings set enabled = false;
```

While it is off the webhook answers Telegram and keeps nothing, so what people write then is lost to
support; to be told so by Telegram instead, remove the webhook. To take it out entirely (the
conversations go with it):

```sql
select cron.unschedule('soty-support-bot');
drop view public.analytics_support_conversations, public.analytics_support_days, public.analytics_support_state;
do $$
declare door record;
begin
  for door in select p.oid::regprocedure as signature
    from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
    where (n.nspname = 'private' and p.proname like 'support\_%')
       or (n.nspname = 'public' and p.proname like 'service\_support\_%')
  loop execute format('drop function %s', door.signature); end loop;
end $$;
drop table private.support_outbox, private.support_messages, private.support_usage,
  private.support_conversations, private.support_updates, private.support_counters, private.support_settings;
```

Nothing else reads these objects, except the payout messages of the referral program once they use
`service_support_payouts_topic`: without it they go to the group's general topic.

## 20270128600000 — a full space is told as «no room», not «could not process»

Adds `private.space_variant_run_out_of_room(uuid)`, `private.space_creation_out_of_room(uuid)`,
`private.quick_catalog_row_out_of_room()` and the trigger `quick_catalog_row_out_of_room` on
`private.quick_catalog_rows`; replaces `private.close_failed_space_creation_videos(integer)`
(last body 20261231936000), `private.catalog_intent_variants_failed_park()` (20261231997000) and
`private.vady_user_failure_codes()` (20261231996970), and adds the code to the list of
`public.analytics_catalog_generations` (20261221190000). No table changes and no row is rewritten.
Undo, in this order: `drop trigger quick_catalog_row_out_of_room on private.quick_catalog_rows;`, run
the three replaced functions' earlier bodies from the files above as `create or replace` (and
`alter function private.catalog_intent_variants_failed_park() security invoker;`), then drop the three
added functions. The view may keep the code; without it creations of a full space read `UNKNOWN`. Creations already closed with `STORAGE_QUOTA_EXCEEDED` stay so; every web build since
R2 spaces knows that code. An interrupted creation already parked keeps `next_attempt_at = infinity`.

## 20270422110000 — a team of spaces

Adds the tables `private.crew_spaces`, `private.crew_asks`, `private.crew_past`, the column
`private.billing_price_rules.team_clips_month`, the trigger `teams_crew_archived` on `public.teams`
and the functions `crew_*`, `admin_crew_*`, `space_home`, `space_on_team`, `space_on_team_at` and
`person_label`. No row that exists is changed. To stop it without taking it out:
`revoke execute on function public.crew_ask(uuid, text), public.crew_join(uuid, uuid) from authenticated;`
and nobody joins any more. To take it out, run `supabase/rollback/20270422110000_crew_of_spaces.sql`
after the rollbacks of the later migrations that stand on it; who was in a team is lost.

## 20270422120000 — the inserts of a team

Adds the tables `private.space_insert_roots`, `private.space_insert_sets`, `private.space_insert_clips`
and `private.crew_looks`, and the functions behind the «Team inserts» settings, the studio's team
folders and the clips looked at within the tariff. No row that exists is changed. A trigger on
`public.team_materials`, `space_insert_moved`, writes when a clip or its folder is moved out of the
team's folders; to stop it alone: `alter table public.team_materials disable trigger space_insert_moved;`
(the week of a moved clip then begins with the next refresh). To stop only the
looks within the tariff (whoever presses pays again): `update private.billing_price_rules set
team_clips_month = 0;`. To take the team's folders out of the studio and leave the rest: `revoke execute
on function public.space_inserts(uuid) from authenticated;`. To take it all out, run
`supabase/rollback/20270422120000_team_inserts.sql`, before that of 20270422110000: the picked folders
are lost, what the clips show stays.

## 20270423100000 — the «Team» plan tried out without money

Adds `private.billing_trials`, the columns `private.billing_settings.trial_enabled` and
`billing_invoices.trial`, and the functions behind the trial. Nothing opens until an administrator puts
a person on it. To stop it without taking it out, switch «Trial run of plans» off in the administration
(`admin_set_billing_trial(false)`): everybody on it gets back the plan they had. To take it out, run
`supabase/rollback/20270423100000_team_tariff_trial.sql`, after that of 20270423110000. The mark
`billing_invoices.trial` stays: without it those invoices would read as sales.

## 20270423110000 — the spaces of a team live on the head's plan

Adds the shares of a team's plan and the cron job `soty-crew-shares`; no row that exists is rewritten.
To take it out, run `supabase/rollback/20270423110000_team_shares.sql`, before that of 20270423100000:
every joined space is on its own plan again, with the days it stood given back.

## 20270423120000 — the codes of the trial and of the shares

Adds six rows to `public.team_error_codes`. Nothing to undo: a code nobody raises does no harm, and
receipts already written may name it.

## 20270423130000 — what the analytics reads of the trial and the shares

Adds the view `public.analytics_crew_spaces` and the column `trial` at the end of
`public.analytics_billing_invoices`. To take it out, run
`supabase/rollback/20270423130000_team_trial_analytics.sql`, before that of 20270423110000.

## 20270425100000 — the history of a space refuses people who are not in it

Changes one condition of `public.list_team_audit_events`; no row and no grant changes. Taking it out
(`supabase/rollback/20270425100000_team_audit_membership.sql`) opens the history of every space to any
signed-in person who knows its id, so do it only if an owner or an admin is refused.

## 20270426100000 — a person's own agent works in Soty through a key

Adds four tables `private.agent_access_*`, the functions behind them, a trigger that marks a line of a
space's history as an agent's, and the cron job `soty-agent-access-sweep`; no row that exists is
rewritten. To stop every agent without taking it out:
`update private.agent_access_keys set revoked_at = now() where revoked_at is null;`. To take it out, take
the edge function `mcp` out first and run `supabase/rollback/20270426100000_agent_access.sql`: the keys
and the journal of the agents are lost, what the agents made stays.

## 20270428090000 — the code of a space without product pictures

Adds one row to `public.team_error_codes`. Nothing to undo: a code nobody raises does no harm, and
receipts already written may name it.

## 20270428100000 — a space without product pictures is a final answer

Changes conditions in six functions and adds the code to `private.vady_user_failure_codes()`, to the
view `public.analytics_catalog_generations` and to the analytics guard; no row changes. To take it out, run
`supabase/rollback/20270428100000_empty_picture_pool_is_final.sql`: the functions of this release then get a bare
WRONG_STATE and repeat it as before. The code stays: rows may already name it.

## 20270429100000 — a catalog stopped for want of a picture takes the pictures added since

Changes conditions in `private.freeze_launch_catalog_resources` and `public.service_plan_catalog_resources`
and adds `private.catalog_pictures_awaited`; no row changes. To take it out, run
`supabase/rollback/20270429100000_empty_picture_pool_retry_redraws.sql`: a launch that started without
pictures then needs a new start after they are added.

## 20270430090000 — the codes of the people of a team

Adds two rows to `public.team_error_codes`. Nothing to undo: a code nobody raises does no harm, and
receipts already written may name it.

## 20270430100000 — a «Team» plan is people, and one that does not end

Makes `private.crew_shares` anew (it stops with `CREW_TABLES_IN_USE` when a row is there or in
`private.crew_asks`), adds `private.crew_standing`, three columns of `private.crew_spaces`, three guards and
seven functions for the page; no other row changes. To take it out, let the team go first, on purpose:
`select private.crew_standing_end(home_id) from private.crew_standing;` gives every space its own plan back
with the days it stood. Then run `supabase/rollback/20270430100000_team_people.sql`; it refuses while there
is a plan that stays or a place in any team.

## 20270430110000 — the places of a «Team» plan, after their review

Replaces six functions of 20270430100000 and adds `private.crew_waiting`, `private.crew_back` and
`private.crew_left`. `private.r2_spaces_owned` and `public.restore_space` no longer count a space a team let go.
`private.crew_spaces.own_members` may be empty: the head has said nothing, and the plan says it. Run `supabase/rollback/20270430110000_team_people_places.sql` before the reverse of 20270430100000. It brings back what the review found: an invitation answered with «a new space» writes
`public.storage_r2_pilots`, so take it out only together with 20270430100000. Spaces made for places meanwhile
stay as they are: off a team they are closed like any space without a plan, and count again among the spaces
their owner may have.

## 20270430120000 — the way out of a closed space, for its owner

Adds five functions and changes lines in `public.get_space_removal_preview`, `public.delete_space`,
`public.get_my_space_access` and `private.crew_back`; no row changes. To take it out, put the space-storage
function and the web of before it back first, then run
`supabase/rollback/20270430120000_closed_space_exit.sql`. Files and spaces deleted meanwhile stay deleted; a
space can still be brought back for its week.

## 20270501100000 — Vady: the heartbeat reads the end of the cron journal

Changes one read in `private.vady_heartbeat`: the last three runs of `soty-vady-checks` are looked for from
the newest run back, among the last 10 000, not in the whole of `cron.job_run_details`. No row, schedule or
grant changes, and nothing in the schema `cron`. To take it out, run
`supabase/rollback/20270501100000_vady_heartbeat_reads_the_journal_tail.sql`: on a busy disk the heartbeat can then run
into its 15 s again and say nothing.

## 20270502100000 — a closed space deletes a big folder in short calls

Changes the loop of `public.closed_space_delete_files`: portions of 25 files, their deferred triggers inside the
portion, and no portion that would not fit into 3.5 s. No row, grant or signature changes, and the web asks the same
way. To take it out, run `supabase/rollback/20270502100000_a_closed_space_deletes_in_short_calls.sql`:
a folder of some thousands of files can then run into the 8 s of a statement again and not be deleted at all.

## 20270503100000 — a big folder goes to the trash, back and out of it in time

Changes how three things are computed, not what they come to: `private.track_catalog_settings_observation` looks a
file's catalogs up by key; `private.space_restore_fits` weighs what comes back once, and the trash finds what it holds
by key (`space_restore_weighs`, `space_trash_catalogs_along`, `space_trash_delete_until`); and a folder that goes to the
trash or back writes its files into the ledger of the space together (`private.space_ledger_step`,
`space_objects_account_all`, `space_material_refs_sync_all`, and the triggers that leave it to them). And
`public.service_delete_space_materials_for_good` stops deleting 5 s after the call began, not 4 s after the trash took
its time; what is left is asked for again, as before. No table, index, grant or signature of a called function changes,
and no row is rewritten: what both versions wrote reads the same. To take it out, run
`supabase/rollback/20270503100000_a_big_folder_goes_to_the_trash_in_time.sql`: a folder of some thousands of files can
then run into the 8 s of a call again and stay where it is. Nothing has to be repaired after either step: a call that
runs out of time is undone whole.

## 20270504100000 — a quiet place in a team

Adds `private.crew_spaces.quiet`, four functions (`crew_quiet`, `crew_seen_home`, `crew_told_home` and a `crew_put`
that takes the mark) and changes lines in 25 functions; no row changes, and nothing is quiet until somebody is put into
a team with the mark. `public.crew_overview` no longer says `tell`: the web before this one reads that as «no». To take
it out, run `supabase/rollback/20270504100000_a_quiet_place_in_a_team.sql`. It refuses with `QUIET_PLACES_IN_USE`
while anyone has a quiet place, because the spaces would be told of the team at once: let them leave first.

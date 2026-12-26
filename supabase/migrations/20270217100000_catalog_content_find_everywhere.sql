-- 091 wave 5b, before its release (2026-12-23). A follow-up of 20270126100000 and 20270127100000.
--
-- 1. A fourth kind, `find`: «find → replace» over everything a person reads in a catalog (the links,
--    the titles, the descriptions, the prices), one change and one undo. The context and the output
--    of it carry all of a row's values; «refresh texts» goes off only when a row's own value changed
--    (a link is never redrawn by a round). A row whose link and text both change counts once.
-- 2. An undo gives «refresh texts» back only when no later change still needs it off. Before: a price
--    change turned it off, a text change came after it, and the undo of the price turned it back on
--    under the text — the next round redrew that text. Now what is owed passes to the earliest later
--    change that stands, and the last undo of the chain restores it.
-- 3. A receipt carries what was asked (`action`), so the history can say it after a reload.
-- 4. A change to write names the fields it changed (`changedFields`), so the edge patches only their
--    columns: a cell typed by hand elsewhere in the feed (081) stays.
-- 5. A link's scheme is lower case, as the table's own check has it: «Https://…» passed this rule
--    and broke on that check, which no repeat could mend.
--
-- Bodies are edited in place, on lines that each occur once; a moved body refuses the migration.

set local lock_timeout = '1900ms';

create function pg_temp.swap_line(p_function regprocedure, p_old text, p_new text)
returns void language plpgsql as $swap$
declare d text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(d) - length(replace(d, p_old, ''))) / length(p_old) <> 1 then
    raise exception 'CATALOG_CONTENT_BASE_CHANGED: % — %', p_function, left(p_old, 60);
  end if;
  execute replace(d, p_old, p_new);
end $swap$;

alter table private.catalog_content_changes
  drop constraint catalog_content_changes_kind_check,
  add constraint catalog_content_changes_kind_check
    check (kind in ('link', 'price', 'text', 'find', 'undo'));

-- What `find` reads: all of a row's values.
select pg_temp.swap_line('private.catalog_content_projection(uuid, text)',
  $a$when p_fields in ('price', 'text') then$a$,
  $b$when p_fields in ('price', 'text', 'find') then$b$);
select pg_temp.swap_line('private.catalog_content_projection(uuid, text)',
  $a$      when p_fields = 'text' and usable then ($a$,
  $b$      when p_fields = 'find' and usable then (
        select jsonb_agg(jsonb_build_object('title', r -> 'title', 'description', r -> 'description',
          'price', r -> 'price', 'salePrice', r -> 'salePrice', 'saleWindow', r -> 'saleWindow') order by n)
        from jsonb_array_elements(snap -> 'rows') with ordinality x(r, n))
      when p_fields = 'text' and usable then ($b$);
select pg_temp.swap_line('public.service_catalog_content_context(uuid, uuid, uuid[], text)',
  $a$p_fields not in ('link', 'price', 'text')$a$,
  $b$p_fields not in ('link', 'price', 'text', 'find')$b$);
select pg_temp.swap_line(
  'public.service_begin_catalog_content_change(uuid, uuid, uuid, uuid, uuid, text, jsonb)',
  $a$p_request ->> 'kind' not in ('link', 'price', 'text')$a$,
  $b$p_request ->> 'kind' not in ('link', 'price', 'text', 'find')$b$);

-- What `find` writes: any field but the profile, which only an undo restores.
select pg_temp.swap_line('private.catalog_content_write(uuid, text, jsonb, uuid, boolean)',
  $a$     or (p_kind = 'link' and (p_patch ?| array['flat', 'rows', 'profile']))$a$,
  $b$     or (p_kind = 'link' and (p_patch ?| array['flat', 'rows', 'profile']))
     or (p_kind = 'find' and p_patch ? 'profile')$b$);
select pg_temp.swap_line('private.catalog_content_write(uuid, text, jsonb, uuid, boolean)',
  $a$    when p_kind in ('price', 'text') and refresh then false$a$,
  $b$    when (p_kind in ('price', 'text') or (p_kind = 'find' and (b ? 'flat' or b ? 'rows')))
      and refresh then false$b$);
select pg_temp.swap_line('private.catalog_content_write(uuid, text, jsonb, uuid, boolean)',
  $a$  if new_snap is distinct from snap or new_link is distinct from c.source_link then$a$,
  $b$  -- Links and row values in one change (`find` and its undo): a row counts once.
  if (b ? 'sourceLink' or b ? 'creatives') and (b ? 'flat' or b ? 'rows') then
    if b ? 'flat'
       and not (private.catalog_content_projection(p_catalog, 'link') ->> 'rowsUsable')::boolean then
      changed := c.product_count;
    else
      select count(*)::integer into changed from (
        select (x ->> 0)::integer i
        from jsonb_array_elements(coalesce(b -> 'rows', '[]'::jsonb)) x
        union
        select g.i from generate_series(0, c.product_count - 1) g(i)
        where coalesce(snap -> '_catalogCreatives'
                -> ((snap -> '_catalogRowCreatives' ->> g.i)::integer) ->> 'sourceLink', c.source_link)
              is distinct from
              coalesce(new_snap -> '_catalogCreatives'
                -> ((snap -> '_catalogRowCreatives' ->> g.i)::integer) ->> 'sourceLink', new_link)
      ) touched;
    end if;
  end if;

  if new_snap is distinct from snap or new_link is distinct from c.source_link then$b$);

-- The undo: «refresh texts» is handed on while a later change stands.
select pg_temp.swap_line(
  'public.service_begin_catalog_content_undo(uuid, uuid, uuid, uuid, text)',
  $a$  written jsonb;$a$,
  $b$  written jsonb;
  back jsonb;
  heir uuid;$b$);
-- Read again under its lock: another undo may have handed it «refresh texts», or given it back.
select pg_temp.swap_line(
  'public.service_begin_catalog_content_undo(uuid, uuid, uuid, uuid, text)',
  $a$    perform 1 from private.catalog_content_changes where change_id = p_change for update nowait;$a$,
  $b$    select * into o from private.catalog_content_changes where change_id = p_change for update nowait;$b$);
select pg_temp.swap_line(
  'public.service_begin_catalog_content_undo(uuid, uuid, uuid, uuid, text)',
  $a$  if not private.catalog_content_holds(o.catalog_material_id, o.after) then$a$,
  $b$  if o.state = 'undone' then
    return jsonb_build_object('state', 'undone', 'receipt', private.catalog_content_receipt(p_change));
  end if;
  if not private.catalog_content_holds(o.catalog_material_id, o.after) then$b$);
select pg_temp.swap_line(
  'public.service_begin_catalog_content_undo(uuid, uuid, uuid, uuid, text)',
  $a$  written := private.catalog_content_write(o.catalog_material_id, 'undo',
    private.catalog_content_patch_of(o.before), p_actor, false);$a$,
  $b$  back := private.catalog_content_patch_of(o.before);
  if back ? 'profile' then
    select later.change_id into heir from private.catalog_content_changes later
    where later.catalog_material_id = o.catalog_material_id and later.change_id <> o.change_id
      and later.created_at > o.created_at and later.kind in ('price', 'text', 'find')
      and later.state in ('accepted', 'applied', 'output_by_round', 'failed')
      and later.after ?| array['flat', 'rows']
    order by later.created_at, later.change_id limit 1;
    if heir is not null then
      back := back - 'profile';
      update private.catalog_content_changes
      set before = before || jsonb_build_object('profile', o.before -> 'profile'),
          after = after || jsonb_build_object('profile', o.after -> 'profile')
      where change_id = heir and not before ? 'profile';
    end if;
  end if;
  written := private.catalog_content_write(o.catalog_material_id, 'undo', back, p_actor, false);$b$);

-- What was asked, for the history's second line. An undo's own params are not an action.
select pg_temp.swap_line('private.catalog_content_receipt(uuid)',
  $a$    'createdAt', e.created_at)$a$,
  $b$    'createdAt', e.created_at)
    || case when e.kind <> 'undo' then jsonb_build_object('action', e.params) else '{}'::jsonb end$b$);

-- What the change wrote, by the record's own field names; an undo's `after` is what it gave back.
select pg_temp.swap_line('private.catalog_content_plan(uuid)',
  $a$    'record', private.catalog_content_projection(e.catalog_material_id, output),$a$,
  $b$    'record', private.catalog_content_projection(e.catalog_material_id, output),
    'changedFields', (
      select coalesce(jsonb_agg(distinct field), '[]'::jsonb) from (
        select 'link' field where e.after ?| array['sourceLink', 'creatives']
        union all
        select jsonb_object_keys(coalesce(e.after -> 'flat', '{}'::jsonb))
        union all
        select x ->> 1 from jsonb_array_elements(coalesce(e.after -> 'rows', '[]'::jsonb)) x
      ) fields),$b$);

select pg_temp.swap_line('private.catalog_content_link_ok(text)',
  $a$p_value ~* '^https://'$a$, $b$p_value ~ '^https://'$b$);

drop function pg_temp.swap_line(regprocedure, text, text);

-- The name colour belongs to the ad account, not to its row (owner, 2026-12-05: «красити має рк,
-- а не місце»).
--
-- A colour is kept per row of `team_account_agents` (`team_account_preferences.agent_id`). Editing
-- an ad account («Редагувати РК») writes a new ad account ID into the same row, so the next ad
-- account typed into that place took the colour of the one before it. Deleting and archiving a
-- row were never the problem: the colour goes with the row.
--
-- Now, when the ad account ID of a row changes, every person's colour of that row is cleared.
-- The version still moves forward (never back to 0), so a page that holds the old colour takes
-- the new one and a colour change in flight is refused as a conflict instead of landing on the
-- new ad account. Changing nothing but spacing (the same ID) keeps the colour.
--
-- Additive: one statement is inserted into one function; the body is checked before and after.

begin;

do $patch$
declare
  target constant regprocedure := 'public.update_team_account_agent(uuid,uuid,text)'::regprocedure;
  anchor constant text := E'  update public.team_account_agents as agent\n  set agent_id = clean_id\n';
  insert_text constant text := E'  -- The colour belongs to the ad account: a new ID in this row starts without one.\n'
    || E'  update public.team_account_preferences as pref\n'
    || E'  set name_color = 0, version = pref.version + 1\n'
    || E'  where pref.team_id = p_team and pref.agent_id = p_agent and pref.name_color <> 0\n'
    || E'    and exists (\n'
    || E'      select 1 from public.team_account_agents as previous\n'
    || E'      where previous.id = p_agent and previous.agent_id is distinct from clean_id\n'
    || E'    );\n';
  body text;
begin
  if (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc where oid = target)
     <> '499819428145e8f3a5310cbfb7399c1a' then
    raise exception 'UPDATE_AGENT_BODY_CHANGED';
  end if;
  body := pg_catalog.pg_get_functiondef(target);
  if (pg_catalog.length(body) - pg_catalog.length(pg_catalog.replace(body, anchor, '')))
     / pg_catalog.length(anchor) <> 1 then
    raise exception 'UPDATE_AGENT_ANCHOR_NOT_ONCE';
  end if;
  execute pg_catalog.replace(body, anchor, insert_text || anchor);
end
$patch$;

commit;

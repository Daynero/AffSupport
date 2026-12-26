-- Beta 2026-12-25 (Demo): a buyer named in Cyrillic could not be created, and a Launch whose social
-- account has a Cyrillic name failed at its last step. Nothing in a link needs it: the value of a
-- SUB is percent-encoded (a catalog's name, any alphabet, always was), and a tracker decodes it to
-- the same name. A buyer now takes what an offer takes, with its spaces still written as `_`.
-- Buyers that exist, and every link already made, stay as they are.

set local lock_timeout = '1950ms';

alter table public.team_launch_buyers drop constraint if exists team_launch_buyers_value_check;
alter table public.team_launch_buyers add constraint team_launch_buyers_value_check
  check (char_length(value) between 1 and 80 and value !~ '[[:cntrl:]]');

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
    if strpos(d, c_new) > 0 then continue; end if;
    if strpos(d, c_old) = 0 then raise exception 'BUYER_ALPHABET_PATCH_MISSING: %', v_signature; end if;
    execute replace(d, c_old, c_new);
  end loop;
end
$patch$;

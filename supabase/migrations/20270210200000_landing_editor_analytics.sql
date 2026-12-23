-- The landing editor (097) is a tool of its own in product analytics. Its stages are ones the
-- guard already knows; only the tool's name is new. Preserve the current guard otherwise.
do $$
declare
  definition text := pg_get_functiondef('public.analytics_properties_are_safe_v2(jsonb)'::regprocedure);
begin
  if position('''two-factor''' in definition)=0 then raise exception 'Missing tool guard'; end if;
  execute replace(definition,'''two-factor''','''two-factor'',''landing-editor''');
end $$;

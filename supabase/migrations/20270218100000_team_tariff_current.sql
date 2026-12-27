-- Чарунки are shown only to people a current tariff covers (owner, 2026-12-23). The web needs one
-- fact it cannot derive for a member of a space under the legacy rule: `current`.
--
-- The body is the one of 20261206141000_tariff_time_seam.sql with that key added.

CREATE OR REPLACE FUNCTION private.team_tariff_json(p_team uuid, p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  st record;
  plan public.tariff_plans%rowtype;
  is_owner boolean;
  seat_limit integer;
begin
  select * into st from private.space_tariff_state(p_team, private.tariff_now());
  select tariff_plan.* into plan from public.tariff_plans as tariff_plan where tariff_plan.code = st.plan_code;
  select team.owner_id = p_user into is_owner from public.teams as team where team.id = p_team;
  is_owner := coalesce(is_owner, false);
  seat_limit := private.team_seat_limit(p_team);
  return jsonb_build_object(
    'tariffToday', private.kyiv_today()::text,
    'state', st.state,
    'planCode', st.plan_code,
    'planNameUk', plan.name_uk,
    'planNameEn', plan.name_en,
    'seatsTotal', st.seats_total,
    'seatsUsed', st.seats_used,
    'pendingInvites', st.pending_invites,
    'canInvite', seat_limit is null or coalesce(plan.invites_allowed, false) or seat_limit > 1,
    'endsOn', case when is_owner then st.ends_on::text end,
    'endsAt', case when is_owner then to_jsonb(st.ends_at) end,
    'graceUntil', case when is_owner then (st.ends_on + 3)::text end,
    'daysLeft', case when is_owner then st.days_left end,
    'isOwner', is_owner,
    'updaterPausedByTariff', exists (
      select 1 from public.team_catalog_updaters as updater
      where updater.team_id = p_team and updater.paused_by_tariff_at is not null
    ),
    'recovery',private.workspace_recovery_json(p_team,p_user),
    -- Told to members too, without the dates: under the legacy rule the state alone cannot say
    -- whether a paid tariff still covers the space.
    'current', exists (
      select 1 from public.space_tariffs as paid
      where paid.id = st.tariff_id
        and (paid.revoked_at is null or paid.revoked_at > private.tariff_now())
        and private.tariff_now() < private.kyiv_day_end(paid.ends_on + 3)
    )
  );
end;
$function$;

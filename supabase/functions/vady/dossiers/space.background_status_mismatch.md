# space.background_status_mismatch

Рівень 2 · agent · від Чо · міграція 20261231927000

## Що означає

«Статус бреше». R2-простір: Soty на комп'ютері повідомив, що фонова робота стала —
`agent_block_reason = needs_agent_setup` або `agent_block_code = AUTH_REQUIRED` — понад 30 хв тому,
комп'ютер ще на зв'язку (проба чи claim за 3 год), іншого робочого делегування немає, а в
простору є живі каталоги на розкладі. Шапка простору при цьому каже «Усе працює»: вона не читає стан
делегування. Причина — `<reason>:<code>`, напр. `needs_agent_setup:auth_required`.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231927000_vady_check_space_background_status_mismatch.sql` — `private.vady_check_space_background_status_mismatch`
- `supabase/migrations/20261224190000_recovery_agent_block_state.sql` — `record_recovery_agent_state`, колонки `agent_block_*`
- `apps/agent/src/team-bridge/recovery-worker.ts` — `AUTH_REQUIRED` → `needs_agent_setup`, `#reportBlock`
- `supabase/functions/team-recovery/handler.ts` — `localState` у пробі
- `apps/web/src/team/workspace/useSpaceHealth.ts` — з чого складено «Усе працює»
- `apps/web/src/team/workspace/SpaceHealth.tsx` — індикатор «Усе працює»
- `apps/web/src/team/catalog-updater/BackgroundRecoveryNotice.tsx` — примітка про налаштування фону

## Відомі причини

- 10.12 (Чо): після `checkpoint_unavailable` агент отримує відмову облікових даних і паркує
  делегування як `needs_agent_setup`; розклади йдуть, перезашивка стоїть, статус «Усе працює».

## Безпечно

- Переглянути делегування простору (`agent_block_*`, `last_probe_at`, `last_claim_at`).

## Не робити

- Не відкликати й не створювати делегування за користувача: повторне налаштування — його крок.

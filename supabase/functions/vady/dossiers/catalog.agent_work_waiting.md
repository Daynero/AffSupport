# catalog.agent_work_waiting

Рівень 2 · agent · WATCHDOG C09 · міграція 20261231924000, 996950, 996970

## Що означає

На живому каталозі є робота для Soty на комп'ютері: задача перезашивки `queued` прострочена на
15 хв, або спроба раунду `running` понад 30 хв. Причина:

- `queue_blocked` — агент онлайн (claim або probe за 30 хв, `private.vady_agent_online`), а задача
  перезашивки прострочена на 60 хв; `blockers` — чому
  (`private.catalog_restitch_job_blockers`, напр. `job_leased`, `source_link_unavailable`).

Вимкнений, сплячий чи не налаштований комп'ютер (`no_agent`, `agent_offline` раніше) вадою не є:
знахідки нема (996970; лічильника в дайджесті поки немає).

Простори Google Drive (`storage_backend = drive`) заморожені (рішення власника 05.12) і сюди не
потрапляють (996950): знахідки, відкриті для їхніх суб'єктів, самі закриваються на наступному проході.

Із прибирачем раундів (931000) раунд у межах його вікна самолікування не рахується роботою, що чекає.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231996970_vady_only_what_we_can_fix.sql` — `private.vady_check_catalog_agent_work_waiting` (остання версія), `private.vady_agent_online`
- `supabase/migrations/20261231996950_vady_drive_spaces_frozen.sql` — `private.vady_drive_space`
- `supabase/migrations/20261231929700_vady_thresholds_under_self_healing.sql` — вікно самолікування
- `supabase/migrations/20261231924000_vady_checks_catalog_video_and_agent.sql` — `private.vady_check_catalog_agent_work_waiting`
- `supabase/migrations/20261208110000_catalog_video_replacement.sql` — `catalog_restitch_job_blockers` (останнє визначення)
- `supabase/migrations/20261207124000_catalog_claim_eligibility.sql` — `catalog_restitch_actor_blockers`, хто може взяти
- `apps/agent/src/team-bridge/recovery-worker.ts` — агент бере роботу (claim)
- `supabase/functions/team-recovery/handler.ts` — сервер видає роботу агенту
- `apps/web/src/team/catalog-updater/BackgroundRecoveryNotice.tsx` — що бачить користувач

## Відомі причини

- 10.12: 11 каталогів у 3 просторах — агент живий, черга `job_leased`; 64aaf498 — агентів 0.
- Для варіантних каталогів legacy-черга може бути нормою: вона не їхня (WATCHDOG §2).

## Безпечно

- Порівняти з `analytics_catalog_claim_eligibility` лише для цих каталогів (`catalog_id = any(...)`).

## Не робити

- Не знімати оренду задачі руками: агент може ще працювати над нею.

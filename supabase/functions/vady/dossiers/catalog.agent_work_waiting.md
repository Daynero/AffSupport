# catalog.agent_work_waiting

Рівень 2 · agent · WATCHDOG C09 · міграція 20261231924000

## Що означає

На живому каталозі є робота для Soty на комп'ютері: задача перезашивки `queued` прострочена на
15 хв, або спроба раунду `running` понад 30 хв. Причина:

- `no_agent` — у простору немає жодного живого делегування фонової роботи;
- `agent_offline` — делегування є, але жоден агент не брав роботу 15 хв;
- `queue_blocked` — агент живий, а задача перезашивки прострочена на 60 хв; `blockers` — чому
  (`private.catalog_restitch_job_blockers`, напр. `job_leased`, `source_link_unavailable`).

Із прибирачем раундів (931000) раунд у межах його вікна самолікування не рахується роботою, що чекає.

## code_locations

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

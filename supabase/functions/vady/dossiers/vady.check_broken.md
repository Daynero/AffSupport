# vady.check_broken

Рівень 2 · vady · міграція 20261231920000

## Що означає

Перевірка класу впала в прогоні (помилка SQL, відповідь поза контрактом, функції немає, бюджет
прогону 20 с вичерпано). Причина — назва класу. Поки знахідка відкрита, той клас нічого не бачить.

## code_locations

- `supabase/migrations/20261231920000_vady_foundation.sql` — `private.vady_run_checks`, `private.vady_apply`

## Відомі причини

- `VADY_RUN_BUDGET` — повільні перевірки з'їли 20 с: див. `analytics_vady_runs.check_ms`.

## Безпечно

- `npm run analytics -- vady --json` — `checks_failed` останнього прогону.

## Не робити

- Не вимикати клас мовчки: вимкнений клас = сліпа зона.

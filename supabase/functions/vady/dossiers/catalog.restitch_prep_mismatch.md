# catalog.restitch_prep_mismatch

Рівень 3 · restitch · міграція 20261231928500

## Що означає

Запис підготовки перезашивки (`team_material_restitch_prep`) описує інший файл, ніж сам матеріал.
Кожна фонова перезашивка такого відео ріже його за чужою формою. Причини:

- `size_mismatch` (суб'єкт `material:<id>`): `source_profile.sizeBytes` — число, і воно не
  дорівнює власному розміру матеріалу (R2: закомічений оригінал у `space_objects.byte_size`;
  Drive: `team_materials.size_bytes`). Нечисловий `sizeBytes` не оцінюється. Evidence: `own_bytes`,
  `profile_bytes`, `prepared_at`, `prepared_by`, `donors` — id матеріалів того ж простору з розміром
  профілю (чий це, ймовірно, профіль).
- `prep_rejected` (суб'єкт `space:<id>`): агент (після 23e062c7) порівнює запис із завантаженим
  файлом і пише в журнал `stitcher/restitch_prep_rejected`. Спрацьовує, якщо за 24 год у просторі
  ≥ 3 події, а остання — за 6 год: записи про чужі файли досі приходять, або розбіжність за
  content id, якої перевірка розміру не бачить. Журнал читається за інсталяціями фонових
  делегувань простору.

Норма — 0.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231928500_vady_check_catalog_restitch_prep_mismatch.sql` — `private.vady_check_catalog_restitch_prep_mismatch`
- `supabase/migrations/20260902150000_team_restitch_defaults.sql` — таблиця `team_material_restitch_prep`
- `apps/agent/src/team-bridge/restitch.ts` — делегат перезашивки: читає запис підготовки (після 23e062c7 — звірка і `restitch_prep_rejected`)
- `apps/agent/src/team-bridge/restitch-prepare.ts` — кнопка підготовки: пише запис

## Відомі причини

- 08.12, простір ad3fc124: перехрещений запис → 101 STITCH_AUDIO_MISMATCH, 63/68 PROCESS_FAILED
  (зависання ~10 хв), 30/36 AGENT_STALLED. Прибрано 8 записів (prep-invalidate/apply.sql).
  Причину в агенті закрито в ae638f59.

## Безпечно

- Прочитати запис і матеріали-донори за id; порівняти з `find-all.sql` у fleur/catalog-flow/prep-invalidate.

## Не робити

- Не видаляти запис без звірки розмірів: видалення — ручний крок оператора за apply.sql.
- Не копіювати в звіт назви файлів донорів.

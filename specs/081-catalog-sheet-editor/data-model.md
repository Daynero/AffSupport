# Data Model: 081

Міграція `supabase/migrations/20261227400000_catalog_sheet_editor.sql`. Лише додавання (gate `check-migrations-additive`).

## public.team_catalog_sheet_pins — закріплена клітинка

| поле | тип | правила |
|---|---|---|
| catalog_material_id | uuid | FK `team_product_catalogs(material_id)` on delete cascade |
| team_id | uuid | not null |
| row_index | integer | 0..9999 |
| column_key | text | `title` \| `description` \| `availability` \| `price` \| `link` \| `image_link` |
| value | text | ≤ 9999 символів; для `availability` лише `out of stock` |
| auto_value | text null | значення, яке склав Soty |
| pinned_by | uuid | хто закріпив |
| pinned_at | timestamptz | |
| edit_id | uuid | збереження, яке поставило значення |

PK `(catalog_material_id, row_index, column_key)`. RLS увімкнено, політик немає (лише service). Тригер `task_cleanup_reference_fence` (ім'я `team_*`).

## private.catalog_sheet_edits — збереження редактора

| поле | тип | правила |
|---|---|---|
| edit_id | uuid PK | з вебу; повтор = те саме збереження |
| team_id, catalog_material_id, actor_id | uuid | |
| state | text | `accepted` → `saved` \| `failed` \| `abandoned` |
| product_count | integer | очікувана кількість рядків |
| writes | jsonb | `[{row, column, value}]` — що записати у вихід |
| before | jsonb | `[{row, column, pin}]` — стан закріплення до прийняття (`pin` null = не було) |
| counts | jsonb | `{changed, reverted, removed, restored}` для аналітики |
| lease_owner, lease_until | text, timestamptz | хто зараз доводить запис |
| attempts | integer | |
| error_code | text null | |
| recovered | boolean | довів фоновий прохід |
| accepted_at, settled_at | timestamptz | |

Тригер `task_cleanup_reference_fence` (jsonb).

### Переходи стану

```
accepted --(запис перевірено)--> saved
accepted --(остаточна відмова до запису: PERMISSION_DENIED/NOT_FOUND/SOURCE_CHANGED)--> failed (before відновлено)
accepted --(оренда минула)--> підбирає фон → saved (recovered=true) | failed
accepted --(24 год без успіху)--> abandoned (before відновлено)
```

## Аналітика (public.analytics_catalog_sheet_edits, view над private.catalog_sheet_edits)

Без значень клітинок: `edit_id, team_id, catalog_material_id, state, error_code, counts, attempts, recovered, accepted_at, settled_at`.

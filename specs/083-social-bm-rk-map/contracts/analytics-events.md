# Contract: події аналітики й діагностики 083

Основа — наявний шлях 038: `emitAccountSignal(action, stage, signal)` і `accountFlowId()` з `apps/web/src/team/accounts/analytics.ts` → події `team_account_stage` / `team_account_terminal` / `team_account_visible` → SQL-гард `20261202141000_account_analytics_guard.sql` → read-only CLI `scripts/analytics/`.

083 **не додає нових назв подій**. Він розширює закриті списки в `packages/shared/src/team/analytics.ts` і схему властивостей. Кожне нове значення додається одночасно в shared, у SQL-гард і в інвентар можливостей CLI (AGENTS.md «Analytics coverage for every feature»).

## Нові значення `account_action`

| Значення | Що описує |
|---|---|
| `view_mode` | перемикання «Таблиця / Карта» і «Стан / Аналітика» |
| `map_render` | перше малювання карти |
| `bm_edit` | створення, зміна, видалення БМ |
| `bm_access` | додати / прибрати доступ, «Зробити основним» |
| `bm_transfer` | «Перенести», перетягування БМ на соц |
| `agent_place` | перенос РК між БМ / у соц / з соца |
| `agent_mark` | позначка вимкнений / неактивний / зняти |
| `selfie` | «Вилетів на селфі» / «Працює» |
| `purchase` | заповнення картки «Покупка» |
| `seller_data` | `action`: `read` / `append` / `replace`; `source`: `paste` / `txt` / `docx` / `pdf` / `link`. Без тексту, довжин і назв файлів (FR-023б) |
| `insight` | вибір питання A1–A8 |
| `structure_migration` | одноразова перевірка після викладки (SC-001) |

`lifecycle` (038) лишається для архіву соца; 083 додає до нього властивості нижче.

## Нові властивості (усі необов'язкові, закриті списки або числа)

| Властивість | Тип | Значення |
|---|---|---|
| `account_view` | enum | `table`, `map`, `map_state`, `map_insight` |
| `account_path` | enum | `drag`, `menu`, `keyboard` |
| `account_target` | enum | `same_social`, `other_social`, `social_root` |
| `account_cancel` | enum | `escape`, `lost_capture`, `outside`, `user` |
| `account_mark_from` / `account_mark_to` | enum | `none`, `disabled`, `inactive` |
| `account_mark_reason` | enum | `none`, `ban`, `restricted`, `stopped`, `other` |
| `account_bm_choice` | enum | `add_access`, `transfer`, `cancel` |
| `account_archive_choice` | enum | `confirmed`, `save_bm_first`, `cancelled` |
| `account_fields` | рядок з закритого списку імен через кому | `shop,price,currency,url,date,order,warranty,type,note,batch` — **лише назви**, не значення |
| `account_source` | enum | `manual`, `scanner` |
| `account_question` | enum | `A1` … `A8` |
| `social_count`, `bm_count`, `agent_count` | int | розмір вигляду |
| `excluded_count` | int | неврахованих у відповіді аналітики |
| `mismatch_shown` | bool | показано «вимкнений, але має запуск» |

## Події за сценаріями

### Перегляд (US2)

- `view_mode` · `applied`: `account_view`, `social_count`, `bm_count`, `agent_count`.
- `map_render` · `applied`: `duration_ms` від монтування до першого кадру, `agent_count`.

### БМ (US1, US5)

`bm_edit` / `bm_access`: `started` → `terminal` з `outcome`, `account_result` (`complete` / `conflict` / `denied` / `failed`) і `account_code` з закритого списку.

### Перенос РК (US4) — один flow id на спробу

```
agent_place · held          (захоплення, account_path)
agent_place · captured      (рух почався)
agent_place · drop          (account_target)
agent_place · terminal      outcome=complete | cancelled(account_cancel) | failed(account_code) | conflict
```

Перенос через меню чи клавіатуру — лише `drop` і `terminal`, з `account_path`.

### Перенос БМ (US4-7) і архів соца (US4-8)

- `bm_transfer`: `held` → `drop` → `terminal` з `account_bm_choice`.
- `lifecycle` (038) для соца: додатково `account_archive_choice`, `bm_count` (показані тут), `item_count` (БМ, що переїдуть).

### Позначки (US3)

- `agent_mark` · `terminal`: `account_mark_from`, `account_mark_to`, `account_mark_reason`.
- `agent_mark` · `applied` з `mismatch_shown = true` — один раз на РК за сеанс, коли розбіжність з'явилась на екрані.

### Селфі (US5)

- `selfie` · `terminal`: `account_mark_to` не використовується; `outcome` і `bm_count` (скільки БМ соца лишились без робочого доступу).

### Покупка й аналітика (US6, US7)

- `purchase` · `terminal`: `account_fields`, `account_source`, `item_count` (елементів у партії).
- `insight` · `applied`: `account_question`, `item_count` (враховано), `excluded_count`.
  - A4: баланс на день бану невідомий, якщо останній запис `balance` на цей день або раніше очищено (`null`, R24). Такий РК іде в `item_count` частково (лише неокуплена ціна), якщо ціна відома. Інакше він іде в `excluded_count` як «нема фінансів». Невідомий баланс ніколи не рахується як 0.

### Міграція (SC-001)

- `structure_migration` · `terminal` — одноразово на простір при першому відкритті після викладки: `agent_count` до й після з серверної перевірки; розбіжність → `outcome = failed`, `account_code = ACCOUNT_CONTENT_CONFLICT`.

## Приватність

У події **ніколи** не потрапляють: назви соців, БМ, РК; зовнішні ID БМ і РК; текст причини позначки; магазини, ціни, валюти, посилання, номери замовлень; id сутностей. Лише flow id, закриті коди й числа. Тест `tests/account-analytics-privacy.test.ts` (новий) перевіряє, що серіалізована подія не містить жодного поля з фікстури.

## Прийняття (з read-only інструментів)

- Відновити один невдалий перенос РК: flow id → `held`, `drop` (`account_target`, `account_path`), `terminal` (`account_code`).
- Скільки учасників користуються картою: `view_mode` · `account_view = map` по унікальних користувачах за період.
- Скільки разів показали розбіжність і скільки позначок «бан» за тиждень.

CLI: розширити `scripts/analytics/accounts.ts` (`diagnoseAccountEvents`) діями 083 з цими трьома відповідями й тестом на фікстурі.

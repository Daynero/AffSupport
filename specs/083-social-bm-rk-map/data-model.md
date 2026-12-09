# Data model: Соц → БМ → РК

**Feature**: `083-social-bm-rk-map` | **Date**: 2026-12-09 | **Plan**: [plan.md](plan.md) | **Research**: [research.md](research.md)

Модель — для інтеграції в продукт після релізу 1.8.2. Імена міграцій отримують свіжий timestamp після фактичної голови `supabase/migrations/` на момент роботи. Точна DDL — [contracts/db-schema.md](contracts/db-schema.md).

## Наявне, на що спираємось

| Таблиця / функція | Що це в 083 | Звідки |
|---|---|---|
| `team_accounts` | **Соц** | 017, 038 (`sort_rank`, `archived_at`, `lifecycle_version`, `starts_on`) |
| `team_account_agents` | **РК** (`agent_id` — зовнішній ID, `unique(account_id, agent_id)`) | 017, 038 |
| `team_agent_runs` | ручні запуски РК («де запущений») з маркерами | 017 |
| `private.team_launch_assignments` | прив'язані запуски Soty | 044 |
| `private.team_agent_availability` | зайнятість `busy` / `free` | `20261224320000` |
| `team_agent_placements`, `team_agent_finance_values` | фінанси за днями, USD | 027, ре-хоум `20261125110000` |
| `move_team_account_agent` | перенос РК між соцами з підтвердженням | 027/038 |
| `team_account_order_scopes`, `reorder_team_accounts` | спільний порядок | 038 |
| `team_account_lifecycle_events`, `set_team_account_archived`, `get_team_account_archive_preflight` | архів і відновлення | 038 |
| `team_account_mutation_receipts`, `team_account_workspace_signals` | ідемпотентність, реальний час | 038 |
| `private.can(team, flag)`, `private.finance_access` | права | платформа |

## Сутності й поля

### Соц — `team_accounts` (нові колонки)

| Поле | Тип | Правило |
|---|---|---|
| `access_state` | text, not null, default `'working'` | `'working'` \| `'selfie'` |
| `access_state_changed_at` | timestamptz null | серверний час останньої зміни |
| `access_state_changed_by` | uuid null → `auth.users` | автор |
| `access_state_version` | bigint not null default 0 | CAS для перемикача |

Поля «платформа» нема (уточнення власника 09.12).

### БМ — `team_account_bms` (нова)

| Поле | Тип | Правило |
|---|---|---|
| `id` | uuid pk | |
| `team_id` | uuid → `teams` on delete cascade | `unique(id, team_id)` |
| `display_account_id` | uuid not null | соц показу; FK `(display_account_id, team_id) → team_accounts(id, team_id)` |
| `external_id` | text not null | **ID БМ — головне поле.** 1–64 символи, без пробілів; ID БМ у Meta, вводять руками. Унікальний у просторі без регістру: `unique index (team_id, lower(external_id))` → `BM_ID_TAKEN` |
| `name` | text null | необов'язкова, другорядна: `null` або 1–120 символів після `btrim`. Дублікати дозволені без попередження |
| `note` | text null | 1–500 |
| `sort_rank` | integer not null default 0 | порядок в області `'bms'` соца показу |
| `version` | bigint not null default 1 | CAS для зміни ID і назви, видалення, показу |
| `created_by`, `created_at`, `updated_at` | | як у 017 |

Інваріант **I-1**: `(id, display_account_id)` є в `team_account_bm_access` — складений FK, `deferrable initially deferred`.

Підпис БМ в інтерфейсі — назва, якщо є, інакше ID (`sel.bmLabel` у пісочниці). ID завжди видно в панелі БМ (з копіюванням) і в таблиці. Пошук знаходить БМ і за ID, і за назвою.

Власного архіву нема (R5). Ефективно в архіві, якщо архівний соц показу.

### Доступ соца до БМ — `team_account_bm_access` (нова)

| Поле | Тип | Правило |
|---|---|---|
| `team_id` | uuid | |
| `bm_id` | uuid | FK `(bm_id, team_id) → team_account_bms(id, team_id)` on delete cascade |
| `account_id` | uuid | FK `(account_id, team_id) → team_accounts(id, team_id)` on delete cascade |
| `added_by`, `added_at` | | |
| pk | `(bm_id, account_id)` | індекс `(team_id, account_id)` для «Резервний доступ до» |

- **Ефективний доступ**: соц не в архіві (`archived_at is null`).
- **Робочий доступ**: ефективний і `access_state = 'working'`.
- **Резерв БМ** = ефективні доступи без соца показу. БМ «без резерву» — коли їх 0 (FR-020б).
- Права всіх доступів рівні. «Основного» нема.

### РК — `team_account_agents` (нові колонки)

| Поле | Тип | Правило |
|---|---|---|
| `bm_id` | uuid null | FK `(bm_id, team_id) → team_account_bms(id, team_id)` on delete restrict; обнулює функція видалення БМ (див. нижче) |
| `mark` | text null | `'disabled'` \| `'inactive'` |
| `mark_reason` | text null | `'ban'` \| `'restricted'` \| `'stopped'` \| `'other'`; лише при `mark is not null` |
| `mark_note` | text null | 1–120 символів; лише при `mark is not null` |
| `mark_version` | bigint not null default 0 | CAS позначки |
| `marked_at`, `marked_by` | | автор і час останньої зміни |

Інваріант **I-2**: `bm_id is not null ⇒ account_id = bm.display_account_id`. Тримає функція-мутатор (усі зміни `bm_id`, `account_id`, `display_account_id` проходять через RPC 083/038) і SQL-тест на всі мутатори. Тригер-перевірка `constraint trigger … deferrable initially deferred` на `team_account_agents` і `team_account_bms` ловить порушення в кінці транзакції.

Видалення БМ: функція `delete_team_account_bm` спершу ставить `bm_id = null` своїм РК (у кінець області `'agents'` соца), потім видаляє БМ. Сирий `on delete set null` на складеному FK обнулив би й `team_id`, тому FK — `on delete restrict`, а обнулення робить функція.

**Обчислений стан РК** (shared, не в базі):

```
archived  — власний або ефективний архів 038
disabled  — mark = 'disabled'
inactive  — mark = 'inactive'
running   — зайнятість 038 = 'busy' (ручний запуск або призначення 044)
free      — інакше
```

**Розбіжність**: `mark = 'disabled'` і зайнятість `busy` → «вимкнений, але має запуск» (FR-013).

### Журнал позначок — `team_account_agent_mark_events` (нова, лише додавання)

`id`, `team_id`, `agent_row_id` (FK on delete cascade), `from_mark`, `to_mark`, `reason`, `note`, `actor_id`, `occurred_at` (`clock_timestamp()`), `request_id`. Індекс `(team_id, agent_row_id, occurred_at)`.

Аналітика A1/A4/A7 бере **першу** подію `to_mark = 'disabled' and reason = 'ban'`.

### Історія структури — `team_account_structure_events` (нова, лише додавання)

| Поле | Примітка |
|---|---|
| `id`, `team_id`, `kind`, `actor_id`, `occurred_at`, `request_id` | |
| `bm_id` | без FK (БМ можуть видалити) |
| `agent_row_id` | без FK; рядки РК видаляються каскадом окремою очисткою (див. нижче) |
| `account_id`, `from_account_id`, `to_account_id` | соци |
| `from_bm_id`, `to_bm_id` | для `agent_moved` |

`kind`: `bm_created`, `bm_renamed`, `bm_deleted`, `agent_moved`, `access_added`, `access_removed`, `display_moved`, `bm_transferred`, `selfie_set`, `selfie_cleared`.

Без jsonb (R9, R14). Без назв: показ бере поточні назви; видалений БМ — «видалений БМ».

Посилання без FK очищаються функціями видалення 038 (`accounts_destructive_delete`), щоб видалений РК не лишав слідів (приватність).

### Довідники — `team_account_shops`, `team_account_purchase_types` (нові)

| Поле | Правило |
|---|---|
| `id`, `team_id`, `name` (1–60), `created_by`, `created_at` | `unique(team_id, lower(btrim(name)))` |
| `site` (лише магазин) | 1–200, `https://…` |
| `note` (лише магазин) | 1–500 |

Додавання повертає наявний запис, якщо назва вже є (US6-2). Видалення магазину/типу, на який посилається покупка, — `on delete set null` у покупці.

### Покупка — `team_account_purchases` (нова)

| Поле | Тип | Правило |
|---|---|---|
| `id`, `team_id` | | |
| `shop_id` | uuid null | FK on delete set null |
| `purchase_type_id` | uuid null | FK on delete set null |
| `price_cents` | bigint null | 0 … 99 999 999 999 |
| `currency` | text null | `^[A-Z]{3}$`; обов'язкова, якщо є ціна |
| `purchased_on` | date null | не в майбутньому (за часовим поясом запиту) |
| `order_ref` | text null | «Замовлення»: один рядок (без переносів), номер або посилання, 1–500 символів. Посилання `https://…` UI робить клікабельним (одне поле замість «посилання» й «номер замовлення»). Пісочниця: `order` ≤ 300 |
| `warranty_days` | integer null | 0–365 |
| `source` | text not null default `'manual'` | `'manual'` \| `'scanner'` (084) |
| `version`, `created_by`, `created_at`, `updated_by`, `updated_at` | | |

Жодне поле не обов'язкове (FR-023). Короткої нотатки покупки нема: вільний текст — «Дані від продавця» (нижче), як `sellerNote` пісочниці v1.7. Покупка без елементів не існує: функція видаляє її разом з останнім елементом.

### Дані від продавця — `team_account_purchase_seller_data` (нова, R21)

| Поле | Тип | Правило |
|---|---|---|
| `purchase_id` | uuid pk | FK `(purchase_id, team_id) → team_account_purchases` **on delete cascade** — зникає з покупкою |
| `team_id` | uuid not null | |
| `ciphertext` | bytea not null | AES-256-GCM: `nonce ‖ шифротекст ‖ тег`, ≤ 128 КБ. AAD = `team_id ‖ purchase_id` — шифротекст не перенести в інший рядок |
| `key_version` | smallint not null | версія ключа з `SELLER_DATA_KEYS` (ротація без простою) |
| `text_length` | integer not null | 1–20 000 кодових точок відкритого тексту (після нормалізації: кінці рядків → `\n`, хвіст обрізано, як `sellerNote` пісочниці); єдине, що видно без розшифрування |
| `version` | bigint not null default 1 | CAS |
| `updated_by`, `updated_at` | | |

Відкритого тексту в базі нема ніде: ні в колонках, ні в історії, ні в `analytics_events`. Шифрує й розшифровує лише функція `account-seller-data` (R21). Порожній текст = рядка нема.

### Журнал переглядів — `team_account_seller_data_reads` (нова, лише додавання)

`purchase_id`, `team_id`, `user_id`, `read_at`. Без вмісту. Ретенція 180 днів (cron). Каскад з покупкою.

Обидві таблиці — `team_*`, тому з тригером прибирання вкладень (R14, `task_cleanup_reference_fence`).

### Елемент покупки — `team_account_purchase_items` (нова)

| Поле | Правило |
|---|---|
| `purchase_id` | FK on delete cascade |
| `account_id` / `bm_id` / `agent_row_id` | рівно один not null (check `num_nonnulls(...) = 1`); кожен — FK on delete cascade |
| унікальність | окремий частковий `unique` на кожну з трьох колонок: одна сутність — одна покупка |

**Партія** = покупка з ≥2 елементами (R10). Частка елемента: `floor(price / n)`, перші `price mod n` елементів за `(kind, id)` отримують +1 цент. Сума часток = ціна завжди.

### Розширення 038

- `team_account_order_scopes.scope`: check розширено до `('socials', 'agents', 'bms', 'bm_agents')`. `parent_id`: соц для `'agents'` і `'bms'`, БМ для `'bm_agents'`.
- `team_account_content_revisions.entity_kind`: додається `'bm'`. Лічильник членства БМ росте при вході/виході РК і зміні доступу.
- `team_account_workspace_signals.change_kind`: нове значення `'structure'`. Сигнал без вмісту, як і раніше.
- Фінанси `team_agent_finance_values` — **схема без змін** (R24). `amount_cents` і так допускає `null`: так 038 зберігає очищене значення дня (рядок лишається, з версією для «Скасувати»). 083 лише читає ці рядки по-своєму:
  - `balance` з `null` — «з цього дня баланс не вказано» (пісочниця v1.11: `amountCents: null`, `clearBalance`). Баланс на день = останній рядок `balance` на цей день або раніше; якщо в нього `null` — баланс **невідомий**. Не 0 і не попередня сума. Раніші дні — історія, не змінюються.
  - `topup` чи `spend` з `null` — значення нема, як відсутній рядок. Суми його пропускають, як і зараз у 038.
- Закритий список кодів `ACCOUNT_ANALYTICS_CODES` (shared): додаються `BM_NOT_FOUND`, `BM_ID_TAKEN` (ID БМ уже є в просторі), `BM_ACCESS_LAST` (спроба прибрати останній доступ), `BM_DISPLAY_NOT_ACCESS` (показ у соці без доступу), `AGENT_ID_CONFLICT` уже є.

## Порядок блокувань (розширює 038)

```
1. області порядку (team_account_order_scopes) за (scope, parent_id)
2. соци (team_accounts) за id
3. БМ (team_account_bms) за id          ← нове
4. РК (team_account_agents) за id
5. placements / фінанси
6. покупки (team_account_purchases) за id ← нове, лише функції покупок
```

Кожна функція 083 і всі функції 038, що змінюють РК (архів, перенос, створення), беруть блокування в цьому порядку. SQL-тест перевіряє відсутність взаємоблокувань на парах конкурентних викликів.

## Переходи стану

### Позначка РК

```
null ──mark(disabled|inactive, reason?)──▶ disabled | inactive
disabled ⇄ inactive  (одна дія)
disabled | inactive ──clear──▶ null
```

Кожен перехід — CAS на `mark_version`, рядок журналу, квитанція. Однаковий стан і причина → `noop` без запису.

### Селфі соца

```
working ──set_selfie──▶ selfie ──set_working──▶ working
```

CAS на `access_state_version`, рядок `structure_events`.

### БМ і доступ

| Дія | Передумова | Ефект |
|---|---|---|
| Створити | редактор; соц не в архіві | БМ + доступ соца показу + `bm_created`; кінець області `'bms'` |
| Перейменувати | CAS `version` | `bm_renamed` |
| Видалити | CAS `version`; підтвердження з кількістю РК | РК → прямо в соц (кінець `'agents'`), покупки БМ видаляються каскадом, `bm_deleted` |
| Додати доступ (панель або перетяг БМ на соц → «Додати резервний доступ») | соц не в архіві; доступу ще нема | рядок доступу, `access_added`; соц показу не змінюється |
| Прибрати доступ | доступ не останній; соц ≠ соц показу | `access_removed`. Прибрати доступ соца показу — лише після переносу показу |
| Зробити основним (лише панель БМ) | соц має доступ, не в архіві; нема зіткнень `agent_id` | `display_account_id`, похідна синхронізація РК і відкритих placements (R4), кінець області `'bms'` нового соца, **один** `display_moved` |
| Перенести (перетяг на будь-який інший соц або панель) | ціль не в архіві; нема зіткнень `agent_id`; підтвердження | доступ цілі (якщо нема), показ у цілі, прибрати доступ соца-джерела (колишнього соца показу); інші доступи без змін; РК — перенос 038; `bm_transferred` |

### Архів соца (розширює `set_team_account_archived`)

Передперевірка (`get_team_account_archive_preflight`) додатково повертає:

- БМ, показані тут: для кожного — кількість РК, запущених, і ціль переїзду (робочий ефективний доступ, R6) або «без резерву».
- Чужі БМ, до яких соц втратить ефективний доступ.

Архів у тій самій транзакції переносить показ БМ із резервом (похідно, R4) і пише в квитанцію `moved_bms: [{bm_id, from, to}]`. Відновлення (undo) повертає показ за квитанцією з CAS на версії БМ. Якщо БМ відтоді змінили — повертає `ACCOUNT_LIFECYCLE_CONFLICT` і свіжий стан, соц відновлюється, а БМ лишаються, де є.

### Видалення соца назавжди (наявне `accounts_destructive_delete` 038)

FK `display_account_id` — `on delete restrict`. Функція видалення соца в одній транзакції:

1. БМ із робочим резервом — переносить показ (похідно, R4), як архів.
2. БМ без резерву — видаляє разом із РК соца (РК і так видаляються каскадом 038).
3. Доступи соца до чужих БМ — видаляються каскадом.
4. Чистить `structure_events` і `mark_events` видалених РК і БМ.

Передперевірка видалення показує те саме, що й передперевірка архіву.

## Права

| Дія | Учасник `view` | Редактор `edit` | Не учасник |
|---|---|---|---|
| Бачити БМ, доступи, стани, історію | Так | Так | Ні |
| Створювати/міняти БМ, доступи, показ, позначки, селфі, переносити РК | Ні | Так | Ні |
| Бачити поля покупки без ціни | Так | Так | Ні |
| Бачити ціни, режим «Аналітика» | Так, якщо тариф має `finance` | Так, якщо тариф має `finance` | Ні |
| Змінювати покупки, довідники | Ні | Так | Ні |
| Бачити й змінювати «Дані від продавця» | Ні | Так, якщо тариф має `finance` | Ні |

Усі нові таблиці: RLS увімкнено й примусово, `revoke all` від `public, anon, authenticated`. Читання — лише через RPC (`security definer`, `set search_path = ''`, повні імена). Прямого `select` на покупки нема, щоб ціна не втекла повз гейт.

## Міграція наявних даних

1. Колонки додаються з типовими значеннями. `bm_id = null` для всіх РК, `mark = null`, `access_state = 'working'`.
2. Нові таблиці порожні. Області порядку `'bms'` / `'bm_agents'` створюються ліниво першою дією.
3. Перевірка SC-001 у тій самій міграції (`do $$ … assert …`): кількість РК, запусків, placements і фінансових значень по кожному простору до й після однакова.
4. Тригер `task_cleanup_reference_fence` на кожній новій `team_*` таблиці; після міграції `private.task_cleanup_coverage_verified()` = `true` (R14).
5. Публікація реального часу не розширюється: зміни йдуть через сигнал `team_account_workspace_signals`.

## Відповідність пісочниці

Поля й інваріанти збігаються з моделлю `store.js` пісочниці. Таблиця відповідностей — [contracts/sandbox-mapping.md](contracts/sandbox-mapping.md).

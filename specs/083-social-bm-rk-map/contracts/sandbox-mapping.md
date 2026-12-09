# Contract: пісочниця → продукт

Пісочниця (`specs/083-social-bm-rk-map/sandbox/`) — статичний HTML/JS без сервера. Її модель має переноситись у продукт без переробки. Тут — що чому відповідає і що при перенесенні змінюється.

Точна форма стану й дій пісочниці — у `sandbox/CONTRACT.md` (власник — bm-core). Якщо він розходиться з цією таблицею, правду каже `CONTRACT.md` для пісочниці і [data-model.md](../data-model.md) для продукту. Розбіжність — задача для оркестратора.

## Сутності

| Пісочниця (`store.js`) | Продукт | Примітка |
|---|---|---|
| `social {id, name, note, accessState, accessStateAt, accessStateBy, archivedAt, sortRank}` | `team_accounts` + колонки 083 | `accessState`: `'working' \| 'selfie'` |
| `bm {id, externalId, name, note, displaySocialId, sortRank}` | `team_account_bms` (`external_id`, `display_account_id`) | Підпис — `sel.bmLabel`: назва, якщо є, інакше ID. `externalId` — ID БМ, головне поле: обов'язковий, 1–64 без пробілів, унікальний у просторі без регістру (`BM_ID_TAKEN` в обох). `name` — необов'язкова (`''` у пісочниці = `null` у продукті), 1–120 |
| `bmAccess [{bmId, socialId, addedAt}]` | `team_account_bm_access` | інваріант I-1 в обох |
| `rk {id, socialId, bmId, name, externalId, mark, markReason, markText, markAt, busy, tags, archivedAt, sortRank}` | `team_account_agents` (`account_id`, `agent_id`, колонки 083) | `name` у пісочниці = `agent_id` у продукті; інваріант I-2 в обох |
| `rk.busy` + `runs [{rkId, text, marker, active, startedAt, endedAt}]` | `team_agent_runs` + `private.team_launch_assignments` → зайнятість 038 | у пісочниці запуск має `active` і лишається після завершення |
| `markEvents` | `team_account_agent_mark_events` | |
| `structureEvents` | `team_account_structure_events` | назви `kind` різняться, див. нижче |
| `purchase {…, items}` | `team_account_purchases` + `team_account_purchase_items` | партія = ≥2 items |
| `shops`, `accountTypes`, `purchase.accountTypeId` | `team_account_shops`, `team_account_purchase_types`, `purchase_type_id` | «Тип покупки» в UI. У пісочниці ключі лишились `accountType*` (v1.7) |
| `purchase.order` (один рядок, ≤ 300) | `order_ref` («Замовлення», один рядок, 1–500) | **Різниця меж**: пісочниця 300, продукт 500 (довгі партнерські посилання). Імпорт пісочниця → продукт без втрат; у зворотний бік пісочниця не обрізає: посилання понад 300 іде в `sellerNote`, як у міграції v1.7 |
| `purchase.sellerNote` (≤ 20 000 кодових точок) | `team_account_purchase_seller_data` (шифротекст, `text_length` ≤ 20 000, R21) | Межа й нормалізація однакові. У пісочниці — відкритий текст у localStorage: лише вигадані дані, справжні паролі не вставляти. `sel.sellerNoteOf` ↔ читання через `account-seller-data` за `purchaseId` (партія — один текст) |
| `purchase.note` (до v1.7) | нема | Коротку нотатку покупки прибрано в обох: вільний текст — «Дані від продавця» |
| `finance [{rkId, date, metric, amountCents}]` | `team_agent_finance_values` (USD) | Сума — ціле ≥ 0 в обох |
| `finance` `balance` з `amountCents: null` (v1.11, `clearBalance`) | рядок `balance` з `amount_cents = null` («Очистити баланс» 038) | «З цього дня баланс не вказано». `sel.balanceOf` і продукт читають однаково: останній запис ≤ дня, `null` → невідомо (R24) |
| `topup`/`spend` без суми — помилка імпорту | рядок з `amount_cents = null` («Очистити поповнення», очищена витрата) | У пісочниці такого запису нема. Конвертер прод → пісочниця пропускає ці рядки: для сум це те саме, що відсутній рядок |
| `setBalance(rkId, date, null)` — прибрати запис одного дня, знову видно попередній | нема | У 038 очищення дня завжди лишає рядок з `null`, тобто це `clearBalance`. Окремої дії «прибрати запис» продукт не має і 083 її не додає |

## Дії

| Пісочниця | Продукт |
|---|---|
| створити/змінити/видалити БМ | `create_/update_/delete_team_account_bm` |
| додати/прибрати доступ | `add_/remove_team_account_bm_access` |
| `clearBalance(rkId, date?)` | наявний `clear_team_agent_finance_values(p_metric => 'balance')` 038; «Скасувати» — `undo_team_agent_finance_clear` |
| перетяг БМ на соц → «Додати резервний доступ» | `add_team_account_bm_access` — показ не змінюється (рішення власника 09.12) |
| зробити основним (лише панель БМ) | `set_team_account_bm_display` — один запис історії, без переносу РК |
| перенести (перетяг на будь-який соц або панель) | `transfer_team_account_bm` — показ у цілі, соц-джерело втрачає доступ, інші доступи без змін |
| перенести РК між БМ / у соц | `move_team_account_agent_bm` |
| перенести РК в інший соц | `move_team_account_agent` (038) з підтвердженням |
| позначка | `set_team_account_agent_mark` |
| селфі / працює | `set_team_account_access_state` |
| архів / відновити соц | `set_team_account_archived` (038, розширено) |
| покупка | `upsert_team_account_purchase`, `remove_team_account_purchase_item` |
| магазин / тип одним рядком | `ensure_team_account_shop`, `ensure_team_account_purchase_type` |
| скасування (undo) | у продукті — зворотна дія з новим `request_id`; окремого журналу undo нема |

## Що змінюється при перенесенні

| Пісочниця | Продукт |
|---|---|
| `localStorage`, один користувач | сервер, RLS, кілька сеансів, реальний час через `team_account_workspace_signals` |
| будь-який порядок через масив | `sort_rank` в областях `'bms'`, `'bm_agents'`, `'agents'` |
| миттєві дії | конверт 038: `request_id`, CAS-версії, квитанції, коди відмов |
| undo — знімок стану | undo — зворотна RPC з перевіркою версій; конфлікт → свіжий стан |
| всі бачать ціни | ціни за гейтом фінансів 038 (R15) |
| імпорт/експорт JSON | у продукті нема; лише як фікстура тестів `account-insights` |
| кольори з `tokens.css`, скопійовані в `styles.css` | `map.js` читає CSS-змінні токен-шару; нових значень у коді нема |

## Що переноситься без змін

- `map.js`: фізика, малювання, жести — у `apps/web/src/team/accounts/map/` як модуль без React (R17).
- Формули A1–A8 пісочниці → `packages/shared/src/team/account-insights.ts` (R13). Фікстура пісочниці (демо-дані) → тестова фікстура з очікуваними відповідями (SC-008).
- Тексти інтерфейсу пісочниці → ключі локалей `apps/web/src/locales/uk.ts` і `en.ts` (українська — джерело).

## Звірка з `sandbox/CONTRACT.md` v1 (T001, 2026-12-09)

Модель збігається: сутності, інваріанти I-1 і I-2, похідний показ (`setBmHome` = один `display_moved`), партія як покупка з ≥2 елементами, ціни в центах, фінанси USD. Розбіжності й що з ними робити:

| # | Пісочниця | Продукт | Рішення |
|---|---|---|---|
| 1 | Партія: +1 цент першим елементам **за порядком `items`** | Таблиця елементів не має порядку; +1 цент першим за `(kind, id)` (R10) | Пісочниця сортує `items` за `(kind, id)` у `sel.purchaseShare()`. `analytics.js` уже так рахує. Попрошено bm-core |
| 2 | Назва соца 1–120, дублі дозволено | `team_accounts.name` 1–40, без `[` `]`, унікальна без регістру в просторі (мітки задач `v31-434` мусять вказувати на один соц) | Пісочниця: ті самі межі й `NAME_TAKEN`. Попрошено bm-core |
| 3 | Назва РК 1–120, з пробілами («РК 01») | `agent_id` 1–64, без пробілів, унікальний у соці | Пісочниця: ті самі межі. Демо-назви без пробілів (`rk-01`). Попрошено bm-core |
| 4 | Назва БМ 1–120, ID необов'язковий | ID БМ обов'язковий і унікальний у просторі, назва необов'язкова (рішення власника 09.12) | Пісочниця й продукт однаково: `externalId` обов'язковий, `BM_ID_TAKEN`; `name` може бути порожньою. Попрошено bm-core |
| 5 | Код `AGENT_ID_TAKEN` | Наявний код 038 `AGENT_ID_CONFLICT` | Лише назва коду; UI мапить. Без змін |
| 6 | `rk_moved`, `rk_archived/restored`, `social_archived/restored`, `bm_deleted` з `name` | `agent_moved`; архів пишеться в `team_account_lifecycle_events` 038; назв у журналі нема (R9) | Без змін: пісочниця локальна, назва в історії там не витікає. У продукті історія бере поточні назви |
| 7 | `display_moved` / `bm_transferred` мають `rkIds` | Один рядок на БМ; РК дістаються запитом за `bm_id` на момент події | Продукт: додати в історію РК записи БМ, у якому РК був на той час (через `agent_moved` і `bm_created`) |
| 8 | `restoreSocial`: переїхалі БМ лишаються, де є | Undo архіву в тості повертає показ за квитанцією (R6) | Узгоджено: «Відновити» в тості = `undo()` пісочниці (повертає все); окреме «Відновити соц» з архіву — без повернення показу. Так само в продукті |
| 9 | Позначка: `markAt`, `markText` | `marked_at`, `mark_note` | Лише назви полів |
| 10 | `everRunning` = є `run` | Є запуск 017/044 | Обидва + `busy` + спенд > 0 (`analytics.js`) |

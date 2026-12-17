# Контракт US0

POST `/functions/v1/meta-uploads`, авторизація Supabase, JSON з `team` і `action`. `enabled` перевіряє доступ, `options` повертає catalogs і socials. З `social` доступні `connect` (додатково token), `disconnect` і `businesses`. Запити `status` та `create` додають `material` і `business`. Відповідь містить stage, наявні catalog/feed, count після читання, reason при відмові або закритий код error. Токен ніколи не повертається.

Graph v26.0 використовує GET me/businesses, POST {business}/owned_product_catalogs, POST {catalog}/product_feeds і GET {feed}?fields=id,product_count. Перевірено за [SDK Meta](https://github.com/facebook/facebook-python-business-sdk/tree/main/facebook_business/adobjects), живе приймання очікується.

---

## Архів плану кампаній · наступні етапи

Нижче збережено початковий план. Усі згадки MVP нижче стосуються майбутнього етапу кампаній. Чинні критерії першого MVP наведено в [US0](../spec.md).

# Контракт 087 — Edge-функція `meta-uploads`

Одна функція, один шлях `POST /functions/v1/meta-uploads`, тіло `{ "action": "<назва>", ... }`. Авторизація — сесія Supabase користувача; функція сама перевіряє членство, роль і доступ простору (FR-002). Типи й розбір живуть у `packages/shared/src/team/meta-uploads/` і спільні для веба й функції.

Позначки в таблицях Graph: ✅ є в довідці Meta, ❓ не підтверджено (номер досліду з [research.md](../research.md)).

## Загальні правила

- Вхід має тип `unknown` і звужується розбором зі shared; невідомі поля відхиляються.
- Відповідь успіху: `{ ok: true, ... }`. Відмова: `{ ok: false, error: { code, message, details? } }` з відповідним статусом HTTP.
- Токен ніколи не повертається, не логується й не потрапляє в `details`.
- Усі змінні дії приймають `clientKey` (UUID) і повторюються безпечно.

## Коди помилок Soty

| Код | HTTP | Коли |
| --- | --- | --- |
| `META_UPLOADS_NOT_ENABLED` | 403 | Простору немає в списку або користувач не власник |
| `META_INVALID_REQUEST` | 400 | Розбір не пройшов |
| `META_CONNECTION_MISSING` | 409 | У соца немає підключення |
| `META_TOKEN_REJECTED` | 409 | Meta відхилила токен (код 190) |
| `META_SCOPE_MISSING` | 409 | Бракує дозволу; `details.missing` — список |
| `META_AD_ACCOUNT_NOT_LINKED` | 409 | РК не зіставлено з кабінетом |
| `META_AD_ACCOUNT_UNAVAILABLE` | 409 | Кабінет не доступний токену або не активний |
| `META_CURRENCY_MISMATCH` | 409 | Валюта кабінету не USD |
| `META_LAUNCH_NOT_READY` | 409 | Запуск без активної ревізії або не методу «Каталог» |
| `META_TEMPLATE_INCOMPLETE` | 409 | У шаблоні порожні обов'язкові поля; `details.fields` |
| `META_IDEMPOTENCY_CONFLICT` | 409 | Той самий `clientKey`, інший запит |
| `META_RUN_NOT_FOUND` | 404 | |
| `META_RUN_STATE_CONFLICT` | 409 | Дія не дозволена в поточному стані |
| `META_RATE_LIMITED` | 200 зі станом | Не помилка відповіді: залив переходить у `waiting_rate_limit` |
| `META_STEP_REJECTED` | 200 зі станом | Meta відхилила крок; деталі в кроці |
| `META_STEP_UNCERTAIN` | 200 зі станом | Відповіді не було; потрібна звірка |
| `META_UPSTREAM_UNAVAILABLE` | 502 | Meta не відповідає на читання під час перевірки |

## Дії

### US1 — підключення

`connection.set` — `{ teamId, accountId, token, kind?, clientKey }` → `{ connection: MetaConnectionView, adAccounts: MetaAdAccountView[], suggestedLinks: { agentRowId, metaAdAccountId }[] }`.
Порядок: перевірка доступу → читання Meta (нижче) → якщо бракує дозволів, відмова без збереження → запис секрету у Vault через RPC `set_meta_connection` → зіставлення РК за точним збігом `agentId` з номером кабінету.

`connection.check` — `{ teamId, accountId }` → те саме без зміни секрету.

`connection.delete` — `{ teamId, accountId, clientKey }` → `{ ok: true }`. Видаляє секрет і зіставлення; відхиляється, якщо є залив у стані `running` або `waiting_*`.

`adAccount.link` — `{ teamId, agentRowId, metaAdAccountId | null, clientKey }` → `{ link }`. Перевіряє, що кабінет доступний токену соца цього РК.

`MetaConnectionView`: `accountId`, `kind`, `metaUserName`, `scopes`, `missingScopes`, `tokenExpiresAt | null`, `expiryKnown`, `state`, `lastCheckedAt`. Жодного поля з токеном.

### US2 — залив

`plan.preview` — `{ teamId, launchId, agentRowId, catalog: { mode: 'manual', catalogId, productSetId } }` → `{ plan: MetaUploadPlan, warnings: PlanWarning[], blockers: PlanBlocker[] }`. Нічого не пише в Meta. Читає кабінет (валюта, пояс, стан) і набір товарів.

`run.create` — `{ teamId, launchId, launchRevisionId, agentRowId, catalog, clientKey, acknowledgeDuplicate? }` → `{ run: MetaUploadRunView }`. Записує залив і кроки, потім робить перший обмежений прохід (до 20 секунд або до ліміту кабінету).

`run.get` — `{ teamId, runId }` → `{ run }`. Лише читання з бази.

`run.list` — `{ teamId, cursor?, limit? }` → `{ runs, nextCursor }`.

`run.retry` — `{ teamId, runId, clientKey }` → `{ run }`. Дозволено з `failed`, `partial`, `uncertain`.

`run.cancel` — `{ teamId, runId, clientKey }` → `{ run }`. Ставить позначку; виконавець зупиняється перед наступним кроком.

`MetaUploadPlan`: `adAccount { id, name, currency, timezoneName }`, `campaigns[]` з `ordinal`, `name`, `dailyBudgetMinor`, `adCount`, `startTime`; `creative` (тексти, посилання, кнопка); `targeting` (гео, виключення, вік, стать, Advantage+); `pixelId`, `pageId`, `catalogId`, `productSetId`; `writeCount`; `estimatedWindows` (скільки п'ятихвилинних вікон займе за лімітом).

`PlanWarning`: `DUPLICATE_UPLOAD`, `START_IN_PAST`, `TOKEN_EXPIRING`, `MANY_WRITES`. `PlanBlocker` — коди з таблиці помилок.

### Службова дія

`runner.tick` — без тіла, викликається розкладом із сервісним ключем (заголовок перевіряється як у чинних службових функцій). Бере до N заливів зі станом `running` або `waiting_*`, у яких минув `wait_until` і немає чинної оренди, і робить обмежений прохід для кожного.

### Після MVP

`catalog.create` (US3), `template.list|get|save|archive` (US4), `batch.preview|create|get` (US5), `run.activate|pause|deleteObjects` (US6). Форми описуються в цьому файлі перед початком відповідної історії.

## Виклики Graph

База: `https://graph.facebook.com/${META_GRAPH_VERSION}` (`v26.0`). Токен у заголовку `Authorization: Bearer`. Записи — `application/x-www-form-urlencoded`, вкладені об'єкти як JSON-рядки.

### Перевірка токена (US1)

| Виклик | Навіщо | |
| --- | --- | --- |
| `GET /me?fields=id,name` | власник токена | ✅ |
| `GET /me/permissions` | надані дозволи | ✅ |
| `GET /me/adaccounts?fields=account_id,name,currency,timezone_name,account_status,business&limit=100` | доступні кабінети | ✅ |
| `GET /debug_token?input_token=<токен>` | строк дії | ❓ R-08; якщо не працює, `expiryKnown=false` |

Обов'язкові дозволи: `ads_management`, `ads_read`, `business_management`, `pages_show_list`, `pages_read_engagement`. Для US3 додатково `catalog_management`.

### Попередній перегляд (US2)

| Виклик | Навіщо | |
| --- | --- | --- |
| `GET /act_<id>?fields=name,currency,timezone_name,account_status` | валюта, пояс, стан | ✅ |
| `GET /<catalog_id>/product_sets?fields=id,name,product_count` | набір існує і не порожній | ✅ |
| `GET /act_<id>/campaigns?fields=id,name&limit=…` з фільтром за назвою | повторний залив, звірка | ✅ |

### Створення (US2)

Порядок і параметри. Значення з шаблону позначені «Ш», із запуску — «З».

**1. Кампанія** — `POST /act_<id>/campaigns`

| Параметр | Значення | |
| --- | --- | --- |
| `name` | З: назва кампанії | ✅ |
| `objective` | Ш | ✅ перелік; ❓ R-01 який саме для каталогу |
| `status` | `PAUSED` | ✅ |
| `special_ad_categories` | `[]` | ✅ обов'язковий |
| `promoted_object` | `{"product_catalog_id": …}` | ✅ для `PRODUCT_CATALOG_SALES`; ❓ R-01 для `OUTCOME_SALES` |
| `is_adset_budget_sharing_enabled` | `false` | ❓ R-02 |

**2. Група оголошень** — `POST /act_<id>/adsets`

| Параметр | Значення | |
| --- | --- | --- |
| `name` | за `naming.adset` | ✅ |
| `campaign_id` | з кроку 1 | ✅ |
| `status` | `PAUSED` | ✅ |
| `daily_budget` | З: бюджет × 100 | ✅ |
| `billing_event` | Ш (`IMPRESSIONS`) | ✅ |
| `optimization_goal` | Ш (`OFFSITE_CONVERSIONS`) | ✅ |
| `bid_strategy` | Ш | ❓ R-03 |
| `promoted_object` | `{"product_set_id", "pixel_id", "custom_event_type"}` | ✅ |
| `targeting` | `{"geo_locations":{"countries":[…]}, "excluded_geo_locations":{"countries":[…]}, "age_min", "age_max", "genders"?, "targeting_automation":{"advantage_audience":0|1}}` | ✅ гео, вік, стать; ❓ R-04 |
| `start_time` | З: дата + Ш: час, у поясі запуску, ISO 8601 зі зсувом | ✅ |
| `dsa_beneficiary`, `dsa_payor` | Ш, лише коли задано | ❓ R-05 |

**3. Креатив** — `POST /act_<id>/adcreatives` (один на залив)

| Параметр | Значення | |
| --- | --- | --- |
| `name` | назва запуску + короткий ідентифікатор заливу | ✅ |
| `product_set_id` | з плану | ✅ |
| `object_story_spec` | `{"page_id", "template_data":{"message","name","description","link","call_to_action":{"type"}}}` | ✅ |
| `url_tags` | Ш, якщо не порожньо | ❓ R-07 |

**4. Оголошення** — `POST /act_<id>/ads` (по одному на номер діапазону)

| Параметр | Значення | |
| --- | --- | --- |
| `name` | за `naming.ad` | ✅ |
| `adset_id` | з кроку 2 | ✅ |
| `creative` | `{"creative_id": …}` | ✅ |
| `status` | `PAUSED` | ✅ |

Якщо T021 покаже, що ручна кампанія власника має іншу форму (наприклад, бюджет на кампанії або кілька груп), таблиці й `MetaUploadTemplate` оновлюються до написання виконавця.

### Звірка невідомого кроку

| Крок | Читання | Збіг |
| --- | --- | --- |
| `campaign` | `GET /act_<id>/campaigns?fields=id,name,created_time` з фільтром за назвою | точна назва і `created_time` не раніше старту кроку |
| `adset` | `GET /<campaign_id>/adsets?fields=id,name` | точна назва |
| `creative` | `GET /act_<id>/adcreatives?fields=id,name&limit=…` | назва з ідентифікатором заливу |
| `ad` | `GET /<adset_id>/ads?fields=id,name` | точна назва |

Один збіг — крок `done` із цим номером. Жодного — `pending`. Більше одного — залив зупиняється з `META_STEP_UNCERTAIN` і показує знайдені номери; Soty сама нічого не видаляє.

## Ліміти й очікування

- Перед кожним записом виконавець перевіряє локальний бюджет кабінету: сума балів за останні 300 секунд (запис 3, читання 1) не перевищує 54 із 60.
- Після кожної відповіді читається заголовок `x-business-use-case-usage`; якщо в ньому є `estimated_time_to_regain_access` більше нуля або використання понад 90%, залив переходить у `waiting_rate_limit` з `wait_until`.
- Коди 17, 613, 80004 і 4 від Meta дають те саме очікування: мінімум 300 секунд, далі подвоєння до 30 хвилин.
- Код 190 зупиняє залив і переводить підключення в `invalid`.
- Тимчасові збої (HTTP 5xx, код 1, 2, обрив) для читань повторюються до трьох разів із паузою; для записів крок стає `uncertain`.

## Редагування даних у журналах

До `redactForLog` додаються ключі `access_token`, `token`, `authorization`, `input_token`. Тіла запитів до Meta не логуються; логуються шлях без номера кабінету, код, підкод, `fbtrace_id`, тривалість.

## Події реального часу

Зміни `meta_upload_runs` і `meta_upload_steps` доходять до екрана наявним каналом Supabase Realtime простору через вузьку функцію читання; сирі рядки приватних таблиць у канал не публікуються. Форма події: `{ kind: 'meta-upload-run', teamId, runId, version }`; екран після неї викликає `run.get`.

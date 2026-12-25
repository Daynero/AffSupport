# Дані US0

Міграція `20270113103700_meta_catalog_uploads.sql`. Приватні таблиці `meta_upload_enrollment` (простори), `meta_connections` (соц, власник і посилання на секрет), `meta_catalog_uploads` (простір, матеріал, БМ, спроба, стан і два зовнішні ID). Авторизація в сервісній функції для кожного звернення. Стан `ready` обчислюється за свіжим читанням фіда. Відключення соца видаляє секрет, зберігає захист від дубля.

---

## Архів плану кампаній · наступні етапи

Нижче збережено початковий план. Усі згадки MVP нижче стосуються майбутнього етапу кампаній. Чинні критерії першого MVP наведено в [US0](spec.md).

# Модель даних 087

Усі таблиці в схемі `private`, з RLS, `revoke all` і вузькими правами. Браузер читає й пише лише через `security definer` функції з `set search_path = ''` та через Edge-функцію. Міграції адитивні.

## Сутності

| Сутність | Таблиця | Стан та інваріанти |
| --- | --- | --- |
| Доступ простору | `private.meta_upload_enrollment` | Рядок на простір. Немає рядка — розділу немає. Додає лише адміністратор Soty. |
| Підключення | `private.meta_connections` | Один чинний рядок на соц. `vault_secret_id` унікальний; тригер видаляє секрет разом із рядком. Версія для CAS. |
| Зіставлення РК | `private.meta_ad_account_links` | Один рядок на РК. Номер кабінету унікальний у межах простору. |
| Шаблон (US4) | `private.meta_upload_templates` | Версія, тіло JSON форми `MetaUploadTemplate`. У MVP таблиці немає, шаблон — константа. |
| Залив | `private.meta_upload_runs` | Незмінні знімки після приймання. Унікальний `(team_id, client_key)`. |
| Крок | `private.meta_upload_steps` | Унікальний `(run_id, ordinal)`. Номер об'єкта Meta пишеться один раз. |
| Пакет (US5) | `private.meta_upload_batches` | Групує заливи; власного стану виконання не має, зведення рахується з рядків. |

## Поля

**`meta_connections`**: `id`, `team_id`, `account_id` (соц), `kind` (`user` | `system_user`), `meta_user_id`, `meta_user_name`, `business_id` (може бути порожнім до US3), `scopes text[]`, `token_expires_at` (порожнє = не спливає або невідомо), `expiry_known boolean`, `state` (`active` | `expiring` | `invalid`), `last_checked_at`, `last_error_code`, `vault_secret_id`, `created_by`, `version`, `created_at`, `updated_at`.

**`meta_ad_account_links`**: `agent_row_id` (РК), `team_id`, `connection_id`, `meta_ad_account_id` (лише цифри), `currency`, `timezone_name`, `account_status`, `matched_by` (`auto` | `manual`), `checked_at`.

**`meta_upload_runs`**: `id`, `team_id`, `batch_id`, `launch_id`, `launch_revision_id`, `agent_row_id`, `connection_id`, `meta_ad_account_id`, `client_key`, `request_hash`, `template_snapshot jsonb`, `plan jsonb`, `catalog_mode` (`manual` | `create` | `shared`), `state`, `cancel_requested_at`, `wait_until`, `wait_reason`, `lease_owner`, `lease_expires_at`, `error_code`, `created_by`, `created_at`, `updated_at`, `finished_at`.

**`meta_upload_steps`**: `run_id`, `ordinal`, `kind`, `parent_ordinal`, `campaign_ordinal` (номер кампанії запуску), `name` (назва, яку отримає об'єкт), `state`, `meta_object_id`, `attempt_count`, `started_at`, `finished_at`, `soty_error_code`, `meta_error_code`, `meta_error_subcode`, `meta_error_message` (текст Meta для людини, до 500 символів), `fbtrace_id`.

`plan` і `template_snapshot` не містять токена. `meta_error_message` показується учаснику з правом на розділ і ніколи не йде в аналітику.

## Форма шаблону (`MetaUploadTemplate`, shared)

```ts
interface MetaUploadTemplate {
  schemaVersion: 1;
  objective: 'OUTCOME_SALES' | 'PRODUCT_CATALOG_SALES';
  budgetLevel: 'adset';                 // OQ-2
  bidStrategy: 'LOWEST_COST_WITHOUT_CAP';
  billingEvent: 'IMPRESSIONS';
  optimizationGoal: 'OFFSITE_CONVERSIONS';
  customEventType: string;              // наприклад PURCHASE
  pixelId: string;
  pageId: string;
  geo: { countries: string[]; excludedCountries: string[] };
  ageMax: number;
  advantageAudienceFromLaunch: boolean; // A-06
  startTimeOfDay: string;               // HH:MM у поясі запуску, A-07
  creative: {
    message: string;
    headline: string;                   // може містити {{product.name}}
    description: string;
    callToAction: string;
    urlTags: string;                    // порожньо, доки R-07 не підтверджено
  };
  naming: { adset: 'same-as-campaign'; ad: 'campaign-plus-number' };
  dsa: { beneficiary: string; payor: string } | null;
  activateAfterCreate: false;           // US6
}
```

Кожне поле має валідатор у shared; неперевірене значення має тип `unknown` і звужується розбором із результатом `{ ok: true; value } | { ok: false; error }`.

## Автомати станів

**Залив**: `accepted` → `running` → `succeeded` | `partial` | `failed` | `uncertain` | `canceled`. `uncertain` означає: звірка кроку знайшла більше одного збігу і потрібне рішення людини. З `running` можливі `waiting_rate_limit` і `waiting_feed`, які повертаються в `running`. `failed`, `partial` і `uncertain` дозволяють `retry` → `running`. `partial` означає: щонайменше одна кампанія запуску створена повністю і щонайменше одна ні.

**Крок**: `pending` → `running` → `done` | `failed` | `uncertain` | `skipped`. `uncertain` → звірка → `done` або `pending`. `failed` → `pending` під час повтору. `skipped` отримують кроки після скасування.

**Підключення**: `active` ↔ `expiring` (7 днів до строку) → `invalid` (Meta відхилила токен). Заміна токена повертає `active`.

## Порядок кроків

Для кожної кампанії запуску за зростанням `ordinal`:

1. `campaign`
2. `adset` (батько — кампанія)
3. `creative` (один на залив, створюється перед першим оголошенням і використовується всіма)
4. `ad` × кількість у діапазоні (батько — група)

З `catalog_mode = create` перед усіма: `catalog` → `feed` → `feed_wait` → `product_set` → `pixel_link`.

## Зв'язки з чинними даними

Запуск, ревізія, РК і соц посилаються за їхніми ідентифікаторами без зовнішніх ключів із каскадом: видалення запуску не видаляє історію заливу. Архів соца переводить його підключення в стан, у якому нові заливи не приймаються; секрет видаляється разом із підключенням лише за явною дією.

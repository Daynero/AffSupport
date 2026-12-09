# Contract: RPC і дії 083

Усі нові мутації — у конверті 038 ([038 contracts/accounts.md](../../038-unified-accounts/contracts/accounts.md#shared-mutation-envelope)):

- вхід: `p_team`, стабільні id, очікувані версії, `p_request_id uuid`;
- вихід: `{ operationId, requestId, result, revisions }`;
- той самий ключ і той самий вміст → повтор квитанції; інший вміст → `REQUEST_REPLAY_MISMATCH`;
- права перевіряються до повтору квитанції;
- `security definer`, `set search_path = ''`, `private.can(team, 'edit')` для запису, `'view'` для читання;
- порядок блокувань — [data-model.md](../data-model.md#порядок-блокувань-розширює-038);
- кожна успішна мутація збільшує `team_account_workspace_signals` (`change_kind = 'structure'`).

Типізовані обгортки — `apps/web/src/api/team.ts`; парсери й закриті списки — `packages/shared/src/team/account-structure.ts` (новий). Коди помилок додаються в `ACCOUNT_ANALYTICS_CODES`.

## Читання

### `get_team_accounts_overview` (розширення 038)

Додаткові поля в наявній відповіді (парсер ігнорує невідомі поля, старі клієнти не ламаються):

```ts
interface TeamAccountSummary {          // соц
  accessState: 'working' | 'selfie';
  accessStateChangedAt: string | null;
  accessStateChangedBy: string | null;   // id учасника
  accessStateVersion: string;
  bms: TeamAccountBmSummary[];           // БМ, показані тут, за sortRank
  // agents — лише РК прямо в соці (bmId = null)
}

interface TeamAccountBmSummary {
  id: string;
  externalId: string;                     // ID БМ — головне поле, унікальне в просторі без регістру
  name: string | null;                    // необов'язкова, другорядна
  note: string | null;
  displayAccountId: string;
  access: { accountId: string; addedAt: string }[];   // включно із соцом показу
  sortRank: number;
  version: string;
  agents: TeamAccountAgentSummary[];      // РК цього БМ за sortRank
}

interface TeamAccountAgentSummary {      // РК, нові поля
  bmId: string | null;
  mark: 'disabled' | 'inactive' | null;
  markReason: 'ban' | 'restricted' | 'stopped' | 'other' | null;
  markNote: string | null;
  markVersion: string;
  markedAt: string | null;
  markedBy: string | null;
}
```

Похідні значення (стан РК, зведення БМ, «без резерву», «доступ через …») рахує shared, а не сервер:

```ts
type TeamAccountAgentState = 'archived' | 'disabled' | 'inactive' | 'running' | 'free';
function teamAccountAgentState(agent, effectiveArchived: boolean): TeamAccountAgentState;
function teamAccountAgentMismatch(agent): boolean;            // disabled + busy
function teamAccountBmReserve(bm, socials): { reserve: string[]; working: string[] };
function teamAccountBmReach(bm, socials): { kind: 'shown' } | { kind: 'via'; accountId: string } | { kind: 'none' };
```

### `get_team_account_structure_history(p_team, p_entity_kind, p_entity_id, p_cursor, p_limit)`

`p_entity_kind`: `'social' | 'bm' | 'agent'`. Повертає записи `team_account_structure_events` і (для РК) `team_account_agent_mark_events` однією стрічкою, новіші першими, курсор `(occurred_at, id)`, ліміт ≤ 100. Назви соців і БМ — поточні; видалений БМ — `bmName: null`. Текст причини позначки (`note`) — лише учасникам простору, ніколи в аналітику.

### `get_team_account_purchases(p_team)`

```ts
interface TeamAccountPurchase {
  id: string;
  shopId: string | null;
  purchaseTypeId: string | null;
  priceCents: number | null;      // null, якщо гейт фінансів не пройдено
  currency: string | null;
  priceVisible: boolean;          // false → ціни приховано правами, не «нема»
  purchasedOn: string | null;     // YYYY-MM-DD
  orderRef: string | null;         // «Замовлення»: номер або посилання (1–500)
  warrantyDays: number | null;
  sellerDataLength: number | null; // кількість символів «Даних від продавця»; null — нема або гейт не пройдено
  sellerDataVisible: boolean;      // гейт FR-023б: edit + finance; false → розділу в UI нема
  source: 'manual' | 'scanner';
  version: string;
  items: { kind: 'social' | 'bm' | 'agent'; id: string }[];
}
interface TeamAccountPurchasesRead {
  purchases: TeamAccountPurchase[];
  shops: { id: string; name: string; site: string | null; note: string | null }[];
  purchaseTypes: { id: string; name: string }[];
}
```

Гейт ціни: `private.can(team,'view')` і функція тарифу `finance` (R15).

### `get_team_account_insight_facts(p_team, p_from, p_to, p_timezone)`

Лише з гейтом фінансів, інакше `PERMISSION_DENIED`. По одному рядку на РК (включно з архівними):

```ts
interface TeamAccountInsightFact {
  agentRowId: string;
  accountId: string;
  bmId: string | null;
  // успадковуються РК → БМ → соц («рівень, де покупку записано»)
  purchaseLevel: 'agent' | 'bm' | 'social' | null;
  shopId: string | null;
  purchaseTypeId: string | null;
  // лише ВЛАСНА покупка РК: ціну, дату й гарантію БМ чи соца на РК не переносимо
  purchaseId: string | null;
  priceShareCents: number | null;     // частка в партії (R10)
  currency: string | null;
  purchasedOn: string | null;         // YYYY-MM-DD
  warrantyDays: number | null;
  bornOn: string;                     // purchasedOn ?? день створення РК
  bornApprox: boolean;                // true без власної дати покупки (US6-6)
  firstBanOn: string | null;          // перша mark_event disabled·ban, день у p_timezone
  markedOn: string | null;            // день поточної позначки
  archivedOn: string | null;          // свій або ефективний архів
  mark: 'disabled' | 'inactive' | null;
  markReason: string | null;
  everRunning: boolean;               // був запуск 017/044, зайнятість або спенд > 0
  spendInRangeCents: number | null;   // null = нема жодного значення, не 0
  spendLifetimeCents: number | null;
  balanceAtBanCents: number | null;   // останній запис balance ≤ дня бану; null — нема записів або останній очищено (R24)
}
```

Плюс `bms: { bmId, accountId, purchaseId, priceShareCents, currency, purchasedOn, agentCount, archivedOn }[]` (A5 «порожні БМ»), `purchases[]` (без елементів-соців і БМ ціни не ділимо), `spendByMonthCents: Record<'YYYY-MM', number>` у межах періоду (A8).

Форма фактів збігається з `factsFromState()` у `sandbox/analytics.js`. Формули над ними — `answer()` звідти ж; у продукті вони переїжджають у `account-insights.ts` без змін логіки.

Формули A1–A8 — `packages/shared/src/team/account-insights.ts` (R13). Кожна відповідь повертає `counted`, `excluded: { noPurchase, noFinance, otherCurrency }`.

## Мутації — БМ

| RPC | Вхід (крім `p_team`, `p_request_id`) | Результат | Коди відмови |
|---|---|---|---|
| `create_team_account_bm` | `p_account_id`, `p_external_id`, `p_name?`, `p_note?` | БМ (кінець області `'bms'`), доступ соца показу, `bm_created` | `ACCOUNT_ARCHIVED`, `INVALID_INPUT`, `BM_ID_TAKEN` (+ `accountId` соца показу наявного БМ), `PERMISSION_DENIED` |
| `update_team_account_bm` | `p_bm_id`, `p_expected_version`, `p_external_id?`, `p_name?` (`''` — прибрати назву), `p_note?` | нова версія; `bm_renamed` при зміні ID чи назви | `VERSION_CONFLICT`, `BM_NOT_FOUND`, `BM_ID_TAKEN` |
| `delete_team_account_bm` | `p_bm_id`, `p_expected_version`, `p_expected_membership_revision` | РК → прямо в соц, `bm_deleted` | `VERSION_CONFLICT`, `ACCOUNT_CONTENT_CONFLICT` (РК змінились після показу підтвердження) |
| `add_team_account_bm_access` | `p_bm_id`, `p_account_id` | доступ, `access_added`; вже є → `noop` | `ACCOUNT_ARCHIVED`, `BM_NOT_FOUND` |
| `remove_team_account_bm_access` | `p_bm_id`, `p_account_id`, `p_expected_version` | `access_removed` | `BM_ACCESS_LAST`, `BM_DISPLAY_NOT_ACCESS` (спершу перенесіть показ) |
| `set_team_account_bm_display` | `p_bm_id`, `p_account_id`, `p_expected_version` | показ + похідна синхронізація РК і відкритих placements (R4), **один** `display_moved` | `BM_DISPLAY_NOT_ACCESS`, `ACCOUNT_ARCHIVED`, `AGENT_ID_CONFLICT` (+ список `agentId`) |
| `transfer_team_account_bm` | `p_bm_id`, `p_target_account_id`, `p_expected_version`, `p_timezone` | доступ цілі (якщо нема) + показ у цілі + прибрати доступ соца-джерела (колишнього соца показу); інші доступи без змін; перенос 038 кожного РК; `bm_transferred`. Ціль із доступом — той самий ефект | як вище + коди `move_team_account_agent` |

`set_team_account_bm_display` **не** пише `team_agent_transfer_events` і не потребує підтвердження. Суми фінансів не змінюються. Відкритий placement кожного РК отримує новий `account_id` (внутрішня `private.team_bm_sync_agent_social`). Лічильники `content_revisions` старого й нового соца й БМ зростають.

Перетягування БМ на соц без доступу (US4-7) — клієнт питає «Додати резервний доступ» (= лише `add_team_account_bm_access`; соц показу не змінюється) або «Перенести» (= `transfer_team_account_bm`, атомарно). На соц, що вже має доступ, — лише «Перенести» (`transfer_team_account_bm`, той самий ефект). Показ без переїзду змінює тільки `set_team_account_bm_display` з панелі БМ.

## Мутації — РК

| RPC | Вхід | Результат | Коди |
|---|---|---|---|
| `move_team_account_agent_bm` | `p_agent_id`, `p_target_bm_id \| null`, `p_expected_scope_versions` | РК у кінець цілі того ж соца; `agent_moved` | `VERSION_CONFLICT` (вже перенесли — клієнт показує свіжий стан без помилки), `ACCOUNT_SCOPE_CHANGED`, `ACCOUNT_ARCHIVED` |
| `move_team_account_agent` (038, розширено) | + `p_target_bm_id?` | перенос між соцами з підтвердженням; РК у кінець цільового БМ або прямо в соц | наявні коди 038 |
| `set_team_account_agent_mark` | `p_agent_id`, `p_mark \| null`, `p_reason?`, `p_note?`, `p_expected_mark_version` | позначка + журнал; той самий стан і причина → `noop` | `VERSION_CONFLICT`, `ACCOUNT_ARCHIVED`, `INVALID_INPUT` |

Цільовий БМ іншого соца в `move_team_account_agent_bm` → `ACCOUNT_SCOPE_CHANGED`: клієнт зобов'язаний іти через `move_team_account_agent` з підтвердженням (FR-017).

## Мутації — соц

| RPC | Вхід | Результат | Коди |
|---|---|---|---|
| `set_team_account_access_state` | `p_account_id`, `p_state`, `p_expected_version` | стан + `selfie_set`/`selfie_cleared` | `VERSION_CONFLICT`, `ACCOUNT_ARCHIVED` |
| `set_team_account_archived` (038, розширено) | без змін сигнатури | + `movedBms: {bmId, from, to}[]` у результаті; restore повертає показ | + `ACCOUNT_LIFECYCLE_CONFLICT` для БМ, змінених після архіву |
| `get_team_account_archive_preflight` (038, розширено) | без змін | + `shownBms: {bmId, agentCount, runningCount, moveTo: accountId \| null}[]`, `losesAccessTo: bmId[]` | |

Ціль переїзду при архіві користувач може змінити: необов'язковий `p_bm_destinations jsonb` у новій перевантаженій сигнатурі `set_team_account_archived`; без нього — правило R6.

## Мутації — покупки

| RPC | Вхід | Результат | Коди |
|---|---|---|---|
| `upsert_team_account_purchase` | `p_purchase_id?`, `p_expected_version?`, поля, `p_items: {kind,id}[]` (≥1), `p_source` | покупка + елементи; елемент, що вже мав іншу покупку, переходить у цю (стара без елементів зникає) | `VERSION_CONFLICT`, `INVALID_INPUT`, `PERMISSION_DENIED` (ціна без гейту фінансів) |
| `remove_team_account_purchase_item` | `p_purchase_id`, `p_item`, `p_expected_version` | елемент прибрано; останній — покупка зникає | `VERSION_CONFLICT` |
| `ensure_team_account_shop` | `p_name`, `p_site?`, `p_note?` | наявний або новий запис (без дублікатів за `lower(name)`) | `INVALID_INPUT` |
| `ensure_team_account_purchase_type` | `p_name` | так само | `INVALID_INPUT` |

Без гейту фінансів редактор може змінювати поля покупки, але не ціну: `p_price_cents` має бути `null`, а наявна ціна лишається як є.

## Дані від продавця (R21)

Текст не проходить через PostgREST-RPC. Його читає й пише Edge Function `account-seller-data` (Deno), яка тримає ключі `SELLER_DATA_KEYS` (версії, як `SPACE_READ_GRANT_KEYS`).

| Виклик | Вхід | Результат | Коди |
|---|---|---|---|
| RPC `check_team_account_seller_data_access` (authenticated, JWT учасника) | `p_team`, `p_purchase_id` | `true` або відмова | `PERMISSION_DENIED` (не edit, нема `finance`, не учасник), `PURCHASE_NOT_FOUND` |
| `POST /account-seller-data/read` | `team`, `purchaseId` | `{ text, version, updatedAt, updatedBy }`; запис у журнал переглядів | ті самі + `SELLER_DATA_KEY_MISSING` |
| `POST /account-seller-data/append` | `team`, `purchaseId`, `expectedVersion`, `text` (разом із наявним ≤ 20 000 кодових точок після нормалізації), `label` («назва файла» або `null`) | дописує `\n\n— label · дата —\n` + текст; нова версія | `VERSION_CONFLICT`, `SELLER_DATA_TOO_LONG`, `PERMISSION_DENIED` |
| `POST /account-seller-data/replace` | `team`, `purchaseId`, `expectedVersion`, `text` (`''` — очистити) | нова версія або видалення рядка | ті самі |

Правила функції:
- спершу `check_team_account_seller_data_access` з JWT учасника, лише потім `service_role`;
- шифрування AES-256-GCM, свіжий nonce на кожен запис, AAD = `team_id ‖ purchase_id`; читання розшифровує ключем `key_version`, запис — завжди поточним;
- відповідь `Cache-Control: no-store`; тіла запитів і відповідей не журналюються, у помилках лише коди;
- подія аналітики `seller_data` з полем `action: 'read' | 'append' | 'replace'` і `source: 'paste' | 'txt' | 'docx' | 'pdf' | 'link'` — без тексту, довжин і назв файлів.

Сканер 084 викликає `upsert_team_account_purchase` з `p_source = 'scanner'` (US6-4). Поля 084 «що куплено» → «Тип покупки» (`ensure_team_account_purchase_type` за назвою), «кількість» → кількість елементів (партія). «Дані від продавця» сканер не пише.

## Конфлікти й одночасна робота

- Два редактори переносять один РК: перша транзакція бере блокування РК і змінює версію області. Друга бачить `VERSION_CONFLICT` і свіжий стан. Клієнт показує, куди РК вже переїхав, і не показує «невідома відповідь» (Edge Cases).
- Перетягування на карті триває, а прийшов сигнал `structure`: перетягування скасовується, лише якщо змінилось членство зачепленої області (як у 038).
- Невідомий результат мережі: `get_team_account_mutation(p_team, p_request_id)` 038.

# CONTRACT — `store.js` і `map.js` пісочниці 083

Власник — bm-core. Це API між `store.js`, `map.js` і рештою пісочниці (`ui.js`, `ui/*.js`, `analytics.js`).
Модель збігається з `data-model.md` і `contracts/sandbox-mapping.md` (bm-plan). Якщо вони розходяться, для пісочниці правду каже цей файл. Розбіжність — задача оркестратору.

Версія контракту: **1** (`state.schema === 1`).

---

## 1. Головне

- **Одне джерело правди — store.** Карта, таблиця й аналітика читають лише знімок стану. Карта нічого не зберігає сама: після кожної зміни вона звіряє свої бульбашки зі станом.
- **Знімок незмінний.** `store.getState()` повертає заморожені об'єкти. Мутувати не можна: змінюють лише дії.
- **Кожна дія — один крок скасування.** Складену дію загортають у `store.transact()`.
- **Помилка — виняток `StoreError`.** Дія або виконується повністю, або нічого не змінює.
- **Гроші — цілі центи.** Дати дня — `'YYYY-MM-DD'`. Моменти часу — ISO-рядок (`'2026-12-09T10:42:00.000Z'`).
- **Стан РК, зведення й доступи — похідні.** Їх рахують чисті функції з розділу 5, а не поля стану.

```js
import { store, StoreError, sel } from './store.js';   // store — готовий екземпляр на localStorage
import { createMap } from './map.js';
```

---

## 2. Форма стану

```js
{
  schema: 1,
  socials:         [Social],
  bms:             [Bm],
  bmAccess:        [BmAccess],
  rks:             [Rk],
  runs:            [Run],
  finance:         [FinanceValue],
  purchases:       [Purchase],
  shops:           [Shop],
  accountTypes:    [AccountType],
  markEvents:      [MarkEvent],
  structureEvents: [StructureEvent],
}
```

Порядок у масивах нічого не означає. Порядок показу задає `sortRank` (зростання). Селектори розділу 5 повертають уже відсортовані списки.

### Social — соц (профіль)

| Поле | Тип | Опис |
|---|---|---|
| `id` | `'soc_…'` | |
| `name` | string | 1–40 символів після обрізання пробілів, без «[» і «]». Унікальна в просторі без регістру (`NAME_TAKEN`), разом з архівними. Як `team_accounts.name` у продукті: мітки задач указують на один соц. |
| `note` | string | `''`, якщо немає |
| `accessState` | `'working' \| 'selfie'` | ручний стан «Працює» / «Вилетів на селфі» |
| `accessStateAt` | ISO \| null | коли змінено стан |
| `accessStateBy` | string \| null | хто змінив |
| `archivedAt` | ISO \| null | |
| `sortRank` | number | порядок соців у просторі |
| `createdAt` | ISO | |
| `createdBy` | string \| null | хто створив (`null` у старих експортах) |

Поля «платформа» немає ніде.

### Bm — бізнес-менеджер

| Поле | Тип | Опис |
|---|---|---|
| `id` | `'bm_…'` | |
| `name` | string | **необов'язкова**, 0–120; `''`, якщо немає. Однакові назви дозволено: БМ розрізняє ID. |
| `externalId` | string | **ID БМ, обов'язковий і головний** (рішення власника 09.12): 1–64 символи, без пробілів (як ID РК), пробіли з країв обрізаються. Унікальний у всьому просторі без урахування регістру, разом з архівними соцами (`BM_ID_TAKEN`). |

Підпис БМ скрізь: назва, а без неї — ID. `sel.bmLabel(bm)` — назва або повний ID (панель, таблиця, форми, пошук). `sel.bmShort(bm)` — назва або короткий ID «…310721» (карта). `sel.bmTitle(bm)` — те саме з «БМ» попереду, якщо назва його ще не має: «БМ …310721», «БМ Альфа» (тости, історія, озвучення).

Старі дані (до v1.4 ID був необов'язковим текстом): БМ без ID, з ID, що не проходить правила, чи з повтором отримує `auto-<id запису>`. Колишнє значення, якщо було, дописується в нотатку («Попередній ID: …»). Звіт — `importJSON().migrated` і `persistStatus().migrated`: `[{ bmId, from, to }]`.
| `note` | string | |
| `displaySocialId` | soc id | основний соц (UI: «Основний соц»): де стоїть БМ. На права не впливає. Інші соци з доступом — «Резерв». |
| `sortRank` | number | порядок усередині основного соца |
| `createdAt` | ISO | |
| `createdBy` | string \| null | |

Власного архіву в БМ немає: він в архіві, коли архівний його основний соц.

### BmAccess — доступ соца до БМ (багато до багатьох)

`{ bmId, socialId, addedAt: ISO, addedBy: string }`. Права всіх соців рівні; «основного» немає.

### Rk — рекламний кабінет

| Поле | Тип | Опис |
|---|---|---|
| `id` | `'rk_…'` | |
| `name` | string | ID кабінету (у продукті `agent_id`): 1–64 символи, **без пробілів**, унікальний у соці без регістру, разом з архівними (`AGENT_ID_TAKEN`). Коротка форма для карти й таблиці — `sel.rkShort(rk)` (`…017734`). |
| `externalId` | string | `''`, якщо немає |
| `note` | string | |
| `socialId` | soc id | |
| `bmId` | bm id \| null | `null` — РК лежить прямо в соці |
| `mark` | `null \| 'disabled' \| 'inactive'` | ручна позначка |
| `markReason` | `null \| 'ban' \| 'restricted' \| 'stopped' \| 'other'` | лише при `mark === 'disabled'` |
| `markText` | string | коротке пояснення, `''` |
| `markAt` | ISO \| null | |
| `busy` | boolean | ручна зайнятість 038 («зайнятий») |
| `tags` | string[] | мітки |
| `archivedAt` | ISO \| null | |
| `sortRank` | number | порядок усередині БМ або прямо в соці |
| `createdAt` | ISO | |
| `createdBy` | string \| null | |

Балансу в РК немає: він у `finance` (метрика `'balance'`).

### Run — де запущений

`{ id: 'run_…', rkId, text, marker, active: boolean, startedAt: ISO, startedBy: string | null, endedAt: ISO | null, endedBy: string | null }`.
`text` — нотатка («Офер · гео»), `marker` — `''` або колір-маркер 038 (`'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'grey'`).
Журнал зберігається й після завершення запуску. Це відповідь на «чи РК колись запускали».

### FinanceValue — ручні фінанси 038

`{ id: 'fin_…', rkId, date: 'YYYY-MM-DD', metric: 'balance' | 'topup' | 'spend', amountCents: integer ≥ 0 }`.
Валюта — USD простору. На `(rkId, date, metric)` щонайбільше один запис. Немає запису — немає даних (не нуль). Явно введений `0` — це дані.

### Purchase — покупка (необов'язкова)

| Поле | Тип | Опис |
|---|---|---|
| `id` | `'pur_…'` | |
| `shopId` | shop id \| null | |
| `priceCents` | integer ≥ 0 \| null | загальна сума покупки; `0` — подарунок |
| `currency` | string \| null | `'USD'`, `'EUR'`, … (3 великі літери) |
| `url` | string | `''` або `http(s)://…` |
| `purchasedOn` | `'YYYY-MM-DD'` \| null | не в майбутньому |
| `orderRef` | string | номер замовлення |
| `warrantyDays` | integer ≥ 0 \| null | |
| `accountTypeId` | type id \| null | |
| `note` | string | |
| `items` | `[{ kind: 'social' \| 'bm' \| 'rk', id }]` | ≥ 1. **Партія — це покупка з ≥ 2 елементами**, окремої сутності немає. |
| `createdAt` | ISO | |

Елемент належить щонайбільше одній покупці. Ціна ділиться порівну без втрати центів: кожен отримує `floor(price / n)`, перші `price % n` елементів — ще +1 цент. «Перші» — за `(kind, id)`, де `social < bm < rk`, далі `id` як рядок (у продукті таблиця елементів порядку не має). Порядок масиву `items` на частку не впливає. Частку дає `sel.purchaseShare()`.

### Shop, AccountType — довідники простору

`Shop { id: 'shop_…', name, site, note, createdAt }`, `AccountType { id: 'type_…', name, createdAt }`.
Назва унікальна без регістру й без крайових пробілів. Створення наявної назви повертає наявний id (дубля немає).

### MarkEvent — історія позначок

`{ id: 'ev_…', rkId, from: mark, to: mark, reason: markReason | null, text, at: ISO, by }`.
`from`/`to` — значення `mark` (`null | 'disabled' | 'inactive'`). Для A1: перший запис `to === 'disabled' && reason === 'ban'`.

### StructureEvent — історія структури

`{ id: 'ev_…', kind, at: ISO, by, via, …поля kind }`. `via` — звідки дія: `'drag' | 'menu' | 'keyboard' | 'panel' | 'table' | 'import' | null`.

| `kind` | Поля |
|---|---|
| `rk_moved` | `rkId, fromSocialId, fromBmId, toSocialId, toBmId` |
| `rk_archived`, `rk_restored` | `rkId` |
| `access_added`, `access_removed` | `bmId, socialId` |
| `display_moved` | `bmId, fromSocialId, toSocialId, rkIds` — «Зробити основним»: один запис на весь БМ |
| `bm_transferred` | `bmId, fromSocialId, toSocialId, rkIds` — «Перенести» |
| `bm_created`, `bm_deleted` | `bmId, socialId, name, rkIds` (для видалення — які РК лишились у соці) |
| `selfie_set`, `selfie_cleared` | `socialId` |
| `social_archived` | `socialId, moves: [{ bmId, toSocialId }], archivedBmIds, rkIds` |
| `social_restored` | `socialId` |

`rkIds` у подіях БМ дає запис в історії кожного РК без окремих `rk_moved` (`sel.historyOf('rk', id)` їх підхоплює).

### Інваріанти (перевіряє `sel.validate(state)` після кожної дії й під час імпорту)

- **I-1.** У кожного БМ ≥ 1 доступ, і основний соц завжди є серед доступів.
- **I-2.** `rk.bmId !== null` ⇒ `rk.socialId === bm.displaySocialId`.
- **I-3.** Усі посилання ведуть на наявні записи; id унікальні.
- **I-4.** Елемент — щонайбільше в одній покупці; один запис `finance` на `(rkId, date, metric)`.
- **I-5.** `markReason !== null` лише при `mark === 'disabled'`.

---

## 3. Дії

**Загальні правила полів** (v1.2):
- Поле зі значенням `undefined` — те саме, що поле, якого немає: «не змінювати». Форми можуть збирати об'єкт через spread.
- Невідоме поле в `fields` / `patch` / опціях — `INVALID_VALUE` «Невідоме поле «…»». Друкарська помилка (`purchasedAt` замість `purchasedOn`) не мине мовчки. `via` дозволене завжди.
- Довжину рахують у символах (кодових точках), не в одиницях UTF-16: 40 емодзі — це 40.
- Межі довжини (`INVALID_VALUE`, якщо довше): нотатка 1000, зовнішній ID 200, мітка 60, пояснення позначки 300, текст запуску 300, номер замовлення 100, сайт магазину 300, посилання 2000. Гарантія — ціле від 0 до 3650 днів (`INVALID_WARRANTY`).
- `setPurchase` / `updatePurchase` з тими самими значеннями нічого не пише й кроку скасування не додає.
- Час: у межах однієї сесії кожен запис отримує пізнішу мітку, ніж попередній (+1 мс, якщо годинник не зрушив). Тому «новіші зверху» в історії стабільне.

Кожна дія — метод `store`. `via` (див. `StructureEvent.via`) передають в об'єкті опцій після обов'язкових аргументів: `moveRk(id, to, { via: 'menu' })`, `shareBm(bmId, socialId, { show: true, via })`. Якщо опцій немає, `via` можна покласти в об'єкт полів: `createRk({ name, socialId, via: 'table' })`. Дія повертає id створеного запису або `undefined`. Помилка — `StoreError` (розділ 6).

### Соци

| Дія | Що робить |
|---|---|
| `createSocial({ name, note? }) → id` | у кінець списку |
| `updateSocial(id, { name?, note? })` | |
| `setSocialState(id, 'working' \| 'selfie')` | пише `selfie_set` / `selfie_cleared` |
| `archiveSocial(id, { moves? })` | за `sel.archivePlan()`. БМ з іншим доступом переїжджають (основним стає інший соц), решта йде в архів із соцом. `moves: { [bmId]: socialId }` перевизначає ціль. |
| `restoreSocial(id)` | соц і його архівні БМ і РК повертаються. Переїхалі БМ лишаються, де є. |
| `deleteSocial(id, { cascade? })` | без `cascade` — лише порожній (`SOCIAL_NOT_EMPTY`). З `cascade` — видаляє його БМ, РК, їхні запуски, фінанси, частки покупок і доступи. Чужі БМ, пошарені сюди, лише втрачають доступ. |
| `reorderSocials(ids)` | новий порядок |

### БМ

| Дія | Що робить |
|---|---|
| `createBm({ externalId, socialId, name?, note? }) → id` | доступ основному соцу додається сам. Без ID — `BM_ID_REQUIRED`. |
| `updateBm(id, { name?, externalId?, note? })` | `name: ''` чи `null` прибирає назву. ID не можна стерти (`BM_ID_REQUIRED`) чи взяти чужий (`BM_ID_TAKEN`). |
| `deleteBm(id)` | РК лишаються прямо в основному соці; доступи й частка покупки зникають |
| `shareBm(bmId, socialId)` | «Додати резервний доступ»: лише доступ цілі. **Основний соц не змінюється** (рішення власника 09.12). Опції `show` більше немає (`INVALID_VALUE`). |
| `unshareBm(bmId, socialId)` | прибирає доступ. Основний соц — `DISPLAY_ACCESS`; останній — `LAST_ACCESS` |
| `setBmHome(bmId, socialId)` | «Зробити основним». Потрібен доступ (`ACCESS_MISSING`). РК БМ переходять у цей соц. Один запис `display_moved`. |
| `moveBmFull(bmId, socialId)` | «Перенести»: БМ переїжджає в ціль (доступ цілі, якщо не було; ціль стає основним соцом), колишній основний соц втрачає доступ, інші резервні доступи без змін. Однаково для цілі з доступом і без. `bm_transferred`. |
| `reorderBms(socialId, ids)` | порядок БМ в основному соці |

`setBmHome` і `moveBmFull` відмовляють `AGENT_ID_TAKEN`, якщо в цілі вже є РК з тією самою назвою.

### РК

| Дія | Що робить |
|---|---|
| `createRk({ name, socialId, bmId?, externalId?, note?, busy?, tags?, balanceCents? }) → id` | у кінець БМ чи соца. `balanceCents` — запис `finance` на сьогодні. |
| `updateRk(id, { name?, externalId?, note?, busy?, tags? })` | |
| `moveRk(id, { socialId, bmId }, { via })` | `bmId: null` — прямо в соц. Інший соц — теж ця дія (UI питає підтвердження до виклику). У кінець цілі. `rk_moved`. |
| `setRkMark(id, mark, { reason?, text? })` | `mark`: `null \| 'disabled' \| 'inactive'`. Запуск не чіпає. Новий `mark` — новий `MarkEvent`. Той самий `mark` з іншою причиною чи текстом — правка останнього `MarkEvent`, без нового (вибір причини після позначки — та сама дія, SC-004). |
| `archiveRk(id)`, `restoreRk(id)` | відновлення — на те саме місце, якщо воно є; інакше прямо в соц |
| `deleteRk(id)` | разом із запусками, фінансами, часткою покупки й подіями РК |
| `reorderRks({ socialId, bmId }, ids)` | порядок усередині БМ / прямо в соці |

### Запуски й фінанси

| Дія | Що робить |
|---|---|
| `addRun(rkId, { text, marker?, active? = true }) → id` | |
| `updateRun(id, { text?, marker? })` | |
| `endRun(id)` | `active: false`, `endedAt` — зараз |
| `removeRun(id)` | |
| `setFinance(rkId, date, metric, amountCents \| null)` | `null` прибирає запис. Від'ємне чи не ціле — `INVALID_AMOUNT`. |
| `setBalance(rkId, date, cents)`, `setTopup(…)`, `setSpend(…)` | скорочення `setFinance` |

### Покупки й довідники

| Дія | Що робить |
|---|---|
| `setPurchase({ kind, id }, fields) → purchaseId` | створює або оновлює покупку елемента. Якщо елемент у партії — оновлює всю партію. |
| `clearPurchase({ kind, id })` | одиночна покупка зникає; з партії елемент виходить (партія з 1 елемента стає звичайною покупкою) |
| `createBatch(targets, fields) → purchaseId` | `targets` ≥ 2 (`BATCH_TOO_SMALL`). Елементи виходять із попередніх покупок. |
| `updatePurchase(purchaseId, fields)` | |
| `addToBatch(purchaseId, target)`, `removeFromBatch(target)` | |
| `ensureShop(name) → id`, `updateShop(id, { name?, site?, note? })`, `deleteShop(id)` | видалити використаний — `SHOP_IN_USE` |
| `ensureAccountType(name) → id`, `renameAccountType(id, name)`, `deleteAccountType(id)` | видалити використаний — `TYPE_IN_USE` |

`fields`: будь-яка підмножина полів `Purchase`, крім `id`, `items`, `createdAt`. Замість `shopId` можна дати `shopName` — store сам викличе `ensureShop` (так само `accountTypeName`). Перевірки: `INVALID_AMOUNT`, `INVALID_CURRENCY`, `INVALID_URL`, `INVALID_DATE` (не дата або в майбутньому), `INVALID_WARRANTY`.

### Складені дії, скасування, файли

| Метод | Що робить |
|---|---|
| `transact(label, fn, { via? })` | усе, що `fn()` викликає на `store`, — один крок скасування з підписом `label`. Виняток у `fn` скасовує все. |
| `undo() → label \| null`, `redo() → label \| null` | |
| `canUndo()`, `canRedo()`, `undoLabel()`, `redoLabel()` | для кнопок і тосту |
| `getState()` | заморожений знімок |
| `subscribe(fn) → unsubscribe` | розділ 4 |
| `exportJSON() → string` | `{ format: 'soty-083-sandbox', schema: 1, exportedAt, state }`, з відступами |
| `importJSON(text) → { counts, migrated }` | атомарно: або весь стан замінено, або нічого. Один крок скасування. Помилки — розділ 6. |
| `loadDemo('small' \| 'reference' \| 'big')` | `small` — набір прототипу (3 соци, 7 БМ, 44 РК) з покупками, партією 100 $ на 3, покупками в EUR, банами в межах гарантії й поза нею. `reference` — еталонний набір частини 9 SCENARIOS (a1…d1), щоб відповіді A1–A8 рахувались руками. `big` — 300 РК (200 в одному соці) для S7.8. Один крок скасування. |
| `reset()` | порожній стан. Один крок скасування. |
| `persistStatus() → { ok, at, error, migrated? }` | чи вдалось записати в localStorage; `migrated` — БМ, що при читанні збережених даних отримали ID (див. «Bm») |
| `setActor(name)` | ім'я автора записів історії, за замовчуванням `'Ви'` |
| `dev.failNext(code = 'SAVE_FAILED')` | наступна дія кине цю помилку й нічого не змінить — щоб перевірити «Повторити» (S4.10) |

**Скасування** тримає 100 кроків у пам'яті. Після F5 історія скасування порожня, а дані — на місці. Нова дія очищує «Повторити».

**Збереження.** Після кожної дії стан пишеться в `localStorage['soty.083.sandbox']`. Якщо запис не вдався (сховище повне чи заблоковане), дія лишається в силі в сесії, а store шле подію `persist` з `ok: false` — UI показує «Не вдалось зберегти. Зробіть експорт» (S0.9). Наступна дія пробує записати знову.

**Дві вкладки.** Store слухає подію `storage`. Коли інша вкладка записала новий стан, store бере його й шле `external` (історія скасування очищується). Мовчазного затирання немає (S0.8).

**Порожній стан.** Без запису в localStorage store стартує з порожнього стану (`sel.isEmpty(state) === true`), демо не підставляє.

---

## 4. Події store

```js
const off = store.subscribe(change => { … });
```

```js
change = {
  type: 'action' | 'undo' | 'redo' | 'import' | 'demo' | 'reset' | 'external' | 'persist',
  action: 'moveRk' | 'transact' | …,   // для 'action' — ім'я методу; для undo/redo — ім'я скасованої дії
  label: '…017734 → БМ Альфа',          // українською, готово для тосту; РК — коротка форма
  via: 'drag' | 'menu' | 'keyboard' | 'panel' | 'table' | null,
  touched: { socials: [id], bms: [id], rks: [id] },   // що змінилось
  state, prev,                           // новий і попередній знімки
  ok, error,                             // лише для 'persist'
  writer,                                // лише для 'external': { tab, page } — хто записав, або null (старий store.js)
}
```

Підписник викликається синхронно після зміни. Кидати з підписника не можна.

**`'external'`** (v1.3) приходить, лише коли інший документ цього ж origin записав **інший** знімок: інша вкладка, iframe із застосунком (телефонна рамка), тестова сторінка поруч. Власний запис, повтор того самого тексту і знімок з тими самими даними (навіть з іншим порядком полів) події не дають, і скасування лишається. `label` називає сторінку-автора, якщо вона інша: «Дані змінено в іншій вкладці (/index.html?frame=phone)». У консолі — `[store] Дані змінила інша вкладка` з `writer`.

**Окремі дані на сторінку:** `?store=<ім'я>` в адресі (латиниця, цифри, дефіс, до 32) — singleton `store` бере ключ `soty.083.sandbox.<ім'я>`. Телефонна рамка `index.html?store=phone` і сторінка поруч тоді не чіпають одна одну. Тест, що стирає дані (`invariants.test.html`), має брати свій ключ: `createStore({ key: 'soty.083.sandbox.invariants' })` або відкриватись з `?store=…`.

---

## 5. Похідні — `sel.*` (чисті функції над знімком)

Перший аргумент — завжди `state`. Індекси кешуються на знімок, тож виклики дешеві.

**Пошук і списки**
- `sel.social(s, id)`, `sel.bm(s, id)`, `sel.rk(s, id)`, `sel.shop(s, id)`, `sel.accountType(s, id)`
- `sel.socials(s, { archived = false })` — за `sortRank`; `archived: true` — разом з архівними
- `sel.bmsIn(s, socialId)` — БМ, показані в соці
- `sel.rksIn(s, { socialId, bmId }, { archived = false })` — `bmId: null` — прямо в соці
- `sel.allRksOfSocial(s, socialId, { archived })` — прямі й у його БМ
- `sel.sharedInto(s, socialId)` — чужі БМ, до яких соц має резервний доступ (на карті — копії з ключем)
- `sel.isEmpty(s)`

**Стан РК (FR-012)**
- `sel.stateOf(s, rk) → 'archived' | 'disabled' | 'inactive' | 'running' | 'free'`. Порядок: архів (свій або соца) > вимкнений > неактивний > запущений > вільний.
- `sel.isRunning(s, rk)` — `rk.busy` або є активний запуск
- `sel.hasConflict(s, rk)` — вимкнений, але має запуск (US3-3)
- `sel.activeRuns(s, rkId)`, `sel.runsOf(s, rkId)` — новіші зверху

**Зведення**
- `sel.bmSummary(s, bmId) → { total, running, disabled, inactive, free, conflict, archived }` — `total` без архівних
- `sel.socialSummary(s, socialId) → { bms, rks, direct, running, disabled, inactive, free, conflict, archivedRks, sharedIn, ownShared, ownWithoutReserve }`

**Доступ і селфі**
- `sel.accessOf(s, bmId) → [{ socialId, addedAt, addedBy, display, selfie, archived }]` — основний соц першим
- `sel.hasReserve(s, bmId)` — ≥ 2 неархівні соци з доступом
- `sel.bmsWithoutReserve(s)` — id
- `sel.reachOf(s, bmId) → { status: 'ok' | 'via' | 'none', viaSocialId }` — `ok`: основний соц працює; `via`: він на селфі, але є інший робочий соц; `none`: робочого соца з доступом немає
- `sel.archivePlan(s, socialId) → { moves: [{ bmId, toSocialId, options: [socialId] }], archiveBmIds, archiveRkIds, runningRkIds, lostAccessBmIds, counts: { bms, rks, running } }`

**Гроші й покупки**
- `sel.financeOf(s, rkId, { from?, to?, metric? })` — записи за датою
- `sel.balanceOf(s, rkId, onDate?) → cents | null` — останній `balance` на дату або раніше
- `sel.sumFinance(s, rkId, metric, { from?, to? }) → cents | null` — `null`, якщо записів немає
- `sel.purchaseOf(s, kind, id) → Purchase | null`
- `sel.purchaseShare(s, kind, id) → { purchase, shareCents, index, size } | null`

**Історія й текст**
- `sel.historyOf(s, kind, id) → [{ at, by, kind, text }]` — новіші зверху, `text` українською. Для РК: позначки, переноси, події його БМ (`rkIds`), запуски, створення. Для БМ: доступи, показ, перенос, створення. Для соца: селфі, архів, доступи.
- `sel.bmNameTaken(s, socialId, name, exceptId?)`, `sel.rkNameTaken(s, socialId, name, exceptId?)`, `sel.socialNameTaken(s, name, exceptId?)` — для попередження ще до збереження
- `sel.rkShort(rk)` — коротка форма ID: останні 6 цифр довгого числа з «…», інакше як є
- `sel.bmLabel(bm)`, `sel.bmShort(bm)`, `sel.bmTitle(bm)` — підпис БМ (див. «Bm»); `sel.bmIdTaken(s, id, exceptId?)` — для попередження ще до збереження
- `sel.placeLabel(s, rk)` — «Соц Олена › БМ Альфа» або «Соц Олена · без БМ»
- `sel.validate(s) → [string]` — порушення інваріантів, порожньо — добре

Константи: `MARKS`, `MARK_REASONS` (`{ ban: 'бан', restricted: 'обмеження', stopped: 'зупинено вручну', other: 'інше' }`), `RK_STATES` (`{ running: 'Запущений', free: 'Вільний', disabled: 'Вимкнений', inactive: 'Неактивний', archived: 'В архіві' }`), `RUN_MARKERS`.

Аналітику A1–A8 store не рахує. Її рахує `analytics.js` (bm-plan) поверх знімка; поточну дату передають як `opts.today`.

---

## 6. Помилки — `StoreError`

```js
try { store.moveRk(id, to, { via: 'menu' }); }
catch (e) { if (e instanceof StoreError) toast(e.message, e.retryable ? retry : null); else throw e; }
```

`{ name: 'StoreError', code, message /* українською, для людини */, details /* [string] або undefined */, retryable }`

| Код | Коли |
|---|---|
| `NAME_REQUIRED`, `NAME_TOO_LONG` | порожня назва / задовга (соц 40, ID РК 64, решта 120) |
| `NAME_INVALID` | «[» чи «]» у назві соца; пробіл в ID РК |
| `BM_ID_REQUIRED` | порожній ID БМ (створення чи спроба стерти) |
| `BM_ID_INVALID` | пробіл усередині ID БМ або довший за 64 |
| `BM_ID_TAKEN` | БМ з таким ID уже є в просторі; `message` називає соц |
| `NAME_TAKEN` | соц із такою назвою вже є (зокрема в архіві) |
| `NOT_FOUND` | id не існує |
| `ARCHIVED` | дія над архівним соцом чи РК, яка цього не дозволяє |
| `BM_SOCIAL_MISMATCH` | `socialId` — не основний соц `bmId` |
| `SAME_SOCIAL` | резервний доступ у соц, що вже має доступ |
| `ACCESS_MISSING` | «Зробити основним» соц без доступу |
| `DISPLAY_ACCESS` | прибрати доступ основного соца |
| `LAST_ACCESS` | прибрати останній доступ |
| `AGENT_ID_TAKEN` | у цілі вже є РК з тією ж назвою |
| `SOCIAL_NOT_EMPTY` | видалення непорожнього соца без `cascade` |
| `SHOP_IN_USE`, `TYPE_IN_USE` | видалення використаного довідника |
| `BATCH_TOO_SMALL` | партія з менш ніж 2 елементів |
| `INVALID_AMOUNT`, `INVALID_CURRENCY`, `INVALID_URL`, `INVALID_DATE`, `INVALID_WARRANTY`, `INVALID_VALUE` | перевірка полів |
| `IMPORT_EMPTY`, `IMPORT_NOT_JSON`, `IMPORT_WRONG_FORMAT`, `IMPORT_FUTURE_SCHEMA`, `IMPORT_INVALID` | імпорт. `IMPORT_INVALID` має `details` — список порушень. |
| `SAVE_FAILED` | `retryable: true`. Імітація збою збереження (`dev.failNext`). |

---

## 7. Карта — `map.js`

```js
const map = createMap(host, store, { autoHeight: true });
```

`host` — порожній `div`. Його ширину й висоту задає `styles.css`: карта займає все місце під панеллю фільтрів (FR-019а). Карта сама створює в ньому `<canvas>` і приховану ділянку `aria-live`, сама стежить за розміром (`ResizeObserver`), темою (`data-theme`, `prefers-color-scheme`) і «Зменшити рух». При ширині < 700 px соци стоять один під одним, і з `autoHeight` карта сама виставляє `host.style.height`.

**Кольори й шрифт — з токенів.** Карта читає з `host` CSS-змінні токен-шару: `--color-primary-solid`, `--color-primary-text`, `--color-secondary-solid`, `--color-secondary-text`, `--color-success-solid`, `--color-error-solid`, `--color-warning-solid`, `--color-info-solid`, `--color-text`, `--color-text-muted`, `--color-surface`, `--color-surface-raised`, `--color-surface-muted`, `--color-border`, `--color-border-strong`, `--color-bg`, `--color-focus-ring` і `font-family` хоста. Якщо змінної немає, бере значення темної теми з `tokens.css`. Відтінки градієнтів рахує змішуванням цих кольорів. **`styles.css` має оголосити ці змінні** (як `--color-*` з `tokens.css`).

### Методи

| Метод | Що робить |
|---|---|
| `map.setMode('state')` | режим «Стан»: РК однакового розміру (FR-019) |
| `map.setMode('analytics', { metric, group })` | `metric(rk) → { v: number ≥ 0, label: string, tone? } \| null`. Розмір РК — `√v`, підпис — `label` (коли бульбашка ≥ 10.5 px на екрані). `null` — немає даних: бульбашка мала й тьмяна. `tone`: `'secondary' \| 'success' \| 'primary' \| 'error' \| 'muted'`. `group({ kind: 'bm' \| 'social', id }) → string \| null` — значення питання для БМ чи соца («$12 159», «медіана 9 д»): карта малює його першим чипом під назвою. Агрегувати карта не вміє — рахує UI (analytics.js). Змінились період чи дані питання — викличте `setMode` знову. |
| `map.setInsets({ top, right, bottom, left })` | панель відкрита поверх карти: скільки px вона закриває з кожного боку (`{ right: 380 }`, закрили — `{ right: 0 }`). Соци плавно переходять у вільну частину, масштаб перераховується, наближена бульбашка центрується у вільній частині. Canvas свого розміру не міняє. Альтернатива — звузити сам хост: `ResizeObserver` теж перемасштабує. |
| `map.resize()` | переміряти хост одразу, не чекаючи `ResizeObserver` |
| `map.setFilter({ match, showGhosts, showArchive })` | `match(rk) → boolean` — невідповідні РК тьмяніють, структура на місці. `showGhosts: false` ховає копії в резерві й нитки. `showArchive: true` показує архівні соци й РК (пригаслими). Будь-яке поле можна пропустити. |
| `map.highlight(ids \| null)` | підсвітити РК, БМ чи соци за id (рядок зведення аналітики); решта тьмяніє |
| `map.select(target \| null)` | кільце вибору без події. `target = { kind: 'social' \| 'bm' \| 'rk', id }` |
| `map.focus(target)` | фокус клавіатури на бульбашку (приймає й копію в резерві `{ kind: 'ghost', bmId, socialId }`) |
| `map.zoomTo(target \| null)` | наблизити соц чи БМ; `null` — уся карта |
| `map.startKeyboardMove(target)` | перенос клавіатурою (для пункту меню) |
| `map.revert(id)` | відкликати кидок, що чекає рішення: бульбашка повертається на місце |
| `map.stats()` | для S7.8: `{ fps, frameMs, worstMs, nodes, sleeping, energy, scale, zoom, size: { w, h, narrow }, inset, layout: [{ id, x, y, r, anchor }] }`. `fps` — 0, коли цикл спить. |
| `map.locate(target) → { x, y, r, parent, moving } \| null` | де бульбашка на сторінці (client px): для тестів перетягування й для прив'язки підказок. `target` — як у `select`, або копія в резерві `{ kind: 'ghost', bmId, socialId }`. `null` — бульбашку сховано. |
| `map.destroy()` | |
| `map.on(type, fn) → off` | події нижче |

### Події карти

| Подія | Дані | Коли |
|---|---|---|
| `select` | `{ kind, id } \| null` | клік без руху, Space, Enter на РК. Клік по копії в резерві — `{ kind: 'bm', id: bmId, ghostOf: socialId }`. Клік по порожньому — `null`. |
| `hover` | `{ target, clientX, clientY } \| null` | миша над бульбашкою — для підказки UI. Двійник — `{ kind: 'ghost', bmId, socialId }`. |
| `dropRequest` | `{ kind: 'rk' \| 'bm', id, from: { socialId, bmId }, to: { socialId, bmId }, crossSocial: true, targetHasAccess, via: 'drag' \| 'keyboard' }` | кидок, що потребує рішення людини (див. нижче) |
| `error` | `{ error: StoreError, retry() }` | карта сама виконала дію, і store відмовив. Бульбашка вже повертається. |
| `path` | `[{ kind, id, name }]` | змінилось наближення: шлях «Соц › БМ» для хлібних крихт |
| `focus` | `{ kind, id } \| null` | змінився фокус клавіатури |

### Хто виконує кидок

Карта **сама** викликає store, коли питати нема про що:
- РК → БМ того ж соца або прямо в той самий соц: `store.moveRk(id, to, { via })`.

Карта шле **`dropRequest`** і чекає, коли рішення за людиною:
- РК → БМ чи соц **іншого** соца (US4-3): UI питає й викликає `store.moveRk(…)` або `map.revert(id)`.
- БМ → інший соц (US4-7), завжди. `targetHasAccess: false`: «Додати резервний доступ» → `store.shareBm(id, socialId, { via })`, «Перенести» → `store.moveBmFull(id, socialId, { via })`, «Скасувати» → `map.revert(id)`. `targetHasAccess: true`: лише «Перенести» і «Скасувати». Кидок ніколи не змінює основний соц сам; це робить лише «Зробити основним» у панелі БМ (`setBmHome`).

Після «Додати резервний доступ» БМ плавно повертається на своє місце, а копія з ключем виростає там, куди його кинули.

Поки рішення немає, бульбашка стоїть там, куди її кинули. Рішення — будь-яка зміна store, що зачіпає цю бульбашку (`touched`): після неї бульбашка йде туди, де вона є в стані. `map.revert(id)` повертає бульбашку.

Escape, втрата захоплення чи кидок поза соцом — бульбашка плавно повертається, у store нічого не пишеться (US4-4).

### Жести (як у прототипі, без змін)

- Дотик: утримання **260 мс** у межах тремтіння **8 px**, кільце показує час. Миша: захоплення одразу після зсуву на **4 px**. Клік без руху — `select`.
- Тягнуть лише РК і БМ. Двійники й соци не тягнуться.
- Подвійний клік по соцу чи БМ — `zoomTo`. Ctrl/⌘ + колесо чи щипок — масштаб; при наближенні порожнє місце тягне карту.

### Клавіатура й читач екрана (US2-8, S4.3, S7.9)

- Canvas у порядку Tab (`tabindex=0`), фокус видно кільцем `--color-focus-ring`.
- Стрілки — до найближчої бульбашки того ж рівня в цьому напрямку. Enter — усередину (соц → його БМ і РК, БМ → його РК); на РК — `select`. Space — `select`. Escape — рівнем вище.
- `M` на РК чи БМ — режим переносу: стрілки перебирають цілі, Enter — кинути (далі як кидок мишею з `via: 'keyboard'`), Escape — скасувати.
- Кожна зміна фокусу оголошується: «РК 1203…, вимкнений (бан), БМ Гамма, Соц Олена». Перенос: «РК … захоплено. Ціль: БМ Бета, Соц Олена.», після кидка — «… перенесено: БМ Бета, Соц Олена.». Префікс «БМ»/«РК» не дублюється, якщо назва вже з нього починається. `M` на копії в резерві чи соці пояснює, чому переносу немає.

### Продуктивність (S7.8)

300 РК без підвисань: градієнти кешуються, фізика й малювання засинають, коли ніщо не рухається, і прокидаються від вказівника, клавіатури чи зміни стану. Ледь помітне «дихання» оболонок лишається, поки вказівник над картою.

Заміри (Chrome, MacBook, вікно 1384×653, DPR 2): small — кадр ≈ 5 мс, 60 fps; big (300 РК, 332 бульбашки) — кадр ≈ 12 мс, 57–60 fps під рухом миші; засинає через ≈ 7 с спокою.

### Масштаб (FR-019а)

Один масштаб `S` на всю карту: найбільший, за якого кожен соц вміщується у своє місце. Шукається бінарним пошуком, бо проміжки між бульбашками не пропорційні масштабу. Межі `S` — 0.25…2.4. Коли `S < 1`, проміжки між бульбашками зменшуються разом із ним: щільний соц стискається, а на `S ≥ 1` карта така сама, як прототип. Соци розкладено рядками: число колонок і частка кожного соца в рядку підбираються під їхній розмір. Між сусідніми місцями, і в ряду, і між рядами, лишається проміжок, на який розштовхуються соци (24 px). Нижче за 0.25 масштаб не падає, бо підписи перестають влазити в бульбашки. Якщо соц і на 0.25 більший за своє місце, місця збільшуються до справжнього розміру й розсуваються в межах вільної області заздалегідь. Тож у спокої кожен соц стоїть точно на своєму `anchor` (`stats().layout`, зсув ≤ 1 px), а не там, куди його виштовхали сусіди. На копії в резерві, меншому за 16 px на екрані, лишається тільки ключ.

Соц ніколи не виходить за межі вільної частини карти: сусіди можуть штовхати, край тримає. Під назвою й чипами соца завжди є місце: його рахують з реального розміру тексту (шрифт не дрібніший за 0.92), а не з масштабу.

Назва соца: ціла, якщо влазить; інакше без префікса «Соц» («Віктор», «Анд…»). Порожній основний соцє підказку по центру під чипами, у формі, що влазить у коло на цій висоті: «Додайте БМ або РК» → у два рядки → «Порожньо» → без підказки. У колонці на телефоні порожній соц має 0.6 ширини, а не всю.

Підписи без пояснень моделі (S12.11): копія БМ у резерві — ключ і `bmShort`, без слів під ним; лічильник резервних доступів на соці — ключ і число.

Назва БМ (`bmShort`): ціла, якщо влазить; інакше без префікса «БМ» (бульбашка й так БМ); якщо й так не влазить — над бульбашкою, без префікса. Підпис доступу під БМ соца на селфі скорочується до ширини БМ: «доступ через Соц Іра» → «через Соц Іра» → «Соц Іра». Назви й чипи ніколи не виходять за край канви.

Соци, що переїжджають на нове місце (змінився розмір хоста, відкрилась панель, додався соц), проходять один крізь одного й не застрягають у чужому порядку.

---

## 8. Що за ким

| Частина | Хто |
|---|---|
| `store.js`, `map.js`, цей файл | bm-core |
| форми, панелі, тости, модалки, таблиця, підказки, хлібні крихти, налаштування вигляду (вигляд, режим, період, «Резервні доступи» — у власному ключі localStorage UI) | bm-ui |
| `analytics.js` (A1–A8 поверх знімка) | bm-plan |

Зміни контракту — лише через bm-core, з рядком у «Журналі» нижче й повідомленням bm-ui та оркестратору.

## Журнал

- **v1** (2026-12-09) — перша версія.
- **v1.1** (2026-12-09) — за звіркою bm-plan з продуктом: назва соца 1–40 без «[ ]», унікальна (`NAME_TAKEN`); ID РК 1–64 без пробілів, унікальний разом з архівними; +1 цент партії за `(kind, id)`; `setRkMark` з тим самим `mark` править останній запис; `loadDemo('reference')`; `sel.rkShort`, `sel.socialNameTaken`; коди `NAME_INVALID`, `NAME_TAKEN`. Форма стану не змінилась.
- **v1.2** (2026-12-09) — за звітами bm-plan і bm-qa: `undefined` = поле відсутнє; невідоме поле → `INVALID_VALUE`; довжина в кодових точках; межі довжини полів; однакова покупка не додає кроку скасування; монотонний час записів (стабільний порядок історії); автор у `createdBy` (соц, БМ, РК) і `startedBy`/`endedBy` (запуск) — «Створено» в історії має автора; демо кирилицею («БМ Альфа», «Магазин А»); підписи дій (`label`) називають РК короткою формою `sel.rkShort` — як на карті (перейменування — обидва повні ID). Карта: `locate()`, розширений `stats()`, `focus()` приймає двійника, розділ «Масштаб». Нові поля необов'язкові в імпорті: старі експорти читаються.
- **v1.3** (2026-12-09) — подія `'external'` лише на справді інший знімок, з `writer` і сторінкою в `label`; `?store=<ім'я>` — окремі дані на сторінку; ціль покупки не того вигляду → `INVALID_VALUE` (не TypeError); демо без подій у майбутньому (сьогоднішні моменти стиснуто в останні півгодини). Карта: `setInsets()`, `resize()`, `group` в аналітиці, числа на РК від 10.5 px, соц не виходить за край, місце під назвою соца, назви малих БМ.
- **v1.3.1** (2026-12-09) — карта: соци не плутають порядок після зміни розміру хоста (перевірено в справжньому UI 1440×800, хост 1335×474), назви малих БМ над бульбашкою без префікса, короткий підпис доступу, підписи не виходять за край канви, назви БМ не лягають на чипи соца.
- **v1.3.2** (2026-12-09) — карта: соци в спокої точно на `anchor` і на малому хості (799×370, «Аналітика», демо big): проміжок між рядами місць, місця розсуваються, коли соц більший за слот на межі масштабу 0.25.
- **v1.3.3** (2026-12-09) — карта: підказка порожнього соца по центру (раніше зсувалась праворуч, бо чипи лишали `textAlign = left`) і під розмір кола; назва соца без префікса «Соц», коли не влазить; менші порожні соци в колонці на телефоні.
- **v1.4** (2026-12-09) — рішення власника: ID БМ (`externalId`) обов'язковий і головний, 1–64 без пробілів, унікальний у просторі (`BM_ID_REQUIRED`, `BM_ID_INVALID`, `BM_ID_TAKEN`); назва необов'язкова; `sel.bmLabel/bmShort/bmTitle/bmIdTaken`; міграція старих даних з `migrated` у звіті. «Додати резервний доступ» (`shareBm`) не змінює основний соц, `show` прибрано; кидок БМ на будь-який інший соц — `dropRequest` з `targetHasAccess`; «Перенести повністю» → «Перенести». Назви UI: «Основний соц» (соц показу), «Зробити основним» (було «Показувати тут»), «Резерв». Карта й тости без «пошарено», «двійник», «вхід тут», «показано в»: ключ із числом на соці, копія — ключ і назва. Демо: ID 15–16 цифр, назви в частини БМ.

# Implementation Plan: 086 — зашивка відео в кінець ролика

**Branch**: `feat/end-video-pool` | **Date**: 2026-12-15 | **Spec**: [spec.md](spec.md)

## Summary

До хвоста-картинки додається хвіст-відео. Вид хвоста (`endKind: 'image' | 'video'`) — нове поле
налаштувань перезашивки простору/учасника і нове поле каталогу в запуску. Сервер, видаючи агенту
варіацію каталогу R2-простору з `endKind = 'video'`, дає впорядкований список кандидатів хвоста
(свої відео «Фіналу», потім загальний пул) з квитками на читання частинами. Агент читає з відео лише
потрібне, один раз підганяє його під формат тіла (роздільність, к/с, формат пікселів, часова шкала —
тим самим кодуванням, що й хвіст-картинку), кешує підігнане, ріже точну кількість кадрів копією,
додає тишу і склеює як сьогоднішній екран. Не вийшло з жодним кандидатом — робить хвіст-картинку,
як сьогодні. Старі агенти кандидатів не отримують і роблять картинку.

## Technical Context

**Language/Version**: TypeScript (Node агент, React веб, Deno edge), PL/pgSQL
**Primary Dependencies**: FFmpeg 7.1 (вбудований, libx264, http-протокол є), HeroUI v3 (веб), R2
**Storage**: Postgres (Supabase), R2 `R2_SPACE_BUCKET`, диск агента (кеші з межею)
**Testing**: vitest (single-fork через `perf-team/heavy.sh`), pgTAP / SQL-тести міграцій на беті
**Target Platform**: Mac M-серії, Windows (агент); веб
**Constraints**: бекенд спільний із продом → лише додавальні міграції; Drive-простори не чіпаємо;
слабка машина — важке лише через `heavy.sh`

## Constitution Check

- I. Контракти — нові поля проходять `parse*` у `packages/shared` на межі (агент, edge, веб).
- II. Один контракт протоколу — нова можливість агента оголошується явно (`tailVideo: 1` у claim),
  без підняття `RESTITCH_CONTRACT_VERSION` (воно відсікає старі агенти — нам не треба).
- III. Найменші права — квиток на відео пулу живе 1 год, обмежений розміром діапазону і кількістю
  використань, прив'язаний до актора; таблиці пулу — `private`, RLS + revoke.
- IV. Процеси — FFmpeg через `runTool` (spawn без shell), `mkdtemp`+`finally`, скасування через
  сигнал; локальний HTTP-сервер для читання частинами слухає лише 127.0.0.1 з випадковим шляхом.
- VI. Веб — лише компоненти інвентаря (`SegmentedControl`), токени; без нових компонентів.
Порушень немає.

## Рішення

### 1. Дані (міграції, лише додавальні)

Номери — після `20270105200000` (найбільший на `release/1.8.6`), перевірені на всіх гілках:

- `20270108100000_restitch_end_kind.sql`
  - `team_restitch_defaults.end_kind` і `team_member_restitch_preferences.end_kind`:
    `text not null default 'image' check (end_kind in ('image','video'))`.
  - `set_restitch_defaults` / `set_member_restitch_defaults` читають `endKind` (якірна заміна через
    `pg_get_functiondef` + `replace`, з гучною помилкою, якщо якір зсунувся — як 20261231943000).
  - `effective_restitch_defaults_json` додає `endKind` **лише коли він `'video'`**. Так заморожені
    налаштування й `settings_digest` усіх наявних просторів не міняються ні на байт (FR-026).
  - `get_restitch_defaults` повертає рядок таблиці — нова колонка приходить сама.
- `20270108110000_restitch_tail_videos.sql`
  - `private.restitch_global_videos` (id, `object_key = 'tail/v1/'||id`, `duration_seconds`,
    `width`, `height`, `frame_rate`, `size_bytes`, `checksum` (sha256), `state ready|retired`,
    `issued_count`, `added_at`, `retired_at`).
  - `private.restitch_tail_tickets` (token_hash, video_id, actor, team, expires_at, uses_left,
    max_range_bytes) — квиток на читання відео загального пулу.
  - `private.restitch_pool_videos_r2(team, user)` — відео (`category = 'video'`, R2, активні,
    не приховані файли) з джерел слота `end`: обрані файли й вміст обраних папок, як для картинок.
  - `public.restitch_pool_videos(p_team, p_scope)` — кількість відео пулу для панелі (право `view`).
  - `public.service_draw_restitch_tail_videos(p_team, p_actor, p_exclude uuid[])` → `{ own: [...до 6,
    випадково], global: [...до 3, випадково] }`; лише service_role.
  - `public.service_issue_restitch_tail_ticket(p_actor, p_team, p_video, p_hash, p_expires, ...)`,
    `public.service_take_restitch_tail_ticket(p_hash)` (перевірка, мінус використання, ключ об'єкта).
  - `public.admin_restitch_global_videos(p_action, p_payload)` — `add`, `retire`, `list`; лише
    service_role (скрипт оператора).
- Перевірка номерів на проді — `schema_migrations` прод-бази читанням (перед викладкою, у REPORT).
- Беті: накочувати через `psql` + запис у `schema_migrations` (migration up заблоковано).

### 2. Сервер (edge)

- `space-storage/catalog-variant-recovery.ts` → `claimSpaceCatalogVariantJob`: якщо
  `settings.endKind === 'video'` і агент оголосив `tailVideo >= 1` — після екранів тягне
  кандидатів (`drawTailVideos`), видає квитки: своє відео — наявним `issueAgentDownloadGrant`
  (`download_range`, `/agent/source`); загальне — новим квитком на новий маршрут `/agent/tail`.
  Кладе в `options.tailVideos`. Недоступна база / квиток — варіація все одно видається без кандидатів
  (агент зробить картинку). Агент без `tailVideo` — без змін.
- `space-storage` маршрут `/agent/tail` (GET, заголовок квитка, `Range`) → `SpaceR2.rangeGet` для
  `tail/v1/<id>` з межею `RANGE_REQUEST_MAX_BYTES`. Ключ поза `t/<team>/` — чистильник його не бачить.
- Маршрут `/agent/tail-global` (POST, лише автентифікований агент) — для компресора без простору:
  один випадковий кандидат загального пулу з квитком.
- Запуски: `config.catalog.restitchTail?: 'image' | 'video'` (shared `launches.ts`, валідація,
  ревізії, злиття типових). `launch-catalog-video.ts`/`catalog-space-source.ts` кладуть
  `endKind: 'video'` у заморожені налаштування набору варіацій, коли запуск обрав відео. Поле
  відсутнє = «як простір». Перевірити порівняння налаштувань при прийнятті запиту (acceptance) — ключ
  додається лише при `'video'`.

### 3. Агент

Нові модулі (усе в `apps/agent/src`):

- `stitcher/tail-video.ts` — `buildTailVideoSegment(options)`:
  1. `ffprobe` джерела (URL локального читача або шлях) → тривалість, є відеодоріжка. Нема /
     помилка → `TAIL_VIDEO_UNDECODABLE`.
  2. Ключ підгонки: `contentId` + профіль (ширина, висота, к/с, pix_fmt, color range, timescale,
     fit, версія аргументів). Кеш `TailVideos/fitted/` з межею **4 ГіБ** (LRU за часом доступу).
     Покриття: `min(source, ceil(need/300)*300)` секунд (шматками по 5 хв, щоб 41 і 44 хв брали один
     файл).
  3. Підгонка: `ffmpeg -t <cover> -i <src> -an -vf <fit>,fps=F,format=<pix>,setsar=1` + аргументи
     кодування екрана (`libx264 veryfast`, `-bf 0`, `-pix_fmt`, `-color_range tv`,
     `-video_track_timescale`), але `-crf 32 -maxrate 280k -bufsize 560k` (рішення Рона 16.12: ~300 кбіт/с, 50 хв ≤ ~110 МБ; заміряно: стеля 300k дала 113 МБ/50 хв, тому 280k ≈ 105 МБ;
     константи `TAIL_VIDEO_*`). `-g = 2·F`.
  4. Точна кількість кадрів `frames` плану: якщо покриття ≥ need — `-frames:v N -c copy`; інакше
     concat-демультиплексор із k повторів підігнаного файла, далі `-frames:v N -c copy`. Без
     B-кадрів обрізання кінця копією точне до кадру, старт — з 0 (ключовий кадр).
  5. Тиша й мукс — наявний `muxScreen` (тиша з банку тих самих параметрів, що й тіло).
- `team-bridge/tail-video-reader.ts` — читач частинами: локальний HTTP на 127.0.0.1 (ефемерний порт,
  випадковий шлях), відповідає на `Range` ffmpeg-а блоками по 4 МіБ, які тягне за квитком (ліміт
  діапазону з гранту, повтори як у `r2-transfer`). Блоки — на диску `TailVideos/blocks/<contentId>/`,
  межа **3 ГіБ**, LRU. ffmpeg із `-t` читає moov і лише потрібний префікс → для 10 хв із години —
  ~17% файла (SC-005). Відео пулу оператор кладе з `+faststart`.
- `team-bridge/tail-video-refusals.ts` — локальний список зламаних (`contentId` + код), TTL 30 днів,
  межа 512; сервер не питаємо (FR-016).
- `stitcher/pipeline.ts`: `screens.endTail = { candidates }`; кінець будується з кандидатів по черзі;
  `TAIL_VIDEO_UNDECODABLE` → у список зламаних, наступний; мережа/квиток → наступний; усі не вийшли
  → наявний шлях хвоста-картинки (екран із розіграшу або вбудована картинка Soty). Результат
  `tail: { kind: 'video'|'image', source: 'space'|'global'|'fallback', failures: [...коди] }`
  повертається в діагностику/аналітику.
- `team-bridge/restitch.ts`: `parseRestitchOptions` читає `tailVideos` (новий `parseRestitchTailVideos`
  у shared); у claim тіло додає `tailVideo: 1`.
- Компресор: `ImageEmbeddingSettings.endKind` (типово `'image'`) і `endVideos: VideoAsset[]`
  (id, fileName, size, durationSeconds, width, height); сховище `TailVideos/local/` (копія файла,
  межа 4 ГіБ на файл); маршрути `POST /api/end-videos`, `DELETE /api/end-videos/:id`;
  `freezeImageEmbedding` обирає випадкове активне відео; `encodeWithHeldScreen` — третій прохід
  («held picture») замінюється на `buildTailVideoSegment` з профілем закодованого тіла. Своїх нема /
  зламані → `/agent/tail-global` → загальний пул; і це не вийшло → картинка, якщо є, інакше без хвоста
  з попередженням у задачі.

### 4. Веб

- `RestitchTailChoice` — не новий компонент, а `SegmentedControl` з трьома варіантами у
  `LaunchEditor`, `QuickCatalogs`, `CreateProductCatalogDialog`, `LaunchCatalogVideoFields`
  (там, де `launchesRestitch` Switch). Значення → `restitchEnabled` + `restitchTail`. Drive-простір —
  два варіанти. Огляд запуску (`LaunchDefaultsReview`) показує вид хвоста.
- `RestitchSlotPanel` (`slot === 'end'`): Switch замінено на `SegmentedControl` «Картинка · Відео»
  (`form.endKind`); вимкнення кінця лишається на стрічці. `RestitchForm.endKind` +
  `restitch-row.ts`/`restitch-form.ts`/збереження.
- `RestitchSourcePool` для `end`: вибір матеріалів дозволяє відео; підпис «Додати файли»; підсумок
  «зображень: N · відео: M» (`restitch_pool_videos`). Коли `endKind = 'video'` і відео 0 — плитка
  «Soty» (загальний пул), як вбудована картинка.
- `ImageEmbeddingSection` (компресор): у блоці фіналу `SegmentedControl` «Зображення · Відео»;
  дроп/вибір приймає відео (`.mp4 .mov .m4v .webm .mkv`) у список відео; плитка відео — назва +
  тривалість (без генерації мініатюр у MVP), вимкнути/видалити.
- Локалі: `uk`, `en` (+ інші, що є в `apps/web/src/locales`); підписи без пояснень і жаргону.

### 5. Загальний пул: наповнення

- `scripts/restitch-global-videos.mjs add <file…> | retire <id> | list` (`--env beta|production`,
  прод лише з `--yes-production`): `ffprobe` → перекодування в легкий «мезонін» (H.264 High,
  1080 по довшій стороні, CRF 30, `+faststart`, без звуку) → sha256 → PUT у R2 `tail/v1/<id>` →
  `admin_restitch_global_videos('add')`.
- Тестовий пул беті: 3 відео ffmpeg-ом (`testsrc2`/`mandelbrot`): 3 хв 1080×1920@30, 90 с
  1920×1080@25, 5 хв 720×1280@60.

### 6. Аналітика (FR-027/028, AGENTS.md «Analytics coverage»)

- Наявна подія результату перезашивки варіації отримує поля `tailKind`, `tailSource`,
  `tailFailures` (коди, до 6), `tailPrepareMs`, `tailFitCacheHit`. Без назв і шляхів.
- `npm run analytics -- tail-videos --json`: готові/прибрані відео пулу, `issued_count`, розподіл
  `tailSource` за період.
- Інвентар покриття — рядок для 086.

### 7. Ризики

- **Розмір результату**: рішення Рона 16.12 — жорстка межа ~300 кбіт/с (стеля 280 кбіт/с після заміру), 50 хв ≤ ~110 МБ на
  варіацію; квоту R2 не чіпаємо. Таблиця тривалість × бітрейт → МБ і варіацій у 25 ГБ — у REPORT.md.
- **Час першої підгонки**: 50 хв 1080×1920 libx264 veryfast на M1 — кілька хвилин. Кеш на профіль
  тіла робить наступні варіації дешевими (SC-004 рахується для повторних).
- **Звук у Chrome (082)**: розкладку файла не міняємо (сегменти як у екрана, той самий concat,
  `+faststart`); перевірка звуку в Chrome і Safari — в чеклісті беті.
- **Facebook fps (1.5.8)**: хвіст завжди з к/с тіла; перевірка — `measuredBodyFrameRate` результату.

## Project Structure

```text
specs/086-end-video-pool/   spec.md plan.md tasks.md checklists/
packages/shared/src/team/restitch.ts            # endKind, RestitchTailVideo, parse
packages/shared/src/team/launches.ts (+launches/*)  # restitchTail
packages/shared/src/types.ts                    # ImageEmbeddingSettings.endKind/endVideos
supabase/migrations/20270108100000_restitch_end_kind.sql
supabase/migrations/20270108110000_restitch_tail_videos.sql
supabase/functions/space-storage/{catalog-variant-recovery,handler,tail}.ts
supabase/functions/drive-ops/{launch-catalog-video,catalog-space-source}.ts
apps/agent/src/stitcher/{tail-video,pipeline}.ts
apps/agent/src/team-bridge/{tail-video-reader,tail-video-refusals,restitch}.ts
apps/agent/src/{images,compressor,ffmpeg}/…     # компресор
apps/web/src/team/launches/*, team/workspace/restitch/*, components/ImageEmbeddingSection.tsx
scripts/restitch-global-videos.mjs, scripts/analytics/*
```
